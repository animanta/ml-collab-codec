import { canonicalJson } from "../core/change-codec.ts";
import type { Table } from "../core/table.ts";
import { ROOT_ID } from "../core/table.ts";
import { Aligner } from "./aligner.ts";
import { WordCounter } from "./edits.ts";
import type { Edit } from "./edits.ts";
import { Explainer, extents, misplaced, openPlaces } from "./explain.ts";
import type { Explanation } from "./explain.ts";
import type { TemplateSchema } from "./format.ts";
import { Lessons, SequenceNumbers } from "./lessons.ts";
import type { Lesson } from "./lessons.ts";
import type { Fact } from "./match-properties.ts";
import type { MatchPlace, TemplateDefinition } from "./match-types.ts";
import type { Budget, Extent } from "./match-state.ts";
import type { Pattern } from "./pattern.ts";
import { StepWriter, joinEdits } from "./repair-steps.ts";
import type { RepairOptions, TemplateRepair, TemplateRepairs } from "./repair-types.ts";
import { isEdge } from "./text-edges.ts";
import type { Sequence } from "./units.ts";

/** A repair together with the alignment that it was read from. */
export interface Proposal extends Pick<Explanation, "keys" | "scopes"> {
  readonly repair: TemplateRepair;
  readonly explainer: Explainer;
  readonly extent: Extent;
  readonly end: number;
  readonly edits: readonly Edit[];
}

/** The cheapest alignments at one position, by what they say. */
interface Outcome {
  readonly cost: number;
  readonly end: number;
  readonly clean: readonly Proposal[];
  readonly conflicting: readonly Proposal[];
  readonly broken: readonly Proposal[];
  readonly lessons: readonly Lesson[];
}

interface Alignments {
  readonly explainer: Explainer;
  readonly extent: Extent;
  readonly end: number;
  readonly cost: number;
  /** Empty where the template already fits. */
  readonly proposals: readonly Proposal[];
}

interface Search {
  readonly budget: Budget;
  readonly words: WordCounter;
  readonly numbers: SequenceNumbers;
  readonly tolerance: number;
  readonly room: number;
  /** Alignments that were described and judged. */
  candidates: number;
}

export const DEFAULTS = { maxRepairs: 20, maxSteps: 300_000, tolerance: 0.5 };
/** Limits for resolving contradictions at one position: further comparisons, and failures in each. */
const ATTEMPTS = 20;
const FAILURES = 20;

/** Whether a template can begin in the middle of a paragraph. */
function hasText(pattern: Pattern, sequence: Sequence): boolean {
  return pattern.units(sequence).some((unit) => {
    if (unit.kind === "element") return false;
    if (unit.kind === "optional" || unit.kind === "repeat") return hasText(pattern, unit.content);
    if (unit.kind === "choice")
      return unit.alternatives.some(({ content }) => hasText(pattern, content));
    return true;
  });
}

function startsAt(explainer: Explainer, { sequence, from }: Extent): boolean {
  if (explainer.pattern.root !== undefined) return sequence.owner === ROOT_ID && from === 0;
  const unit = sequence.units[from];
  if (unit === undefined || !isEdge(sequence, from) || explainer.isOwn(sequence, from))
    return false;
  if (typeof unit !== "string") return true;
  return !/\s/u.test(unit) && hasText(explainer.pattern, explainer.pattern.sequence);
}

const NOTHING = new Lessons(new SequenceNumbers()).text;

/** Whether an alignment still reads every value that an earlier one was judged by. */
function keeps(facts: readonly Fact[], { kept }: Lessons): boolean {
  return kept.every(
    ({ site, path, value, property, range }) =>
      (property === undefined && range === undefined) ||
      facts.some(
        (fact) =>
          fact.kind === "taken" &&
          fact.site === site &&
          fact.path === path &&
          canonicalJson([fact.value, fact.property]) === canonicalJson([value, property]) &&
          fact.range?.sequence === range?.sequence &&
          fact.range?.from === range?.from &&
          fact.range?.to === range?.to,
      ),
  );
}

/**
 * The cheapest ways to make the content at one position fit. A first comparison stops at the
 * cheapest explanation. One with lessons continues past others that contradict themselves.
 */
