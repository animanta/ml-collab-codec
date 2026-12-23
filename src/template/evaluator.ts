import {
  addDecimals,
  compareDecimals,
  formatDecimal,
  multiplyDecimals,
  parseDecimal,
  roundDecimal,
  subtractDecimals,
} from "../core/decimal.ts";
import type { Decimal } from "../core/decimal.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { isJsonArray } from "../core/types.ts";
import { COMPARISONS, hasSum, parseExpression, readsOf } from "./expression.ts";
import type { Expression, TemplateExpression, TemplateRead } from "./expression.ts";
import { reject } from "./format.ts";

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

const none = { sites: [], literal: false } as const;

function isDecimal(value: Term["value"]): value is Decimal {
  return typeof value === "object";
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

  /** Reads in the branch of an `if` that is not taken. They have no effect. */
  readonly skipped = new Set<TemplateRead>();

  term(expression: Expression): Term {
    if (expression.kind === "read") return this.read(expression.read);
    if (expression.kind === "value") return this.literal(expression.value);
    if (expression.kind === "round") {
      const term = this.exact("round", this.term(expression.operand));
      const { scale, mode } = expression;
      const value = isDecimal(term.value) ? roundDecimal(term.value, scale, mode) : undefined;
      return { ...none, type: "decimal", value, waiting: term.waiting, label: '"round"' };
    }
    if (expression.kind === "sum") return this.sum(expression);
    const { operator, operands } = expression;
    const terms = operands.map((operand) => this.term(operand));
    if (operator === "if") return this.choose(expression, terms);
    if (operator === "add" || operator === "subtract" || operator === "multiply")
      return this.arithmetic(operator, terms);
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
    if (type === undefined) return reject(at, `${path}: an expression needs a scalar input`, path);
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

  /** Arithmetic has no other use for text, so text written there is always a decimal. */
  private exact(operator: string, term: Term): Term {
    if (term.type === "integer" || term.type === "decimal") return term;
    const value =
      term.literal && typeof term.value === "string" ? parseDecimal(term.value) : undefined;
    if (value !== undefined) return { ...term, type: "decimal", value };
    return this.mismatch(
      `"${operator}" needs integers or decimals, not ${term.label} (${term.type})`,
      term,
    );
  }

  private arithmetic(operator: "add" | "subtract" | "multiply", operands: readonly Term[]): Term {
    const terms = operands.map((term) => this.exact(operator, term));
    const type = terms.every((term) => term.type === "integer") ? "integer" : "decimal";
    const values = terms.map(({ value }) => value).filter(isDecimal);
    const apply = { add: addDecimals, subtract: subtractDecimals, multiply: multiplyDecimals };
    const value = values.length === terms.length ? values.reduce(apply[operator]) : undefined;
    const waiting = terms.flatMap((term) => term.waiting);
    return { ...none, type, value, waiting, label: `"${operator}"` };
  }

  /** The operand gives the type, so an empty collection totals a typed zero. */
  private sum({ read, operand, items }: Extract<Expression, { kind: "sum" }>): Term {
    const { type } = this.exact("sum", this.term(operand));
    const label = '"sum"';
    if (items === undefined) return { ...none, type, value: undefined, waiting: [read], label };
    const terms = items.map((item) => this.exact("sum", this.term(item)));
    const values = terms.map(({ value }) => value).filter(isDecimal);
    const zero: Decimal = { units: 0n, scale: 0 };
    const value = values.length === terms.length ? values.reduce(addDecimals, zero) : undefined;
    return { ...none, type, value, waiting: terms.flatMap(({ waiting }) => waiting), label };
  }

  private choose(expression: Expression, terms: readonly Term[]): Term {
    const [test, x, y] = terms;
    if (test === undefined || x === undefined || y === undefined)
      return reject(this.at, '"if" needs three operands');
    if (test.type !== "boolean")
      this.mismatch(`"if" needs a condition, but ${test.label} is ${test.type}`, test);
    const [a, b] = [this.beside(x, y), this.beside(y, x)];
    const numeric = [a, b].every(({ type }) => type === "integer" || type === "decimal");
    if (!numeric && a.type !== b.type)
      this.mismatch(`"if" cannot give ${a.label} (${a.type}) or ${b.label} (${b.type})`, a, b);
    const type = a.type === b.type ? a.type : "decimal";
    const taken = test.value === undefined ? undefined : test.value === true ? a : b;
    if (taken !== undefined && expression.kind === "operation") {
      const [, then, otherwise] = expression.operands;
      const other = taken === a ? otherwise : then;
      if (other !== undefined) for (const read of readsOf(other)) this.skipped.add(read);
    }
    const waiting = (taken ?? test).waiting;
    return { ...none, type, value: taken?.value, waiting, label: '"if"' };
  }

  private result(value: boolean | undefined, terms: readonly Term[]): Term {
    const waiting = value === undefined ? terms.flatMap((term) => term.waiting) : [];
    return { ...none, type: "boolean", value, waiting, label: "a condition" };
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
      isDecimal(a.value) && isDecimal(b.value)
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

interface Evaluated<T> {
  readonly result: T;
  /** Reads that have no effect on the result. */
  readonly skipped: ReadonlySet<TemplateRead>;
}

type Lookup = (read: TemplateRead) => ConditionInput;

export function evaluate(
  expression: Expression,
  lookup: Lookup,
  at: string,
): Evaluated<ConditionResult> {
  const evaluator = new Evaluator(lookup, at);
  const term = evaluator.term(expression);
  const { skipped } = evaluator;
  if (term.type !== "boolean")
    reject([at, ...term.sites], `${term.label} is ${term.type}, not a condition`, term.path);
  if (term.value === undefined)
    return { result: { state: "pending", waitingFor: term.waiting }, skipped };
  return { result: { state: term.value === true ? "met" : "unmet", waitingFor: [] }, skipped };
}

const CONTRACTS: Readonly<Record<TermType, JsonObject>> = {
  boolean: { type: "boolean" },
  integer: { type: "integer" },
  decimal: { type: "string", "x-decimal": true },
  text: { type: "string" },
};

export interface ComputedResult {
  /** The type of the result, known before any input is answered. */
  readonly contract: JsonObject;
  /** Absent while an input that the result depends on is unknown. */
  readonly value?: string | number | boolean;
  readonly waitingFor: readonly TemplateRead[];
}

export function compute(
  expression: Expression,
  lookup: Lookup,
  at: string,
): Evaluated<ComputedResult> {
  const evaluator = new Evaluator(lookup, at);
  const { type, value, waiting } = evaluator.term(expression);
  const { skipped } = evaluator;
  const contract = CONTRACTS[type];
  if (value === undefined) return { result: { contract, waitingFor: waiting }, skipped };
  return { result: { contract, value: stored(type, value, at), waitingFor: [] }, skipped };
}

/** The JSON form of a result. A decimal keeps the scale that the expression gives it. */
function stored(type: TermType, value: boolean | string | Decimal, at: string) {
  if (!isDecimal(value)) return value;
  if (type === "integer") {
    const whole = Number(value.units);
    return Number.isSafeInteger(whole)
      ? whole
      : reject(at, `${value.units} is outside the range of exact integers`);
  }
  const text = formatDecimal(value);
  return parseDecimal(text) === undefined
    ? reject(at, "the result has more digits than an exact decimal can hold. Round it")
    : text;
}

function parseAlone(expression: TemplateExpression, at: string): Expression {
  const parsed = parseExpression(expression as JsonValue, at);
  return hasSum(parsed) ? reject(at, '"sum" needs the items of a document') : parsed;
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
  return evaluate(parseAlone(condition, "condition"), lookup, "condition").result;
}

/** Compute a value over facts that the host supplies, under the same rules. */
export function computeValue(
  expression: TemplateExpression,
  lookup: (read: TemplateRead) => ConditionInput,
): ComputedResult {
  return compute(parseAlone(expression, "expression"), lookup, "expression").result;
}
