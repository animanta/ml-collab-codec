import { ROOT_ID, children } from "../core/table.ts";
import type { JsonValue } from "../core/types.ts";
import { scalarText } from "./answers.ts";
import type { Authoring } from "./author-answer.ts";
import { overlaps } from "./computed.ts";
import type { TemplateExpression } from "./expression.ts";
import { TAGS, reject } from "./format.ts";
import { scopeOwner } from "./isolation.ts";
import { projectTemplate } from "./projection.ts";
import { pathOf } from "./rows.ts";
import { ScopeReader } from "./scope.ts";

export interface TemplateAlternative {
  readonly region: string;
  /** Names the alternative in the answer. */
  readonly option: string;
}

export interface ChoiceUse {
  readonly path: string;
  readonly select: "one" | "many";
  /** How many alternatives of `many` have to be selected. */
  readonly minimum?: number;
  readonly maximum?: number;
}

/** Turn adjacent regions into the alternatives of one choice. */
export function createChoice(
  { builder, newId, row }: Authoring,
  alternatives: readonly TemplateAlternative[],
  { path, select, minimum, maximum }: ChoiceUse,
): string {
  const [first] = alternatives;
  if (first === undefined) return reject(path, "a choice needs at least one alternative", path);
  const { parent, index } = builder.position(first.region);
  const siblings = row(parent).children;
  for (const [offset, { region }] of alternatives.entries())
    if (row(region).tag !== TAGS.region || siblings[index + offset] !== region)
      reject(region, "list adjacent regions in document order", path);
  const id = newId();
  const props = {
    path,
    select,
    ...(minimum === undefined ? {} : { minimum }),
    ...(maximum === undefined ? {} : { maximum }),
  };
  builder.insertNode(parent, index, { id, tag: TAGS.choice, props });
  for (const [position, { region, option }] of alternatives.entries()) {
    builder.moveNode(region, id, position);
    builder.set(region, "option", option);
  }
  return id;
}

/** Add or change a computed value. An equal answer gives way to it. */
export function computeValueAt(
  { builder, schema, newId, owners, row }: Authoring,
  path: string,
  expression: TemplateExpression,
  region: string,
): string {
  const parent = row(region);
  if (parent.id !== ROOT_ID && parent.tag !== TAGS.region)
    reject(region, "a computed value belongs to the document root or a region", path);
  const existing = children(builder.current(), parent.id).find(
    (item) => item.tag === TAGS.computed && pathOf(item) === path,
  );
  if (existing !== undefined) {
    builder.set(existing.id, "expression", expression as JsonValue);
    return existing.id;
  }
  const scope = scopeOwner((id) => builder.read(id), parent.id);
  const input = () =>
    projectTemplate(builder.current(), schema, owners)
      .scopes.find(({ instance }) => (instance.at(-1) ?? ROOT_ID) === scope)
      ?.inputs.find((candidate) => candidate.path === path);
  const answer = children(builder.current(), scope).find(
    (item) => item.tag === TAGS.answer && pathOf(item) === path,
  );
  const before = answer === undefined ? undefined : input()?.value;
  if (answer !== undefined) builder.deleteNode(answer.id);
  const id = newId();
  const props = { path, expression: expression as JsonValue };
  builder.insertNode(parent.id, parent.children.length - Number(answer?.parentId === parent.id), {
    id,
    tag: TAGS.computed,
    props,
  });
  if (answer === undefined) return id;
  const after = input()?.value;
  const shown = (value: JsonValue | undefined): string =>
    value === undefined ? "nothing yet" : (scalarText(value) ?? "structured data");
  if (before === undefined || shown(before) !== shown(after))
    reject(
      [answer.id, id],
      `${path}: the answer is ${shown(before)}, but the expression gives ${shown(after)}. Clear the answer first`,
      path,
    );
  return id;
}

/** Answers cannot replace a computed value. */
export function refuseComputed({ builder, schema }: Authoring, scope: string, path: string): void {
  const table = builder.current();
  const rows = [...table.values()].filter(
    (row) => row.tag === TAGS.computed && overlaps(pathOf(row), path),
  );
  if (rows.length === 0) return;
  const { computed } = new ScopeReader(table, schema.host).scope(scope);
  const found = computed.find((row) => pathOf(row) === path || path.startsWith(`${pathOf(row)}.`));
  if (found !== undefined)
    reject(found.id, `${path}: this value is computed. Change the inputs it reads`, path);
}