function compare(
  explainer: Explainer,
  extent: Extent,
  search: Search,
  lessons: Lessons,
): Outcome | undefined {
  const { pattern, places, host, weights } = explainer;
  const { budget, room, tolerance } = search;
  const { root: template } = pattern;
  const aligner = new Aligner(pattern, host, extent, lessons, { ...search, weights });
  aligner.begin(template && { template, source: places.reader.root() });
  let best: { cost: number; end: number } | undefined;
  const clean: Proposal[] = [];
  const conflicting: Proposal[] = [];
  const broken: Proposal[] = [];
  const learned: Lesson[] = [];
  const again = lessons.text !== NOTHING;
  while (clean.length + conflicting.length < (again && clean.length === 0 ? FAILURES : room)) {
    const found = aligner.next();
    if (found === undefined || (best !== undefined && found.cost > best.cost)) break;
    const { end, cost, facts } = found;
    if ((end === extent.from && template === undefined) || !keeps(facts, lessons)) continue;
    search.candidates += 1;
    const explained = explainer.explain(extent, end, facts, budget);
    const { fit, ...match } = explained.match;
    const misled = explained.broken !== undefined;
    if (!misled && (fit === "exact" || !again)) best ??= { cost, end };
    if (cost === 0 && !misled && fit === "exact")
      return { cost, end, clean: [], conflicting: [], broken: [], lessons: [] };
    if (misled && broken.length > 0) continue;
    const { decisions, rows } = explained.lesson;
    if (decisions.length + rows.length > 0) learned.push(explained.lesson);
    const edits = joinEdits(facts.flatMap((fact) => (fact.kind === "edit" ? [fact] : [])));
    const steps = new StepWriter(explainer, explained).steps(edits);
    const difference = cost / found.weight;
    const repair: TemplateRepair = { ...match, steps, difference, tolerance };
    const list = misled ? broken : fit === "conflict" ? conflicting : clean;
    const { keys, scopes } = explained;
    list.push({ repair, explainer, extent, end, edits, keys, scopes });
  }
  if (best === undefined && broken.length + learned.length === 0) return undefined;
  const { cost, end } = best ?? { cost: Infinity, end: extent.from };
  return { cost, end, clean, conflicting, broken, lessons: learned };
}

/**
 * Compare again with what a contradiction has shown: a condition that holds asks for its part, one
 * that fails excludes it, and an item of another place needs its row. Values stay as they were
 * read. This finds a consistent repair without trying every combination of branches.
 */
function reconcile(
  first: Outcome,
  attempt: (lessons: Lessons) => Outcome | undefined,
  { numbers, budget }: Search,
): Outcome {
  let best: Outcome | undefined;
  const seen = new Set<string>();
  const open = first.lessons.map((lesson) => [lesson]);
  for (let known = open.shift(); known !== undefined; known = open.shift()) {
    const lessons = new Lessons(numbers, known);
    if (seen.has(lessons.text)) continue;
    if (seen.size >= ATTEMPTS || budget.steps <= 0) break;
    seen.add(lessons.text);
    const result = attempt(lessons);
    if (result === undefined) continue;
    if (result.clean.length === 0) {
      for (const lesson of result.lessons) open.push([...known, lesson]);
      continue;
    }
    if (best === undefined || result.cost < best.cost) best = result;
    else if (result.cost === best.cost) best = { ...best, clean: [...best.clean, ...result.clean] };
  }
  return best ?? first;
}

function align(explainer: Explainer, extent: Extent, search: Search): Alignments | undefined {
  const { pattern, weights } = explainer;
  if (misplaced(explainer, extent)) return undefined;
  const { sequence: template } = pattern;
  const most = Math.max(1, weights.fixed + weights.reserve(template));
  if (search.words.lacking(template, extent.sequence) > Math.floor(search.tolerance * most + 1e-6))
    return undefined;
  const attempt = (lessons: Lessons) => compare(explainer, extent, search, lessons);
  const first = attempt(new Lessons(search.numbers));
  if (first === undefined) return undefined;
  const settled =
    first.clean.length > 0 || first.lessons.length === 0
      ? first
      : reconcile(first, attempt, search);
  // Neighbors are judged by how well the content was recognized before it had to agree with itself.
  const { cost, end } = first;
  const { clean, conflicting, broken } = settled;
  const found = clean.length > 0 ? clean : cost === 0 ? [] : conflicting;
  // Content whose references cannot be reconciled is only worth showing when nothing else fits.
  const proposals = cost === Infinity ? broken.slice(0, 1) : distinct(longest(found));
  return { explainer, extent, end, cost, proposals };
}

