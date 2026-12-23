import { canonicalJson } from "../core/change-codec.ts";
import type { SchemaProfile } from "../core/schema.ts";
import { ROOT_ID, makeRow, reshapeRow } from "../core/table.ts";
import type { Table } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { effectiveValues, readScalar } from "./answers.ts";
import type { Contribution } from "./contribution.ts";
import { TAGS, TemplateError, reject } from "./format.ts";
import { Interfaces } from "./infer.ts";
import { contractAt } from "./interface.ts";
import type { Interface } from "./interface.ts";
import { isIsolated, isolation } from "./isolation.ts";
import { PatternReader, probeRows } from "./pattern-reader.ts";
import { Resolver } from "./resolve.ts";
import { pathOf } from "./rows.ts";
import { decide } from "./rules.ts";
import type { Decision, Known, Rule } from "./rules.ts";
import { ScopeReader } from "./scope.ts";
import type { Element, Hole, Sequence, Unit } from "./units.ts";

/** Fixed text that a template shows between its variables and elements. */
interface Fixed {
  readonly kind: "text";
  readonly points: readonly string[];
  /** Unit of the first code point, which leads back to the stored run. */
  readonly start: number;
}

export type PatternUnit = Fixed | Exclude<Unit, string>;

/** The inputs that the template itself or one repeated item owns. */
export interface PatternScope {
  readonly instance: readonly string[];
  readonly model: Interface;
  readonly contributions: readonly Contribution[];
  readonly rules: ReadonlyMap<string, Rule>;
}

type Reading = { readonly value: JsonValue } | { readonly problem: string };

const PATTERN_ID = "$pattern";

/** A region or whole document prepared for repeated matching. Its own answers play no part. */
export class Pattern {
  readonly top: PatternScope;
  /** The stored template and the rows it needs to be read as one. */
  readonly table: Table;
  /** The root element of a whole document. */
  readonly root: Element | undefined;
  readonly sequence: Sequence;
  /** Optional, repeated and computed parts, by the element that asks for them. */
  readonly varying: readonly string[];
  private readonly reader: PatternReader;
  private readonly interfaces: Interfaces;
  /** Collections of the items that stand for any item. */
  private readonly probes: ReadonlyMap<string, string>;
  private readonly scopes = new Map<string, PatternScope>();
  private readonly condition: Rule | undefined;
  private readonly compiled = new Map<Sequence, readonly PatternUnit[]>();
  private readonly readings = new Map<string, Reading>();

  constructor(table: Table, host: SchemaProfile, region?: string) {
    const stored = table.get(region ?? ROOT_ID);
    if (region !== undefined && stored?.tag !== TAGS.region)
      reject(region, "a template is a named region or a whole document");
    // An extra unanswered use shows the region the way any new use would see it.
    const scope = region === undefined ? ROOT_ID : PATTERN_ID;
    const own =
      stored === undefined || region === undefined
        ? stored
        : makeRow(PATTERN_ID, TAGS.use, { region }, ROOT_ID, [], true);
    const holder = own ?? reject(ROOT_ID, "table has no root");
    const reader = new ScopeReader(new Map([...table, [scope, holder]]), host);
    const probes = probeRows(new Interfaces(reader, host).model(scope).collections, scope);
    const kept = holder.children.filter((id) => table.get(id)?.tag !== TAGS.collection);
    const added = probes.filter(({ parentId }) => parentId === scope).map(({ id }) => id);
    this.table = new Map([
      ...table,
      [scope, reshapeRow(holder, { children: [...kept, ...added] })],
      ...probes.map((row) => [row.id, row] as const),
    ]);
    const rows = reader.over(this.table);
    this.interfaces = new Interfaces(rows, host);
    const resolver = new Resolver(rows, new Map(), this.interfaces);
    this.probes = new Map(
      probes.flatMap((row) => {
        const collection = probes.find(({ id }) => id === row.parentId);
        return row.tag === TAGS.item && collection ? [[row.id, pathOf(collection)]] : [];
      }),
    );
    const home = region === undefined || isIsolated(stored) ? undefined : stored;
    const [around] = home === undefined ? [] : isolation(table, home);
    const document = resolver.resolve(around ?? ROOT_ID, around === undefined ? [] : [around]);
    this.reader = new PatternReader(this.table, resolver, host, scope, document, this.probes);
    this.top = this.scope(region === undefined ? [] : [PATTERN_ID]);
    this.root = region === undefined ? this.reader.root() : undefined;
    this.sequence = this.root?.content ?? this.reader.content(PATTERN_ID);
    this.condition = region === undefined ? undefined : this.reader.conditionOf(region);
    if (region !== undefined && this.units(this.sequence).length === 0)
      reject(region, "an empty region matches nothing");
    this.varying = this.root === undefined ? this.vary(this.sequence) : this.varyIn(this.root);
  }

