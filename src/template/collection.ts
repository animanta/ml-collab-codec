import { readPath, segments } from "./paths.ts";
import { compareDecimals, parseDecimal } from "../core/decimal.ts";
import type { TableNode } from "../core/table.ts";
import type { JsonObject } from "../core/types.ts";
import { isJsonObject } from "../core/types.ts";
import { assign } from "./answers.ts";
import { reject, within } from "./format.ts";
import { resolveReference } from "./host-contract.ts";
import { contractAt } from "./interface.ts";
import { connectedOwners } from "./owners.ts";
import type { Resolved, TemplateInput } from "./resolved.ts";
import { pathOf } from "./rows.ts";

/** Give entries at or below `to` the names they have at or below `path`. */
export function shareMembers<T>(
  from: ReadonlyMap<string, T>,
  into: Map<string, T>,
  path: string,
  to: string,
): void {
  for (const [key, value] of from)
    if (within(key, to)) into.set(path + key.slice(to.length), value);
}

/** Values of one item as a repetition shows them, with those it shares with its own scope. */
export function itemView(
  connections: readonly TableNode[],
  item: Resolved,
  scope: Resolved,
): Resolved {
  const instance = [...scope.instance, item.id];
  const direct =
    instance.length === item.instance.length &&
    instance.every((id, index) => id === item.instance[index]);
  if (connections.length === 0 && direct) return item;
  const links = connections.map((row) => ({ row, path: pathOf(row), to: pathOf(row, "to") }));
  let { values } = item;
  const inputs = new Map<string, Omit<TemplateInput, "dormant">>(item.inputs);
  const slots = new Map(item.slots);
  const collections = new Map(item.collections);
  const supplied = new Map(item.supplied);
  const owners = [...item.owners];
  for (const { row, path, to } of links) {
    shareMembers(scope.inputs, inputs, path, to);
    shareMembers(scope.slots, slots, path, to);
    shareMembers(scope.collections, collections, path, to);
    owners.push(...connectedOwners(scope.owners, path, to));
    const value = readPath(scope.values, to);
    if (value === undefined) continue;
    values = assign(values, segments(path), value);
    supplied.set(path, { value, at: row.id });
  }
  return {
    ...item,
    ...{ instance, links, item, outer: scope, base: scope.base },
    ...{ values, inputs, slots, collections, supplied, owners },
  };
}

type Scalar = string | number | boolean;

export interface OrderKey {
  readonly value: Scalar | undefined;
  /** Compare the text as an exact decimal. */
  readonly decimal: boolean;
}

function compare(a: Scalar, b: Scalar, decimal: boolean): number {
  const [x, y] = decimal ? [parseDecimal(`${a}`), parseDecimal(`${b}`)] : [];
  if (x !== undefined && y !== undefined) return compareDecimals(x, y);
  return a === b ? 0 : a < b ? -1 : 1;
}

/** Zero for equal values. An item without the value comes after all others. */
export function compareKeys(a: OrderKey, b: OrderKey, descending: boolean): number {
  if (a.value === undefined || b.value === undefined)
    return Number(a.value === undefined) - Number(b.value === undefined);
  return compare(a.value, b.value, a.decimal) * (descending ? -1 : 1);
}

/** The value of an item at the path a repetition orders by. */
export function orderKey(
  repeat: TableNode,
  { model, values }: Pick<Resolved, "model" | "values">,
  definitions: JsonObject,
): OrderKey {
  const path = pathOf(repeat, "orderBy");
  const found = resolveReference(contractAt(model, path), definitions);
  const contract = isJsonObject(found) ? found : {};
  const value = readPath(values, path);
  if (model.content.has(path) || model.collections.has(path) || typeof value === "object")
    reject(repeat.id, `${path}: items can be ordered only by a scalar value`, path);
  return { value, decimal: contract["x-decimal"] === true };
}

/** Items in the order a repetition asks for. Ties and items without the value keep theirs. */
export function orderItems(
  repeat: TableNode,
  items: readonly Resolved[],
  definitions: JsonObject,
): readonly Resolved[] {
  const descending = repeat.props["descending"] === true;
  if (repeat.props["orderBy"] === undefined) return descending ? [...items].reverse() : items;
  return items
    .map((item) => ({ item, key: orderKey(repeat, item, definitions) }))
    .sort((a, b) => compareKeys(a.key, b.key, descending))
    .map(({ item }) => item);
}
