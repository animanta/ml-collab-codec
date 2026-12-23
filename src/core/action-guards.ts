import { canonicalJson, DecodeError } from "./change-codec.ts";
import { isSafeKey } from "./json-path.ts";
import { isJsonArray, isJsonObject, type JsonObject, type JsonValue } from "./types.ts";
import type { Table, TableNode } from "./table.ts";

export interface ActionRead {
  readonly node: string;
  /** A top-level property. Without any selector, the node's ordered children are read. */
  readonly property?: string;
  /** Nested object keys relative to property, with ancestor shape checks. */
  readonly objectPath?: readonly string[];
  /** Every template element whose path equals, contains or belongs to this dotted path. */
  readonly templatePath?: string;
  /** All properties of the node, including any that are added later. */
  readonly properties?: true;
  /** The sibling that directly follows the node, or that there is none. */
  readonly next?: true;
}

export interface ActionGuard extends ActionRead {
  readonly expected: string;
}

const SELECTORS = ["property", "templatePath", "properties", "next"] as const;
const MAX_READS = 1024;
const MAX_BYTES = 256_000;

/** Paths that a stored expression reads, from any scope. */
function expressionReads(value: JsonValue | undefined): JsonValue[] {
  if (isJsonArray(value)) return value.flatMap(expressionReads);
  if (!isJsonObject(value)) return [];
  const { read, sum } = value;
  if (read !== undefined) return [read];
  const reads = Object.values(value).flatMap(expressionReads);
  return sum === undefined ? reads : [sum, ...reads];
}

/** The input that selects one alternative of a choice of several. */
function optionPath(table: Table, { parentId, props }: TableNode): string | undefined {
  const { option } = props;
  const path = parentId === null ? undefined : table.get(parentId)?.props["path"];
  return typeof option === "string" && typeof path === "string" ? `${path}.${option}` : undefined;
}

/** Rows addressing a related path, wherever they are. The path itself may be unused. */
export function* templatePathRows(table: Table, path: string): IterableIterator<TableNode> {
  const related = (value: JsonValue | undefined): boolean =>
    typeof value === "string" &&
    (`${value}.`.startsWith(`${path}.`) || `${path}.`.startsWith(`${value}.`));
  for (const row of table.values()) {
    if (!row.tag.startsWith("template")) continue;
    const { path: own, to, over, orderBy, when, expression } = row.props;
    const reads = [...expressionReads(when), ...expressionReads(expression)];
    if ([own, to, over, orderBy, optionPath(table, row), ...reads].some(related)) yield row;
  }
}

function objectRead(props: JsonObject, property: string, keys: readonly string[]): JsonValue {
  let value = Object.hasOwn(props, property) ? props[property] : undefined;
  for (const [depth, key] of keys.entries()) {
    if (!isJsonObject(value))
      return [depth, value === null ? "null" : Array.isArray(value) ? "array" : typeof value];
    value = Object.hasOwn(value, key) ? value[key] : undefined;
  }
  return value === undefined ? [] : [value];
}

function isObjectPath(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 24 &&
    value.every(
      (key: unknown) =>
        typeof key === "string" && key.length > 0 && key.length <= 64 && isSafeKey(key),
    )
  );
}

function read(table: Table, target: ActionRead): string {
  const row = table.get(target.node);
  if (row === undefined) return canonicalJson([]);
  if (target.templatePath !== undefined)
    return canonicalJson(
      [...templatePathRows(table, target.templatePath)]
        .map(({ id, props }) =>
          canonicalJson([
            id,
            ...["path", "to", "over", "orderBy", "when", "expression", "option"].map(
              (name) => props[name] ?? null,
            ),
          ]),
        )
        .sort(),
    );
  if (target.properties === true) return canonicalJson([row.tag, row.props]);
  if (target.next === true) {
    const siblings = table.get(row.parentId ?? "")?.children ?? [];
    return canonicalJson([row.parentId, siblings[siblings.indexOf(row.id) + 1] ?? null]);
  }
  const { property, objectPath } = target;
  if (property !== undefined && objectPath !== undefined)
    return canonicalJson([row.tag, objectRead(row.props, property, objectPath)]);
  return canonicalJson([
    row.tag,
    property === undefined
      ? row.children
      : Object.hasOwn(row.props, property)
        ? [row.props[property]]
        : [],
  ]);
}

