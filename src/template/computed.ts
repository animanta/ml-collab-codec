import type { TableNode } from "../core/table.ts";
import type { JsonObject } from "../core/types.ts";
import { compute } from "./evaluator.ts";
import type { ConditionInput } from "./evaluator.ts";
import { readsOf } from "./expression.ts";
import type { Expression, TemplateRead } from "./expression.ts";
import { reject, within } from "./format.ts";
import { sourcesOf } from "./resolved.ts";
import type { Computation, Resolved } from "./resolved.ts";
import { pathOf } from "./rows.ts";

export interface ComputedRow {
  readonly row: TableNode;
  readonly path: string;
  readonly expression: Expression;
}

/** Whether two paths name the same value, or one contains the other. */
export function overlaps(a: string, b: string): boolean {
  return within(a, b) || within(b, a);
}

/**
 * Group the computed values of one scope so that each group reads only earlier ones. Values
 * of an enclosing scope are complete before a linked use is resolved, so they cannot take part
 * in a cycle.
 */
export function computationOrder(
  items: readonly ComputedRow[],
  isDocument: boolean,
): readonly (readonly ComputedRow[])[] {
  for (const [index, item] of items.entries())
    for (const other of items.slice(0, index))
      if (overlaps(item.path, other.path))
        reject([other.row.id, item.row.id], `${item.path}: computed more than once`, item.path);
  const needs = new Map(
    items.map((item) => [
      item,
      items.filter((other) =>
        readsOf(item.expression).some(
          ({ read, from }) => (from === undefined || isDocument) && overlaps(read, other.path),
        ),
      ),
    ]),
  );
  const groups: ComputedRow[][] = [];
  const done = new Set<ComputedRow>();
  let left = [...items];
  while (left.length > 0) {
    const ready = left.filter((item) => needs.get(item)?.every((other) => done.has(other)));
    if (ready.length === 0) cycle(left, needs);
    ready.forEach((item) => done.add(item));
    left = left.filter((item) => !done.has(item));
    groups.push(ready);
  }
  return groups;
}

/** Every remaining value waits for another, so following the needs ends in a cycle. */
function cycle(
  left: readonly ComputedRow[],
  needs: ReadonlyMap<ComputedRow, readonly ComputedRow[]>,
): never {
  const trail: ComputedRow[] = [];
  let next = left[0];
  while (next !== undefined && !trail.includes(next)) {
    trail.push(next);
    next = needs.get(next)?.find((other) => left.includes(other));
  }
  const loop = trail.slice(next === undefined ? 0 : trail.indexOf(next));
  const paths = [...loop, ...loop.slice(0, 1)].map(({ path }) => path);
  return reject(
    loop.map(({ row }) => row.id),
    `computed values depend on each other: ${paths.join(" reads ")}`,
    paths[0],
  );
}

/** Evaluate one computed value over the values that its scopes hold so far. */
export function computeIn(
  { row, path, expression }: ComputedRow,
  scopeOf: (read: TemplateRead) => Resolved,
  fact: (read: TemplateRead, scope: Resolved) => ConditionInput,
): Computation {
  const { result, skipped } = compute(expression, (read) => fact(read, scopeOf(read)), row.id);
  return {
    row: row.id,
    path,
    value: result.value,
    ...sourcesOf(expression, result, skipped, scopeOf),
  };
}

/** The type a computed value gives to its path, whether or not its inputs are answered. */
export function computedFacts(
  { row, expression }: ComputedRow,
  contractOf: (read: TemplateRead) => ConditionInput,
): JsonObject {
  return compute(expression, contractOf, row.id).result.contract;
}

/** A computed value is never stored, supplied by a link or shared from elsewhere. */
export function refuseCarriers(
  items: readonly ComputedRow[],
  answers: readonly TableNode[],
  links: readonly TableNode[],
): void {
  for (const { row, path } of items) {
    for (const link of links)
      if (overlaps(pathOf(link), path))
        reject([row.id, link.id], `${path}: computed here, so nothing else can supply it`, path);
    for (const answer of answers) {
      const at = pathOf(answer);
      const stored = within(at, path) || holds(answer.props["data"], path.slice(at.length + 1));
      if (overlaps(at, path) && stored)
        reject([row.id, answer.id], `${path}: computed here, so it cannot have an answer`, path);
    }
  }
}

function holds(data: unknown, member: string): boolean {
  let value = data;
  for (const key of member.split(".")) {
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return false;
    value = (value as Record<string, unknown>)[key];
  }
  return true;
}
