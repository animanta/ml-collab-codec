import { COST, fits, tokenAt } from "./edits.ts";
import type { Budget } from "./match-state.ts";
import type { Follower } from "./followers.ts";
import type { Pattern } from "./pattern.ts";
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
  /** What the template can show directly after the value. */
  readonly following: readonly Follower[];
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
function endCost({ source, at: from, limit, following }: Place, to: number): number | undefined {
  const at = skipEmpty(source, to);
  const unit = source.units[at];
  const marked = following.some((next) => {
    if (next.kind === "end") return at === source.units.length;
    if (next.kind === "element")
      return typeof unit === "object" && unit.kind === "element" && unit.row.tag === next.tag;
    if (next.kind !== "text") return false;
    const wanted = tokenAt(next.points, 0, next.points.length);
    if (wanted === undefined) return false;
    const joined = next.beforeValue && wanted.to === next.points.length;
    return fits(source, at, limit, wanted, joined) !== undefined;
  });
  if (marked) return 0;
  const joins = following.some(({ kind }) => kind === "hole");
  const edge = to === limit || isEdge(source, to) || (joins && isUnitEdge(source, to));
  if (!edge || !isCut(source, from, to)) return undefined;
  if (following.some(({ kind }) => kind !== "text" && kind !== "element")) return 0;
  const last = source.units[to - 1];
  return typeof last === "string" && tokenAt([last], 0, 1)?.kind === "mark"
    ? COST.ragged
    : COST.guess;
}
