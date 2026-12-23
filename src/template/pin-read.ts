import { mapReferenceRoles } from "../composition/fragments.ts";
import { segments } from "../composition/native.ts";
import { ChangeBuilder } from "../core/builder.ts";
import { canonicalJson } from "../core/change-codec.ts";
import type { SchemaProfile } from "../core/schema.ts";
import { ROOT_ID, children, createAllocator } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { ContentItem, JsonObject } from "../core/types.ts";
import { isJsonObject } from "../core/types.ts";
import { TAGS, TemplateError, reject, within } from "./format.ts";
import type { TemplateDiagnostic, TemplateSchema } from "./format.ts";
import { contractAt, inferInterface } from "./interface.ts";
import type { Interface } from "./interface.ts";
import { AnswerStore } from "./answer-store.ts";
import { keepContracts, outermost } from "./keep-contracts.ts";
import { isIsolated, scopeOwner } from "./isolation.ts";
import type { PinnedReference } from "./owners.ts";
import { collectPins } from "./pin-move.ts";
import { digestOf, pinReference, pinsAround, pinsOf, sameSource } from "./pins.ts";
import type { StructureRead } from "./pins.ts";
import { Projector } from "./project.ts";
import type { Resolver } from "./resolve.ts";
import { canonicalRegion, regionTable } from "./rewrite.ts";
import { pathOf } from "./rows.ts";
import type { ScopeReader } from "./scope.ts";

/** Whatever holds answers. The items of a collection are answers too. */
const STORED: ReadonlySet<string> = new Set([TAGS.answer, TAGS.owner, TAGS.collection]);

/**
 * Read the structure of one region from its document: content, contracts, defaults and fixed
 * values, but no answers. Run this where the source is stored, after authorizing the reader for
 * the reference, and return only the result.
 */
export function readStructure(
  table: Table,
  schema: TemplateSchema,
  reference: PinnedReference,
): StructureRead {
  const { node, field } = reference;
  const region = node === undefined ? undefined : table.get(node);
  if (region?.tag !== TAGS.region || field !== undefined) return { status: "missing" };
  if (pinsAround(table, region.id).length > 0) return { status: "elsewhere" };
  try {
    const structure = new Extraction(table, schema, region.id).run(reference);
    return { status: "read", structure, digest: digestOf(structure) };
  } catch (error) {
    if (!(error instanceof TemplateError)) throw error;
    return { status: "refused", diagnostics: insideOnly(table, region, error.diagnostics) };
  }
}

/** The reader may see this region and nothing else, so other sites are left out. */
function insideOnly(
  table: Table,
  region: TableNode,
  found: readonly TemplateDiagnostic[],
): TemplateDiagnostic[] {
  const inside = found.filter(({ at }) => {
    for (let row = table.get(at); row !== undefined; row = table.get(row.parentId ?? ""))
      if (row.id === region.id) return true;
    return false;
  });
  return inside.length > 0
    ? inside
    : [{ at: region.id, message: "this region cannot be used without its document" }];
}

/** Works on a draft of the source document, which is discarded. */
class Extraction {
  private readonly draft: ChangeBuilder;
  private readonly newId = createAllocator("pinned-read/");
  private readonly before: Resolver;

  constructor(
    private readonly table: Table,
    private readonly schema: TemplateSchema,
    private readonly region: string,
  ) {
    this.draft = new ChangeBuilder(table, { replica: "template-pin", seq: 1 });
    this.before = new Projector(table, schema.host, new Map()).resolver;
  }

  run(reference: PinnedReference) {
    const { table, schema, region, draft, newId } = this;
    const home = scopeOwner((id) => table.get(id), region);
    if (!isIsolated(table.get(region))) {
      new AnswerStore(draft, newId).collectBindings(region);
      draft.set(region, "isolated", true);
      collectPins(draft, schema, newId, region);
    }
    this.removeAnswers(region);
    const { reader } = this.resolver();
    this.checkBorder(reader, home);
    const inner = inferInterface(reader.contributions(region), schema.host.definitions);
    keepContracts(draft, this.before.interfaces.model(home), inner, region);
    this.exposeInputs();
    const result = draft.current();
    for (const pin of pinsOf(result))
      if (this.inside(result, pin) && sameSource(pinReference(pin), reference))
        reject(region, "this region contains an earlier revision of itself");
    const structure = canonicalRegion(result, schema, region);
    this.checkKeys(structure);
    return structure;
  }

  /** Reads the draft as it is now. */
  private resolver(): Resolver {
    return new Projector(this.draft.current(), this.schema.host, new Map()).resolver;
  }

  private inside(table: Table, row: TableNode): boolean {
    for (let up: TableNode | undefined = row; up !== undefined; up = table.get(up.parentId ?? ""))
      if (up.id === this.region) return true;
    return false;
  }

  private removeAnswers(id: string): void {
    for (const row of children(this.draft.current(), id))
      if (STORED.has(row.tag)) this.draft.deleteNode(row.id);
      else this.removeAnswers(row.id);
  }

