import { readPath } from "../composition/native.ts";
import { DOCUMENT_LIMITS, normalizeDocument } from "../core/document-check.ts";
import { publicId } from "../core/supplied.ts";
import type { SchemaProfile } from "../core/schema.ts";
import { ROOT_ID, TEXT_TAG, children, textOf } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { ComponentNode, ContentItem, JsonObject, JsonValue } from "../core/types.ts";
import { checkCarriers, effectiveValues, readAnswer, scalarText } from "./answers.ts";
import { joinText, rekey, withoutVariables } from "./content.ts";
import { TAGS, TemplateError, reject, within } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import { contractAt, inferInterface } from "./interface.ts";
import type { Interface } from "./interface.ts";
import { keyCrossings } from "./isolation.ts";
import type {
  BoundNode,
  Resolved,
  Slot,
  TemplateInput,
  TemplateProjection,
  TemplateScope,
} from "./projection.ts";
import { ScopeReader, isIsolated, pathOf, prop } from "./scope.ts";
import type { Crossing } from "./scope.ts";

/** Bounds nested linked uses, whose expansion can grow faster than the document. */
const MAX_INSTANCES = 10_000;

export class Projector {
  readonly scopes: TemplateScope[] = [];
  readonly absent = new Map<string, Set<string>>();
  readonly reader: ScopeReader;
  readonly resolved = new Map<string, Resolved>();
  readonly bound: BoundNode[] = [];
  /** Isolated regions that directly contain a projected node, innermost first. */
  private readonly isolated = new Map<ComponentNode, string[]>();
  private readonly models = new Map<string, Interface>();
  private readonly showing = new Set<Slot>();
  private nodes = 0;

  constructor(
    private readonly table: Table,
    private readonly host: SchemaProfile,
    /** A region whose references are examined as if it were already isolated. */
    private readonly candidate?: string,
  ) {
    this.reader = new ScopeReader(table, host);
  }

  document(): ComponentNode {
    const row = this.table.get(ROOT_ID) ?? reject(ROOT_ID, "table has no root");
    const scope = this.resolve(ROOT_ID, []);
    return this.node(row, scope, "", this.scope(scope, undefined));
  }

  keyCrossings(root: ComponentNode): readonly Crossing[] {
    return this.isolated.size === 0 ? [] : keyCrossings(root, this.host, this.isolated);
  }

  private readonly replaced = (node: ComponentNode, copy: ComponentNode): void => {
    const regions = this.isolated.get(node);
    if (regions !== undefined) this.isolated.set(copy, regions);
  };

  model(id: string): Interface {
    const known = this.models.get(id);
    if (known !== undefined) return known;
    const model = inferInterface(this.reader.contributions(id), this.host.definitions);
    this.models.set(id, model);
    return model;
  }

  resolve(id: string, instance: readonly string[], outer?: Resolved): Resolved {
    const { answers, bindings, connections } = this.reader.scope(id);
    const model = this.model(id);
    checkCarriers(this.table, [...answers, ...connections]);
    const supplied = new Map<string, { value: JsonValue; at: string }>();
    const slots = new Map<string, Slot>();
    const unused: string[] = [];
    const used = (path: string): boolean =>
      model.content.has(path) || contractAt(model, path) !== undefined;
    const byElement = new Map<string, TableNode[]>();
    for (const row of bindings) {
      const element = prop(row, "element");
      byElement.set(element, [...(byElement.get(element) ?? []), row]);
    }
    // Slots refer back to the scope that owns their content, so it exists before its values.
    const self: Resolved = {
      slots,
      instance,
      unused,
      bindings: byElement,
      values: {},
      inputs: new Map(),
      supplied,
      outer,
    };
    // Repetitions show the same rows, so the one nearest to the document stands for all.
    if ((this.resolved.get(id)?.instance.length ?? Infinity) > instance.length)
      this.resolved.set(id, self);
    for (const row of answers) {
      const path = pathOf(row);
      if (!used(path)) unused.push(row.id);
      else if (model.content.has(path)) {
        if (row.props["value"] !== undefined || row.props["data"] !== undefined)
          reject(row.id, `${path}: expected document content`, path);
        slots.set(path, { nodes: children(this.table, row.id), scope: self, shown: false });
      } else {
        const value = readAnswer(this.table, row, model);
        if (value !== undefined) supplied.set(path, { value, at: row.id });
      }
    }
    const links = connections.flatMap((row) => {
      const link = { row, path: pathOf(row), to: pathOf(row, "to") };
      if (used(link.path)) return [link];
      unused.push(row.id);
      return [];
    });
    for (const { row, path, to } of links) {
      const value = outer === undefined ? undefined : readPath(outer.values, to);
      if (value !== undefined) supplied.set(path, { value, at: row.id });
      for (const [slot, shared] of outer?.slots ?? [])
        if (within(slot, to)) slots.set(path + slot.slice(to.length), shared);
    }
    self.values = effectiveValues(model, supplied);
    self.inputs = new Map(
      [...model.paths.keys()].map((path) => {
        const link = links.find((candidate) => within(path, candidate.path));
        const to = link === undefined ? undefined : link.to + path.slice(link.path.length);
        const given = [...supplied.keys()].some((key) => within(path, key) || within(key, path));
        const shared = to === undefined ? undefined : outer?.inputs.get(to)?.state;
        return [path, this.input(model, path, self, given, shared, to)];
      }),
    );
    return self;
  }

