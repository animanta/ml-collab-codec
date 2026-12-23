import { readPath } from "../composition/native.ts";
import { canonicalJson } from "../core/change-codec.ts";
import type { SchemaProfile } from "../core/schema.ts";
import { ROOT_ID, makeRow } from "../core/table.ts";
import type { Table } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { effectiveValues, readScalar } from "./answers.ts";
import { TAGS, TemplateError, reject } from "./format.ts";
import { contractAt } from "./interface.ts";
import type { Interface } from "./interface.ts";
import { isIsolated, isolation } from "./isolation.ts";
import { Interfaces } from "./infer.ts";
import { Resolver } from "./resolve.ts";
import { evaluate } from "./evaluator.ts";
import { hasSum } from "./expression.ts";
import type { ConditionResult } from "./evaluator.ts";
import { ScopeReader } from "./scope.ts";
import type { Contribution } from "./contribution.ts";
import { SequenceReader } from "./sequence.ts";
import type { Blank, Element, Hole, Sequence } from "./units.ts";

/** Fixed text that a template shows between its variables and elements. */
interface Fixed {
  readonly kind: "text";
  readonly points: readonly string[];
  /** Unit of the first code point, which leads back to the stored run. */
  readonly start: number;
}

export type PatternUnit = Fixed | Hole | Element | Blank;

type Reading = { readonly value: JsonValue } | { readonly problem: string };

const PATTERN_ID = "$pattern";

/** A region or whole document prepared for repeated matching. Its own answers play no part. */
export class Pattern {
  readonly model: Interface;
  readonly contributions: readonly Contribution[];
  /** The root element of a whole document. */
  readonly root: Element | undefined;
  readonly sequence: Sequence;
  private readonly resolver: Resolver;
  private readonly compiled = new Map<Sequence, readonly PatternUnit[]>();
  private readonly readings = new Map<string, Reading>();

  constructor(
    table: Table,
    host: SchemaProfile,
    private readonly region?: string,
  ) {
    if (region !== undefined && table.get(region)?.tag !== TAGS.region)
      reject(region, "a template is a named region or a whole document");
    // An extra unanswered use shows the region the way any new use would see it.
    const probe = makeRow(PATTERN_ID, TAGS.use, { region: region ?? "" }, ROOT_ID, [], true);
    const source = region === undefined ? table : new Map([...table, [PATTERN_ID, probe]]);
    const rows = new ScopeReader(source, host);
    const resolver = new Resolver(rows, new Map(), new Interfaces(rows, host));
    this.resolver = resolver;
    const reader = new SequenceReader(source, resolver, host, true);
    const scope = region === undefined ? ROOT_ID : PATTERN_ID;
    this.model = resolver.interfaces.model(scope);
    this.contributions = resolver.reader.contributions(scope);
    refuseAlternatives(resolver.reader, scope, region);
    this.root = region === undefined ? reader.root() : undefined;
    this.sequence = this.root?.content ?? reader.content(PATTERN_ID);
    if (region !== undefined && this.units(this.sequence).length === 0)
      reject(region, "an empty region matches nothing");
  }

  /** Join fixed text and drop empty answers, which show nothing. */
  units(sequence: Sequence): readonly PatternUnit[] {
    const known = this.compiled.get(sequence);
    if (known !== undefined) return known;
    const out: PatternUnit[] = [];
    let points: string[] = [];
    for (const [start, unit] of sequence.units.entries()) {
      if (typeof unit !== "string") {
        points = [];
        // Conditions inside a template are refused, so nothing in it is pending.
        if (unit.kind !== "pending" && (unit.kind !== "blank" || !unit.link.answered))
          out.push(unit);
        continue;
      }
      if (points.length === 0) out.push({ kind: "text", points, start });
      points.push(unit);
    }
    this.compiled.set(sequence, out);
    return out;
  }

  contract(path: string): JsonObject {
    return contractAt(this.model, path) ?? {};
  }

  /** The template would show a default or constant where the source shows nothing. */
  hasPreset(path: string): boolean {
    const contract = this.contract(path);
    return contract["default"] !== undefined || contract["const"] !== undefined;
  }

  /** Whether the template's own condition holds for recovered values. */
  condition(values: JsonObject, document: JsonObject): ConditionResult | undefined {
    const expression =
      this.region === undefined ? undefined : this.resolver.reader.expression(this.region);
    if (expression === undefined) return undefined;
    const { table } = this.resolver.reader;
    const row = table.get(this.region ?? "");
    const own = this.resolver.resolve(PATTERN_ID, [PATTERN_ID]);
    // An isolated region reads its own inputs where another one would read the document's.
    const [around] = row === undefined ? [] : isolation(table, row);
    const base = isIsolated(row)
      ? own
      : this.resolver.resolve(around ?? ROOT_ID, around === undefined ? [] : [around]);
    return evaluate(
      expression,
      (read) => {
        const outer = read.from !== undefined;
        const { value: _value, ...fact } = this.resolver.completion.fact(read, outer ? base : own);
        const known = outer && base !== own ? document : values;
        const value = readPath(known, read.read);
        return { ...fact, ...(value === undefined ? {} : { value }) };
      },
      this.region ?? "",
    ).result;
  }

  readText(path: string, text: string): Reading {
    const value = readScalar(text, this.contract(path));
    return value === undefined
      ? { problem: `${path}: "${text}" does not convert to its type and back unchanged` }
      : this.check(path, value);
  }

  check(path: string, value: JsonValue): Reading {
    const key = canonicalJson([path, value]);
    const known = this.readings.get(key);
    if (known !== undefined) return known;
    const reading = this.validate(path, value);
    this.readings.set(key, reading);
    return reading;
  }

  private validate(path: string, value: JsonValue): Reading {
    try {
      effectiveValues(this.model, new Map([[path, { value, at: path }]]));
      return { value };
    } catch (error) {
      if (error instanceof TemplateError)
        return { problem: error.diagnostics[0]?.message ?? error.message };
      throw error;
    }
  }
}

/** Optional and repeated parts need a search over alternatives, which #87 adds. */
function refuseAlternatives(reader: ScopeReader, scope: string, own: string | undefined): void {
  const { conditional, computed, uses, repeats } = reader.scope(scope);
  const condition = own === undefined ? undefined : reader.expression(own);
  if (own !== undefined && condition !== undefined && hasSum(condition))
    reject(own, "a template whose condition sums a collection cannot be matched yet");
  const [repeat] = repeats;
  if (repeat !== undefined)
    reject(repeat.id, "a template with a repetition inside it cannot be matched yet");
  const [derived] = computed;
  if (derived !== undefined)
    reject(derived.id, "a template with a computed value cannot be matched yet");
  const nested = conditional.find(({ id }) => id !== own);
  if (nested !== undefined)
    reject(nested.id, "a template with a condition inside it cannot be matched yet");
  for (const use of uses) {
    if (reader.expression(reader.regionOf(use).id) !== undefined)
      reject(use.id, "a template with a condition inside it cannot be matched yet");
    refuseAlternatives(reader, use.id, reader.regionOf(use).id);
  }
}
