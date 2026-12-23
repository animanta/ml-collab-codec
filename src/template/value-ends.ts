import { COST, fits, tokenAt } from "./edits.ts";
import type { Budget } from "./match-state.ts";
import type { Pattern, PatternUnit } from "./pattern.ts";
import { isCut, isEdge, isUnitEdge, skipEmpty } from "./text-edges.ts";
import type { Hole, Sequence } from "./units.ts";

/** Longest number or truth value to look for, in code points. */
const SCALAR = 40;
/** Ends to try for a value when what should follow it is missing. */
const GUESSES = 8;

interface Place {
  readonly source: Sequence;
  readonly at: number;
  readonly limit: number;
  /** The content has to be consumed to its end. */
  readonly closed: boolean;
  readonly units: readonly PatternUnit[];
  /** The value among the units of the template. */
  readonly next: number;
}

interface End {
  readonly to: number;
  readonly cost: number;
  readonly text: string;
}

/** Where a value may end, nearest first. Only text or, for document content, anything. */
export function* valueEnds(
  pattern: Pattern,
  { content, path, instance }: Hole,
  place: Place,
  budget: Budget,
): Iterable<End> {
  const { source, at, limit } = place;
  const { type } = pattern.contract(instance, path);
  const short = !content && (type === "integer" || type === "number" || type === "boolean");
  const last = short ? Math.min(limit, at + SCALAR) : limit;
  let text = "";
  let guesses = 0;
  for (let to = at + 1; to <= last && budget.steps > 0; to += 1) {
    const unit = source.units[to - 1];
    if (typeof unit === "string") text += unit;
    else if (!content) return;
    const cost = endCost(place, to);
    if (cost === undefined) continue;
    budget.steps -= 1;
    if (cost > 0 && (guesses += 1) > GUESSES && to < limit) continue;
    yield { to, cost, text };
  }
}

/** Zero where something marks the end of the value, and undefined where no value may end. */
function endCost(
  { source, at: from, limit, closed, units, next }: Place,
  to: number,
): number | undefined {
  const following = units[next + 1];
  const at = skipEmpty(source, to);
  if (following === undefined && closed && at === source.units.length) return 0;
  if (following?.kind === "text") {
    const wanted = tokenAt(following.points, 0, following.points.length);
    const value = wanted?.to === following.points.length && units[next + 2]?.kind === "hole";
    if (wanted && fits(source, at, limit, wanted, value) !== undefined) return 0;
  }
  const unit = source.units[at];
  if (
    following?.kind === "element" &&
    typeof unit === "object" &&
    unit.kind === "element" &&
    unit.row.tag === following.row.tag
  )
    return 0;
  const edge =
    to === limit || isEdge(source, to) || (following?.kind === "hole" && isUnitEdge(source, to));
  if (!edge || !isCut(source, from, to)) return undefined;
  if (following === undefined || following.kind === "hole") return 0;
  const last = source.units[to - 1];
  return typeof last === "string" && tokenAt([last], 0, 1)?.kind === "mark"
    ? COST.ragged
    : COST.guess;
}