  private input(
    model: Interface,
    path: string,
    { values, slots }: Pick<Resolved, "values" | "slots">,
    given: boolean,
    shared: TemplateInput["state"] | undefined,
    connectedTo: string | undefined,
  ): TemplateInput {
    const uses = model.paths.get(path) ?? [];
    const contract = contractAt(model, path);
    const value = readPath(values, path);
    const missing = (model.required.get(path) ?? []).filter(
      (member) =>
        readPath(values, member) === undefined &&
        readPath(values, member.slice(0, member.lastIndexOf("."))) !== undefined,
    );
    const present = model.content.has(path) ? slots.has(path) : value !== undefined;
    const own =
      contract?.["const"] !== undefined
        ? "fixed"
        : given || slots.has(path)
          ? "answered"
          : "default";
    return {
      path,
      contract,
      sites: [...new Set(uses.map(({ at }) => at))],
      state: present && missing.length === 0 ? (shared ?? own) : "unanswered",
      ...(value === undefined ? {} : { value }),
      ...(connectedTo === undefined ? {} : { connectedTo }),
      ...(missing.length === 0 ? {} : { missing }),
      optional: uses.every(({ optional }) => optional),
    };
  }

  /** Render a scope and record it, keeping scopes in document order. */
  private scope(resolved: Resolved, owner: TableNode | undefined): ContentItem[] {
    if (this.scopes.length >= MAX_INSTANCES)
      reject(owner?.id ?? ROOT_ID, "linked uses expand beyond the supported limit");
    const { instance, inputs, unused } = resolved;
    const index = this.scopes.length;
    const base = { instance, inputs: [...inputs.values()], unused };
    this.scopes.push(base);
    if (owner === undefined) return this.render(children(this.table, ROOT_ID), resolved, "");
    const repeated = owner.tag === TAGS.use;
    const region = repeated ? this.reader.regionOf(owner) : owner;
    // An isolated region is shown in place, so only linked uses rename what they repeat.
    const prefix = instance
      .map((id) => (this.table.get(id)?.tag === TAGS.use ? `${id}/` : ""))
      .join("");
    const shown = joinText(this.render(children(this.table, region.id), resolved, prefix));
    const content = repeated ? rekey(shown, this.host, `${owner.id}/`, this.replaced) : shown;
    this.scopes[index] = { ...base, region: region.id, content };
    return content;
  }

  private render(rows: readonly TableNode[], scope: Resolved, prefix: string): ContentItem[] {
    return rows.flatMap((row) => this.item(row, scope, prefix));
  }

  private item(row: TableNode, scope: Resolved, prefix: string): ContentItem[] {
    if (++this.nodes > DOCUMENT_LIMITS.maxNodes)
      reject(row.id, "linked uses expand beyond the supported limit");
    switch (row.tag) {
      case TEXT_TAG:
        return [textOf(row)];
      case TAGS.answer:
      case TAGS.binding:
        return [];
      case TAGS.region:
        return this.region(row, scope, prefix);
      case TAGS.use:
        return this.scope(this.resolve(row.id, [...scope.instance, row.id], scope), row);
      case TAGS.variable:
        return this.variable(row, scope, prefix);
      default:
        return [this.node(row, scope, prefix)];
    }
  }

