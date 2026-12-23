import type { ChangeBuilder } from "../core/builder.ts";
import { canonicalJson } from "../core/change-codec.ts";
import { ROOT_ID } from "../core/table.ts";
import type { Table } from "../core/table.ts";
import { Aligner } from "./aligner.ts";
import { WordCounter, weigh, weighElement } from "./edits.ts";
import type { Edit } from "./edits.ts";
import { brokenKey } from "./match-keys.ts";
import { Explainer, extents, misplaced, openPlaces } from "./explain.ts";
import { reject } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import type { MatchPlace, TemplateDefinition, TemplateMatch } from "./match-types.ts";
import type { Fact } from "./match-properties.ts";
import { matchTemplates } from "./match.ts";
import type { Budget, Extent } from "./match-state.ts";
import { assertMeaning } from "./preserve.ts";
import { RepairWriter } from "./repair-writer.ts";
import { StepWriter, joinEdits } from "./repair-steps.ts";
import type {
  RepairChoice,
  RepairOptions,
  RepairedContent,
  TemplateRepair,
  TemplateRepairs,
} from "./repair-types.ts";
import { isEdge } from "./text-edges.ts";

/** A repair together with the alignment that it was read from. */
export interface Proposal {
  readonly repair: TemplateRepair;
  readonly explainer: Explainer;
  readonly extent: Extent;
  readonly edits: readonly Edit[];
  readonly facts: readonly Fact[];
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
  readonly tolerance: number;
  readonly room: number;
}

const DEFAULTS = { maxRepairs: 20, maxSteps: 300_000, tolerance: 0.5 };

function startsAt(explainer: Explainer, { sequence, from }: Extent): boolean {
  if (explainer.pattern.root !== undefined) return sequence.owner === ROOT_ID && from === 0;
  const unit = sequence.units[from];
  if (unit === undefined || !isEdge(sequence, from) || explainer.isOwn(sequence, from))
    return false;
  if (typeof unit !== "string") return true;
  const { pattern } = explainer;
  return (
    !/\s/u.test(unit) && pattern.units(pattern.sequence).some(({ kind }) => kind !== "element")
  );
}

/** The cheapest ways to make the content at one position fit. */
function align(
  explainer: Explainer,
  extent: Extent,
  { budget, words, tolerance, room }: Search,
): Alignments | undefined {
  const { pattern, places, host } = explainer;
  if (misplaced(explainer, extent)) return undefined;
  const { root, sequence: template } = pattern;
  const weight = Math.max(
    1,
    root === undefined ? weigh(pattern, template) : weighElement(pattern, root),
  );
  const limit = Math.floor(tolerance * weight + 1e-6);
  if (words.lacking(template, extent.sequence) > limit) return undefined;
  const aligner = new Aligner(pattern, host, budget, extent, limit, words);
  if (root !== undefined) aligner.root(root, places.reader.root());
  let best: { cost: number; end: number } | undefined;
  const clean: Proposal[] = [];
  const conflicting: Proposal[] = [];
  const broken: Proposal[] = [];
  while (clean.length + conflicting.length < room) {
    const found = aligner.next();
    if (found === undefined || (best !== undefined && found.cost > best.cost)) break;
    const { end, cost, facts } = found;
    if (end === extent.from && root === undefined) continue;
    const keys = facts.flatMap((fact) => (fact.kind === "key" ? [fact] : []));
    const misled = brokenKey(keys) !== undefined;
    if (!misled) best ??= { cost, end };
    if (cost === 0 && !misled) return { explainer, extent, end, cost, proposals: [] };
    if (misled && broken.length > 0) continue;
    const edits = joinEdits(facts.flatMap((fact) => (fact.kind === "edit" ? [fact] : [])));
    const { fit, ...match } = explainer.explain(extent, end, facts, budget).match;
    const steps = new StepWriter(explainer, { fit, ...match }).steps(edits, facts);
    const repair: TemplateRepair = { ...match, steps, difference: cost / weight };
    const list = misled ? broken : fit === "conflict" ? conflicting : clean;
    list.push({ repair, explainer, extent, edits, facts });
  }
  if (best !== undefined)
    return { explainer, extent, ...best, proposals: clean.length > 0 ? clean : conflicting };
  // Content whose references cannot be reconciled is only worth showing when nothing else fits.
  const [proposal] = broken;
  return proposal && { explainer, extent, end: extent.from, cost: Infinity, proposals: [proposal] };
}

/** A shifted start explains the same content with more changes, which helps nobody. */
function isShadowed(item: Alignments, all: readonly Alignments[]): boolean {
  return all.some(
    (other) =>
      other.explainer === item.explainer &&
      other.extent.sequence === item.extent.sequence &&
      other.cost < item.cost &&
      other.extent.from < item.end &&
      item.extent.from < other.end,
  );
}

