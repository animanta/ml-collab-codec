import type { Contribution } from "./contribution.ts";
import { TAGS } from "./format.ts";
import type { Interface } from "./interface.ts";
import type { Resolver } from "./resolve.ts";
import { pathOf } from "./rows.ts";

/** The uses of all inputs of a scope. An item shares those of every place that shows it. */
export function usesIn(resolver: Resolver, id: string): readonly Contribution[] {
  const own = resolver.reader.contributions(id);
  const shared = itemOf(resolver, id);
  return shared === undefined ? own : [...shared.uses, ...own];
}

function itemOf(resolver: Resolver, id: string) {
  const { table } = resolver.reader;
  const row = table.get(id);
  const collection = row?.tag === TAGS.item ? table.get(row.parentId ?? "") : undefined;
  if (collection === undefined) return undefined;
  return modelOf(resolver, collection.parentId ?? "").collections.get(pathOf(collection));
}

function modelOf(resolver: Resolver, id: string): Interface {
  return itemOf(resolver, id)?.model ?? resolver.interfaces.model(id);
}