  private region(row: TableNode, scope: Resolved, prefix: string): ContentItem[] {
    const items = isIsolated(row)
      ? this.scope(this.resolve(row.id, [...scope.instance, row.id]), row)
      : this.render(children(this.table, row.id), scope, prefix);
    if (isIsolated(row) || row.id === this.candidate)
      for (const item of items)
        if (typeof item !== "string")
          this.isolated.set(item, [...(this.isolated.get(item) ?? []), row.id]);
    return items;
  }

  private variable(row: TableNode, scope: Resolved, prefix: string): ContentItem[] {
    const path = pathOf(row);
    const input = scope.inputs.get(path);
    if (input === undefined || input.state === "unanswered")
      return [{ id: prefix + row.id, tag: TAGS.variable, props: { path } }];
    const slot = scope.slots.get(path);
    if (slot === undefined) {
      const text = input.value === undefined ? undefined : scalarText(input.value);
      return [text ?? reject(row.id, `${path}: an array or object cannot appear as text`, path)];
    }
    if (this.showing.has(slot)) reject(row.id, `${path}: content contains itself`, path);
    this.showing.add(slot);
    // The first showing keeps the content's own identity. Repeats need distinct IDs and keys.
    const mark = slot.shown || prefix !== "" ? `${prefix}${row.id}/` : "";
    if (mark === "") slot.shown = true;
    const items = this.render(slot.nodes, slot.scope, mark);
    this.showing.delete(slot);
    return mark === "" ? items : rekey(items, this.host, `${row.id}/`, this.replaced);
  }

  private node(
    row: TableNode,
    scope: Resolved,
    prefix: string,
    content?: ContentItem[],
  ): ComponentNode {
    const address = publicId(row);
    const persisted = row.id === ROOT_ID ? address !== undefined : row.persisted;
    const id = persisted && address !== undefined ? prefix + address : undefined;
    const props: Record<string, JsonValue> = { ...row.props };
    const bindings = address === undefined ? [] : (scope.bindings.get(address) ?? []);
    if (bindings.length > 0) this.bound.push({ row, scope, props });
    for (const binding of bindings) {
      const input = scope.inputs.get(pathOf(binding));
      const name = prop(binding, "property");
      if (input?.value !== undefined && input.state !== "unanswered") props[name] = input.value;
      else if (id !== undefined)
        this.absent.set(id, (this.absent.get(id) ?? new Set<string>()).add(name));
    }
    // Keep the declared order, so a bound property prints where the host puts it.
    const declared = Object.keys(this.host.components[row.tag]?.properties ?? {});
    const order = [...new Set([...declared, ...Object.keys(props)])];
    return {
      ...(id === undefined ? {} : { id }),
      tag: row.tag,
      props: Object.fromEntries(
        order.flatMap((name) => (props[name] === undefined ? [] : [[name, props[name]]])),
      ),
      content: joinText(content ?? this.render(children(this.table, row.id), scope, prefix)),
    };
  }
}

function refuseCrossings(crossings: readonly Crossing[]): void {
  if (crossings.length > 0)
    throw new TemplateError(
      crossings.flatMap(({ at, message }) => at.map((id) => ({ at: id, message }))),
    );
}

/**
 * Infer every scope's inputs and project the document from one snapshot. Nothing is written.
 * Supplied content always has to satisfy the host schema. A missing answer only makes the
 * result incomplete.
 */
export function projectTemplate(table: Table, schema: TemplateSchema): TemplateProjection {
  const projector = new Projector(table, schema.host);
  refuseCrossings(projector.reader.crossings);
  const root = projector.document();
  refuseCrossings(projector.keyCrossings(root));
  const { diagnostics } = normalizeDocument(withoutVariables(root), schema.host, projector.absent);
  const first = diagnostics[0];
  if (first !== undefined) reject(first.path, `projected document: ${first.message}`);
  return {
    root,
    complete: projector.scopes.every(({ inputs }) =>
      inputs.every(({ state, optional }) => state !== "unanswered" || optional),
    ),
    scopes: projector.scopes,
    detached: projector.reader.detachedBindings().map(({ id }) => id),
  };
}
