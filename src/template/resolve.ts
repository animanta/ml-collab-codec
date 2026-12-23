import { readPath, segments } from "../composition/native.ts";
import { children } from "../core/table.ts";
import type { TableNode } from "../core/table.ts";
import type { JsonValue } from "../core/types.ts";
import { checkCarriers, effectiveValues, readAnswer, scalarText, typedSites } from "./answers.ts";
import { shareMembers } from "./collection.ts";
import { checkSelection, settledOptions } from "./choice.ts";
import { computeIn, overlaps, refuseCarriers } from "./computed.ts";
import type { ConditionInput } from "./evaluator.ts";
import type { TemplateRead } from "./expression.ts";
import { reject, within } from "./format.ts";
import type { Interfaces, Rules } from "./infer.ts";
import { inputsOf } from "./inputs.ts";
import type { Link } from "./inputs.ts";
import { contractAt } from "./interface.ts";
import type { Interface, ItemInterface } from "./interface.ts";
import { connectedOwners, omit, supplyOwners, withoutUnavailable } from "./owners.ts";
import type { OwnerReads } from "./owners.ts";
import type { Collection, Resolved, Slot } from "./resolved.ts";
import { pathOf, prop } from "./rows.ts";
import type { ScopeReader } from "./scope.ts";

type Supplied = Map<string, { readonly value: JsonValue; readonly at: string }>;

/** What distinguishes a scope from others with the same shape. */
interface Site {
  readonly id: string;
  readonly instance: readonly string[];
  /** The enclosing scope of a linked use. */
  readonly outer?: Resolved | undefined;
  /** The scope that holds the collection of an item. */
  readonly holder?: Resolved;
}

/** Infers interfaces and combines answers, connections, defaults and constants. */
export class Resolver {
  /** Items share one list of bindings, so it is indexed once. */
  private readonly elements = new Map<
    readonly TableNode[],
    ReadonlyMap<string, readonly TableNode[]>
  >();

  constructor(
    readonly reader: ScopeReader,
    private readonly reads: OwnerReads,
    readonly interfaces: Interfaces,
  ) {}

  /** The same interfaces over a later table whose uses and contracts did not change. */
  over(reader: ScopeReader): Resolver {
    return new Resolver(reader, this.reads, this.interfaces.over(reader));
  }

  resolve(id: string, instance: readonly string[], outer?: Resolved): Resolved {
    const { bindings } = this.reader.scope(id);
    const rules = this.interfaces.rules([id], this.reader.baseOf(id) === id);
    const scope = this.build({ id, instance, outer }, this.interfaces.model(id), rules, bindings);
    scope.unused.push(...this.idleConnections(id));
    return scope;
  }

  /** Connections of repetitions whose content does not use the path. */
  private idleConnections(id: string): string[] {
    return this.reader.scope(id).repeats.flatMap((repeat) => {
      const uses = this.reader.contributions(repeat.id);
      const idle = this.reader
        .carriers(repeat.id)
        .connections.filter((row) => !uses.some(({ path }) => within(path, pathOf(row))));
      return [...idle.map((row) => row.id), ...this.idleConnections(repeat.id)];
    });
  }

  private byElement(bindings: readonly TableNode[]): ReadonlyMap<string, readonly TableNode[]> {
    const known = this.elements.get(bindings);
    if (known !== undefined) return known;
    const found = new Map<string, TableNode[]>();
    for (const row of bindings) {
      const element = prop(row, "element");
      found.set(element, [...(found.get(element) ?? []), row]);
    }
    this.elements.set(bindings, found);
    return found;
  }

  private items(row: TableNode, shared: ItemInterface, holder: Resolved): Collection {
    const common = this.interfaces.rules(shared.repeats);
    const items = children(this.reader.table, row.id).map((item) => {
      // Content written into an item's answer can hold variables that only this item has.
      const own = this.reader.contributions(item.id);
      const rules = own.length === 0 ? common : this.interfaces.rules([...shared.repeats, item.id]);
      const model =
        own.length === 0
          ? shared.model
          : this.interfaces.infer([...shared.uses, ...own], rules, () => holder.base.model);
      const site = { id: item.id, instance: [...holder.instance, item.id], holder };
      return this.build(site, model, rules, this.reader.allBindings());
    });
    return { row, items };
  }

