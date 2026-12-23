import { readPath } from "./paths.ts";
import { canonicalJson } from "../core/change-codec.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { Assignment } from "./assignment.ts";
import { compareKeys, orderKey } from "./collection.ts";
import type { OrderKey } from "./collection.ts";
import { sameScope } from "./match-groups.ts";
import type { Group, Run, Values } from "./match-groups.ts";
import { existingItem } from "./existing.ts";
import type { ItemEvidence } from "./match-types.ts";
import type { Budget } from "./match-state.ts";
import { pathOf } from "./rows.ts";
import { computed } from "./rules.ts";
import type { Input } from "./rules.ts";

/** One shown item and why it belongs to the item it is listed under. */
export interface Member {
  readonly run: Run;
  readonly position: number;
  readonly group: Group;
  readonly evidence: readonly ItemEvidence[];
}

export interface Pairing {
  /** Shown items that are the same item, in the order the collection would store them. */
  readonly items: readonly (readonly Member[])[];
  readonly unpaired: readonly (Omit<Member, "evidence"> & {
    readonly candidates: readonly number[];
  })[];
  /** Why no collection could show all places as they are. */
  readonly problem?: string;
  /** Fields that decide the order of a place, for items that do not say them. */
  readonly unsorted: readonly { readonly item: number; readonly field: string }[];
  /** The order in which the template would show all items in one place, when it is known. */
  readonly order: (run: Run) => readonly number[] | undefined;
}

interface Feature {
  readonly evidence: ItemEvidence;
  readonly text: string;
}

type Features = ReadonlyMap<string, Feature>;

/** Everything that can tell a shown item from others: the existing item behind it and its fields. */
function featuresOf(group: Group, values: Values): Features {
  const out = new Map<string, Feature>();
  const existing = existingItem(group);
  if (existing !== undefined)
    out.set("item", { evidence: { kind: "identity" }, text: existing.item });
  const known = values.of(group);
  for (const { path, role, value: own } of group.taken) {
    const value: JsonValue | undefined = own === undefined ? undefined : readPath(known, path);
    if (value === undefined) continue;
    const kind = role === true || out.get(path)?.evidence.kind === "key" ? "key" : "value";
    out.set(path, { evidence: { kind, path, value }, text: canonicalJson(value) });
  }
  return out;
}

/** What two shown items have in common, or undefined when they cannot be the same item. */
function agreement(a: Features, b: Features): ItemEvidence[] | undefined {
  const shared: ItemEvidence[] = [];
  for (const [name, { text, evidence }] of a) {
    const other = b.get(name);
    if (other === undefined) continue;
    if (other.text !== text) return undefined;
    shared.push(evidence);
  }
  return shared;
}

export interface PairingOptions {
  readonly values: Values;
  readonly budget: Budget;
  readonly definitions: JsonObject;
  /** The caller accepts the order as evidence. */
  readonly inOrder: boolean;
}

interface Item {
  readonly members: [Member, ...Member[]];
  features: Features;
}

/** One place whose items still have to be found among the known ones. */
interface Open {
  readonly run: Run;
  readonly features: readonly Features[];
  /** Positions without a partner, with the items that fit. */
  left: ReadonlyMap<number, readonly number[]>;
}

/** Finds which shown items are the same item. Reasons are kept, and so is every doubt. */
class Pairer {
  private readonly items: Item[];
  private readonly reference: Run;
  private problem: string | undefined;

  constructor(
    private readonly runs: readonly [Run, ...Run[]],
    private readonly options: PairingOptions,
  ) {
    // A place without an order of its own shows the order that the collection stores.
    // One that shows every item comes before that.
    const all = runs.filter((run) => !run.partial);
    const [most = runs[0]] = [...runs].sort((a, b) => b.items.length - a.items.length);
    this.reference = all.find((run) => !isOrdered(run)) ?? all[0] ?? most;
    const members = this.reference.items.map((group, position): Item => ({
      members: [{ run: this.reference, position, group, evidence: [] }],
      features: featuresOf(group, options.values),
    }));
    this.items =
      !isOrdered(this.reference) && isReversed(this.reference) ? members.reverse() : members;
    this.open = runs
      .filter((run) => run !== this.reference)
      .map((run) => ({
        run,
        features: run.items.map((group) => featuresOf(group, options.values)),
        left: new Map(run.items.map((_, position) => [position, []])),
      }));
  }

  private readonly open: Open[];

  pair(): Pairing {
    // An item known from more places can settle a pair that was open before.
    for (let again = true; again;) {
      again = false;
      for (const place of this.open) if (this.settle(place)) again = true;
    }
    if (this.options.inOrder && this.problem === undefined)
      this.open.forEach((place) => this.assume(place));
    if (this.problem === undefined) this.checkOrder();
    return {
      items: this.items.map(({ members }) => members),
      unpaired: this.open.flatMap(({ run, left }) =>
        [...left].flatMap(([position, candidates]) => {
          const group = run.items[position];
          return group === undefined ? [] : [{ run, position, group, candidates }];
        }),
      ),
      ...(this.problem === undefined ? {} : { problem: this.problem }),
      unsorted: this.runs.flatMap((run) => this.unsorted(run)),
      order: (run) => this.expected(run),
    };
  }

