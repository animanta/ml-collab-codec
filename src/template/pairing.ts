import { readPath } from "./paths.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { Assignment } from "./assignment.ts";
import { compareKeys, orderKey } from "./collection.ts";
import type { OrderKey } from "./collection.ts";
import { sameScope } from "./match-groups.ts";
import type { Group, Run, Values } from "./match-groups.ts";
import { FeatureIndex, agreement, featuresOf } from "./features.ts";
import type { Features } from "./features.ts";
import type { ItemEvidence } from "./match-types.ts";
import type { Budget } from "./match-state.ts";
import { pathOf } from "./rows.ts";
import { computed } from "./rules.ts";
import type { Input } from "./rules.ts";
import { mergeOrders } from "./stored-order.ts";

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
  private items: Item[];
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
    if (this.problem === undefined) {
      this.arrange();
      this.checkOrder();
    }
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
    const index = new FeatureIndex(this.items.map(({ features }) => features));
    const candidates = positions.map((position) => this.candidates(place, position, index));
    place.left = new Map(positions.map((position, at) => [position, candidates[at] ?? []]));
    const assignment = new Assignment(candidates, this.options.budget);
    const complete = possible && assignment.complete();
    if (this.options.budget.steps <= 0) return false;
    // When every place can leave items out, none of them has to show what another shows.
    if (!complete && !this.reference.partial)
      this.problem ??= "the places do not show the same items";
    const rest = new Map(place.left);
    const claims = new Map<number, number>();
    for (const item of candidates.flat()) claims.set(item, (claims.get(item) ?? 0) + 1);
    for (const [at, position] of positions.entries()) {
      const list = candidates[at] ?? [];
      const [only] = list;
      const alone = list.length === 1 && claims.get(only ?? -1) === 1;
      const certain = complete ? assignment.isCertain(at) : alone;
      const item = complete ? assignment.items[at] : only;
      if (!certain || item === undefined) continue;
      this.join(place, position, item, list.length > 1 ? [{ kind: "only" }] : []);
      rest.delete(position);
    }
    const settled = rest.size < place.left.size;
    place.left = rest;
    return settled && this.open.some(({ left }) => left.size > 0);
  }

  private candidates({ run, features }: Open, position: number, index: FeatureIndex): number[] {
    const own = features[position] ?? new Map<string, never>();
    const near = index.near(own);
    this.options.budget.steps -= near.length + 1;
    if (this.options.budget.steps <= 0) return [];
    return near.filter((at) => {
      const item = this.items[at];
      return (
        item !== undefined &&
        item.members.every((member) => member.run !== run) &&
        agreement(item.features, own) !== undefined
      );
    });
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

  /** The items that a place shows, in its order, or undefined while some are not paired. */
  private shown(run: Run): number[] | undefined {
    const at = new Map(
      this.items.flatMap(({ members }, index) =>
        members.map(({ group }): [Group, number] => [group, index]),
      ),
    );
    const list = run.items.flatMap((group) => at.get(group) ?? []);
    return list.length === run.items.length ? list : undefined;
  }

  /**
   * Find the order in which the collection stores the items. A place without an order of its own
   * shows it, perhaps for some items only. An ordered place shows it among items that it ranks alike.
   */
  private arrange(): void {
    const chains = this.runs.flatMap((run): number[][] => {
      const shown = this.shown(run);
      if (shown === undefined) return [];
      if (!isOrdered(run)) return [isReversed(run) ? shown.reverse() : shown];
      const keys = this.keys(run);
      if (keys === undefined) return [];
      return shown.flatMap((item, index) => {
        const previous = shown[index - 1];
        const [a, b] = [keys[previous ?? -1], keys[item]];
        const alike = a !== undefined && b !== undefined && compareKeys(a, b, false) === 0;
        return alike && previous !== undefined ? [[previous, item]] : [];
      });
    });
    const order = mergeOrders(this.items.length, chains);
    if (order === undefined) return;
    this.items = order.flatMap((index) => this.items[index] ?? []);
    const moved = new Map(order.map((item, index) => [item, index]));
    for (const place of this.open)
      place.left = new Map(
        [...place.left].map(([position, candidates]) => [
          position,
          candidates.flatMap((item) => moved.get(item) ?? []).sort((a, b) => a - b),
        ]),
      );
  }

  /** Pairs can be certain although the template would show the items in another order. */
  private checkOrder(): void {
    for (const run of this.runs) {
      const actual = this.shown(run);
      if (actual === undefined || (isOrdered(run) && this.keys(run) === undefined)) continue;
      const present = new Set(actual);
      const expected = this.expected(run)?.filter((item) => present.has(item));
      if (expected === undefined || actual.every((item, index) => item === expected[index]))
        continue;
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
