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

/** Elements with paths of their own. A repetition stands for the items it shows. */
const OWNERS: ReadonlySet<string> = new Set([TAGS.use, TAGS.repeat, TAGS.item]);

/**
 * The nearest scope at or above `id`: a linked use, an isolated region, a repetition, a
 * collection item or the root.
 */
export function scopeOwner(read: (id: string) => TableNode | undefined, id: string): string {
  for (let row = read(id); row !== undefined; row = read(row.parentId ?? ROOT_ID)) {
    if (OWNERS.has(row.tag) || isIsolated(row)) return row.id;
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

/** Shared values, bindings and linked uses whose target lies across the border of a region. */
export function templateCrossings(
  table: Table,
  targetOf: (row: TableNode) => TableNode | undefined,
): Crossing[] {
  return [...table.values()].flatMap((row) => {
    const from = isolation(table, row);
    if (row.tag === TAGS.owner && from.length > 0)
      return [{ at: [row.id], from, message: "this shared value crosses an isolated region" }];
    const target = targetOf(row);
    if (target === undefined || from[0] === isolation(table, target)[0]) return [];
    const kind = row.tag === TAGS.use ? "linked use" : "binding";
    return [{ at: [row.id, target.id], from, message: `this ${kind} crosses an isolated region` }];
  });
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
