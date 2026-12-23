import { getAtPath } from "../core/json-path.ts";
import type { JsonObject } from "../core/types.ts";
import { isJsonArray, isJsonObject } from "../core/types.ts";
import { fail } from "./format.ts";

function renameValues(
  values: JsonObject,
  parent: readonly string[],
  oldName: string,
  newName: string,
): JsonObject {
  const [key, ...rest] = parent;
  if (key !== undefined) {
    const branch = values[key];
    if (!isJsonObject(branch)) return values;
    const changed = renameValues(branch, rest, oldName, newName);
    return changed === branch ? values : { ...values, [key]: changed };
  }
  if (Object.hasOwn(values, newName)) fail(newName, "data path already exists");
  const { [oldName]: value, ...remaining } = values;
  if (value === undefined) return values;
  return { ...remaining, [newName]: value };
}

function renameContractLiterals(
  schema: JsonObject,
  parent: readonly string[],
  oldName: string,
  newName: string,
): JsonObject {
  for (const keyword of ["default", "const"]) {
    const literal = schema[keyword];
    if (!isJsonObject(literal)) continue;
    const renamed = renameValues(literal, parent, oldName, newName);
    if (renamed !== literal) schema = { ...schema, [keyword]: renamed };
  }
  const choices = schema["enum"];
  if (!isJsonArray(choices)) return schema;
  const renamed = choices.map((literal) =>
    isJsonObject(literal) ? renameValues(literal, parent, oldName, newName) : literal,
  );
  return renamed.some((literal, i) => literal !== choices[i])
    ? { ...schema, enum: renamed }
    : schema;
}

const branchKeywords = ["oneOf", "anyOf"] as const;

/** Whether a contract names this member, also in one of its branches. */
export function declaresProperty(schema: JsonObject, path: readonly string[]): boolean {
  const [key, ...rest] = path;
  if (key === undefined) return false;
  const member = getAtPath(schema, ["properties", key]);
  if (
    rest.length === 0
      ? member !== undefined
      : isJsonObject(member) && declaresProperty(member, rest)
  )
    return true;
  return branchKeywords.some((keyword) => {
    const branches = schema[keyword];
    return (
      isJsonArray(branches) &&
      branches.some((branch) => isJsonObject(branch) && declaresProperty(branch, path))
    );
  });
}

/** Rename a member of an object contract with its defaults, fixed values and branches. */
export function renameContract(
  schema: JsonObject,
  keys: readonly string[],
  oldName: string,
  newName: string,
): JsonObject {
  const [key, ...rest] = keys;
  if (key === undefined) return schema;
  schema = renameContractLiterals(schema, keys.slice(0, -1), oldName, newName);
  for (const keyword of branchKeywords) {
    const branches = schema[keyword];
    if (!isJsonArray(branches)) continue;
    const renamed = branches.map((branch) =>
      isJsonObject(branch) ? renameContract(branch, keys, oldName, newName) : branch,
    );
    if (renamed.some((branch, i) => branch !== branches[i]))
      schema = { ...schema, [keyword]: renamed };
  }
  const properties = schema["properties"];
  const next = isJsonObject(properties) ? properties[key] : undefined;
  if (rest.length > 0) {
    if (!isJsonObject(properties) || !isJsonObject(next)) return schema;
    const renamed = renameContract(next, rest, oldName, newName);
    return renamed === next ? schema : { ...schema, properties: { ...properties, [key]: renamed } };
  }
  if (isJsonObject(properties) && Object.hasOwn(properties, oldName))
    schema = { ...schema, properties: renameValues(properties, [], oldName, newName) };
  const required = schema["required"];
  if (isJsonArray(required) && required.includes(oldName))
    schema = { ...schema, required: required.map((name) => (name === oldName ? newName : name)) };
  return schema;
}
