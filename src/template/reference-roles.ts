import { getComponentSchema, propertyMember } from "../core/schema.ts";
import type { PropertySchema, SchemaProfile } from "../core/schema.ts";
import { selectReferenceBranch } from "../core/schema-compile.ts";
import type { ComponentNode, JsonObject, JsonValue } from "../core/types.ts";
import { isJsonArray, isJsonObject } from "../core/types.ts";
import { fail } from "./format.ts";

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
  const mapped = visit(node.props, new Set(props === undefined ? [] : [props]));
  return isJsonObject(mapped) ? mapped : {};
}
