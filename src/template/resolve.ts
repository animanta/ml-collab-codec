import { readPath } from "../composition/native.ts";
import type { SchemaProfile } from "../core/schema.ts";
import { children } from "../core/table.ts";
import type { TableNode } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { checkCarriers, effectiveValues, readAnswer } from "./answers.ts";
import { reject, within } from "./format.ts";
import { contractAt, inferInterface } from "./interface.ts";
import type { Interface } from "./interface.ts";
import type { ScopeReader } from "./scope.ts";
import { pathOf, prop } from "./scope.ts";

export interface TemplateInput {
  readonly path: string;
  /** The merged contract, or undefined for document content. */
  readonly contract: JsonObject | undefined;
  /** Variables and bindings that use the path. Sites inside a linked use carry its ID. */
  readonly sites: readonly string[];
  readonly state: "answered" | "default" | "fixed" | "unanswered";
  /** The current JSON value. Document content appears only in the projection. */
  readonly value?: JsonValue;
  /** Path in the enclosing scope that supplies this input. */
  readonly connectedTo?: string;
  /** Required members still absent from a partly supplied object. */
  readonly missing?: readonly string[];
  /** Every use is a property that the host lets a document omit. */
  readonly optional: boolean;
}

export interface Slot {
  readonly nodes: readonly TableNode[];
  readonly scope: Resolved;
  shown: boolean;
}

export interface Resolved {
  inputs: ReadonlyMap<string, TemplateInput>;
  values: JsonObject;
  readonly slots: ReadonlyMap<string, Slot>;
  readonly bindings: ReadonlyMap<string, readonly TableNode[]>;
  readonly unused: readonly string[];
  readonly instance: readonly string[];
  /** Raw values by path, with the answer or connection that supplies each. */
  readonly supplied: ReadonlyMap<string, { readonly value: JsonValue; readonly at: string }>;
  /** The enclosing scope that connections of a linked use read. */
  readonly outer: Resolved | undefined;
}

/** Infers interfaces and combines answers, connections, defaults and constants. */
export class Resolver {
  constructor(
    readonly reader: ScopeReader,
    private readonly host: SchemaProfile,
    private readonly models = new Map<string, Interface>(),
  ) {}

  /** The same interfaces over a later table whose uses and contracts did not change. */
  over(reader: ScopeReader): Resolver {
    return new Resolver(reader, this.host, this.models);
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
    const { answers, connections } = this.reader.carriers(id);
    const model = this.model(id);
    checkCarriers(this.reader.table, [...answers, ...connections]);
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
}
