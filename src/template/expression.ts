import { segments } from "../composition/native.ts";
import { compareDecimals, parseDecimal } from "../core/decimal.ts";
import type { Decimal } from "../core/decimal.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { isJsonArray, isJsonObject } from "../core/types.ts";
import { contractProblem, reject } from "./format.ts";

/** Reads one input. It contributes `type` and `contract` to the input like any other use. */
export interface TemplateRead {
  readonly read: string;
  /** `document` reads the document's own input. Otherwise the scope of the condition is read. */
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
  | { readonly not: TemplateExpression };

const COMPARISONS: Readonly<Record<string, (order: number) => boolean>> = {
  equals: (order) => order === 0,
  less: (order) => order < 0,
  atMost: (order) => order <= 0,
  greater: (order) => order > 0,
  atLeast: (order) => order >= 0,
};
const MAX_DEPTH = 32;

/** A checked expression. */
export type Expression =
  | { readonly kind: "read"; readonly read: TemplateRead }
  | { readonly kind: "value"; readonly value: string | number | boolean }
  | {
      readonly kind: "operation";
      readonly operator: string;
      readonly operands: readonly Expression[];
    };

function parseRead(raw: JsonObject, at: string): Expression {
  const { read, from, type, contract, ...extra } = raw;
  if (typeof read !== "string") return reject(at, '"read" needs a path');
  try {
    segments(read);
  } catch (error) {
    reject(at, contractProblem(error), read);
  }
  const unknown = Object.keys(extra)[0];
  if (unknown !== undefined) reject(at, `"read" does not accept "${unknown}"`, read);
  if (from !== undefined && from !== "document") reject(at, '"from" accepts only "document"', read);
  if (type !== undefined && type !== "string" && type !== "integer" && type !== "boolean")
    reject(at, "a condition reads a string, integer or boolean", read);
  if (contract !== undefined && !isJsonObject(contract))
    reject(at, '"contract" must be an object', read);
  return {
    kind: "read",
    read: {
      read,
      ...(from === undefined ? {} : { from }),
      ...(type === undefined ? {} : { type }),
      ...(contract === undefined ? {} : { contract }),
    },
  };
}

/** Check the shape of a stored expression. Types are checked when its inputs are known. */
export function parseExpression(raw: JsonValue, at: string, depth = 0): Expression {
  if (depth > MAX_DEPTH) reject(at, "the condition is nested too deeply");
  if (!isJsonObject(raw)) return reject(at, "an expression must be an object with one operator");
  if (raw["read"] !== undefined) return parseRead(raw, at);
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
  const compares = Object.hasOwn(COMPARISONS, operator);
  if (!compares && !["all", "any", "not"].includes(operator))
    reject(at, `unknown operator "${operator}"`);
  if (!isJsonArray(list) || (compares ? list.length !== 2 : list.length === 0))
    return reject(at, `"${operator}" needs ${compares ? "two operands" : "at least one operand"}`);
  const operands = list.map((item) => parseExpression(item, at, depth + 1));
  return { kind: "operation", operator, operands };
}

export function readsOf(expression: Expression): readonly TemplateRead[] {
  if (expression.kind === "read") return [expression.read];
  return expression.kind === "value" ? [] : expression.operands.flatMap(readsOf);
}

/** Rewrite the reads of a stored condition. Returns the same object when none changed. */
export function mapReads(raw: JsonValue, map: (read: TemplateRead) => TemplateRead): JsonValue {
  if (isJsonArray(raw)) {
    const items = raw.map((item) => mapReads(item, map));
    return items.some((item, index) => item !== raw[index]) ? items : raw;
  }
  if (!isJsonObject(raw)) return raw;
  if (raw["read"] !== undefined) return map(raw as unknown as TemplateRead) as unknown as JsonValue;
  const entries = Object.entries(raw).map(([key, item]) => [key, mapReads(item, map)] as const);
  return entries.some(([key, item]) => item !== raw[key]) ? Object.fromEntries(entries) : raw;
}

/** What an evaluator knows about an input. A missing value is unknown, not false. */
export interface ConditionInput {
  /** JSON Schema facts that give the input its type, without references. */
  readonly contract: JsonObject;
  readonly value?: JsonValue;
  /** Elements to name beside the condition when the input does not fit it. */
  readonly sites?: readonly string[];
}

export interface ConditionResult {
  /** `pending` while the result still depends on an unknown input. */
  readonly state: "met" | "unmet" | "pending";
  /** The unknown inputs that keep the result pending. */
  readonly waitingFor: readonly TemplateRead[];
}

type TermType = "boolean" | "integer" | "decimal" | "text";

interface Term {
  readonly type: TermType;
  readonly value: boolean | string | Decimal | undefined;
  readonly waiting: readonly TemplateRead[];
  /** Named in diagnostics. */
  readonly label: string;
  readonly path?: string;
  readonly sites: readonly string[];
  readonly literal: boolean;
}

function scalarType(value: JsonValue | undefined): TermType | undefined {
  if (typeof value === "string") return "text";
  if (typeof value === "boolean") return "boolean";
  return Number.isInteger(value) ? "integer" : undefined;
}

function contractType(contract: JsonObject): TermType | "number" | undefined {
  const { type } = contract;
  if (type === "string") return contract["x-decimal"] === true ? "decimal" : "text";
  if (type === "integer" || type === "boolean" || type === "number") return type;
  if (type !== undefined) return undefined;
  const { const: fixed, enum: choices } = contract;
  const known = fixed !== undefined ? [fixed] : isJsonArray(choices) ? choices : [];
  const [first, ...others] = new Set(known.map(scalarType));
  return others.length === 0 ? first : undefined;
}

function scalar(type: TermType, value: JsonValue): Term["value"] {
  switch (type) {
    case "boolean":
      return typeof value === "boolean" ? value : undefined;
    case "text":
      return typeof value === "string" ? value : undefined;
    case "decimal":
      return typeof value === "string" ? parseDecimal(value) : undefined;
    case "integer":
      return typeof value === "number" && Number.isSafeInteger(value)
        ? { units: BigInt(value), scale: 0 }
        : undefined;
  }
}

class Evaluator {
  constructor(
    private readonly lookup: (read: TemplateRead) => ConditionInput,
    private readonly at: string,
  ) {}

