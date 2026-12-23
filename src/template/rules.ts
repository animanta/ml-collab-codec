import type { JsonValue } from "../core/types.ts";
import { compute, evaluate } from "./evaluator.ts";
import type { ConditionInput, ConditionResult } from "./evaluator.ts";
import type { Expression, TemplateRead } from "./expression.ts";
import type { Interface } from "./interface.ts";

export interface Input {
  /** Scope of the template that owns the path. */
  readonly instance: readonly string[];
  readonly path: string;
  /** The shown item that it belongs to, when an expression goes through all items. */
  readonly of?: object;
}

/** What an expression inside a template reads once its content has been compared. */
export type Target =
  /** An input that the content may supply. */
  | ({ readonly kind: "input" } & Input)
  /** An input of the document around the template. */
  | { readonly kind: "document"; readonly path: string }
  /** Another computed value. */
  | {
      readonly kind: "computed";
      readonly rule: Rule;
      readonly input?: Input;
      /** What is known where the value belongs, unless that is where it is read. */
      readonly known?: Known;
    }
  /** The template itself decides it, or leaves it open for good. */
  | { readonly kind: "fixed"; readonly value?: JsonValue };

/** One item of a collection that an expression adds up. */
export interface Fields {
  readonly read: (path: string) => { readonly value?: JsonValue; readonly target: Target };
  readonly items: (path: string) => readonly Fields[] | undefined;
}

/** A condition or computed value together with the scopes that its reads belong to. */
export interface Rule {
  /** The stored region or computed value. */
  readonly at: string;
  readonly expression: Expression;
  readonly read: (read: TemplateRead) => {
    readonly target: Target;
    readonly fact: ConditionInput;
  };
  readonly collection: (read: TemplateRead) => {
    readonly target: Target;
    readonly model: Interface | undefined;
    /** Items that belong to the template itself. */
    readonly items?: readonly Fields[];
  };
  readonly declared: (model: Interface, read: TemplateRead) => ConditionInput;
}

/** Values known so far. */
export interface Known {
  readonly input: (input: Input) => JsonValue | undefined;
  readonly document: (path: string) => JsonValue | undefined;
  readonly items: (input: Input) => readonly Fields[] | undefined;
}

interface ItemPlace {
  readonly model: Interface | undefined;
  readonly fields?: Fields;
}

/** An expression with one operand for each known item of its sums, and every fact it reads. */
class Prepared {
  readonly expression: Expression;
  private readonly facts = new Map<TemplateRead, ConditionInput>();
  private readonly targets = new Map<TemplateRead, Target>();

  constructor(
    private readonly rule: Rule,
    private readonly known: Known,
  ) {
    this.expression = this.visit(rule.expression);
  }

  readonly lookup = (read: TemplateRead): ConditionInput =>
    this.facts.get(read) ?? { contract: {} };

  target(read: TemplateRead): Target {
    return this.targets.get(read) ?? { kind: "fixed" };
  }

  inputs(): Input[] {
    return [...this.targets].flatMap(([read, target]) =>
      target.kind === "input" && this.facts.get(read)?.value !== undefined ? [target] : [],
    );
  }

  private place(read: TemplateRead, target: Target, fact: ConditionInput): TemplateRead {
    const copy = { ...read };
    this.targets.set(copy, target);
    this.facts.set(copy, fact);
    return copy;
  }

  private read(read: TemplateRead, near: ItemPlace | undefined): TemplateRead {
    if (near === undefined || read.from !== undefined) {
      const { target, fact } = this.rule.read(read);
      const { value: _own, ...input } = fact;
      const value = valueOf(target, this.known);
      return this.place(read, target, value === undefined ? input : { ...input, value });
    }
    const { value: _own, ...input } =
      near.model === undefined ? { contract: {} } : this.rule.declared(near.model, read);
    const { target, value } = near.fields?.read(read.read) ?? { target: { kind: "fixed" } };
    return this.place(read, target, value === undefined ? input : { ...input, value });
  }

  private visit(item: Expression, near?: ItemPlace): Expression {
    switch (item.kind) {
      case "value":
        return item;
      case "read":
        return { ...item, read: this.read(item.read, near) };
      case "round":
        return { ...item, operand: this.visit(item.operand, near) };
      case "operation":
        return { ...item, operands: item.operands.map((operand) => this.visit(operand, near)) };
      case "sum": {
        const { model, items, target } = this.collection(item.read, near);
        const { items: _items, ...sum } = item;
        return {
          ...sum,
          read: this.place(item.read, target, { contract: {} }),
          operand: this.visit(item.operand, { model }),
          ...(items === undefined
            ? {}
            : { items: items.map((fields) => this.visit(item.operand, { model, fields })) }),
        };
      }
    }
  }

