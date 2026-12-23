import { segments } from "./paths.ts";
import { ROUNDING_MODES } from "../core/decimal.ts";
import type { RoundingMode } from "../core/decimal.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { isJsonArray, isJsonObject } from "../core/types.ts";
import { TAGS, contractProblem, reject } from "./format.ts";

/** Reads one input. It contributes `type` and `contract` to the input like any other use. */
export interface TemplateRead {
  readonly read: string;
  /** `document` reads the document's own input. Otherwise the scope of the expression is read. */
  readonly from?: "document";
  readonly type?: "string" | "integer" | "boolean";
  readonly contract?: JsonObject;
}

type Pair = readonly [TemplateExpression, TemplateExpression];

/** Stored as JSON. Every expression has exactly one operator. */
export type TemplateExpression =
  | TemplateRead
  | { readonly value: string | number | boolean }
  | { readonly equals: Pair }
  | { readonly less: Pair }
  | { readonly atMost: Pair }
  | { readonly greater: Pair }
  | { readonly atLeast: Pair }
  | { readonly all: readonly TemplateExpression[] }
  | { readonly any: readonly TemplateExpression[] }
  | { readonly not: TemplateExpression }
  | { readonly add: readonly TemplateExpression[] }
  | { readonly subtract: Pair }
  | { readonly multiply: readonly TemplateExpression[] }
  /** A condition, the result while it holds and the result otherwise. */
  | { readonly if: readonly [TemplateExpression, TemplateExpression, TemplateExpression] }
  | { readonly round: TemplateExpression; readonly scale: number; readonly mode: RoundingMode }
  /** Adds up `of` for every item of the collection `sum`. Paths in `of` belong to the item. */
  | { readonly sum: string; readonly from?: "document"; readonly of: TemplateExpression };

export const COMPARISONS: Readonly<Record<string, (order: number) => boolean>> = {
  equals: (order) => order === 0,
  less: (order) => order < 0,
  atMost: (order) => order <= 0,
  greater: (order) => order > 0,
  atLeast: (order) => order >= 0,
};
/** Fewest and most operands of every operator that takes a list. */
const ARITY: Readonly<Record<string, readonly [number, number]>> = {
  ...Object.fromEntries([...Object.keys(COMPARISONS), "subtract"].map((name) => [name, [2, 2]])),
  all: [1, Infinity],
  any: [1, Infinity],
  not: [1, 1],
  add: [2, Infinity],
  multiply: [2, Infinity],
  if: [3, 3],
};
const OPERANDS = ["", "at least one operand", "two operands", "three operands"];
const MAX_DEPTH = 32;
const MAX_SCALE = 50;

/** A checked expression. */
export type Expression =
  | { readonly kind: "read"; readonly read: TemplateRead }
  | { readonly kind: "value"; readonly value: string | number | boolean }
  | {
      readonly kind: "operation";
      readonly operator: string;
      readonly operands: readonly Expression[];
    }
  | {
      readonly kind: "round";
      readonly operand: Expression;
      readonly scale: number;
      readonly mode: RoundingMode;
    }
  | {
      readonly kind: "sum";
      /** The collection. */
      readonly read: TemplateRead;
      readonly operand: Expression;
      /** The operand of each item, once the collection is known. See `bind`. */
      readonly items?: readonly Expression[];
    };

function checkPath(path: string, from: JsonValue | undefined, at: string): void {
  try {
    segments(path);
  } catch (error) {
    reject(at, contractProblem(error), path);
  }
  if (from !== undefined && from !== "document") reject(at, '"from" accepts only "document"', path);
}

function parseRead(raw: JsonObject, at: string): Expression {
  const { read, from, type, contract, ...extra } = raw;
  if (typeof read !== "string") return reject(at, '"read" needs a path');
  checkPath(read, from, at);
  const unknown = Object.keys(extra)[0];
  if (unknown !== undefined) reject(at, `"read" does not accept "${unknown}"`, read);
  if (type !== undefined && type !== "string" && type !== "integer" && type !== "boolean")
    reject(at, "an expression reads a string, integer or boolean", read);
  if (contract !== undefined && !isJsonObject(contract))
    reject(at, '"contract" must be an object', read);
  return {
    kind: "read",
    read: {
      read,
      ...(from === undefined ? {} : { from: "document" }),
      ...(type === undefined ? {} : { type }),
      ...(contract === undefined ? {} : { contract }),
    },
  };
}

function parseRound(raw: JsonObject, at: string, depth: number): Expression {
  const { round, scale, mode, ...extra } = raw;
  const unknown = Object.keys(extra)[0];
  if (unknown !== undefined) reject(at, `"round" does not accept "${unknown}"`);
  if (typeof scale !== "number" || !Number.isInteger(scale) || scale < 0 || scale > MAX_SCALE)
    return reject(at, `"round" needs a "scale" from 0 to ${MAX_SCALE}`);
  const known = ROUNDING_MODES.find((name) => name === mode);
  if (known === undefined)
    return reject(at, `"round" needs a "mode": ${ROUNDING_MODES.join(", ")}`);
  return {
    kind: "round",
    operand: parseExpression(round ?? null, at, depth + 1),
    scale,
    mode: known,
  };
}

function parseSum(raw: JsonObject, at: string, depth: number): Expression {
  const { sum, from, of: operand, ...extra } = raw;
  if (typeof sum !== "string") return reject(at, '"sum" needs the path of a collection');
  checkPath(sum, from, at);
  const unknown = Object.keys(extra)[0];
  if (unknown !== undefined) reject(at, `"sum" does not accept "${unknown}"`, sum);
  if (operand === undefined) return reject(at, '"sum" needs "of", the amount of one item', sum);
  return {
    kind: "sum",
    read: { read: sum, ...(from === undefined ? {} : { from: "document" }) },
    operand: parseExpression(operand, at, depth + 1),
  };
}

