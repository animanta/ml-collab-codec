import type { SchemaProfile } from "../core/schema.ts";
import { ROOT_ID } from "../core/table.ts";
import type { Table } from "../core/table.ts";
import { Evaluator, Requirements, brokenKey } from "./evaluate.ts";
import { TAGS } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import type {
  ContentPosition,
  MatchOptions,
  MatchPlace,
  TemplateDefinition,
  TemplateMatch,
  TemplateMatches,
  TemplateMismatch,
} from "./match-types.ts";
import { Matcher } from "./matcher.ts";
import type { Budget, Extent, Failure } from "./matcher.ts";
import { Pattern } from "./pattern.ts";
import { Places } from "./places.ts";
import { evaluateTemplate } from "./projection.ts";
import { SequenceReader } from "./sequence.ts";
import type { Sequence } from "./units.ts";
import { isEdge, pieceAt } from "./text-edges.ts";

const SPACE = /\s/u;

class Candidate {
  readonly pattern: Pattern;
  readonly found: TemplateMatch[] = [];
  failure: Failure | undefined;
  private readonly evaluator: Evaluator;
  private readonly requirements: Requirements;

  constructor(
    readonly definition: TemplateDefinition,
    private readonly places: Places,
    private readonly host: SchemaProfile,
  ) {
    const { table = places.table, region } = definition;
    this.pattern = new Pattern(table, host, region);
    this.evaluator = new Evaluator(this.pattern, places, places.reader.resolver.reader, host);
    this.requirements = new Requirements(definition, this.pattern, host);
  }

  /** In a search, skip positions that cannot begin this template. */
  startsAt(sequence: Sequence, at: number): boolean {
    const { region, table = this.places.table } = this.definition;
    const [first] = this.pattern.units(this.pattern.sequence);
    const unit = sequence.units[at];
    if (region === undefined) return sequence.owner === ROOT_ID && at === 0;
    if (first === undefined || unit === undefined || !isEdge(sequence, at)) return false;
    // A region always matches itself and its linked uses, which says nothing new.
    const { parent = "", row = "" } = pieceAt(sequence, at) ?? {};
    if (table === this.places.table) {
      const shows = this.places.table.get(row);
      if (this.places.inside(parent, region)) return false;
      if (shows?.tag === TAGS.use && shows.props["region"] === region) return false;
    }
    if (first.kind === "text") return unit === first.points[0];
    if (first.kind === "element")
      return typeof unit === "object" && unit.kind === "element" && unit.row.tag === first.row.tag;
    return typeof unit !== "string" || !SPACE.test(unit);
  }

  /** Collect matches at one position. A division without conflicts makes the others irrelevant. */
  try(extent: Extent, budget: Budget, room: number): boolean {
    const { root } = this.pattern;
    const { sequence, from } = extent;
    if (root !== undefined && !(sequence.owner === ROOT_ID && from === 0)) {
      this.note({
        kind: "structure",
        progress: 0,
        site: root.site,
        sequence,
        at: from,
        message: "a whole-document template fits only a whole document",
      });
      return true;
    }
    const matcher = new Matcher(this.pattern, this.host, budget, extent);
    if (root !== undefined) matcher.root(root, this.places.reader.root());
    const exact: TemplateMatch[] = [];
    const conflicting: TemplateMatch[] = [];
    let full = false;
    for (let result = matcher.next(); result !== undefined; result = matcher.next()) {
      const keys = result.facts.flatMap((fact) => (fact.kind === "key" ? [fact] : []));
      const broken = brokenKey(keys);
      if (broken !== undefined) {
        const { site, place, message } = broken;
        this.note({ kind: "reference", progress: Infinity, site, ...place, message });
        continue;
      }
      const list = this.build(extent, result.end, result.facts, exact, conflicting);
      full = list.length > room;
      if (full) break;
    }
    if (matcher.failure !== undefined) this.note(matcher.failure);
    const kept = exact.length > 0 ? exact : conflicting;
    this.found.push(...kept.slice(0, room));
    return !full && kept.length <= room;
  }

