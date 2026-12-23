import { Validator } from "@cfworker/json-schema";
import type { JsonObject, JsonValue } from "./types.ts";
import { isJsonArray, isJsonObject } from "./types.ts";
import { copyJson, newWalk } from "./json-copy.ts";
import { DECIMAL_PATTERN } from "./decimal.ts";
import { type Diagnostic, diag } from "./diagnostics.ts";
import { JSON_SCHEMA_DIALECT } from "./schema-definition.ts";

/**
 * Standard JSON Schema 2020-12 assertions through an established, portable
 * validator (`@cfworker/json-schema`: interpretive, no code generation, so it
 * runs in workers and restricted runtimes). The library does not implement
 * its own generic validator; it only maps results to diagnostics.
 */
const ASSERTIONS = new Set([
  "type",
  "enum",
  "const",
  "minLength",
  "maxLength",
  "pattern",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minItems",
  "maxItems",
  "uniqueItems",
  "required",
  "minProperties",
  "maxProperties",
  "oneOf",
  "anyOf",
]);

/** Build a standalone schema document for one subschema with the shared `$defs`. */
export function withDefinitions(schema: JsonObject, definitions: JsonObject): JsonObject {
  return { $schema: JSON_SCHEMA_DIALECT, $defs: definitions, ...schema };
}

const DATA_KEYWORDS = new Set(["enum", "const", "default", "examples"]);
const NAMED_SCHEMAS = new Set(["properties", "$defs"]);

/**
 * Give `x-decimal` its meaning as a standard assertion, so it also holds inside variants and
 * references. Hosts cannot write `allOf`, which therefore identifies this assertion in errors.
 */
function withDecimals(schema: JsonValue): JsonValue {
  if (isJsonArray(schema)) return schema.map(withDecimals);
  if (!isJsonObject(schema)) return schema;
  const members = Object.entries(schema).map(([key, value]): [string, JsonValue] => {
    if (DATA_KEYWORDS.has(key)) return [key, value];
    if (!NAMED_SCHEMAS.has(key) || !isJsonObject(value)) return [key, withDecimals(value)];
    const named = Object.entries(value).map(([name, item]) => [name, withDecimals(item)] as const);
    return [key, Object.fromEntries(named)];
  });
  if (schema["x-decimal"] === true) members.push(["allOf", [{ pattern: DECIMAL_PATTERN }]]);
  return Object.fromEntries(members);
}

const cache = new WeakMap<JsonObject, Validator>();

function validatorFor(schema: JsonObject): Validator {
  const cached = cache.get(schema);
  if (cached !== undefined) return cached;
  const created = new Validator(withDecimals(schema) as JsonObject, "2020-12", false);
  cache.set(schema, created);
  return created;
}

export function matchesStandardSchema(schema: JsonObject, value: JsonValue): boolean {
  const walk = newWalk(true);
  const input = copyJson(value, "$", 0, walk);
  return (
    input !== undefined &&
    walk.diagnostics.length === 0 &&
    validatorFor(schema).validate(input).valid
  );
}

/** `#/a/0/b` → `.a[0].b` appended to the caller's diagnostic path. */
function pointerToPath(base: string, pointer: string): string {
  const segments = pointer.replace(/^#\/?/, "");
  if (segments.length === 0) return base;
  return segments
    .split("/")
    .map((raw) => raw.replace(/~1/g, "/").replace(/~0/g, "~"))
    .reduce(
      (path, segment) => (/^\d+$/.test(segment) ? `${path}[${segment}]` : `${path}.${segment}`),
      base,
    );
}

/**
 * Validate an effective value; returns leaf assertion failures with precise
 * paths. Errors inside individual `oneOf`/`anyOf` branches are summarized by
 * the variant failure itself rather than listing every branch's mismatch.
 */
export function standardDiagnostics(
  schema: JsonObject,
  value: JsonValue,
  path: string,
): Diagnostic[] {
  // The validator uses `in` for object members; JSON objects have no inherited keys.
  const walk = newWalk(true);
  const input = copyJson(value, path, 0, walk);
  if (input === undefined || walk.diagnostics.length > 0) return walk.diagnostics;
  const result = validatorFor(schema).validate(input);
  if (result.valid) return [];
  const seen = new Set<string>();
  const diagnostics: Diagnostic[] = [];
  for (const error of result.errors) {
    if (!ASSERTIONS.has(error.keyword)) continue;
    if (/\/(oneOf|anyOf)\/\d+\//.test(error.keywordLocation)) continue;
    const parent = pointerToPath(path, error.instanceLocation);
    // A missing required member is reported at the member's own path.
    const member = error.keyword === "required" ? /"([^"]+)"/.exec(error.error)?.[1] : undefined;
    const at = member === undefined ? parent : `${parent}.${member}`;
    const key = `${at}|${error.keyword}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const code = error.keyword === "required" ? "missingRequired" : "invalidValue";
    const decimal =
      error.keyword === "pattern" && error.keywordLocation.endsWith("/allOf/0/pattern");
    diagnostics.push(
      diag(code, at, decimal ? 'expected an exact decimal such as "12.50"' : error.error),
    );
  }
  if (diagnostics.length === 0)
    diagnostics.push(diag("invalidValue", path, "value does not match its schema"));
  return diagnostics;
}