/** Check the shape of a stored expression. Types are checked when its inputs are known. */
export function parseExpression(raw: JsonValue, at: string, depth = 0): Expression {
  if (depth > MAX_DEPTH) reject(at, "the expression is nested too deeply");
  if (!isJsonObject(raw)) return reject(at, "an expression must be an object with one operator");
  if (raw["read"] !== undefined) return parseRead(raw, at);
  if (raw["round"] !== undefined) return parseRound(raw, at, depth);
  if (raw["sum"] !== undefined) return parseSum(raw, at, depth);
  const [entry, ...others] = Object.entries(raw);
  if (entry === undefined || others.length > 0)
    return reject(at, "an expression must be an object with one operator");
  const [operator, argument] = entry;
  if (operator === "value")
    return typeof argument === "string" ||
      typeof argument === "number" ||
      typeof argument === "boolean"
      ? { kind: "value", value: argument }
      : reject(at, '"value" must be text, a number or a boolean');
  const list = operator === "not" ? [argument] : argument;
  const arity = Object.hasOwn(ARITY, operator) ? ARITY[operator] : undefined;
  if (arity === undefined) return reject(at, `unknown operator "${operator}"`);
  const [least, most] = arity;
  if (!isJsonArray(list) || list.length < least || list.length > most)
    return reject(
      at,
      `"${operator}" needs ${least === 2 && most > 2 ? "at least " : ""}${OPERANDS[least] ?? ""}`,
    );
  const operands = list.map((item) => parseExpression(item, at, depth + 1));
  return { kind: "operation", operator, operands };
}

/** Reads of the expression's own scope and the document. Those of items follow once bound. */
export function readsOf(expression: Expression): readonly TemplateRead[] {
  switch (expression.kind) {
    case "read":
      return [expression.read];
    case "round":
      return readsOf(expression.operand);
    case "value":
      return [];
    case "operation":
      return expression.operands.flatMap(readsOf);
    case "sum": {
      const { read, operand, items } = expression;
      const inner =
        items?.flatMap(readsOf) ?? readsOf(operand).filter(({ from }) => from !== undefined);
      return [read, ...inner];
    }
  }
}

export function hasSum(expression: Expression): boolean {
  if (expression.kind === "round") return hasSum(expression.operand);
  return (
    expression.kind === "sum" ||
    (expression.kind === "operation" && expression.operands.some(hasSum))
  );
}

/** The property that stores an expression in rows of this kind. */
export function expressionProperty(tag: string): "when" | "expression" | undefined {
  return tag === TAGS.region ? "when" : tag === TAGS.computed ? "expression" : undefined;
}

/**
 * Rewrite the reads of a stored expression, except those of items. The path of a sum can change
 * too. Returns the same object when none changed.
 */
export function mapReads(raw: JsonValue, map: (read: TemplateRead) => TemplateRead): JsonValue {
  if (isJsonArray(raw)) {
    const items = raw.map((item) => mapReads(item, map));
    return items.some((item, index) => item !== raw[index]) ? items : raw;
  }
  if (!isJsonObject(raw)) return raw;
  if (raw["read"] !== undefined) return map(raw as unknown as TemplateRead) as unknown as JsonValue;
  const { sum, from, of: operand } = raw;
  if (typeof sum === "string" && operand !== undefined) {
    const { read } = map({ read: sum, ...(from === undefined ? {} : { from: "document" }) });
    const next = mapReads(operand, (item) => (item.from === undefined ? item : map(item)));
    return read === sum && next === operand ? raw : { ...raw, sum: read, of: next };
  }
  const entries = Object.entries(raw).map(([key, item]) => [key, mapReads(item, map)] as const);
  return entries.some(([key, item]) => item !== raw[key]) ? Object.fromEntries(entries) : raw;
}

/** Where the reads inside an expression look. `document` is the place of `from: "document"`. */
interface ItemReads<Place> {
  readonly document: Place;
  /** The items of the collection that `path` names at this place. */
  readonly enter: (place: Place, path: string) => Place;
  /** Rewrites a read of an item, or the path of a sum over a collection that items hold. */
  readonly map: (read: TemplateRead, place: Place) => TemplateRead;
}

/** Rewrite what the sums of a stored expression read from items. The counterpart of `mapReads`. */
export function mapItemReads<Place>(
  raw: JsonValue,
  own: Place,
  reads: ItemReads<Place>,
  inside = false,
): JsonValue {
  const visit = (item: JsonValue): JsonValue => mapItemReads(item, own, reads, inside);
  if (isJsonArray(raw)) {
    const items = raw.map(visit);
    return items.some((item, index) => item !== raw[index]) ? items : raw;
  }
  if (!isJsonObject(raw)) return raw;
  const { read, sum, from, of: operand } = raw;
  const map = (item: TemplateRead): TemplateRead =>
    inside && from === undefined ? reads.map(item, own) : item;
  if (read !== undefined) return map(raw as unknown as TemplateRead) as unknown as JsonValue;
  if (typeof sum === "string" && operand !== undefined) {
    const items = reads.enter(from === undefined ? own : reads.document, sum);
    const moved = map({ read: sum }).read;
    const next = mapItemReads(operand, items, reads, true);
    return moved === sum && next === operand ? raw : { ...raw, sum: moved, of: next };
  }
  const entries = Object.entries(raw).map(([key, item]) => [key, visit(item)] as const);
  return entries.some(([key, item]) => item !== raw[key]) ? Object.fromEntries(entries) : raw;
}
