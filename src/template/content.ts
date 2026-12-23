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

export function definitionKeys(node: ComponentNode, host: SchemaProfile): string[] {
  const keys: string[] = [];
  mapReferenceRoles(node, host, (role, key) => {
    if (role === "definition") keys.push(key);
    return key;
  });
  return keys;
}

/** Give definition keys declared inside a repeated region their own names, with their references. */
export function rekey(
  items: readonly ContentItem[],
  host: SchemaProfile,
  prefix: string,
  /** Called for every node that is replaced by a renamed copy. */
  replaced: (node: ComponentNode, copy: ComponentNode) => void,
  /** Definitions that keep their key. */
  kept: ReadonlySet<string> = new Set(),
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
    if (role === "definition" && !kept.has(key)) keys.add(key);
    return key;
  });
  return keys.size === 0
    ? [...items]
    : each(items, (_role, key) => (keys.has(key) ? prefix + key : key));
}

/**
 * Stands for a region that is not shown while linked uses are assembled. It keeps the content
 * so that keys declared there are renamed together with the references to them outside.
 */
export function hiddenRegion(
  id: string,
  state: "unmet" | "pending",
  content: ContentItem[],
): ComponentNode {
  return { id, tag: TAGS.region, props: { state }, content };
}

/** Leave out unmet regions, and keep an empty placeholder for each pending one. */
export function withoutHidden(items: readonly ContentItem[]): ContentItem[] {
  return joinText(
    items.flatMap((item): ContentItem[] => {
      if (typeof item === "string") return [item];
      if (item.tag !== TAGS.region)
        return [{ ...item, content: withoutHidden(item.content ?? []) }];
      return item.props["state"] === "pending" ? [{ ...item, content: [] }] : [];
    }),
  );
}

/** What the host schema can check while some answers are missing. */
export function withoutPlaceholders(node: ComponentNode): ComponentNode {
  const content = (node.content ?? []).flatMap((item): ContentItem[] => {
    if (typeof item === "string") return [item];
    const placeholder = [TAGS.variable, TAGS.region, TAGS.repeat].some((tag) => tag === item.tag);
    return placeholder ? [] : [withoutPlaceholders(item)];
  });
  return { ...node, content };
}
