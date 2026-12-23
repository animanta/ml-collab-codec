import { readPath, segments } from "../composition/native.ts";
import type { SchemaProfile } from "../core/schema.ts";
import { children } from "../core/table.ts";
import type { TableNode } from "../core/table.ts";
import type { JsonValue } from "../core/types.ts";
import { isJsonArray, isJsonObject } from "../core/types.ts";
import { checkCarriers, effectiveValues, readAnswer, scalarText, typedSites } from "./answers.ts";
import { alternatives, checkSelection, settledOptions } from "./choice.ts";
import {
  computationOrder,
  computeIn,
  computedFacts,
  overlaps,
  refuseCarriers,
} from "./computed.ts";
import type { ComputedRow } from "./computed.ts";
import type { ConditionInput } from "./evaluator.ts";
import type { TemplateRead } from "./expression.ts";
import type { Contribution } from "./contribution.ts";
import { reject, within } from "./format.ts";
import { contractAt, inferInterface } from "./interface.ts";
import type { Interface } from "./interface.ts";
import { connectedOwners, omit, supplyOwners, withoutUnavailable } from "./owners.ts";
import type { OwnerReads } from "./owners.ts";
import { addresses, missingAnswers } from "./resolved.ts";
import type { Resolved, Slot, TemplateInput } from "./resolved.ts";
import { pathOf, prop } from "./rows.ts";
import type { ScopeReader } from "./scope.ts";
import { resolveReference } from "./host-contract.ts";

