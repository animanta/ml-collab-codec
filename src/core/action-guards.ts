import { canonicalJson, DecodeError } from "./change-codec.ts";
import { isSafeKey } from "./json-path.ts";
import { isJsonArray, isJsonObject, type JsonObject, type JsonValue } from "./types.ts";
import type { Table, TableNode } from "./table.ts";

export interface ActionRead {
  readonly node: string;
  /** A top-level property. Omitting both selectors reads the node's ordered children. */
  readonly property?: string;
  /** Nested object keys relative to property, with ancestor shape checks. */
  readonly objectPath?: readonly string[];
  /** The set of occurrences of this definition in the specified scope. */
  readonly occurrenceScope?: string;
  /** Every template element whose path equals, contains or belongs to this dotted path. */
  readonly templatePath?: string;
}

export interface ActionGuard extends ActionRead {
  readonly expected: string;
}

export const COMPOSITION_RENAME_POLICY = "composition.rename/1";

const MAX_READS = 1024;
const MAX_BYTES = 256_000;

export function* compositionOccurrences(
  table: Table,
  definition: string,
  scope: string,
): IterableIterator<TableNode> {
  for (const row of table.values())
    if (
      row.tag === "compositionOccurrence" &&
      row.props["definition"] === definition &&
      row.props["scope"] === scope
    )
      yield row;
}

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
    const { path: own, to, over, when, expression } = row.props;
    const reads = [...expressionReads(when), ...expressionReads(expression)];
    if ([own, to, over, optionPath(table, row), ...reads].some(related)) yield row;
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
  if (target.occurrenceScope !== undefined)
    return canonicalJson([
      row.tag,
      [...compositionOccurrences(table, target.node, target.occurrenceScope)]
        .map(({ id }) => id)
        .sort(),
    ]);
  if (target.templatePath !== undefined)
    return canonicalJson(
      [...templatePathRows(table, target.templatePath)]
        .map(({ id, props }) =>
          canonicalJson([
            id,
            ...["path", "to", "over", "when", "expression", "option"].map(
              (name) => props[name] ?? null,
            ),
          ]),
        )
        .sort(),
    );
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

export function staleAction(
  table: Table,
  guards: readonly ActionGuard[],
  policy: string | undefined,
): boolean {
  if (
    policy === COMPOSITION_RENAME_POLICY &&
    !guards.some((guard) => guard.occurrenceScope !== undefined)
  )
    return true;
  return guards.some((guard) => read(table, guard) !== guard.expected);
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
    const { node, property, objectPath, occurrenceScope, templatePath, expected } = raw;
    if (
      Object.keys(raw).some(
        (key) =>
          ![
            "node",
            "property",
            "objectPath",
            "occurrenceScope",
            "templatePath",
            "expected",
          ].includes(key),
      ) ||
      typeof node !== "string" ||
      node.length === 0 ||
      (property !== undefined && (typeof property !== "string" || property.length === 0)) ||
      (objectPath !== undefined && (property === undefined || !isObjectPath(objectPath))) ||
      (occurrenceScope !== undefined &&
        (typeof occurrenceScope !== "string" ||
          occurrenceScope.length === 0 ||
          property !== undefined)) ||
      (templatePath !== undefined &&
        (typeof templatePath !== "string" ||
          templatePath.length === 0 ||
          property !== undefined ||
          occurrenceScope !== undefined)) ||
      typeof expected !== "string"
    )
      throw new DecodeError(at, "invalid action read");
    size +=
      node.length +
      (property?.length ?? 0) +
      (occurrenceScope?.length ?? 0) +
      (templatePath?.length ?? 0) +
      expected.length +
      (objectPath?.reduce((sum, key) => sum + key.length, 0) ?? 0);
    if (size > MAX_BYTES) throw new DecodeError(at, "action read budget exceeded");
    return {
      node,
      ...(property === undefined ? {} : { property }),
      ...(objectPath === undefined ? {} : { objectPath: [...objectPath] }),
      ...(occurrenceScope === undefined ? {} : { occurrenceScope }),
      ...(templatePath === undefined ? {} : { templatePath }),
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
        (!policy ||
          policy.length > 128 ||
          guards === undefined ||
          staleAction(table, guards, policy))
      )
        throw new DecodeError("meta.guards", "invalid policy or stale action reads");
      return build;
    },
  };
}
