import { readPath, segments } from "../composition/native.ts";
import { canonicalJson } from "../core/change-codec.ts";
import { normalizeProjectedComponentProps } from "../core/normalize.ts";
import { TEXT_TAG, children, textOf } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { isJsonArray, isJsonObject } from "../core/types.ts";
import { reject, within } from "./format.ts";
import { contractAt } from "./interface.ts";
import type { Interface } from "./interface.ts";
import { pathOf } from "./rows.ts";
import { hasType } from "./contribution.ts";

/** Text of a scalar as it appears in prose. */
export function scalarText(value: JsonValue): string | undefined {
  return typeof value === "string"
    ? value
    : typeof value === "number" || typeof value === "boolean"
      ? String(value)
      : undefined;
}

/** The scalar a text denotes under a contract, provided it projects back unchanged. */
export function readScalar(text: string, contract: JsonObject): JsonValue | undefined {
  const { type } = contract;
  if (type === "string") return text;
  const parsed: JsonValue =
    text === "true" ? true : text === "false" ? false : text.trim() === "" ? text : Number(text);
  const exact = typeof parsed === "string" || String(parsed) === text ? parsed : text;
  if (type === "boolean") return typeof exact === "boolean" ? exact : undefined;
  if (type === "number") return Number.isFinite(exact) ? exact : undefined;
  if (type === "integer") return Number.isSafeInteger(exact) ? exact : undefined;
  if (type !== undefined) return undefined;
  const constant = contract["const"];
  const choices = contract["enum"];
  const known = [
    ...(constant === undefined ? [] : [constant]),
    ...(isJsonArray(choices) ? choices : []),
  ];
  return known.find((choice) => scalarText(choice) === text) ?? text;
}

/** The text an answer stores, or undefined when it holds structured data or nodes. */
export function answerText(table: Table, row: TableNode): string | undefined {
  const value = row.props["value"];
  if (typeof value === "string") return value;
  const items = children(table, row.id);
  return row.props["data"] === undefined && items.every(({ tag }) => tag === TEXT_TAG)
    ? items.map(textOf).join("")
    : undefined;
}

function checkCarrier(table: Table, row: TableNode): void {
  const used = [
    row.props["value"] !== undefined,
    row.props["data"] !== undefined,
    // An empty text run is an editing artifact and carries nothing.
    children(table, row.id).some((item) => item.tag !== TEXT_TAG || textOf(item) !== ""),
  ];
  if (used.filter(Boolean).length > 1)
    reject(row.id, "an answer stores a value, data or content, not several", pathOf(row));
}

/** Uses that give the path its type. */
export function typedSites(model: Interface, path: string): string[] {
  const sites = [...model.paths.values()].flat();
  return sites.filter((item) => within(path, item.path) && hasType(item.facts)).map(({ at }) => at);
}

export function readAnswer(table: Table, row: TableNode, model: Interface): JsonValue | undefined {
  const path = pathOf(row);
  const contract = contractAt(model, path);
  if (contract === undefined) return undefined;
  const data = row.props["data"];
  if (data !== undefined) return data;
  const text = answerText(table, row);
  const value = text === undefined ? undefined : readScalar(text, contract);
  if (value !== undefined) return value;
  const type = contract["type"];
  const expected = typeof type === "string" ? type : "a matching value";
  return reject(
    [row.id, ...new Set(typedSites(model, path))],
    text === undefined
      ? `${path}: document content cannot be read as ${expected}`
      : `${path}: "${text}" does not convert to ${expected} and back unchanged`,
    path,
  );
}

/** Answers and connections of one scope. No two of them may supply the same value. */
export function checkCarriers(table: Table, rows: readonly TableNode[]): void {
  const sorted = rows
    .map((row) => ({ row, path: pathOf(row) }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const [i, { row, path }] of sorted.entries()) {
    checkCarrier(table, row);
    // Members of `path` need not be adjacent: "a-b" sorts between "a" and "a.b".
    for (const other of sorted.slice(i + 1)) {
      if (!other.path.startsWith(path)) break;
      if (within(other.path, path))
        reject([row.id, other.row.id], `${other.path}: more than one answer or connection`, path);
    }
  }
}

/** Set a nested member, creating the objects that contain it. */
export function assign(values: JsonObject, path: readonly string[], value: JsonValue): JsonObject {
  const [key, ...rest] = path;
  if (key === undefined) return isJsonObject(value) ? value : values;
  const member = values[key];
  const next = rest.length === 0 ? value : assign(isJsonObject(member) ? member : {}, rest, value);
  return { ...values, [key]: next };
}

function applyConstants(values: JsonObject, contract: JsonObject, prefix: string[]): JsonObject {
  const fixed = contract["const"];
  if (fixed !== undefined && prefix.length > 0 && readPath(values, prefix.join(".")) === undefined)
    return assign(values, prefix, fixed);
  const { properties } = contract;
  if (!isJsonObject(properties)) return values;
  for (const [name, member] of Object.entries(properties))
    if (isJsonObject(member)) values = applyConstants(values, member, [...prefix, name]);
  return values;
}

/** Validate supplied values against the inferred contract and add defaults and constants. */
export function effectiveValues(
  model: Interface,
  supplied: ReadonlyMap<string, { readonly value: JsonValue; readonly at: string }>,
): JsonObject {
  let raw: JsonObject = {};
  for (const [path, { value }] of supplied) raw = assign(raw, segments(path), value);
  const { value, diagnostics } = normalizeProjectedComponentProps(
    model.profile,
    "values",
    raw,
    "inputs",
  );
  const first = diagnostics[0];
  if (first !== undefined) {
    const path = first.path.replace(/^inputs\.?/, "");
    const sites = [...supplied].filter(([key]) => within(path, key) || within(key, path));
    const at = [...sites.map(([, site]) => site.at), ...typedSites(model, path)];
    reject(at.length > 0 ? [...new Set(at)] : path, `${path}: ${first.message}`, path);
  }
  return applyConstants(value, model.contract, []);
}

export function sameValue(a: JsonValue, b: JsonValue): boolean {
  return canonicalJson(a) === canonicalJson(b);
}