  private build(
    { id, instance, outer, holder }: Site,
    model: Interface,
    rules: Rules,
    bindings: readonly TableNode[],
  ): Resolved {
    const { answers, connections, owners, collections } = this.reader.carriers(id);
    checkCarriers(this.reader.table, [...answers, ...connections, ...owners, ...collections]);
    refuseCarriers(
      rules.computed.flat(),
      [...answers, ...collections],
      [...connections, ...owners],
    );
    const supplied: Supplied = new Map();
    const slots = new Map<string, Slot>();
    const unused: string[] = [];
    const used = (path: string): boolean =>
      model.content.has(path) ||
      model.collections.has(path) ||
      contractAt(model, path) !== undefined;
    const links = connections.flatMap((row) => {
      const link = { row, path: pathOf(row), to: pathOf(row, "to") };
      if (used(link.path)) return [link];
      unused.push(row.id);
      return [];
    });
    const around = outer ?? holder;
    const isBase = around === undefined || this.reader.baseOf(id) === id;
    // Slots refer back to the scope that owns their content, so it exists before its values.
    const self: Resolved = {
      get base() {
        return isBase ? self : around.base;
      },
      id,
      outer,
      model,
      collections: new Map(),
      links,
      conditions: new Map(),
      computations: new Map(),
      live: new Set(),
      needed: new Set(),
      slots,
      instance,
      unused,
      bindings: this.byElement(bindings),
      values: {},
      inputs: new Map(),
      owners: [],
      supplied,
    };
    for (const row of answers) this.answer(self, row, used(pathOf(row)));
    this.share(self, links);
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
    this.fill(self, supplied, rules);
    // Computed values of items can read this scope, so its own values are complete by now.
    for (const row of collections) {
      const path = pathOf(row);
      const shared = model.collections.get(path);
      if (shared !== undefined) self.collections.set(path, this.items(row, shared, self));
      else if (used(path)) reject(row.id, `${path}: expected a value, not a collection`, path);
      else unused.push(row.id);
    }
    self.inputs = inputsOf(self, links);
    return self;
  }

  private answer(scope: Resolved, row: TableNode, used: boolean): void {
    const { model, slots, supplied, unused } = scope;
    const path = pathOf(row);
    if (!used) unused.push(row.id);
    else if (model.collections.has(path)) reject(row.id, `${path}: expected a collection`, path);
    else if (model.content.has(path)) {
      if (row.props["value"] !== undefined || row.props["data"] !== undefined)
        reject(row.id, `${path}: expected document content`, path);
      slots.set(path, { nodes: children(this.reader.table, row.id), scope, shown: false });
    } else {
      const value = readAnswer(this.reader.table, row, model);
      if (value !== undefined) supplied.set(path, { value, at: row.id });
    }
  }

  /** Take connected values, content and collections from the enclosing scope. */
  private share(scope: Resolved, links: readonly Link[]): void {
    const { outer, model, supplied, slots, collections } = scope;
    if (outer === undefined) return;
    for (const { row, path, to } of links) {
      const value = readPath(outer.values, to);
      if (value !== undefined)
        supplied.set(path, { value: this.shownAs(model, path, value), at: row.id });
      shareMembers(outer.slots, slots, path, to);
      shareMembers(outer.collections, collections, path, to);
    }
  }

  /** An input that only prose uses shows whatever scalar the enclosing scope shares with it. */
  private shownAs(model: Interface, path: string, value: JsonValue): JsonValue {
    const untyped =
      contractAt(model, path)?.["type"] === "string" && typedSites(model, path).length === 0;
    return (untyped ? scalarText(value) : undefined) ?? value;
  }

  /** Add the values that follow from the supplied ones, then check the whole scope. */
  private fill(self: Resolved, supplied: Supplied, { choices, computed }: Rules): void {
    const settled: Supplied = new Map();
    const pending: string[] = [];
    const update = (): void => {
      const values = effectiveValues(self.model, new Map([...supplied, ...settled]));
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

  fact(read: TemplateRead, { item, links, outer, model, values }: Resolved): ConditionInput {
    const link = links.find(({ path }) => within(read.read, path));
    if (item !== undefined && link !== undefined && outer !== undefined)
      return this.fact({ read: link.to + read.read.slice(link.path.length) }, outer);
    const value = readPath(values, read.read);
    return { ...this.interfaces.declared(model, read), ...(value === undefined ? {} : { value }) };
  }
}
