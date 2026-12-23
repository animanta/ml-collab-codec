import type { TableNode } from "../core/table.ts";
import type { Expression } from "./expression.ts";
import { reject, within } from "./format.ts";
import { pathOf } from "./rows.ts";

export interface ComputedRow {
  readonly row: TableNode;
  readonly path: string;
  readonly expression: Expression;
  /** Collections that lead to the item it belongs to. See `levelOf`. */
  readonly level: string;
}

/** Whether two paths name the same value, or one contains the other. */
export function overlaps(a: string, b: string): boolean {
  return within(a, b) || within(b, a);
}

/** The level of the items of a collection. The scope itself has the level "". */
export function levelOf(level: string, path: string): string {
  return level === "" ? path : `${level}/${path}`;
}

export function collectionsOf(level: string): readonly string[] {
  return level === "" ? [] : level.split("/");
}

type Need = readonly [level: string, path: string];

/** What an expression reads at each level. `root` is the level of the document, if it is one. */
function needsOf(item: Expression, level: string | undefined, root: string | undefined): Need[] {
  switch (item.kind) {
    case "value":
      return [];
    case "read": {
      const at = item.read.from === undefined ? level : root;
      return at === undefined ? [] : [[at, item.read.read]];
    }
    case "round":
      return needsOf(item.operand, level, root);
    case "operation":
      return item.operands.flatMap((operand) => needsOf(operand, level, root));
    case "sum": {
      const at = item.read.from === undefined ? level : root;
      const items = at === undefined ? undefined : levelOf(at, item.read.read);
      return needsOf(item.operand, items, root);
    }
  }
}

/**
 * Group computed values so that each group reads only earlier ones. Items and the scope that
 * holds them can read each other, so they are ordered together. Values of an enclosing scope
 * are complete before a linked use is resolved, so they cannot take part in a cycle.
 */
export function computationOrder(
  items: readonly ComputedRow[],
  isDocument: boolean,
): readonly (readonly ComputedRow[])[] {
  for (const [index, item] of items.entries())
    for (const other of items.slice(0, index))
      if (item.level === other.level && overlaps(item.path, other.path))
        reject([other.row.id, item.row.id], `${item.path}: computed more than once`, item.path);
  const needs = new Map(
    items.map((item) => {
      const reads = needsOf(item.expression, item.level, isDocument ? "" : undefined);
      const needed = items.filter((other) =>
        reads.some(([level, path]) => level === other.level && overlaps(path, other.path)),
      );
      return [item, needed];
    }),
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
  return refuseCycle(trail.slice(next === undefined ? 0 : trail.indexOf(next)));
}

export function refuseCycle(loop: readonly ComputedRow[]): never {
  const paths = [...loop, ...loop.slice(0, 1)].map(({ path }) => path);
  return reject(
    loop.map(({ row }) => row.id),
    `computed values depend on each other: ${paths.join(" reads ")}`,
    paths[0],
  );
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
