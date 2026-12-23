import { getAtPath, type PropPath } from "../core/json-path.ts";
import type { Table } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { isJsonArray, isJsonObject } from "../core/types.ts";
import { fail, segments } from "./native.ts";
import { COMPOSITION_RENAME_POLICY, compositionOccurrences } from "../core/action-guards.ts";
import type { ActionRead } from "../core/action-guards.ts";
import { planSemanticAction } from "./actions.ts";
import type { ActionChecks, SemanticPlan } from "./actions.ts";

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

function declaresProperty(schema: JsonObject, path: readonly string[]): boolean {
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

function below(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}.`);
}

function renameCondition(
  when: JsonObject,
  from: string,
  destination: string,
  oldName: string,
  newName: string,
): JsonObject {
  const { path, equals } = when;
  if (typeof path !== "string") return when;
  if (below(path, from)) return { ...when, path: destination + path.slice(from.length) };
  if (!below(from, path) || !isJsonObject(equals)) return when;
  const parent = segments(from.slice(path.length + 1)).slice(0, -1);
  const operand = renameValues(equals, parent, oldName, newName);
  return operand === equals ? when : { ...when, equals: operand };
}

/** Rename one path segment in its existing parent. The installed validator checks the final contract. */
export function planCompositionRename(
  table: Table,
  definition: string,
  scope: string,
  from: string,
  newName: string,
  checks: ActionChecks = {},
): SemanticPlan {
  const parts = segments(from);
  if (segments(newName).length !== 1) fail(newName, "expected one new path segment");
  const oldName = parts.pop();
  if (oldName === undefined || oldName === newName) fail(from, "rename must change the path");
  const destination = [...parts, newName].join(".");
  const row = table.get(definition);
  if (row?.tag !== "compositionDefinition") fail(definition, "unknown definition");
  const reads: ActionRead[] = [{ node: definition }, { node: definition, occurrenceScope: scope }];
  const writes: { node: string; property: string | PropPath; value: JsonValue | undefined }[] = [];
  for (const id of row.children) {
    const field = table.get(id);
    if (field === undefined) continue;
    for (const property of ["scope", "path", "contract", "when"])
      reads.push({ node: id, property });
    const { path, contract } = field.props;
    if (field.props["scope"] !== scope || typeof path !== "string") continue;
    if (below(path, destination)) fail(id, "semantic path already exists");
    if (isJsonObject(contract) && below(destination, path)) {
      const nested = destination.slice(path.length + 1).split(".");
      if (declaresProperty(contract, nested)) fail(destination, "semantic path already exists");
    }
    if (below(path, from))
      writes.push({ node: id, property: "path", value: destination + path.slice(from.length) });
    const when = field.props["when"];
    if (isJsonObject(when)) {
      const value = renameCondition(when, from, destination, oldName, newName);
      if (value !== when) writes.push({ node: id, property: "when", value });
    }
    if (isJsonObject(contract) && below(from, path) && from !== path) {
      const nested = from.slice(path.length + 1).split(".");
      const value = renameContract(contract, nested, oldName, newName);
      if (value !== contract) writes.push({ node: id, property: "contract", value });
    }
  }
  if (writes.length === 0) fail(from, "unknown semantic path");
  const source = [...parts, oldName];
  const target = [...parts, newName];
  for (const occurrence of compositionOccurrences(table, definition, scope)) {
    reads.push({ node: occurrence.id });
    for (const property of ["definition", "scope"]) reads.push({ node: occurrence.id, property });
    for (const id of [occurrence.id, ...occurrence.children]) {
      reads.push(
        { node: id, property: "values", objectPath: source },
        { node: id, property: "values", objectPath: target },
      );
      const props = table.get(id)?.props;
      if (props === undefined) continue;
      if (getAtPath(props, ["values", ...target]) !== undefined)
        fail(newName, "data path already exists");
      const value = getAtPath(props, ["values", ...source]);
      if (value !== undefined) {
        writes.push(
          { node: id, property: ["values", ...source], value: undefined },
          { node: id, property: ["values", ...target], value },
        );
      }
    }
  }
  return planSemanticAction(
    table,
    COMPOSITION_RENAME_POLICY,
    reads,
    {
      rule: "rename",
      apply: (builder) => {
        for (const { node, property, value } of writes) builder.set(node, property, value);
      },
    },
    [],
    checks,
  );
}
