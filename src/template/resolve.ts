import { readPath } from "../composition/native.ts";
import type { SchemaProfile } from "../core/schema.ts";
import { children } from "../core/table.ts";
import type { TableNode } from "../core/table.ts";
import type { JsonValue } from "../core/types.ts";
import { isJsonObject } from "../core/types.ts";
import { checkCarriers, effectiveValues, readAnswer, typedSites } from "./answers.ts";
import type { ConditionInput, TemplateRead } from "./expression.ts";
import { reject, within } from "./format.ts";
import { contractAt, inferInterface } from "./interface.ts";
import type { Interface } from "./interface.ts";
import { connectedOwners, supplyOwners, withoutUnavailable } from "./owners.ts";
import type { OwnerReads } from "./owners.ts";
import type { Resolved, Slot, TemplateInput } from "./resolved.ts";
import type { ScopeReader } from "./scope.ts";
import { pathOf, prop, resolveReference } from "./scope.ts";

/** Infers interfaces and combines answers, connections, defaults and constants. */
export class Resolver {
  /** The document's own scope, resolved before any linked use. */
  document: Resolved | undefined;

  constructor(
    readonly reader: ScopeReader,
    private readonly host: SchemaProfile,
    private readonly reads: OwnerReads,
    private readonly models = new Map<string, Interface>(),
  ) {}

  /** The same interfaces over a later table whose uses and contracts did not change. */
  over(reader: ScopeReader): Resolver {
    return new Resolver(reader, this.host, this.reads, this.models);
  }

  model(id: string): Interface {
    const known = this.models.get(id);
    if (known !== undefined) return known;
    const model = inferInterface(this.reader.contributions(id), this.host.definitions);
    this.models.set(id, model);
    return model;
  }

  resolve(id: string, instance: readonly string[], outer?: Resolved): Resolved {
    const { bindings } = this.reader.scope(id);
    const { answers, connections, owners } = this.reader.carriers(id);
    const model = this.model(id);
    checkCarriers(this.reader.table, [...answers, ...connections, ...owners]);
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
    const links = connections.flatMap((row) => {
      const link = { row, path: pathOf(row), to: pathOf(row, "to") };
      if (used(link.path)) return [link];
      unused.push(row.id);
      return [];
    });
    // Slots refer back to the scope that owns their content, so it exists before its values.
    const self: Resolved = {
      id,
      outer,
      links,
      conditions: new Map(),
      live: new Set(),
      needed: new Set(),
      slots,
      instance,
      unused,
      bindings: byElement,
      values: {},
      inputs: new Map(),
      owners: [],
    };
    for (const row of answers) {
      const path = pathOf(row);
      if (!used(path)) unused.push(row.id);
      else if (model.content.has(path)) {
        if (row.props["value"] !== undefined || row.props["data"] !== undefined)
          reject(row.id, `${path}: expected document content`, path);
        slots.set(path, { nodes: children(this.reader.table, row.id), scope: self, shown: false });
      } else {
        const value = readAnswer(this.reader.table, row, model);
        if (value !== undefined) supplied.set(path, { value, at: row.id });
      }
    }
    for (const { row, path, to } of links) {
      const value = outer === undefined ? undefined : readPath(outer.values, to);
      if (value !== undefined) supplied.set(path, { value, at: row.id });
      for (const [slot, shared] of outer?.slots ?? [])
        if (within(slot, to)) slots.set(path + slot.slice(to.length), shared);
    }
    for (const row of owners) if (!used(pathOf(row))) unused.push(row.id);
    self.owners = [
      ...links.flatMap(({ path, to }) => connectedOwners(outer?.owners ?? [], path, to)),
      ...supplyOwners(
        model,
        owners.filter((row) => used(pathOf(row))),
        supplied,
        this.reads,
      ),
    ];
    self.values = withoutUnavailable(effectiveValues(model, supplied), self.owners);
    self.inputs = new Map(
      [...model.paths.keys()].map((path) => {
        const link = links.find((candidate) => within(path, candidate.path));
        const to = link === undefined ? undefined : link.to + path.slice(link.path.length);
        const given = [...supplied.keys()].some((key) => within(path, key) || within(key, path));
        const shared = to === undefined ? undefined : outer?.inputs.get(to)?.state;
        return [path, this.input(model, path, self, given, shared, to)];
      }),
    );
    this.document ??= self;
    return self;
  }

  private input(
    model: Interface,
    path: string,
    { values, slots, owners }: Pick<Resolved, "values" | "slots" | "owners">,
    given: boolean,
    shared: TemplateInput["state"] | undefined,
    connectedTo: string | undefined,
  ): Omit<TemplateInput, "dormant"> {
    const uses = model.paths.get(path) ?? [];
    const contract = contractAt(model, path);
    const value = readPath(values, path);
    const missing = (model.required.get(path) ?? []).filter(
      (member) =>
        readPath(values, member) === undefined &&
        readPath(values, member.slice(0, member.lastIndexOf("."))) !== undefined,
    );
    const present = model.content.has(path) ? slots.has(path) : value !== undefined;
    const sources = owners.filter((owner) => within(path, owner.path) || within(owner.path, path));
    const unavailable = sources.some(({ status }) => status !== "read");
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
      state: unavailable
        ? "unavailable"
        : present && missing.length === 0
          ? (shared ?? own)
          : "unanswered",
      ...(value === undefined ? {} : { value }),
      ...(connectedTo === undefined ? {} : { connectedTo }),
      ...(sources.length === 0 ? {} : { owners: sources }),
      ...(missing.length === 0 ? {} : { missing }),
      optional: uses.every(({ optional }) => optional),
    };
  }

  fact({ read }: TemplateRead, { id, values }: Resolved): ConditionInput {
    const model = this.model(id);
    const contract = resolveReference(contractAt(model, read), this.host.definitions);
    const value = readPath(values, read);
    return {
      contract: isJsonObject(contract) ? contract : {},
      sites: typedSites(model, read),
      ...(value === undefined ? {} : { value }),
    };
  }
}