/** With as many changes, the repair that accounts for more of the content is the better reading. */
function longest(proposals: readonly Proposal[]): Proposal[] {
  const end = Math.max(...proposals.map((proposal) => proposal.end));
  return proposals.filter((proposal) => proposal.end === end);
}

/** Different attempts can arrive at the same repair. */
function distinct(proposals: readonly Proposal[]): Proposal[] {
  return [
    ...new Map(
      proposals.map((proposal) => [
        canonicalJson([proposal.repair.steps, proposal.repair.inputs]),
        proposal,
      ]),
    ).values(),
  ];
}

function contains(outer: Alignments, inner: Alignments): boolean {
  const [from, to] = [outer.extent.from, inner.extent.from];
  return from <= to && inner.end <= outer.end && outer.end - from > inner.end - to;
}

/** A shifted start explains the same content with more changes, or less of it with as many. */
function isShadowed(item: Alignments, all: readonly Alignments[]): boolean {
  const { pattern } = item.explainer;
  // A damaged first row is a finding of its own, although the rows after it fit without it.
  const rows = pattern.units(pattern.sequence)[0]?.kind === "repeat";
  const end = rows ? item.extent.from + 1 : item.end;
  return all.some(
    (other) =>
      other.explainer === item.explainer &&
      other.extent.sequence === item.extent.sequence &&
      (other.cost < item.cost || (other.cost === item.cost && contains(other, item))) &&
      other.extent.from < end &&
      item.extent.from < other.end,
  );
}

export function propose(
  table: Table,
  schema: TemplateSchema,
  definitions: readonly TemplateDefinition[],
  place: MatchPlace,
  { owners, ...options }: RepairOptions,
): Omit<TemplateRepairs, "repairs"> & { readonly proposals: readonly Proposal[] } {
  const { maxRepairs, maxSteps, tolerance } = { ...DEFAULTS, ...options };
  const places = openPlaces(table, schema, definitions, owners);
  const explainers = definitions.map(
    (definition) => new Explainer(definition, places, schema.host),
  );
  const budget: Budget = { steps: maxSteps };
  const words = new WordCounter();
  const numbers = new SequenceNumbers();
  const search: Search = { budget, words, numbers, tolerance, room: maxRepairs + 1, candidates: 0 };
  const found: Alignments[] = [];
  let exhausted: TemplateRepairs["exhausted"];
  const visit = (extent: Extent): boolean => {
    for (const explainer of explainers) {
      if ("within" in place && !startsAt(explainer, extent)) continue;
      const result = align(explainer, extent, search);
      if (result !== undefined) found.push(result);
      if (budget.steps > 0) continue;
      const at = places.before(extent.sequence, extent.from);
      exhausted = { limit: "steps", definition: explainer.definition.id, at };
      return false;
    }
    return true;
  };
  places: for (const extent of extents(places, place).list()) {
    const last = "at" in place ? extent.from : Math.max(extent.from, extent.limit - 1);
    for (let from = extent.from; from <= last; from += 1)
      if (!visit({ ...extent, from })) break places;
  }
  const proposals = found
    .filter((item) => !isShadowed(item, found))
    .flatMap((item) => item.proposals);
  const next = proposals[maxRepairs];
  if (next !== undefined) {
    const { definition, start } = next.repair;
    exhausted = { limit: "repairs", definition: definition.id, at: start };
  }
  return {
    proposals: proposals.slice(0, maxRepairs),
    work: { candidates: search.candidates, steps: Math.min(maxSteps, maxSteps - budget.steps) },
    ...(exhausted === undefined ? {} : { exhausted }),
  };
}
