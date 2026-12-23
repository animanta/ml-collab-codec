import type { ChangeBuilder } from "../core/builder.ts";
import { canonicalJson } from "../core/change-codec.ts";
import type { Table } from "../core/table.ts";
import { reject } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import type { MatchPlace, TemplateDefinition, TemplateMatch } from "./match-types.ts";
import { matchTemplates } from "./match.ts";
import { assertMeaning } from "./preserve.ts";
import { outdated, settled } from "./recheck.ts";
import { DEFAULTS, propose } from "./repair-search.ts";
import type { Proposal } from "./repair-search.ts";
import type {
  RepairChoice,
  RepairOptions,
  RepairedContent,
  TemplateRepair,
  TemplateRepairs,
} from "./repair-types.ts";
import { RepairWriter } from "./repair-writer.ts";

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
  const { proposals, ...others } = propose(table, schema, definitions, place, options);
  return { repairs: proposals.map(({ repair }) => repair), ...others };
}

const evidence = ({ definition, inputs, identities, ...repair }: TemplateRepair): string =>
  canonicalJson([
    definition.region,
    repair.rows,
    repair.instance,
    inputs.map(settled),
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
  const { definition, start, rows, tolerance } = repair;
  const row = table.get(rows[0] ?? "");
  const parent = row?.parentId ?? undefined;
  if (row === undefined || parent === undefined)
    return reject(rows[0] ?? start.parent, "the content to repair no longer exists");
  const changed = "the content or the template has changed since this repair was proposed";
  if (outdated(table, repair)) return reject(row.id, changed);
  const index = table.get(parent)?.children.indexOf(row.id) ?? -1;
  const limits = { maxRepairs: 1000, maxSteps: 1_000_000, tolerance };
  const place = { at: { ...start, parent, index } };
  const { proposals } = propose(table, schema, [definition], place, {
    ...limits,
    ...(owners && { owners }),
  });
  const wanted = evidence(repair);
  return (
    proposals.find((candidate) => evidence(candidate.repair) === wanted) ?? reject(row.id, changed)
  );
}

/** Whether a match recovers what the repair announced. Other divisions may fit as well. */
function agrees(match: TemplateMatch, { inputs }: TemplateRepair): boolean {
  return inputs.every((input) => {
    const other = match.inputs.find(({ path }) => path === input.path);
    // New rows and values make items more complete than announced.
    if (input.items !== undefined) return other?.items?.length === input.items.length;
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
  { accept, values = {}, items = {}, owners }: RepairChoice = {},
): RepairedContent {
  const before = builder.current();
  const proposal = recheck(before, schema, repair, owners);
  const { definition, start, steps } = proposal.repair;
  const accepted = accept ?? steps.map(({ id }) => id);
  const unknown = accepted.find((id) => steps.every((step) => step.id !== id));
  if (unknown !== undefined) reject(start.parent, `this repair has no step "${unknown}"`);
  new RepairWriter(builder, newId, proposal, { values, items }).write(new Set(accepted));
  const after = builder.current();
  assertMeaning(before, after, schema, start.parent, owners);
  const place = { at: start };
  const options = owners === undefined ? {} : { owners };
  const { matches } = matchTemplates(after, schema, [definition], place, options);
  const same = matches.filter((match) => agrees(match, repair));
  const found = same.length > 0 ? same : matches;
  if (found.some(({ fit }) => fit === "exact")) return { matches: found, repairs: [] };
  const tolerance = Math.max(DEFAULTS.tolerance, repair.tolerance);
  const { repairs } = proposeRepairs(after, schema, [definition], place, { ...options, tolerance });
  return { matches: found, repairs };
}
