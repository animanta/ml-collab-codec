import { mapReferenceRoles } from "../composition/fragments.ts";
import type { SchemaProfile } from "../core/schema.ts";
import { ROOT_ID } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { ComponentNode } from "../core/types.ts";
import { TAGS, TemplateError } from "./format.ts";

export function isIsolated(row: TableNode | undefined): boolean {
  return row?.tag === TAGS.region && row.props["isolated"] === true;
}

/** Isolated regions around a row, innermost first. */
export function isolation(table: Table, row: TableNode): string[] {
  const out: string[] = [];
  for (let id = row.parentId; id !== null; id = table.get(id)?.parentId ?? null)
    if (isIsolated(table.get(id))) out.push(id);
  return out;
}

/** The nearest owner of answers at or above `id`: a linked use, an isolated region or the root. */
export function scopeOwner(read: (id: string) => TableNode | undefined, id: string): string {
  for (let row = read(id); row !== undefined; row = read(row.parentId ?? ROOT_ID)) {
    if (row.tag === TAGS.use || isIsolated(row)) return row.id;
    if (row.parentId === null) break;
  }
  return ROOT_ID;
}

/** A reference that enters or leaves an isolated region. */
export interface Crossing {
  /** The referring element, then its target. */
  readonly at: readonly string[];
  /** Isolated regions around the referring element. */
  readonly from: readonly string[];
  readonly message: string;
}

export function refuseCrossings(crossings: readonly Crossing[]): void {
  if (crossings.length > 0)
    throw new TemplateError(
      crossings.flatMap(({ at, message }) => at.map((id) => ({ at: id, message }))),
    );
}

interface Site {
  readonly key: string;
  readonly at: string;
  /** Isolated regions around the site, innermost first. */
  readonly from: readonly string[];
}

/** Host references whose definition lies on the other side of an isolated region's border. */
export function keyCrossings(
  root: ComponentNode,
  host: SchemaProfile,
  isolated: ReadonlyMap<ComponentNode, readonly string[]>,
): Crossing[] {
  const definitions = new Map<string, Site>();
  const references: Site[] = [];
  const visit = (node: ComponentNode, around: readonly string[], near: string): void => {
    const from = [...(isolated.get(node) ?? []), ...around];
    const at = node.id ?? near;
    mapReferenceRoles(node, host, (role, key) => {
      if (role === "definition") definitions.set(key, { key, at, from });
      else references.push({ key, at, from });
      return key;
    });
    for (const item of node.content ?? []) if (typeof item !== "string") visit(item, from, at);
  };
  visit(root, [], root.id ?? root.tag);
  return references.flatMap(({ key, at, from }) => {
    const target = definitions.get(key);
    // The innermost region determines all the others.
    return target === undefined || target.from[0] === from[0]
      ? []
      : [
          {
            at: [at, target.at],
            from,
            message: `the reference "${key}" crosses an isolated region`,
          },
        ];
  });
}