/** Infers interfaces and combines answers, connections, defaults and constants. */
export class Resolver {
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
    const model = this.typed(id, this.reader.contributions(id));
    this.checkChoices(id, model);
    this.models.set(id, model);
    return model;
  }

  /** Infer an interface, adding the types that computed values of the scope get from their inputs. */
  typed(id: string, contributions: readonly Contribution[]): Interface {
    const base = this.reader.baseOf(id);
    let items = contributions;
    let model = inferInterface(items, this.host.definitions);
    for (const group of this.computed(id)) {
      const before = model;
      const typed = group.map((item) => ({
        path: item.path,
        facts: computedFacts(item, (read) =>
          this.declared(read.from === undefined || base === id ? before : this.model(base), read),
        ),
        at: item.row.id,
        content: false,
        optional: false,
        computed: true as const,
      }));
      items = [...items, ...typed];
      model = inferInterface(items, this.host.definitions);
    }
    return model;
  }

  /** The computed values of a scope, each group after the values it reads. */
  private computed(id: string): readonly (readonly ComputedRow[])[] {
    const { computed } = this.reader.scope(id);
    const items = computed.flatMap((row) => {
      const expression = this.reader.expression(row.id);
      return expression === undefined ? [] : [{ row, path: pathOf(row), expression }];
    });
    return computationOrder(items, this.reader.baseOf(id) === id);
  }

  /** An alternative that no answer can select is a mistake of the author. */
  private checkChoices(id: string, model: Interface): void {
    for (const row of this.reader.scope(id).choices) {
      const path = pathOf(row);
      const { enum: allowed } = this.declared(model, { read: path }).contract;
      if (!isJsonArray(allowed) || row.props["select"] !== "one") continue;
      for (const region of alternatives(this.reader.table, row))
        if (!allowed.includes(prop(region, "option")))
          reject(
            [region.id, ...typedSites(model, path)],
            `${path}: another use does not allow "${prop(region, "option")}"`,
            path,
          );
    }
  }

  resolve(id: string, instance: readonly string[], outer?: Resolved): Resolved {
    const isBase = this.reader.baseOf(id) === id;
    const { answers, connections, owners } = this.reader.carriers(id);
    const model = this.model(id);
    checkCarriers(this.reader.table, [...answers, ...connections, ...owners]);
    const computed = this.computed(id);
    refuseCarriers(computed.flat(), answers, [...connections, ...owners]);
    const supplied = new Map<string, { value: JsonValue; at: string }>();
    const slots = new Map<string, Slot>();
    const unused: string[] = [];
    const used = (path: string): boolean =>
      model.content.has(path) || contractAt(model, path) !== undefined;
    const links = connections.flatMap((row) => {
      const link = { row, path: pathOf(row), to: pathOf(row, "to") };
      if (used(link.path)) return [link];
      unused.push(row.id);
      return [];
    });
    // Slots refer back to the scope that owns their content, so it exists before its values.
    const self: Resolved = {
      get base() {
        return isBase || outer === undefined ? self : outer.base;
      },
      id,
      outer,
      links,
      conditions: new Map(),
      computations: new Map(),
      live: new Set(),
      needed: new Set(),
      slots,
      instance,
      unused,
      bindings: this.bindings(id),
      values: {},
      inputs: new Map(),
      owners: [],
      supplied,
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
      if (value !== undefined)
        supplied.set(path, { value: this.shownAs(model, path, value), at: row.id });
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
    this.fill(self, model, supplied, computed);
    self.inputs = new Map(
      [...model.paths.keys()].map((path) => {
        const link = links.find((candidate) => within(path, candidate.path));
        const to = link === undefined ? undefined : link.to + path.slice(link.path.length);
        const given = [...supplied.keys()].some((key) => overlaps(path, key));
        const shared = to === undefined ? undefined : outer?.inputs.get(to)?.state;
        return [path, this.input(model, path, self, given, shared, to)];
      }),
    );
    return self;
  }

  private bindings(id: string): ReadonlyMap<string, readonly TableNode[]> {
    const out = new Map<string, TableNode[]>();
    for (const row of this.reader.scope(id).bindings) {
      const element = prop(row, "element");
      out.set(element, [...(out.get(element) ?? []), row]);
    }
    return out;
  }

  /** An input that only prose uses shows whatever scalar the enclosing scope shares with it. */
  private shownAs(model: Interface, path: string, value: JsonValue): JsonValue {
    const untyped =
      contractAt(model, path)?.["type"] === "string" && typedSites(model, path).length === 0;
    return (untyped ? scalarText(value) : undefined) ?? value;
  }

  /** Add the values that follow from the supplied ones, then check the whole scope. */
  private fill(
    self: Resolved,
    model: Interface,
    supplied: Map<string, { value: JsonValue; at: string }>,
    computed: readonly (readonly ComputedRow[])[],
  ): void {
    const { choices } = this.reader.scope(self.id);
    const settled = new Map<string, { value: JsonValue; at: string }>();
    const pending: string[] = [];
    const update = (): void => {
      const values = effectiveValues(model, new Map([...supplied, ...settled]));
      // A default must not stand in for a computed value that is still unknown.
      self.values = withoutUnavailable(
        pending.reduce((rest, path) => omit(rest, segments(path)), values),
        self.owners,
      );
    };
    pending.push(...computed.flat().map(({ path }) => path));
    update();
    for (const row of choices)
      for (const path of settledOptions(this.reader.table, row, self.values))
        settled.set(path, { value: false, at: row.id });
    if (settled.size > 0) update();
    for (const group of computed) {
      for (const item of group) {
        const computation = computeIn(
          item,
          ({ from }) => (from === undefined ? self : self.base),
          (read, scope) => this.fact(read, scope),
        );
        self.computations.set(item.path, computation);
        const { value, row } = computation;
        if (value === undefined) continue;
        supplied.set(item.path, { value, at: row });
        pending.splice(pending.indexOf(item.path), 1);
      }
      update();
    }
    for (const row of choices)
      checkSelection(this.reader.table, row, self.values, (path) =>
        [...supplied].flatMap(([key, { at }]) => (overlaps(key, path) ? [at] : [])),
      );
  }

  private input(
    model: Interface,
    path: string,
    { values, slots, owners, computations }: Resolved,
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
    const computation = computations.get(path);
    const own =
      computation !== undefined
        ? "computed"
        : contract?.["const"] !== undefined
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
          : computation !== undefined || shared === "pending"
            ? "pending"
            : "unanswered",
      ...(value === undefined ? {} : { value }),
      ...(connectedTo === undefined ? {} : { connectedTo }),
      ...(computation === undefined
        ? {}
        : {
            computed: {
              by: computation.row,
              reads: addresses(computation.reads),
              waitingFor: missingAnswers(computation.waiting),
            },
          }),
      ...(sources.length === 0 ? {} : { owners: sources }),
      ...(missing.length === 0 ? {} : { missing }),
      optional: uses.every(({ optional, computed }) => optional || computed === true),
    };
  }

  fact(read: TemplateRead, { id, values }: Resolved): ConditionInput {
    const value = readPath(values, read.read);
    return { ...this.declared(this.model(id), read), ...(value === undefined ? {} : { value }) };
  }

  private declared(model: Interface, { read }: TemplateRead) {
    const contract = resolveReference(contractAt(model, read), this.host.definitions);
    return { contract: isJsonObject(contract) ? contract : {}, sites: typedSites(model, read) };
  }
}
