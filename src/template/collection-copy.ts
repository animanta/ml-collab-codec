import type { ChangeBuilder, NodeSpec } from "../core/builder.ts";
import { children } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import { TAGS, isTemplateTag, reject } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import type { Collection } from "./resolved.ts";
import { Transplant } from "./transplant.ts";

const DATA: ReadonlySet<string> = new Set([TAGS.collection, TAGS.item, TAGS.answer]);

/** The same items in the same order with fresh identities, stored at `path`. */
export function collectionCopy(
  table: Table,
  schema: TemplateSchema,
  newId: () => string,
  row: TableNode,
  path: string,
): NodeSpec {
  const check = (node: TableNode): void => {
    if (isTemplateTag(node.tag) && !DATA.has(node.tag))
      reject(node.id, "content that contains variables cannot be copied with its item");
    children(table, node.id).forEach(check);
  };
  check(row);
  const [spec] = new Transplant(table, schema, newId, [row]).specs();
  if (typeof spec !== "object") return reject(row.id, "this collection cannot be copied");
  return { ...spec, props: { ...spec.props, path } };
}

/**
 * Move the collections that only an isolated region uses into it and copy those it shares.
 * A copy has items with identities of their own.
 */
export function distributeCollections(
  builder: ChangeBuilder,
  schema: TemplateSchema,
  newId: () => string,
  region: string,
  collections: ReadonlyMap<string, Collection>,
  /** The scope that held them. A connected collection belongs to another one. */
  home: string,
  uses: { readonly needs: (path: string) => boolean; readonly shares: (path: string) => boolean },
): void {
  const table = builder.current();
  const end = (): number => builder.read(region)?.children.length ?? 0;
  for (const [path, { row }] of collections) {
    if (!uses.needs(path)) continue;
    if (row.parentId === home && !uses.shares(path)) builder.moveNode(row.id, region, end());
    else builder.insertNode(region, end(), collectionCopy(table, schema, newId, row, path));
  }
}
