import {
  createAllocator,
  projectTemplate,
  proposeRepairs,
  repairMatch,
  ROOT_ID,
} from "../../src/index.ts";
import type {
  MatchPlace,
  RepairChoice,
  RepairOptions,
  RepairedContent,
  Table,
  TemplateDefinition,
  TemplateRepair,
  TemplateSchema,
} from "../../src/index.ts";
import { contract, draft, open, shown } from "./templates.ts";

export const everywhere: MatchPlace = { within: ROOT_ID };
export const doc = (...parts: string[]): Table =>
  open(`<contract id="c">${parts.join("")}</contract>`, contract);
export const view = (table: Table, schema: TemplateSchema = contract): string =>
  shown(projectTemplate(table, schema), schema);

/** Repairs for the region `r`. */
export const propose = (
  table: Table,
  options: RepairOptions = {},
  schema: TemplateSchema = contract,
  place: MatchPlace = everywhere,
  definitions: readonly TemplateDefinition[] = [{ id: "r", region: "r" }],
) => proposeRepairs(table, schema, definitions, place, options);

export function only(
  table: Table,
  options?: RepairOptions,
  schema?: TemplateSchema,
): TemplateRepair {
  const { repairs, exhausted } = propose(table, options, schema);
  const [repair] = repairs;
  if (repair === undefined || repairs.length > 1 || exhausted !== undefined)
    throw new Error(`${repairs.length} repairs`);
  return repair;
}

export function apply(
  table: Table,
  repair: TemplateRepair,
  choice: RepairChoice = {},
  schema: TemplateSchema = contract,
  prefix = "n",
): { table: Table; result: RepairedContent } {
  const results: RepairedContent[] = [];
  const after = draft(table, schema, (_author, builder) => {
    results.push(repairMatch(builder, schema, createAllocator(prefix), repair, choice));
  });
  const [result] = results;
  if (result === undefined) throw new Error("expected a result");
  return { table: after, result };
}