  /** Pair what the evidence settles. Reports whether that added anything new. */
  private settle(place: Open): boolean {
    const { run } = place;
    const possible = run.partial
      ? run.items.length <= this.items.length
      : run.items.length === this.items.length;
    if (!possible && !this.reference.partial)
      this.problem ??= `one place shows ${this.items.length} items and another ${run.items.length}`;
    if (place.left.size === 0) return false;
    const positions = [...place.left.keys()];
    const candidates = positions.map((position) => this.candidates(place, position));
    place.left = new Map(positions.map((position, at) => [position, candidates[at] ?? []]));
    const assignment = new Assignment(candidates, this.options.budget);
    const complete = possible && assignment.complete();
    if (this.options.budget.steps <= 0) return false;
    // When every place can leave items out, none of them has to show what another shows.
    if (!complete && !this.reference.partial)
      this.problem ??= "the places do not show the same items";
    const rest = new Map(place.left);
    for (const [at, position] of positions.entries()) {
      const list = candidates[at] ?? [];
      const [only] = list;
      const alone = candidates.filter((other) => other.includes(only ?? -1)).length === 1;
      const certain = complete ? assignment.isCertain(at) : list.length === 1 && alone;
      const item = complete ? assignment.items[at] : only;
      if (!certain || item === undefined) continue;
      this.join(place, position, item, list.length > 1 ? [{ kind: "only" }] : []);
      rest.delete(position);
    }
    const settled = rest.size < place.left.size;
    place.left = rest;
    return settled && this.open.some(({ left }) => left.size > 0);
  }

  private candidates({ run, features }: Open, position: number): number[] {
    const own = features[position] ?? new Map<string, Feature>();
    this.options.budget.steps -= this.items.length;
    if (this.options.budget.steps <= 0) return [];
    return this.items.flatMap((item, index) =>
      item.members.every((member) => member.run !== run) &&
      agreement(item.features, own) !== undefined
        ? [index]
        : [],
    );
  }

  private join(
    { run, features }: Open,
    position: number,
    index: number,
    extra: readonly ItemEvidence[],
  ): void {
    const item = this.items[index];
    const group = run.items[position];
    const own = features[position];
    if (item === undefined || group === undefined || own === undefined) return;
    const shared = [...(agreement(item.features, own) ?? []), ...extra];
    const evidence: ItemEvidence[] = shared.length === 0 ? [{ kind: "only" }] : shared;
    item.members.push({ run, position, group, evidence });
    item.features = new Map([...own, ...item.features]);
  }

  /** The items in the order in which the template shows them here, as far as it is known. */
  private expected(run: Run): number[] | undefined {
    const order = this.items.map((_, index) => index);
    if (!isOrdered(run)) return isReversed(run) ? order.reverse() : order;
    const keys = this.keys(run);
    if (keys === undefined) return undefined;
    const last: OrderKey = { value: undefined, decimal: false };
    return order.sort((a, b) => compareKeys(keys[a] ?? last, keys[b] ?? last, isReversed(run)));
  }

  private unsorted(run: Run): Pairing["unsorted"] {
    if (!isOrdered(run) || this.items.length < 2) return [];
    const field = pathOf(run.unit.row, "orderBy");
    return this.sortKeys(run).flatMap(({ value }, item) =>
      value === undefined ? [{ item, field }] : [],
    );
  }

  private keys(run: Run): OrderKey[] | undefined {
    const keys = this.sortKeys(run);
    return keys.some(({ value }) => value === undefined) ? undefined : keys;
  }

  /** What this place orders each item by, as far as the item's appearances say it. */
  private sortKeys({ unit }: Run): OrderKey[] {
    const { values, definitions } = this.options;
    return this.items.map(({ members }) => {
      const [{ group }, ...others] = members;
      const { model, instance, rules } = group.scope;
      const known = values.merged([group, ...others.map((member) => member.group)]);
      const key = orderKey(unit.row, { model, values: known }, definitions);
      const rule = rules.get(pathOf(unit.row, "orderBy"));
      if (rule === undefined) return key;
      const around = values.known(group);
      const input = (read: Input): JsonValue | undefined =>
        sameScope(read.instance, instance) ? readPath(known, read.path) : around.input(read);
      return { ...key, value: computed(rule, { ...around, input }).value };
    });
  }

  /** The caller trusts the order where nothing else speaks. */
  private assume(place: Open): void {
    const { run } = place;
    const expected = run.items.length === this.items.length ? this.expected(run) : undefined;
    const pairs = [...place.left].map(([position, candidates]) => {
      const item = expected?.[position];
      return item !== undefined && candidates.includes(item) ? ([position, item] as const) : [];
    });
    for (const [position, item] of pairs)
      if (position !== undefined && item !== undefined && pairs.every(({ length }) => length > 0))
        this.join(place, position, item, [{ kind: "position" }]);
    if (pairs.every(({ length }) => length > 0)) place.left = new Map();
  }

  /** Pairs can be certain although the template would show the items in another order. */
  private checkOrder(): void {
    const stored = !isOrdered(this.reference);
    for (const run of this.runs) {
      const actual = run.items.map((group) =>
        this.items.findIndex(({ members }) => members.some((member) => member.group === group)),
      );
      if (actual.includes(-1)) continue;
      const keys = isOrdered(run) ? this.keys(run) : [];
      const expected = this.expected(run)?.filter((item) => actual.includes(item));
      if (keys === undefined || expected === undefined) continue;
      // Without a place in stored order, equal keys can have been stored either way.
      const fits =
        stored || !isOrdered(run)
          ? actual.every((item, index) => item === expected[index])
          : actual.every((item, index) => {
              const [a, b] = [keys[actual[index - 1] ?? -1], keys[item]];
              return a === undefined || b === undefined || compareKeys(a, b, isReversed(run)) <= 0;
            });
      if (fits) continue;
      this.problem = `${run.unit.site} shows the items in another order than the template gives them`;
      return;
    }
  }
}

const isOrdered = ({ unit }: Run): boolean => unit.row.props["orderBy"] !== undefined;
const isReversed = ({ unit }: Run): boolean => unit.row.props["descending"] === true;

export function pairItems(runs: readonly [Run, ...Run[]], options: PairingOptions): Pairing {
  return new Pairer(runs, options).pair();
}
