import { canonicalJson } from "../core/change-codec.ts";
import { getComponentSchema, propertyMember } from "../core/schema.ts";
import type { PropertySchema, SchemaProfile } from "../core/schema.ts";
import { selectReferenceBranch } from "../core/schema-compile.ts";
import type { ComponentNode, ContentItem, JsonObject, JsonValue } from "../core/types.ts";
import { isJsonArray, isJsonObject } from "../core/types.ts";
import type { CompositionField } from "./inference.ts";
import { fail, record, token } from "./native.ts";

export function readFragment(value: JsonValue | undefined, at: string, depth = 0): ContentItem[] {
  if (value === undefined) return [];
  if (!isJsonArray(value) || depth > 64) fail(at, "invalid fragment");
  return value.map((item) => {
    if (typeof item === "string") return item;
    if (!isJsonObject(item) || !isJsonObject(item["props"])) fail(at, "invalid fragment node");
    const id = item["id"] === undefined ? undefined : token(item["id"], at);
    return {
      tag: token(item["tag"], at),
      ...(id === undefined ? {} : { id }),
      props: record(item["props"]),
      content: readFragment(item["content"], at, depth + 1),
    };
  });
}

function bindingTargets(fragment: readonly ContentItem[]): Set<string> {
  const ids = new Set<string>();
  const visit = (items: readonly ContentItem[]): void => {
    for (const item of items) {
      if (typeof item === "string") continue;
      if (item.id !== undefined) {
        if (ids.has(item.id)) fail(item.id, "duplicate fragment node ID");
        ids.add(item.id);
      }
      visit(item.content ?? []);
    }
  };
  visit(fragment);
  return ids;
}

export function validateFragmentBindings(
  fragment: readonly ContentItem[],
  fields: readonly CompositionField[],
): void {
  const targets = bindingTargets(fragment);
  const written = new Map<string, { path: string; values: Set<string> } | null>();
  for (const field of fields) {
    if (field.target === undefined) continue;
    if (!targets.has(field.target)) fail(field.id, "binding points outside the fixed fragment");
    const key = canonicalJson([field.scope, field.target, field.property]);
    const previous = written.get(key);
    const condition = field.condition;
    if (condition === undefined) {
      if (previous !== undefined) fail(field.id, "duplicate binding target");
      written.set(key, null);
      continue;
    }
    const value = canonicalJson(condition.equals);
    if (previous === undefined) {
      written.set(key, { path: condition.path, values: new Set([value]) });
      continue;
    }
    if (previous === null || previous.path !== condition.path || previous.values.has(value))
      fail(field.id, "duplicate binding target");
    previous.values.add(value);
  }
}

/** Rewrite every declared reference role in a node's props. */
export function mapReferenceRoles(
  node: ComponentNode,
  schema: SchemaProfile,
  map: (role: "definition" | "reference", value: string) => string,
): JsonObject {
  const visit = (value: JsonValue, schemas: Set<PropertySchema>): JsonValue => {
    const containers: PropertySchema[] = [];
    let role: PropertySchema["reference"];
    // A selected branch adds constraints and annotations to its containing schema.
    for (const schema of schemas) {
      if (schema.reference !== undefined) {
        if (role !== undefined && role !== schema.reference)
          fail(node.id ?? node.tag, "conflicting reference roles in selected schema branch");
        role = schema.reference;
      }
      if (schema.variants === true) {
        const selected = selectReferenceBranch(schema, value);
        if (selected === undefined) continue;
        schemas.add(selected);
      }
      containers.push(schema);
    }
    if (role !== undefined && typeof value === "string") return map(role, value);
    const visitMember = (item: JsonValue, key: string | number): JsonValue => {
      const members = new Set<PropertySchema>();
      for (const container of containers) {
        const member = propertyMember(container, key);
        if (member !== undefined) members.add(member);
      }
      return visit(item, members);
    };
    if (isJsonArray(value)) return value.map(visitMember);
    if (isJsonObject(value))
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, visitMember(item, key)]),
      );
    return value;
  };
  const props = getComponentSchema(schema, node.tag)?.props;
  return record(visit(node.props, new Set(props === undefined ? [] : [props])));
}

/** Copy a contiguous fragment, assigning fresh structural IDs and declared internal keys. */
export function copyCompositionFragment(
  fragment: readonly ContentItem[],
  schema: SchemaProfile,
  allocate: () => string,
): readonly ContentItem[] {
  const keys = new Map<string, string>();
  const used = new Set<string>();
  const fresh = (): string => {
    const id = allocate();
    if (id.length === 0 || used.has(id))
      fail(id, "allocator returned a duplicate or empty identity");
    used.add(id);
    return id;
  };
  const collect = (items: readonly ContentItem[]): void => {
    for (const item of items) {
      if (typeof item === "string") continue;
      mapReferenceRoles(item, schema, (role, key) => {
        if (role === "definition") {
          if (keys.has(key)) fail(key, "duplicate definition key in fragment");
          keys.set(key, fresh());
        }
        return key;
      });
      collect(item.content ?? []);
    }
  };
  const copy = (items: readonly ContentItem[]): ContentItem[] =>
    items.map((item) =>
      typeof item === "string"
        ? item
        : {
            tag: item.tag,
            ...(item.id === undefined ? {} : { id: fresh() }),
            props: mapReferenceRoles(item, schema, (_role, key) => keys.get(key) ?? key),
            content: copy(item.content ?? []),
          },
    );
  collect(fragment);
  return copy(fragment);
}
