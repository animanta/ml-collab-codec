import type { NodeSpec } from "../core/builder.ts";
import { ROOT_ID, children, createAllocator, makeRow, toTable } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { ComponentNode, ContentItem } from "../core/types.ts";
import { TAGS, reject } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import { Projector } from "./project.ts";
import { Transplant } from "./transplant.ts";
import { joinText } from "./content.ts";

/** One region under an empty root, so that reading it costs nothing for the rest of the document. */
function alone(table: Table, { host }: TemplateSchema, region: string) {
  const row = table.get(region) ?? reject(region, "unknown region");
  const root = makeRow(ROOT_ID, host.rootTag, {}, null, [region], false);
  const rows = new Map([
    [ROOT_ID, root],
    [region, { ...row, parentId: ROOT_ID }],
  ]);
  const pinned: string[] = [];
  const visit = (parent: TableNode): void => {
    for (const item of children(table, parent.id)) {
      if (parent.tag === TAGS.pin) pinned.push(item.id);
      rows.set(item.id, item);
      visit(item);
    }
  };
  visit(row);
  return { table: rows, row, pinned };
}

/** An isolated region with new IDs and keys. References among them follow. */
export function rewriteRegion(
  source: Table,
  schema: TemplateSchema,
  newId: () => string,
  region: string,
): NodeSpec {
  const { table, row, pinned } = alone(source, schema, region);
  const projector = new Projector(table, schema.host, new Map());
  // Nothing shows a pinned region inside unless a linked use does.
  for (const id of [region, ...pinned]) projector.region(id);
  const [spec] = new Transplant(table, schema, newId, [row], projector.bound).specs();
  return typeof spec === "object" ? spec : reject(region, "this region cannot be copied");
}

function contentOf(spec: NodeSpec): ComponentNode {
  const { id, tag, props = {} } = spec;
  const content = (spec.children ?? []).map((item): ContentItem =>
    typeof item === "string" ? item : contentOf(item),
  );
  return { ...(id === undefined ? {} : { id }), tag, props, content: joinText(content) };
}

/** The same region always gives the same node, whatever its IDs, keys and text runs are. */
export function canonicalRegion(
  table: Table,
  schema: TemplateSchema,
  region: string,
): ComponentNode {
  // No document can use these IDs, so a rename never meets one that is still to be renamed.
  return contentOf(rewriteRegion(table, schema, createAllocator("pinned/"), region));
}

/** A region received as data, in a table of its own. */
export function regionTable(
  structure: ComponentNode,
  { stored }: TemplateSchema,
): { readonly table: Table; readonly region: string } {
  const root = { tag: stored.rootTag, props: {}, content: [structure] };
  const table = toTable(
    { schemaId: stored.id, schemaVersion: stored.version, root },
    createAllocator("run/"),
  );
  const [region] = children(table, ROOT_ID);
  return region?.tag === TAGS.region
    ? { table, region: region.id }
    : reject(structure.id ?? structure.tag, "expected a region");
}
