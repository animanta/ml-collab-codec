import type { Group, Run } from "./match-groups.ts";
import type { SourceVariable } from "./match-types.ts";
import { pieceAt } from "./text-edges.ts";
import type { Link, Repeated } from "./units.ts";

export const variableOf = ({
  instance,
  path,
  site,
}: Omit<Link, "row" | "open" | "answered">): SourceVariable => ({ instance, path, site });

/** The existing item that a stretch of content shows, when it shows nothing else. */
export function existingItem({ range }: Group): Repeated | undefined {
  if (range === undefined || range.from === range.to) return undefined;
  const { sequence, from, to } = range;
  const at = (unit: number): Repeated | undefined =>
    unit < 0 || unit >= sequence.units.length ? undefined : pieceAt(sequence, unit)?.repeated;
  const found = at(from);
  if (found === undefined) return undefined;
  const same = (unit: number): boolean =>
    at(unit)?.item === found.item && at(unit)?.collection.site === found.collection.site;
  if (same(from - 1) || same(to)) return undefined;
  for (let unit = from; unit < to; unit += 1) if (!same(unit)) return undefined;
  return found;
}

/** The collection behind the content, if the content shows exactly its items and fields. */
export function existingCollection({ items }: Run): SourceVariable | undefined {
  const shownItems = items.map(existingItem);
  const [first] = shownItems;
  if (first === undefined || first.items.length !== items.length) return undefined;
  const same = shownItems.every(
    (item, index) =>
      item?.item === first.items[index] && item?.collection.site === first.collection.site,
  );
  const fields = items.every(({ taken }) =>
    taken.every(({ link, path }) => {
      const own = link?.instance.at(-1);
      return own === undefined || !first.items.includes(own) || link?.path === path;
    }),
  );
  return same && fields ? variableOf(first.collection) : undefined;
}
