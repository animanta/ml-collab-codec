import type { ActionRead } from "../core/action-guards.ts";
import { planSemanticAction } from "../core/semantic-action.ts";
import type { ActionChecks, SemanticPlan } from "../core/semantic-action.ts";
import { ROOT_ID } from "../core/table.ts";
import type { Table } from "../core/table.ts";
import { TAGS, contractProblem, reject } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import { isIsolated } from "./isolation.ts";
import { segments } from "./paths.ts";
import { pinsAround } from "./pins.ts";
import { evaluateTemplate } from "./projection.ts";
import { Renamer } from "./renamer.ts";

const TEMPLATE_RENAME_POLICY = "template.rename/1";

/**
 * Rename one segment of a document path in every use, contract, answer and connection.
 * Submit the plan with `submitSemanticPlan`. A concurrent edit that adds or changes a use
 * of either path makes it stale, so a rename never splits one variable into two.
 */
export function planTemplateRename(
  table: Table,
  schema: TemplateSchema,
  from: string,
  newName: string,
  checks: ActionChecks = {},
  /**
   * An isolated region whose own path is renamed, instead of a path of the document, or a
   * repetition or stored collection whose items have the field.
   */
  owner: string = ROOT_ID,
): SemanticPlan {
  try {
    if (segments(newName).length !== 1) reject(newName, "expected one path segment", newName);
    if (segments(from).at(-1) === newName)
      reject(from, "the rename does not change the path", from);
  } catch (error) {
    reject(from, contractProblem(error), from);
  }
  const row = table.get(owner);
  const hasItems = row?.tag === TAGS.repeat || row?.tag === TAGS.collection;
  if (owner !== ROOT_ID && !isIsolated(row) && !hasItems)
    reject(owner, "only an isolated region, repetition or collection has paths of its own", from);
  if (pinsAround(table, owner).length > 0)
    reject(owner, "a pinned region keeps the paths of its source", from);
  const renamer = new Renamer(table, evaluateTemplate(table, schema).resolver, from, newName);
  renamer.run(owner);
  const to = [...segments(from).slice(0, -1), newName].join(".");
  const reads: ActionRead[] = [
    { node: ROOT_ID, templatePath: from },
    { node: ROOT_ID, templatePath: to },
    ...renamer.reads,
  ];
  return planSemanticAction(
    table,
    TEMPLATE_RENAME_POLICY,
    reads,
    {
      rule: "rename",
      apply: (builder) => {
        for (const { node, path, value } of renamer.writes) builder.set(node, path, value);
      },
    },
    [],
    checks,
  );
}