  /** Regions that the template itself leaves out. */
  get absent(): ReadonlySet<string> {
    return this.reader.absent;
  }

  /** Also reads all content once, so that every scope and region of the template is known. */
  private vary(sequence: Sequence): string[] {
    return this.units(sequence).flatMap((unit): string[] => {
      switch (unit.kind) {
        case "element":
          return this.varyIn(unit);
        case "optional":
        case "repeat":
          return [unit.site, ...this.vary(unit.content)];
        case "choice":
          return [unit.site, ...unit.alternatives.flatMap(({ content }) => this.vary(content))];
        case "hole":
          return unit.rule === undefined ? [] : [unit.rule.at];
        case "pending":
          return [unit.site];
        default:
          return [];
      }
    });
  }

  private varyIn({ bound, content }: Element): string[] {
    const own = [...bound.values()].flatMap(({ rule }) => (rule === undefined ? [] : [rule.at]));
    return [...own, ...this.vary(content)];
  }

  /** The scope of the template that owns an input. */
  scope(instance: readonly string[]): PatternScope {
    const key = canonicalJson(instance);
    const known = this.scopes.get(key);
    if (known !== undefined) return known;
    const id = instance.at(-1) ?? ROOT_ID;
    const path = this.probes.get(id);
    const shared =
      path === undefined
        ? undefined
        : this.scope(instance.slice(0, -1)).model.collections.get(path);
    const { model, uses: contributions } = shared ?? {
      model: this.interfaces.model(id),
      uses: this.reader.resolver.reader.contributions(id),
    };
    const scope: PatternScope = {
      instance,
      model,
      contributions,
      // Read late: repeated content is reached only after the scope around it.
      get rules() {
        return rules();
      },
    };
    const rules = (): ReadonlyMap<string, Rule> => this.reader.rules(instance);
    this.scopes.set(key, scope);
    return scope;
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
        if (unit.kind !== "blank" || !unit.link.answered) out.push(unit);
        continue;
      }
      if (points.length === 0) out.push({ kind: "text", points, start });
      points.push(unit);
    }
    this.compiled.set(sequence, out);
    return out;
  }

  contract(instance: readonly string[], path: string): JsonObject {
    return contractAt(this.scope(instance).model, path) ?? {};
  }

  /** The template would show a default or constant where the source shows nothing. */
  hasPreset(instance: readonly string[], path: string): boolean {
    const contract = this.contract(instance, path);
    return contract["default"] !== undefined || contract["const"] !== undefined;
  }

  /** Whether the template's own condition holds for recovered values, and what it waits for. */
  applies(known: Known): Decision | undefined {
    return this.condition === undefined ? undefined : decide(this.condition, known);
  }

  readText({ instance, path }: Pick<Hole, "instance" | "path">, text: string): Reading {
    const value = readScalar(text, this.contract(instance, path));
    return value === undefined
      ? { problem: `${path}: "${text}" does not convert to its type and back unchanged` }
      : this.check(instance, path, value);
  }

  check(instance: readonly string[], path: string, value: JsonValue): Reading {
    const key = canonicalJson([instance, path, value]);
    const known = this.readings.get(key);
    if (known !== undefined) return known;
    const reading = this.validate(instance, path, value);
    this.readings.set(key, reading);
    return reading;
  }

  private validate(instance: readonly string[], path: string, value: JsonValue): Reading {
    try {
      effectiveValues(this.scope(instance).model, new Map([[path, { value, at: path }]]));
      return { value };
    } catch (error) {
      if (error instanceof TemplateError)
        return { problem: error.diagnostics[0]?.message ?? error.message };
      throw error;
    }
  }
}