  term(expression: Expression): Term {
    if (expression.kind === "read") return this.read(expression.read);
    if (expression.kind === "value") return this.literal(expression.value);
    const { operator, operands } = expression;
    const terms = operands.map((operand) => this.term(operand));
    const test = Object.hasOwn(COMPARISONS, operator) ? COMPARISONS[operator] : undefined;
    const [a, b] = terms;
    return test !== undefined && a !== undefined && b !== undefined
      ? this.compare(operator, test, a, b)
      : this.logic(operator, terms);
  }

  private read(read: TemplateRead): Term {
    const { contract, value, sites = [] } = this.lookup(read);
    const path = read.read;
    const at = [this.at, ...sites];
    const type = contractType(contract);
    // The contract decides. Judging the value instead would accept 10 and refuse 10.5 later.
    if (type === "number")
      reject(
        at,
        `${path}: a number may hold a fraction, which has no exact value. Declare an integer, or a string with "x-decimal"`,
        path,
      );
    if (type === undefined) return reject(at, `${path}: a condition needs a scalar input`, path);
    const known = value === undefined ? undefined : scalar(type, value);
    if (value !== undefined && known === undefined)
      reject(
        at,
        type === "integer" && Number.isInteger(value)
          ? `${path}: ${JSON.stringify(value)} is outside the range of exact integers`
          : `${path}: ${JSON.stringify(value)} is not a valid ${type} value`,
        path,
      );
    const waiting = known === undefined ? [read] : [];
    return { type, value: known, waiting, label: path, path, sites, literal: false };
  }

  private literal(value: string | number | boolean): Term {
    const type = scalarType(value);
    const known = type === undefined ? undefined : scalar(type, value);
    if (type === undefined || known === undefined)
      return reject(this.at, `${String(value)} is not an exact integer. Write a fraction as text`);
    const label = JSON.stringify(value);
    return { type, value: known, waiting: [], label, sites: [], literal: true };
  }

  private result(value: boolean | undefined, terms: readonly Term[]): Term {
    const waiting = value === undefined ? terms.flatMap((term) => term.waiting) : [];
    return { type: "boolean", value, waiting, label: "a condition", sites: [], literal: false };
  }

  /** Text written in a condition is a decimal only beside a decimal input. */
  private beside(term: Term, other: Term): Term {
    if (!term.literal || term.type !== "text" || other.type !== "decimal") return term;
    const value = typeof term.value === "string" ? parseDecimal(term.value) : undefined;
    if (value === undefined) return this.mismatch(`${term.label} is not an exact decimal`, other);
    return { ...term, type: "decimal", value };
  }

  private mismatch(message: string, ...terms: readonly Term[]): never {
    const path = terms.find((term) => term.path !== undefined)?.path;
    return reject([...new Set([this.at, ...terms.flatMap(({ sites }) => sites)])], message, path);
  }

  private compare(operator: string, test: (order: number) => boolean, x: Term, y: Term): Term {
    const [a, b] = [this.beside(x, y), this.beside(y, x)];
    const numeric = [a, b].every(({ type }) => type === "integer" || type === "decimal");
    if (!numeric && a.type !== b.type)
      this.mismatch(`cannot compare ${a.label} (${a.type}) with ${b.label} (${b.type})`, a, b);
    if (!numeric && operator !== "equals")
      this.mismatch(`"${operator}" needs integers or decimals, not ${a.type}`, a, b);
    if (a.value === undefined || b.value === undefined) return this.result(undefined, [a, b]);
    const order =
      typeof a.value === "object" && typeof b.value === "object"
        ? compareDecimals(a.value, b.value)
        : Number(a.value !== b.value);
    return this.result(test(order), [a, b]);
  }

  /** An operand that settles the result leaves the unknown ones without effect. */
  private logic(operator: string, terms: readonly Term[]): Term {
    for (const term of terms)
      if (term.type !== "boolean")
        this.mismatch(`"${operator}" needs conditions, but ${term.label} is ${term.type}`, term);
    const values = terms.map(({ value }) => value);
    if (operator === "not")
      return this.result(values[0] === undefined ? undefined : values[0] === false, terms);
    const settles = operator === "any";
    if (values.includes(settles)) return this.result(settles, terms);
    return this.result(values.includes(undefined) ? undefined : !settles, terms);
  }
}

export function evaluate(
  expression: Expression,
  lookup: (read: TemplateRead) => ConditionInput,
  at: string,
): ConditionResult {
  const term = new Evaluator(lookup, at).term(expression);
  if (term.type !== "boolean")
    reject([at, ...term.sites], `${term.label} is ${term.type}, not a condition`, term.path);
  if (term.value === undefined) return { state: "pending", waitingFor: term.waiting };
  return { state: term.value === true ? "met" : "unmet", waitingFor: [] };
}

/**
 * Evaluate a condition over facts that the host supplies, for example a measured duration.
 * Nothing is read from or written to a document. A condition that does not fit its inputs
 * throws a `TemplateError`, even while the inputs are unknown.
 */
export function evaluateCondition(
  condition: TemplateExpression,
  lookup: (read: TemplateRead) => ConditionInput,
): ConditionResult {
  return evaluate(parseExpression(condition as JsonValue, "condition"), lookup, "condition");
}
