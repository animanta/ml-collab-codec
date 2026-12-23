import type { Follower } from "./followers.ts";
import type { Taken } from "./match-properties.ts";
import type { Budget, Extent } from "./match-state.ts";
import type { Pattern } from "./pattern.ts";
import { isCut, isEdge, isUnitEdge, linkAcross, skipEmpty } from "./text-edges.ts";
import type { Hole, Sequence } from "./units.ts";

/** Something a value can be, and where the content after it begins. */
interface Filling {
  readonly to: number;
  readonly fact: Taken;
}

/** Every value that fits a variable at one position, shortest first, or why none does. */
export function fillings(
  pattern: Pattern,
  budget: Budget,
  unit: Hole,
  { sequence, from, limit }: Extent,
  following: readonly Follower[],
): { readonly found: Filling[]; readonly problem?: string } {
  const { path, instance, site, rule, content } = unit;
  const taken = (to: number): Taken => ({
    kind: "taken",
    path,
    instance,
    site,
    ...(rule === undefined ? {} : { rule }),
    range: { sequence, from, to },
  });
  const first = from < limit ? sequence.units[from] : undefined;
  if (typeof first === "object" && first.kind === "blank") {
    const { link } = first;
    const reading = link.answered && !content ? pattern.readText(unit, "") : undefined;
    if (reading !== undefined && "problem" in reading) return { found: [], ...reading };
    return { found: [{ to: from + 1, fact: { ...taken(from + 1), link, ...reading } }] };
  }
  const found: Filling[] = [];
  let problem: string | undefined;
  let text = "";
  for (let to = from + 1; to <= limit; to += 1) {
    const last = sequence.units[to - 1];
    if (typeof last === "string") text += last;
    else if (!content) break;
    if (budget.steps <= 0) break;
    budget.steps -= 1;
    if (!mayEnd(following, sequence, from, to, limit)) continue;
    const link = linkAcross(sequence, from, to);
    const reading = content ? undefined : pattern.readText(unit, text);
    if (reading !== undefined && "problem" in reading) problem ??= reading.problem;
    else {
      const fact = { ...taken(to), ...(link === undefined ? {} : { link }), ...reading };
      found.push({ to, fact });
    }
  }
  return { found, ...(problem === undefined ? {} : { problem }) };
}

/** Whether a value may end before a unit, given what the template expects after it. */
function mayEnd(
  following: readonly Follower[],
  source: Sequence,
  from: number,
  to: number,
  limit: number,
): boolean {
  const at = skipEmpty(source, to);
  const unit = at < limit ? source.units[at] : undefined;
  return following.some((next) => {
    if (next.kind === "end") return at === source.units.length;
    if (next.kind === "text") return unit === next.points[0];
    if (next.kind === "element")
      return typeof unit === "object" && unit.kind === "element" && unit.row.tag === next.tag;
    // Nothing fixed follows, so only the content itself can say where a value ends.
    const edge = isEdge(source, to) || (next.kind === "hole" && isUnitEdge(source, to));
    return to === limit || (edge && isCut(source, from, to));
  });
}