function propose(
  table: Table,
  schema: TemplateSchema,
  definitions: readonly TemplateDefinition[],
  place: MatchPlace,
  { owners, ...options }: RepairOptions,
): { proposals: Proposal[]; exhausted?: TemplateRepairs["exhausted"] } {
  const { maxRepairs, maxSteps, tolerance } = { ...DEFAULTS, ...options };
  const places = openPlaces(table, schema, definitions, owners);
  const explainers = definitions.map(
    (definition) => new Explainer(definition, places, schema.host),
  );
  for (const { pattern } of explainers)
    if (pattern.varying.length > 0)
      reject(
        pattern.varying,
        "repairs do not reach across optional, repeated or computed parts yet",
      );
  const budget: Budget = { steps: maxSteps };
  const search: Search = { budget, words: new WordCounter(), tolerance, room: maxRepairs + 1 };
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
    ...(exhausted === undefined ? {} : { exhausted }),
  };
}

/**
 * Find content that almost fits, and the smallest changes that would make it fit. Nothing is
 * written. Content that already fits belongs to `matchTemplates` and is left out.
 */
export function proposeRepairs(
  table: Table,
  schema: TemplateSchema,
  definitions: readonly TemplateDefinition[],
  place: MatchPlace,
  options: RepairOptions = {},
): TemplateRepairs {
  const { proposals, exhausted } = propose(table, schema, definitions, place, options);
  return {
    repairs: proposals.map(({ repair }) => repair),
    ...(exhausted === undefined ? {} : { exhausted }),
  };
}

const evidence = ({ definition, inputs, identities, ...repair }: TemplateRepair): string =>
  canonicalJson([
    definition.region,
    repair.rows,
    repair.instance,
    inputs,
    identities,
    repair.steps.map(({ at: _at, ...step }) => step),
  ]);

/** Find the same repair in the current table, wherever unrelated edits have moved it. */
function recheck(
  table: Table,
  schema: TemplateSchema,
  repair: TemplateRepair,
  owners: RepairChoice["owners"],
): Proposal {
  const { definition, start, rows, difference } = repair;
  const row = table.get(rows[0] ?? "");
  const parent = row?.parentId ?? undefined;
  if (row === undefined || parent === undefined)
    return reject(rows[0] ?? start.parent, "the content to repair no longer exists");
  const index = table.get(parent)?.children.indexOf(row.id) ?? -1;
  const limits = { maxRepairs: 1000, maxSteps: 1_000_000, tolerance: difference };
  const place = { at: { ...start, parent, index } };
  const { proposals } = propose(table, schema, [definition], place, {
    ...limits,
    ...(owners && { owners }),
  });
  const wanted = evidence(repair);
  return (
    proposals.find((candidate) => evidence(candidate.repair) === wanted) ??
    reject(row.id, "the content or the template has changed since this repair was proposed")
  );
}

/** Whether a match recovers what the repair announced. Other divisions may fit as well. */
function agrees(match: TemplateMatch, { inputs }: TemplateRepair): boolean {
  return inputs.every((input) => {
    const other = match.inputs.find(({ path }) => path === input.path);
    return (
      canonicalJson(other?.variables.map(({ path }) => path)) ===
        canonicalJson(input.variables.map(({ path }) => path)) &&
      (input.value === undefined || canonicalJson(other?.value) === canonicalJson(input.value)) &&
      (input.content === undefined ||
        canonicalJson(other?.content) === canonicalJson(input.content))
    );
  });
}

/**
 * Apply accepted steps of a repair and check the result again. Only visible content changes.
 * Existing variables, answers and references stay, and no link to the template is created.
 * The repair is recomputed first. If the content has changed, a step is blocked or a value is
 * missing, the call throws a `TemplateError` and the builder must be discarded.
 */
export function repairMatch(
  builder: ChangeBuilder,
  schema: TemplateSchema,
  newId: () => string,
  repair: TemplateRepair,
  { accept, values = {}, owners }: RepairChoice = {},
): RepairedContent {
  const before = builder.current();
  const proposal = recheck(before, schema, repair, owners);
  const { definition, start, steps } = proposal.repair;
  const accepted = accept ?? steps.map(({ id }) => id);
  const unknown = accepted.find((id) => steps.every((step) => step.id !== id));
  if (unknown !== undefined) reject(start.parent, `this repair has no step "${unknown}"`);
  new RepairWriter(builder, newId, proposal, values).write(new Set(accepted));
  const after = builder.current();
  assertMeaning(before, after, schema, start.parent, owners);
  const place = { at: start };
  const options = owners === undefined ? {} : { owners };
  const { matches } = matchTemplates(after, schema, [definition], place, options);
  if (matches.length > 0) {
    const same = matches.filter((match) => agrees(match, repair));
    return { matches: same.length > 0 ? same : matches, repairs: [] };
  }
  const tolerance = Math.max(DEFAULTS.tolerance, repair.difference);
  return {
    matches,
    ...proposeRepairs(after, schema, [definition], place, { ...options, tolerance }),
  };
}
