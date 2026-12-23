import { ROOT_ID } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import { TAGS, reject } from "./format.ts";
import { isIsolated } from "./isolation.ts";

/** Refuse a template element whose parent gives it no meaning. */
export function checkPlacement(table: Table, row: TableNode): void {
  const parent = row.parentId === null ? undefined : table.get(row.parentId);
  const { path } = row.props;
  const inRoot = row.parentId === ROOT_ID;
  const inUse = parent?.tag === TAGS.use;
  const inItem = parent?.tag === TAGS.item;
  switch (row.tag) {
    case TAGS.answer:
    case TAGS.collection:
      if (!inRoot && !inUse && !inItem && !isIsolated(parent))
        reject(
          row.id,
          `${row.tag === TAGS.answer ? "an answer" : "a collection"} belongs to the document root, a linked use, an isolated region or a collection item`,
          typeof path === "string" ? path : undefined,
        );
      break;
    case TAGS.owner:
      if (!inRoot && !inUse)
        reject(row.id, "an owner belongs to the document root or a linked use");
      break;
    case TAGS.binding:
      if (!inRoot && parent?.tag !== TAGS.region && parent?.tag !== TAGS.repeat)
        reject(row.id, "a binding belongs to the document root, a region or a repetition");
      break;
    case TAGS.computed:
      if (!inRoot && parent?.tag !== TAGS.region && parent?.tag !== TAGS.repeat)
        reject(row.id, "a computed value belongs to the document root, a region or a repetition");
      break;
    case TAGS.connection:
      if (!inUse && parent?.tag !== TAGS.repeat)
        reject(row.id, "a connection belongs to a linked use or a repetition");
      break;
    case TAGS.pin:
      if (!inRoot && !isIsolated(parent))
        reject(row.id, "a pinned region belongs to the document root or an isolated region");
      break;
    case TAGS.item:
      if (parent?.tag !== TAGS.collection) reject(row.id, "an item belongs to a collection");
  }
}