  private build(
    { sequence, from }: Extent,
    end: number,
    facts: NonNullable<ReturnType<Matcher["next"]>>["facts"],
    exact: TemplateMatch[],
    conflicting: TemplateMatch[],
  ): TemplateMatch[] {
    const { places, definition } = this;
    const taken = facts.flatMap((fact) => (fact.kind === "taken" ? [fact] : []));
    const evaluation = this.evaluator.evaluate(taken);
    const fit = evaluation.conflicts.length === 0 ? "exact" : "conflict";
    const list = fit === "exact" ? exact : conflicting;
    // Content directly inside an isolated region belongs to that region, not to the element around it.
    const { parent } = pieceAt(sequence, from) ?? { parent: sequence.owner };
    const { scope, base } = places.reader.scopesOf(parent);
    const document = definition.table === undefined || definition.table === places.table;
    list.push({
      definition,
      start: places.before(sequence, from),
      end: places.after(sequence, end),
      rows: places
        .parts(sequence, from, end)
        .map((part) => ("node" in part ? part.node : part.run)),
      instance: scope.instance,
      fit,
      ...evaluation,
      applicability: this.requirements.check(evaluation, document ? base.values : {}),
      identities: facts.flatMap((fact) =>
        fact.kind === "paired" ? [{ template: fact.template, source: fact.source }] : [],
      ),
    });
    return list;
  }

  private note(failure: Failure): void {
    if (this.failure === undefined || failure.progress > this.failure.progress)
      this.failure = failure;
  }

  mismatch(fallback: ContentPosition): TemplateMismatch {
    const { definition, failure } = this;
    if (failure === undefined)
      return {
        definition,
        kind: "structure",
        template: definition.region ?? ROOT_ID,
        at: fallback,
        message: "nothing here begins like the template",
      };
    const { kind, site: template, sequence, at, path, message } = failure;
    return {
      definition,
      kind,
      template,
      at: this.places.before(sequence, at),
      ...(path === undefined ? {} : { path }),
      message,
    };
  }
}

function extents(places: Places, place: MatchPlace): { list: () => Iterable<Extent>; at: Extent } {
  if ("at" in place) {
    const { sequence, unit } = places.locate(place.at);
    const at = { sequence, from: unit, limit: sequence.units.length };
    return { at, list: () => [at] };
  }
  const { id, children } = places.row(place.within);
  const { from = 0, to = children.length } = place;
  const first = places.locate({ parent: id, index: from });
  const { sequence } = first;
  const limit = places.locate({ parent: id, index: to }).unit;
  const at = { sequence, from: first.unit, limit };
  const all = function* (): Iterable<Extent> {
    yield at;
    for (const container of places.containers(id, from, to)) {
      const inner = places.around(container);
      yield { sequence: inner, from: 0, limit: inner.units.length };
    }
  };
  return { at, list: all };
}

/**
 * Try templates at a cursor or everywhere inside an element or region. Nothing is written:
 * recovered values are proposals, and corresponding variables are described but not connected.
 */
export function matchTemplates(
  table: Table,
  schema: TemplateSchema,
  definitions: readonly TemplateDefinition[],
  place: MatchPlace,
  { maxMatches = 100, maxSteps = 100_000, owners }: MatchOptions = {},
): TemplateMatches {
  const { host } = schema;
  const reader = new SequenceReader(
    table,
    evaluateTemplate(table, schema, owners).resolver,
    host,
    false,
  );
  for (const source of new Set(definitions.map((definition) => definition.table ?? table)))
    if (source !== table) evaluateTemplate(source, schema);
  const places = new Places(table, reader);
  const candidates = definitions.map((definition) => new Candidate(definition, places, host));
  const { at, list } = extents(places, place);
  const budget: Budget = { steps: maxSteps };
  const matches: TemplateMatch[] = [];
  let exhausted: TemplateMatches["exhausted"];
  const visit = (extent: Extent): boolean => {
    for (const candidate of candidates) {
      if ("within" in place && !candidate.startsAt(extent.sequence, extent.from)) continue;
      const before = candidate.found.length;
      const finished = candidate.try(extent, budget, maxMatches - matches.length);
      matches.push(...candidate.found.slice(before));
      if (finished && budget.steps > 0) continue;
      exhausted = {
        limit: budget.steps > 0 ? "matches" : "steps",
        definition: candidate.definition.id,
        at: places.before(extent.sequence, extent.from),
      };
      return false;
    }
    return true;
  };
  search: for (const extent of list()) {
    const last = "at" in place ? extent.from : Math.max(extent.from, extent.limit - 1);
    for (let from = extent.from; from <= last; from += 1)
      if (!visit({ ...extent, from })) break search;
  }
  return {
    matches,
    mismatches: candidates
      .filter(({ found }) => found.length === 0)
      .map((candidate) => candidate.mismatch(places.before(at.sequence, at.from))),
    ...(exhausted === undefined ? {} : { exhausted }),
  };
}
