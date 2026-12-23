import type { TableNode } from "../core/table.ts";
import { overlaps } from "./computed.ts";
import type { Contribution } from "./contribution.ts";
import { reroot } from "./contribution.ts";
import { readsOf } from "./expression.ts";
import { reject, within } from "./format.ts";
import { isIsolated } from "./isolation.ts";
import { pathOf } from "./rows.ts";
import type { ScopeReader } from "./scope.ts";

/** The collection a repetition shows, and what its content shares with the enclosing scope. */
export function repeated(
  reader: ScopeReader,
  row: TableNode,
  inner: readonly Contribution[],
): Contribution[] {
  const { connections } = reader.carriers(row.id);
  const links = connections.map((link) => ({ link, path: pathOf(link) }));
  for (const { link, path } of links) {
    refuseShared(reader, row, link, path);
    for (const use of inner)
      if (use.path !== path && within(path, use.path))
        reject([link.id, use.at], `${use.path}: connect the whole value`, use.path);
  }
  const local = inner.filter((use) => !links.some(({ path }) => within(use.path, path)));
  const base = { facts: {}, at: row.id, content: false, optional: false };
  const order =
    row.props["orderBy"] === undefined ? [] : [{ ...base, path: pathOf(row, "orderBy") }];
  return [
    { ...base, path: pathOf(row, "over"), items: [...local, ...order], repeat: row.id },
    ...links.flatMap(({ link }) => inner.flatMap((use) => reroot(use, link))),
  ];
}

/**
 * An item has one value and one selection wherever it is shown, so neither can depend on what
 * a single repetition shares with its surroundings.
 */
function refuseShared(reader: ScopeReader, row: TableNode, link: TableNode, path: string): void {
  const { computed, choices } = reader.scope(row.id);
  for (const choice of choices)
    if (overlaps(pathOf(choice), path))
      reject([choice.id, link.id], `${path}: a repeated choice belongs to the item`, path);
  for (const value of computed) {
    const expression = reader.expression(value.id);
    if (overlaps(pathOf(value), path))
      reject([value.id, link.id], `${path}: computed for the item, so it cannot be shared`, path);
    const reads = expression === undefined ? [] : readsOf(expression);
    if (reads.some(({ read, from }) => from === undefined && overlaps(read, path)))
      reject(
        [value.id, link.id],
        `${path}: a value computed for an item reads the enclosing document with from: "document"`,
        path,
      );
  }
}

/**
 * A use of an isolated region gives it a document of its own. Items connected from outside
 * belong to another one, so a value computed for them could not tell which to read.
 */
export function refuseDistant(
  reader: ScopeReader,
  use: TableNode,
  inner: readonly Contribution[],
): void {
  if (!isIsolated(reader.regionOf(use))) return;
  const computed = (item: Contribution): TableNode[] => [
    ...(item.repeat === undefined ? [] : reader.scope(item.repeat).computed),
    ...(item.items ?? []).flatMap(computed),
  ];
  for (const link of reader.carriers(use.id).connections)
    for (const item of inner.filter(({ path }) => within(path, pathOf(link))))
      for (const row of computed(item)) {
        const expression = reader.expression(row.id);
        if (expression !== undefined && readsOf(expression).some(({ from }) => from !== undefined))
          reject(
            [row.id, link.id],
            `${pathOf(row)}: computed for items from outside the isolated region, so it cannot read the document`,
            item.path,
          );
      }
}
