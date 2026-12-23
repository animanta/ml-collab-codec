import type { Mark, Trail } from "./match-properties.ts";
import type { Repeat, Sequence } from "./units.ts";

/** Record that repeated content or one item of it begins or ends here. */
export function mark(
  previous: Trail | undefined,
  kind: Mark["kind"],
  unit: Repeat,
  sequence: Sequence,
  at: number,
): Trail {
  return { fact: { kind, unit, sequence, at }, previous };
}

/** Where the item that has just ended began. Items of nested repetitions lie between. */
export function beforeItem(trail: Trail | undefined): Trail | undefined {
  let depth = 0;
  for (let at = trail; at !== undefined; at = at.previous) {
    if (at.fact.kind === "itemEnd") depth += 1;
    if (at.fact.kind === "item" && (depth -= 1) < 0) return at.previous;
  }
  return undefined;
}
