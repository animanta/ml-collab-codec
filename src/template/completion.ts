import { readPath, segments } from "../composition/native.ts";
import type { TableNode } from "../core/table.ts";
import type { JsonValue } from "../core/types.ts";
import { effectiveValues } from "./answers.ts";
import { checkSelection, settledOptions } from "./choice.ts";
import { overlaps, refuseCycle } from "./computed.ts";
import type { ComputedRow } from "./computed.ts";
import { compute, evaluate } from "./evaluator.ts";
import type { ConditionInput, ConditionResult } from "./evaluator.ts";
import type { Expression, TemplateRead } from "./expression.ts";
import { reject, within } from "./format.ts";
import type { Interfaces, Rules } from "./infer.ts";
import { inputsOf } from "./inputs.ts";
import type { Link } from "./inputs.ts";
import { omit, withoutUnavailable } from "./owners.ts";
import { bind } from "./reach.ts";
import type { Bound } from "./reach.ts";
import { sourcesOf } from "./resolved.ts";
import type { Resolved, Sources } from "./resolved.ts";
import type { ScopeReader } from "./scope.ts";

interface ConditionState extends Sources {
  readonly state: ConditionResult["state"];
}

/** A scope whose computed values are still being found. */
interface Unfinished {
  readonly left: Set<ComputedRow>;
  readonly choices: readonly TableNode[];
  readonly links: readonly Link[];
  /** Whether `values` lacks a value that was computed since. */
  stale: boolean;
  readonly update: () => void;
}

/** Completes scopes that have their answers: computed values, selection checks and conditions. */
export class Completion {
  private readonly unfinished = new Map<Resolved, Unfinished>();
  private readonly active: { readonly scope: Resolved; readonly item: ComputedRow }[] = [];

  constructor(
    private readonly reader: ScopeReader,
    private readonly interfaces: Interfaces,
  ) {}

  /** Forget scopes that an earlier refusal left behind. */
  start(): void {
    this.unfinished.clear();
    this.active.length = 0;
  }

  /** Find the values that follow from the answers alone. Computed ones stay unknown until then. */
  open(self: Resolved, { choices, computed }: Rules, links: readonly Link[]): void {
    const settled = new Map<string, { readonly value: JsonValue; readonly at: string }>();
    const left = new Set(computed.flat());
    const update = (): void => {
      const values = effectiveValues(self.model, new Map([...self.supplied, ...settled]));
      // A default must not stand in for a computed value that is still unknown.
      self.values = withoutUnavailable(
        computed.flat().reduce((rest, { path }) => {
          const known = self.computations.get(path)?.value !== undefined;
          return known ? rest : omit(rest, segments(path));
        }, values),
        self.owners,
      );
    };
    update();
    for (const row of choices)
      for (const path of settledOptions(this.reader.table, row, self.values))
        settled.set(path, { value: false, at: row.id });
    if (settled.size > 0) update();
    this.unfinished.set(self, { left, choices, links, update, stale: false });
  }

  /** Compute the values of a scope and its items, which can read each other. */
  finish(): void {
    for (const [scope, { left }] of this.unfinished)
      for (const item of [...left]) this.compute(scope, item);
    for (const [scope, { choices, links }] of this.unfinished) {
      this.refresh(scope);
      for (const row of choices)
        checkSelection(this.reader.table, row, scope.values, (path) =>
          [...scope.supplied].flatMap(([key, { at }]) => (overlaps(key, path) ? [at] : [])),
        );
      scope.inputs = inputsOf(scope, links);
    }
  }

  private refresh(scope: Resolved): void {
    const state = this.unfinished.get(scope);
    if (state?.stale !== true) return;
    state.stale = false;
    state.update();
  }

  private compute(scope: Resolved, item: ComputedRow): void {
    const state = this.unfinished.get(scope);
    if (state?.left.delete(item) !== true) return;
    this.active.push({ scope, item });
    const bound = this.bind(item.expression, scope);
    const read = [...bound.places].flatMap(([{ read: path }, place]) =>
      place.scope === undefined ? [] : [{ scope: place.scope, path }],
    );
    for (const source of read) this.demand(source.scope, source.path);
    for (const source of read) this.refresh(source.scope);
    const { row, path } = item;
    const { result, skipped } = compute(bound.expression, this.lookup(bound), row.id);
    const { value } = result;
    scope.computations.set(path, {
      row: row.id,
      path,
      value,
      ...sourcesOf(bound, result, skipped),
    });
    if (value !== undefined) scope.supplied.set(path, { value, at: row.id });
    state.stale ||= value !== undefined;
    this.active.pop();
  }

  /** Compute what a path needs first. */
  private demand(scope: Resolved, path: string): void {
    const at = this.active.findIndex(
      (active) => active.scope === scope && overlaps(active.item.path, path),
    );
    if (at >= 0) refuseCycle(this.active.slice(at).map(({ item }) => item));
    for (const item of this.unfinished.get(scope)?.left ?? [])
      if (overlaps(item.path, path)) this.compute(scope, item);
  }

  private bind(expression: Expression, scope: Resolved, base = scope.base): Bound {
    return bind(expression, { model: scope.model, scope }, () => ({
      model: base.model,
      scope: base,
    }));
  }

  private lookup({ places }: Bound): (read: TemplateRead) => ConditionInput {
    return (read) => {
      const { model, scope } = places.get(read) ?? reject(read.read, "unknown input", read.read);
      return scope === undefined ? this.interfaces.declared(model, read) : this.fact(read, scope);
    };
  }

  /** Whether a region is shown in a scope, or undefined without a condition. */
  condition(region: string, scope: Resolved, base = scope.base): ConditionState | undefined {
    const expression = this.reader.expression(region);
    if (expression === undefined) return undefined;
    const bound = this.bind(expression, scope, base);
    const { result, skipped } = evaluate(bound.expression, this.lookup(bound), region);
    return { state: result.state, ...sourcesOf(bound, result, skipped) };
  }

  fact(read: TemplateRead, { item, links, outer, model, values }: Resolved): ConditionInput {
    const link = links.find(({ path }) => within(read.read, path));
    if (item !== undefined && link !== undefined && outer !== undefined)
      return this.fact({ read: link.to + read.read.slice(link.path.length) }, outer);
    const value = readPath(values, read.read);
    return { ...this.interfaces.declared(model, read), ...(value === undefined ? {} : { value }) };
  }
}
