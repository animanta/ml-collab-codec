import { getAtPath } from "../core/json-path.ts";
import type { SchemaProfile } from "../core/schema.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { isJsonObject } from "../core/types.ts";

/** Follow local `$ref`s of one schema. Members keep theirs. */
export function resolveReference(
  schema: JsonValue | undefined,
  definitions: JsonObject,
): JsonValue | undefined {
  for (let depth = 0; depth < 32 && isJsonObject(schema); depth++) {
    const { $ref: ref, ...rest }: JsonObject = schema;
    if (typeof ref !== "string") break;
    const target: JsonValue | undefined = definitions[ref.replace("#/$defs/", "")];
    schema = { ...(isJsonObject(target) ? target : {}), ...rest };
  }
  return schema;
}

/** Resolve a declared property to its own schema, following a local `$ref`. */
export function hostContract(
  host: SchemaProfile,
  tag: string,
  property: string,
): JsonObject | undefined {
  const component = host.standardProps[tag];
  if (component === undefined) return host.unknownComponents === "reject" ? undefined : {};
  let schema: JsonValue | undefined = getAtPath(component, ["properties", property]);
  if (schema === undefined)
    return host.components[tag]?.props.additional?.kind === "reject" ? undefined : {};
  schema = resolveReference(schema, host.definitions);
  // A host default fills an absent property. It is not a decision by the template's author.
  return isJsonObject(schema)
    ? Object.fromEntries(
        Object.entries(schema).filter(
          ([key]) =>
            // Other annotations describe the property, not the value.
            (!key.startsWith("x-") || key === "x-decimal") &&
            ![
              "default",
              "title",
              "description",
              "examples",
              "deprecated",
              "readOnly",
              "writeOnly",
              "$comment",
            ].includes(key),
        ),
      )
    : {};
}
