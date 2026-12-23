import { ROOT_ID, children } from "../core/table.ts";
import type { JsonValue } from "../core/types.ts";
import type { Authoring } from "./answer-store.ts";
import { scalarText } from "./answers.ts";
import { overlaps } from "./computed.ts";
import type { TemplateExpression } from "./expression.ts";
import { TAGS, reject } from "./format.ts";
import { stagedScopes } from "./projection.ts";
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
  { builder, newId, store }: Authoring,
  alternatives: readonly TemplateAlternative[],
  { path, select, minimum, maximum }: ChoiceUse,
): string {
  const [first] = alternatives;
  if (first === undefined) return reject(path, "a choice needs at least one alternative", path);
  const { parent, index } = builder.position(first.region);
  const siblings = store.row(parent).children;
  for (const [offset, { region }] of alternatives.entries())
    if (store.row(region).tag !== TAGS.region || siblings[index + offset] !== region)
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

/** Add or change a computed value. An equal answer gives way to it, in a repetition for each item. */
export function computeValueAt(
  { builder, schema, newId, owners, store }: Authoring,
  path: string,
  expression: TemplateExpression,
  region: string,
): string {
  const { id: parent, tag } = store.row(region);
  if (parent !== ROOT_ID && tag !== TAGS.region && tag !== TAGS.repeat)
    reject(region, "a computed value belongs to the document root, a region or a repetition", path);
  const existing = children(builder.current(), parent).find(
    (item) => item.tag === TAGS.computed && pathOf(item) === path,
  );
  if (existing !== undefined) {
    builder.set(existing.id, "expression", expression as JsonValue);
    return existing.id;
  }
  const answers = store.targets(parent, path).flatMap((target) => {
    const row = store
      .carriers(target.scope, TAGS.answer)
      .find((item) => pathOf(item) === target.path);
    return row === undefined ? [] : [{ scope: target.scope, row }];
  });
  const values = (): (JsonValue | undefined)[] => {
    if (answers.length === 0) return [];
    const scopes = stagedScopes(builder.current(), schema, owners);
    return answers.map(({ scope }) => {
      const found = scopes.find(({ instance }) => (instance.at(-1) ?? ROOT_ID) === scope);
      return found?.inputs.find((candidate) => candidate.path === path)?.value;
    });
  };
  const before = values();
  answers.forEach(({ row }) => builder.deleteNode(row.id));
  const id = newId();
  store.append(parent, {
    id,
    tag: TAGS.computed,
    props: { path, expression: expression as JsonValue },
  });
  const after = values();
  const shown = (value: JsonValue | undefined): string =>
    value === undefined ? "nothing yet" : (scalarText(value) ?? "structured data");
  for (const [index, { row }] of answers.entries())
    if (before[index] === undefined || shown(before[index]) !== shown(after[index]))
      reject(
        [row.id, id],
        `${path}: the answer is ${shown(before[index])}, but the expression gives ${shown(after[index])}. Clear the answer first`,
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
