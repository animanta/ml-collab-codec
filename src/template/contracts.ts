import { canonicalJson } from "../core/change-codec.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { isJsonArray, isJsonObject } from "../core/types.ts";
import { fail } from "./format.ts";
import { segments } from "./paths.ts";

/** One segment of a scope's inferred value tree. */
export interface Entry {
  contract: JsonObject;
  readonly fields: Map<string, Entry>;
  declared: boolean;
}

export const entry = (): Entry => ({ contract: {}, fields: new Map(), declared: false });
const lowerBounds = new Set(["minimum", "minLength", "minItems", "minProperties"]);
const upperBounds = new Set(["maximum", "maxLength", "maxItems", "maxProperties"]);

function same(a: JsonValue, b: JsonValue): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

function mergeFact(key: string, a: JsonValue, b: JsonValue, at: string): JsonValue {
  if (same(a, b)) return a;
  if (
    key === "type" &&
    ((a === "integer" && b === "number") || (a === "number" && b === "integer"))
  )
    return "integer";
  if (typeof a === "number" && typeof b === "number") {
    if (lowerBounds.has(key)) return Math.max(a, b);
    if (upperBounds.has(key)) return Math.min(a, b);
  }
  if (key === "enum" && isJsonArray(a) && isJsonArray(b)) {
    const shared = a.filter((item) => b.some((value) => same(item, value)));
    if (shared.length > 0)
      return shared.sort((x, y) =>
        canonicalJson(x) < canonicalJson(y) ? -1 : canonicalJson(x) > canonicalJson(y) ? 1 : 0,
      );
  }
  if (key === "required" && isJsonArray(a) && isJsonArray(b))
    return [...new Set([...a, ...b])].sort();
  return fail(at, `incompatible ${key} declarations`);
}

function combine(a: JsonObject, b: JsonObject, at: string): JsonObject {
  const out = { ...a };
  for (const [key, value] of Object.entries(b)) {
    const previous = out[key];
    out[key] = previous === undefined ? value : mergeFact(key, previous, value, at);
  }
  for (const [min, max] of [
    ["minimum", "maximum"],
    ["minLength", "maxLength"],
    ["minItems", "maxItems"],
    ["minProperties", "maxProperties"],
  ] as const) {
    const lo = out[min];
    const hi = out[max];
    if (typeof lo === "number" && typeof hi === "number" && lo > hi)
      fail(at, `impossible ${min}/${max} range`);
  }
  return out;
}

function checkNumericContract(contract: JsonObject, at: string): JsonObject {
  if (contract["type"] === "number" || contract["type"] === "integer") {
    const minimum = contract["minimum"];
    const maximum = contract["maximum"];
    const exclusiveMinimum = contract["exclusiveMinimum"];
    const exclusiveMaximum = contract["exclusiveMaximum"];
    const lo = Math.max(
      typeof minimum === "number" ? minimum : -Infinity,
      typeof exclusiveMinimum === "number" ? exclusiveMinimum : -Infinity,
    );
    const hi = Math.min(
      typeof maximum === "number" ? maximum : Infinity,
      typeof exclusiveMaximum === "number" ? exclusiveMaximum : Infinity,
    );
    const excludesLow = lo === exclusiveMinimum;
    const excludesHigh = hi === exclusiveMaximum;
    const impossible =
      contract["type"] === "integer"
        ? Math.ceil(lo) + Number(excludesLow && Number.isInteger(lo)) >
          Math.floor(hi) - Number(excludesHigh && Number.isInteger(hi))
        : lo > hi || (lo === hi && (excludesLow || excludesHigh));
    if (impossible) fail(at, "numeric constraints have no valid value");
  }
  return contract;
}

function child(parent: Entry, key: string): Entry {
  let node = parent.fields.get(key);
  if (node === undefined) {
    node = entry();
    parent.fields.set(key, node);
  }
  return node;
}

export function contribute(
  node: Entry,
  schema: JsonObject,
  at: string,
  path: string,
  requiredMembers: string[],
): void {
  const { properties, ...facts } = schema;
  const required = facts["required"];
  if (required !== undefined) {
    if (!isJsonArray(required)) fail(at, "required must be an array of property names");
    for (const name of required) {
      if (typeof name !== "string") fail(at, "required must contain only property names");
      requiredMembers.push(`${path}.${name}`);
    }
  }
  node.declared = true;
  node.contract = combine(node.contract, facts, at);
  if (properties === undefined) return;
  if (!isJsonObject(properties)) fail(at, "properties must be an object");
  for (const [key, value] of Object.entries(properties)) {
    if (segments(key).length !== 1 || !isJsonObject(value))
      fail(at, "invalid object property contract");
    contribute(child(node, key), value, at, `${path}.${key}`, requiredMembers);
  }
}

export function compile(node: Entry, at: string): JsonObject {
  if (node.fields.size === 0 && node.contract["type"] !== "object") {
    if (!node.declared) fail(at, "path has no typed declaration");
    return checkNumericContract(node.contract, at);
  }
  if (node.contract["type"] !== undefined && node.contract["type"] !== "object")
    fail(at, "scalar/object collision");
  const properties: Record<string, JsonObject> = {};
  for (const name of [...node.fields.keys()].sort()) {
    const field = node.fields.get(name);
    if (field !== undefined) properties[name] = compile(field, `${at}.${name}`);
  }
  // Required inputs affect readiness, while the native document accepts partial objects.
  const { required: _required, ...contract } = node.contract;
  return checkNumericContract(
    { additionalProperties: false, ...contract, type: "object", properties },
    at,
  );
}
