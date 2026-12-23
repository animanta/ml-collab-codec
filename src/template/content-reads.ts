import type { ActionRead } from "../core/action-guards.ts";
import { TEXT_TAG } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import { TAGS, isTemplateTag } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import { prop } from "./rows.ts";

/** An element and what contains it, from the inside outward. */
function lineage(table: Table, id: string): TableNode[] {
  const out: TableNode[] = [];
  for (let row = table.get(id); row !== undefined; row = table.get(row.parentId ?? ""))
    out.push(row);
  return out;
}

/**
 * Reads that keep two pieces of content next to each other, or nothing if other content already
 * stands between them. They may lie in different regions. Template elements do not separate them.
 */
function between(table: Table, first: string, second: string): ActionRead[] {
  const [before, after] = [lineage(table, first), lineage(table, second)];
  const around = new Set(after.map(({ id }) => id));
  const depth = before.findIndex(({ id }) => around.has(id));
  const parent = before[depth];
  // One of them contains the other.
  if (parent === undefined || depth === 0 || parent.id === second) return [];
  const inner = after.slice(0, after.indexOf(parent));
  const reads: ActionRead[] = [];
  for (const [index, { id }] of before.slice(0, depth - 1).entries()) {
    if (before[index + 1]?.children.at(-1) !== id) return [];
    reads.push({ node: id, next: true });
  }
  for (const [index, { id }] of inner.slice(0, -1).entries()) {
    const container = inner[index + 1];
    if (container?.children[0] !== id) return [];
    reads.push({ node: container.id });
  }
  const from = parent.children.indexOf(before[depth - 1]?.id ?? "");
  const to = parent.children.indexOf(inner.at(-1)?.id ?? "");
  const gap = parent.children.slice(from + 1, to);
  if (to <= from || gap.some((id) => !isTemplateTag(table.get(id)?.tag))) return [];
  return [
    ...reads,
    ...parent.children.slice(from, to).map((node) => ({ node, next: true }) as const),
  ];
}

/**
 * What has to stay the same for listed content to say the same. Listed neighbors have to stay
 * neighbors, except for a region at either end of the list, which is the template.
 */
export function spanReads(table: Table, ids: readonly string[]): ActionRead[] {
  const reads: ActionRead[] = [];
  const seen = new Set<string>();
  const visit = (id: string): void => {
    const row = table.get(id);
    if (row === undefined || seen.has(id)) return;
    seen.add(id);
    reads.push({ node: id, properties: true });
    if (row.tag !== TEXT_TAG) reads.push({ node: id });
    row.children.forEach(visit);
    if (row.tag === TAGS.use) visit(prop(row, "region"));
  };
  ids.forEach(visit);
  const rows = withoutRegion(table, ids);
  for (const [index, id] of rows.slice(1).entries())
    reads.push(...between(table, rows[index] ?? "", id));
  return reads;
}

function withoutRegion(table: Table, ids: readonly string[]): readonly string[] {
  const isRegion = (id: string | undefined): boolean => table.get(id ?? "")?.tag === TAGS.region;
  return ids.slice(isRegion(ids[0]) ? 1 : 0, isRegion(ids.at(-1)) ? -1 : undefined);
}

/**
 * Everything a conversion relies on, for the guards of `client.transact`. Pass the rows of a
 * match and then its region, or a linked use, so that a concurrent edit to them refuses the
 * request. Listed neighbors have to stay neighbors, except for a region at either end of the list.
 *
 * Something added directly behind a single element, or on either side of a single linked use,
 * also refuses the request. Its replacement could otherwise land on the wrong side of the addition.
 */
export function contentReads(
  table: Table,
  _schema: TemplateSchema,
  ids: readonly string[],
): readonly ActionRead[] {
  const reads = spanReads(table, ids);
  const [only, ...others] = withoutRegion(table, ids);
  const row = table.get(only ?? "");
  if (row === undefined || others.length > 0 || row.parentId === null) return reads;
  reads.push({ node: row.id, next: true });
  if (row.tag !== TAGS.use) return reads;
  const siblings = table.get(row.parentId)?.children ?? [];
  const before = siblings[siblings.indexOf(row.id) - 1];
  // The first child has no earlier neighbor to name, so the whole list has to stay.
  return [...reads, before === undefined ? { node: row.parentId } : { node: before, next: true }];
}