  private collection(read: TemplateRead, near: ItemPlace | undefined) {
    if (near === undefined || read.from !== undefined) {
      const { target, model, items } = this.rule.collection(read);
      return { target, model, items: target.kind === "input" ? this.known.items(target) : items };
    }
    return {
      target: near.fields?.read(read.read).target ?? { kind: "fixed" as const },
      model: near.model?.collections.get(read.read)?.model,
      items: near.fields?.items(read.read),
    };
  }
}

function valueOf(target: Target, known: Known): JsonValue | undefined {
  switch (target.kind) {
    case "input":
      return known.input(target);
    case "document":
      return known.document(target.path);
    case "fixed":
      return target.value;
    case "computed":
      // The content shows the result even where the inputs stay unknown.
      return (
        computed(target.rule, target.known ?? known).value ??
        (target.input === undefined ? undefined : known.input(target.input))
      );
  }
}

/** The inputs behind reads, without the computed values between them. */
function behind(targets: readonly Target[], known: Known): Target[] {
  return targets.flatMap((target) =>
    target.kind === "computed" ? computed(target.rule, target.known ?? known).waiting : [target],
  );
}

/** The value a rule gives, and the unknown inputs that keep it open. */
export function computed(rule: Rule, known: Known) {
  const ready = new Prepared(rule, known);
  const { value, waitingFor } = compute(ready.expression, ready.lookup, rule.at).result;
  const waiting = behind(
    waitingFor.map((read) => ready.target(read)),
    known,
  );
  return { ...(value === undefined ? {} : { value }), waiting };
}

export interface Decision {
  readonly state: ConditionResult["state"];
  /** Inputs with a value that the condition reads. */
  readonly reads: readonly Input[];
  readonly waiting: readonly Target[];
}

/** Whether a condition holds, and the unknown inputs that keep it open. */
export function decide(rule: Rule, known: Known): Decision {
  const ready = new Prepared(rule, known);
  const { state, waitingFor } = evaluate(ready.expression, ready.lookup, rule.at).result;
  const waiting = behind(
    waitingFor.map((read) => ready.target(read)),
    known,
  );
  return { state, waiting, reads: ready.inputs() };
}

/**
 * Values that follow from a condition whose result is known. Only an equality or a boolean names a
 * value. A limit such as "more than 10000" constrains its input and supplies nothing.
 */
export function implied(
  rule: Rule,
  holds: boolean,
  known: Known,
): (Input & { readonly value: JsonValue })[] {
  const ready = new Prepared(rule, known);
  const value = (expression: Expression): JsonValue | undefined =>
    compute(expression, ready.lookup, rule.at).result.value;
  const give = (expression: Expression, result: JsonValue) => {
    if (expression.kind !== "read") return [];
    const target = ready.target(expression.read);
    return target.kind === "input" && valueOf(target, known) === undefined
      ? [{ instance: target.instance, path: target.path, value: result }]
      : [];
  };
  const follow = (expression: Expression, result: boolean): ReturnType<typeof give> => {
    if (expression.kind === "read") return give(expression, result);
    if (expression.kind !== "operation") return [];
    const { operator, operands } = expression;
    const [first, second] = operands;
    if (operator === "not") return first === undefined ? [] : follow(first, !result);
    if (operator === "all" || operator === "any") {
      if (result === (operator === "all")) return operands.flatMap((item) => follow(item, result));
      // One operand gives the result. It is known which one only if the others are settled.
      const open = operands.filter((item) => value(item) === undefined);
      const settled = operands.some((item) => value(item) === result);
      const [only] = open;
      return settled || open.length !== 1 || only === undefined ? [] : follow(only, result);
    }
    if (operator !== "equals" || first === undefined || second === undefined) return [];
    return (
      [
        [first, second],
        [second, first],
      ] as const
    ).flatMap(([open, other]) => {
      if (open.kind !== "read") return [];
      const same = value(other);
      // An exact decimal has several spellings, so equality does not say which one is meant.
      if (same === undefined || ready.lookup(open.read).contract["x-decimal"] === true) return [];
      return result ? give(open, same) : typeof same === "boolean" ? give(open, !same) : [];
    });
  };
  return follow(ready.expression, holds);
}