export function captureActionGuards(table: Table, reads: readonly ActionRead[]): ActionGuard[] {
  return decodeActionGuards(reads.map((target) => ({ ...target, expected: read(table, target) })));
}

export function staleAction(table: Table, guards: readonly ActionGuard[]): boolean {
  return guards.some((guard) => read(table, guard) !== guard.expected);
}

/** Whether any read gives another result than it did in the earlier table. */
export function readsChanged(before: Table, after: Table, reads: readonly ActionRead[]): boolean {
  return reads.some((target) => read(before, target) !== read(after, target));
}

export function decodeActionGuards(value: unknown): ActionGuard[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_READS)
    throw new DecodeError("meta.guards", "expected 1–1024 action reads");
  let size = 0;
  return value.map((item: unknown, index) => {
    const at = `meta.guards[${index}]`;
    if (typeof item !== "object" || item === null || Array.isArray(item))
      throw new DecodeError(at, "expected action read");
    const raw = item as Record<string, unknown>;
    const { node, property, objectPath, templatePath, properties, next, expected } = raw;
    if (
      Object.keys(raw).some(
        (key) => !["node", "objectPath", "expected", ...SELECTORS].includes(key),
      ) ||
      SELECTORS.filter((key) => raw[key] !== undefined).length > 1 ||
      [properties, next].some((flag) => flag !== undefined && flag !== true) ||
      typeof node !== "string" ||
      node.length === 0 ||
      (property !== undefined && (typeof property !== "string" || property.length === 0)) ||
      (objectPath !== undefined && (property === undefined || !isObjectPath(objectPath))) ||
      (templatePath !== undefined &&
        (typeof templatePath !== "string" || templatePath.length === 0)) ||
      typeof expected !== "string"
    )
      throw new DecodeError(at, "invalid action read");
    size +=
      node.length +
      (property?.length ?? 0) +
      (templatePath?.length ?? 0) +
      expected.length +
      (objectPath?.reduce((sum, key) => sum + key.length, 0) ?? 0);
    if (size > MAX_BYTES) throw new DecodeError(at, "action read budget exceeded");
    return {
      node,
      ...(property === undefined ? {} : { property }),
      ...(objectPath === undefined ? {} : { objectPath: [...objectPath] }),
      ...(templatePath === undefined ? {} : { templatePath }),
      ...(properties === undefined ? {} : { properties: true }),
      ...(next === undefined ? {} : { next: true }),
      expected,
    };
  });
}

export interface GuardedAction {
  readonly policy: string;
  readonly guards: readonly ActionGuard[];
  readonly rules?: readonly string[];
}

export function decodeActionRules(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length > MAX_READS ||
    !value.every(
      (rule: unknown): rule is string =>
        typeof rule === "string" && rule.length > 0 && rule.length <= 128,
    )
  )
    throw new DecodeError("meta.rules", "expected bounded effect rule names");
  return [...value];
}

export function guardAuthoring(action: GuardedAction | undefined) {
  const guards = action === undefined ? undefined : decodeActionGuards(action.guards);
  const policy = action?.policy;
  const request =
    action === undefined
      ? {}
      : {
          policy: action.policy,
          guards: guards ?? [],
          ...(action.rules === undefined ? {} : { rules: decodeActionRules(action.rules) }),
        };
  return {
    request,
    check<T>(table: Table, build: T): T {
      if (
        action !== undefined &&
        (!policy || policy.length > 128 || guards === undefined || staleAction(table, guards))
      )
        throw new DecodeError("meta.guards", "invalid policy or stale action reads");
      return build;
    },
  };
}
