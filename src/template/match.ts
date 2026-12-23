import { ROOT_ID } from "../core/table.ts";
import type { Table } from "../core/table.ts";
import { Explainer, extents, misplaced, openPlaces } from "./explain.ts";
import { beginnings } from "./followers.ts";
import type { Follower } from "./followers.ts";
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
import type { Fact } from "./match-properties.ts";
import { Matcher } from "./matcher.ts";
import type { Budget, Extent, Failure } from "./match-state.ts";
import { isEdge } from "./text-edges.ts";
import type { Sequence } from "./units.ts";

const SPACE = /\s/u;

/** Ends the search at a match that the caller recognizes. It is then the last one. */
type Wanted = (match: TemplateMatch) => boolean;

class Candidate {
  readonly found: TemplateMatch[] = [];
  /** Complete divisions that were judged. */
  judged = 0;
  private failure: Failure | undefined;
  private readonly first: readonly Follower[];
  private readonly inside = new Map<Sequence, Set<number>>();

  constructor(private readonly explainer: Explainer) {
    this.first = beginnings(explainer.pattern);
  }

  get definition(): TemplateDefinition {
    return this.explainer.definition;
  }

  /** In a search, skip positions that cannot begin this template. */
  startsAt(sequence: Sequence, at: number): boolean {
    const { pattern } = this.explainer;
    const unit = sequence.units[at];
    if (pattern.root !== undefined) return sequence.owner === ROOT_ID && at === 0;
    if (unit === undefined || !isEdge(sequence, at)) return false;
    if (this.explainer.isOwn(sequence, at) || this.inside.get(sequence)?.has(at)) return false;
    return this.first.some((first) => {
      if (first.kind === "text") return unit === first.points[0];
      if (first.kind === "element")
        return typeof unit === "object" && unit.kind === "element" && unit.row.tag === first.tag;
      return first.kind === "hole" && (typeof unit !== "string" || !SPACE.test(unit));
    });
  }

  /** Units of a repetition that a match already contains do not begin matches of their own. */
  private skipItems({ sequence, from }: Extent, facts: readonly Fact[]): void {
    const [first] = facts;
    if (first?.kind !== "run") return;
    const starts = this.inside.get(sequence) ?? new Set<number>();
    this.inside.set(sequence, starts);
    for (const fact of facts)
      if (fact.kind === "item" && fact.unit === first.unit && fact.sequence === sequence)
        if (fact.at > from) starts.add(fact.at);
  }

  /** Collect matches at one position. A division without conflicts makes the others irrelevant. */
  try(extent: Extent, budget: Budget, room: number, wanted?: Wanted): boolean {
    const { pattern, places, host } = this.explainer;
    const { root } = pattern;
    const { sequence, from } = extent;
    if (root !== undefined && misplaced(this.explainer, extent)) {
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
    const matcher = new Matcher(pattern, host, budget, extent);
    if (root !== undefined) matcher.root(root, places.reader.root());
    const exact: TemplateMatch[] = [];
    const conflicting: TemplateMatch[] = [];
    let full = false;
    for (let result = matcher.next(); result !== undefined; result = matcher.next()) {
      const { match, broken } = this.explainer.explain(extent, result.end, result.facts, budget);
      this.judged += 1;
      if (broken !== undefined) {
        const { site, place, message } = broken;
        this.note({ kind: "reference", progress: Infinity, site, ...place, message });
        continue;
      }
      const list = match.fit === "exact" ? exact : conflicting;
      list.push(match);
      this.skipItems(extent, result.facts);
      full = list.length > room || wanted?.(match) === true;
      if (full) break;
    }
    if (matcher.failure !== undefined) this.note(matcher.failure);
    const kept = exact.length > 0 ? exact : conflicting;
    this.found.push(...kept.slice(0, room));
    return !full && kept.length <= room;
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
      at: this.explainer.places.before(sequence, at),
      ...(path === undefined ? {} : { path }),
      message,
    };
  }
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
  options: MatchOptions = {},
): TemplateMatches {
  return search(table, schema, definitions, place, options);
}

export function search(
  table: Table,
  schema: TemplateSchema,
  definitions: readonly TemplateDefinition[],
  place: MatchPlace,
  { maxMatches = 100, maxSteps = 100_000, owners }: MatchOptions,
  wanted?: Wanted,
): TemplateMatches {
  const places = openPlaces(table, schema, definitions, owners);
  const candidates = definitions.map(
    (definition) => new Candidate(new Explainer(definition, places, schema.host)),
  );
  const { at, list } = extents(places, place);
  const budget: Budget = { steps: maxSteps };
  const matches: TemplateMatch[] = [];
  let exhausted: TemplateMatches["exhausted"];
  const visit = (extent: Extent): boolean => {
    for (const candidate of candidates) {
      if ("within" in place && !candidate.startsAt(extent.sequence, extent.from)) continue;
      const before = candidate.found.length;
      const finished = candidate.try(extent, budget, maxMatches - matches.length, wanted);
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
    work: {
      candidates: candidates.reduce((total, { judged }) => total + judged, 0),
      steps: Math.min(maxSteps, maxSteps - budget.steps),
    },
    ...(exhausted === undefined ? {} : { exhausted }),
  };
}
