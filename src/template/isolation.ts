import { mapReferenceRoles } from "../composition/fragments.ts";
import type { SchemaProfile } from "../core/schema.ts";
import type { ComponentNode } from "../core/types.ts";
import type { Crossing } from "./scope.ts";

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