  private checkBorder(reader: ScopeReader, home: string): void {
    const crossings = reader.crossings.filter(({ from }) => from.includes(this.region));
    // There the document's inputs and the region's own differ, so they cannot become one scope.
    const around = this.table.get(home)?.tag;
    const shown = around === TAGS.use || around === TAGS.repeat || around === TAGS.item;
    const distant = shown ? reader.documentReads(this.region) : [];
    const found: TemplateDiagnostic[] = [
      ...crossings.flatMap(({ at, message }) => at.map((site) => ({ at: site, message }))),
      ...distant.map(({ at, path }) => ({
        at,
        path,
        message: `${path}: this condition reads the document past a linked use or a collection item`,
      })),
    ];
    if (found.length > 0) throw new TemplateError(found);
  }

  /**
   * A use of the pinned region answers only the region's own inputs. Inputs of linked uses inside
   * it join them, under the ID of the use, which stays the same in later revisions.
   */
  private exposeInputs(): void {
    const { draft, region } = this;
    const table = draft.current();
    const rows = [...table.values()].filter(
      (row) => this.inside(table, row) && pinsAround(table, row.id).length === 0,
    );
    for (const row of rows) {
      if (row.id === region || !isIsolated(row)) continue;
      const model = this.resolver().interfaces.model(row.id);
      const open = outermost([...model.paths.values()].flat()).filter(
        (path) => !settled(model, path),
      );
      if (open.length > 0)
        reject(
          [row.id, ...open.flatMap((path) => (model.paths.get(path) ?? []).map(({ at }) => at))],
          "an isolated region inside has inputs that no use of the pinned region could answer",
        );
    }
    const done = new Set<string>();
    const visit = (use: TableNode): void => {
      if (done.has(use.id)) return;
      done.add(use.id);
      // A use repeats the uses inside its region, so their inputs have to reach that region first.
      const source = this.resolver().reader.regionOf(use).id;
      rows.filter((row) => row.tag === TAGS.use && isBelow(table, row, source)).forEach(visit);
      this.expose(use);
    };
    rows.filter(({ tag }) => tag === TAGS.use).forEach(visit);
  }

  private expose(use: TableNode): void {
    const resolver = this.resolver();
    const { reader } = resolver;
    const model = resolver.interfaces.model(use.id);
    const linked = reader.carriers(use.id).connections.map((row) => pathOf(row));
    const owner = scopeOwner((id) => this.draft.read(id), use.parentId ?? ROOT_ID);
    const taken = reader.contributions(owner).map(({ path }) => path);
    const prefix = this.prefix(use.id, taken);
    const add = (path: string, contract: JsonObject | undefined): void => {
      if (linked.some((other) => within(path, other)) || settled(model, path)) return;
      if (linked.some((other) => within(other, path))) {
        const members = contract?.["properties"];
        for (const [name, member] of Object.entries(isJsonObject(members) ? members : {}))
          add(`${path}.${name}`, isJsonObject(member) ? member : undefined);
        return;
      }
      this.draft.insertNode(use.id, this.draft.read(use.id)?.children.length ?? 0, {
        id: this.newId(),
        tag: TAGS.connection,
        props: { path, to: `${prefix}.${path}` },
      });
    };
    for (const path of outermost([...model.paths.values()].flat())) {
      const contract = contractAt(model, path);
      const earlier = contractAt(this.before.interfaces.model(use.id), path);
      if (earlier !== undefined && canonicalJson(earlier) !== canonicalJson(contract ?? null))
        reject(
          use.id,
          `${path}: the type of this input comes from an answer, a shared value or outside the region. Mark it in the region first`,
          path,
        );
      add(path, contract);
    }
  }

  /** A path segment that names the use and no input of the scope around it. */
  private prefix(use: string, taken: readonly string[]): string {
    let name = use.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48);
    if (!/^[A-Za-z_]/.test(name)) name = `_${name}`;
    while (taken.some((path) => segments(path)[0] === name)) name += "_";
    return name;
  }

  /** A key that only an answer defined is gone, so nothing in the region may refer to it. */
  private checkKeys(structure: Parameters<typeof digestOf>[0]): void {
    const { table, region } = regionTable(structure, this.schema);
    const content = new Projector(table, this.schema.host, new Map()).region(region);
    const [key] = danglingKeys(content, this.schema.host);
    if (key !== undefined)
      reject(
        this.region,
        "a reference in this region needs an element or an answer it cannot keep",
      );
  }
}

/** Nobody can answer an input that is fixed or computed. */
function settled(model: Interface, path: string): boolean {
  return (
    contractAt(model, path)?.["const"] !== undefined ||
    (model.paths.get(path) ?? []).some(({ computed }) => computed === true)
  );
}

function isBelow(table: Table, row: TableNode, ancestor: string): boolean {
  for (let up = row.parentId; up !== null; up = table.get(up)?.parentId ?? null)
    if (up === ancestor) return true;
  return false;
}

function danglingKeys(content: readonly ContentItem[], host: SchemaProfile): string[] {
  const defined = new Set<string>();
  const wanted: string[] = [];
  const visit = (items: readonly ContentItem[]): void => {
    for (const item of items) {
      if (typeof item === "string") continue;
      mapReferenceRoles(item, host, (role, key) => {
        if (role === "definition") defined.add(key);
        else wanted.push(key);
        return key;
      });
      visit(item.content ?? []);
    }
  };
  visit(content);
  return wanted.filter((key) => !defined.has(key));
}
