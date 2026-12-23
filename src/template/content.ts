import { mapReferenceRoles } from "../composition/fragments.ts";
import type { SchemaProfile } from "../core/schema.ts";
import type { ComponentNode, ContentItem } from "../core/types.ts";
import { TAGS } from "./format.ts";

/** Merge adjacent text and drop empty text. */
export function joinText(items: readonly ContentItem[]): ContentItem[] {
  const out: ContentItem[] = [];
  for (const item of items) {
    const last = out.at(-1);
    if (item === "") continue;
    if (typeof item === "string" && typeof last === "string") out[out.length - 1] = last + item;
    else out.push(item);
  }
  return out;
}

/** Give definition keys declared inside a repeated region their own names, with their references. */
export function rekey(
  items: readonly ContentItem[],
  host: SchemaProfile,
  prefix: string,
  /** Called for every node that is replaced by a renamed copy. */
  replaced: (node: ComponentNode, copy: ComponentNode) => void,
): ContentItem[] {
  const keys = new Set<string>();
  const each = (
    list: readonly ContentItem[],
    map: (role: "definition" | "reference", key: string) => string,
  ): ContentItem[] =>
    list.map((item) => {
      if (typeof item === "string") return item;
      const props = mapReferenceRoles(item, host, map);
      const copy = { ...item, props, content: each(item.content ?? [], map) };
      replaced(item, copy);
      return copy;
    });
  each(items, (role, key) => {
    if (role === "definition") keys.add(key);
    return key;
  });
  return keys.size === 0
    ? [...items]
    : each(items, (_role, key) => (keys.has(key) ? prefix + key : key));
}

/** What the host schema can check while some answers are missing. */
export function withoutVariables(node: ComponentNode): ComponentNode {
  const content = (node.content ?? []).flatMap((item): ContentItem[] =>
    typeof item === "string" ? [item] : item.tag === TAGS.variable ? [] : [withoutVariables(item)],
  );
  return { ...node, content };
}
