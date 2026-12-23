import type { Pattern, PatternUnit } from "./pattern.ts";
import type { Repeat, Sequence } from "./units.ts";

/** One level of nesting. `up` continues after the part that contains it. */
export interface Frame {
  readonly template: Sequence;
  readonly units: readonly PatternUnit[];
  readonly next: number;
  readonly source: Sequence;
  readonly at: number;
  readonly up?: Frame;
  /**
   * The part continues in the same content instead of inside an element. For a repetition, `up`
   * stands at the repetition itself, so that another item can follow.
   */
  readonly inline?: { readonly from: number; readonly repeat?: Repeat };
  /** Set while the alternatives of the choice at `next` are being compared. */
  readonly chosen?: { readonly next: number; readonly shown: readonly string[] };
}

/** What may come directly after a place in a template. */
export type Follower =
  | {
      readonly kind: "text";
      readonly points: readonly string[];
      /** A value comes directly after the text. */
      readonly beforeValue: boolean;
    }
  | { readonly kind: "element"; readonly tag: string }
  | { readonly kind: "hole" }
  /** The end of an element or of a whole document. */
  | { readonly kind: "end" }
  /** The end of a region, whose surroundings the template does not know. */
  | { readonly kind: "open" };

/** Adds what a list of units can begin with. Reports whether it can also show nothing. */
function begin(pattern: Pattern, units: readonly PatternUnit[], out: Follower[]): boolean {
  for (const [index, unit] of units.entries())
    if (!beginUnit(pattern, unit, units[index + 1], out)) return false;
  return true;
}

function beginUnit(
  pattern: Pattern,
  unit: PatternUnit,
  next: PatternUnit | undefined,
  out: Follower[],
): boolean {
  const inside = (content: Sequence): boolean => begin(pattern, pattern.units(content), out);
  switch (unit.kind) {
    case "text":
      out.push({ kind: "text", points: unit.points, beforeValue: next?.kind === "hole" });
      return false;
    case "element":
      out.push({ kind: "element", tag: unit.row.tag });
      return false;
    case "hole":
      out.push({ kind: "hole" });
      return false;
    case "optional":
    case "repeat":
      inside(unit.content);
      return true;
    case "choice": {
      const empty = unit.alternatives.map(({ content }) => inside(content));
      return unit.least === 0 || unit.loose || empty.includes(true);
    }
    default:
      return false;
  }
}

/** Whether part of a template can be there without showing anything. */
export function canShowNothing(pattern: Pattern, content: Sequence): boolean {
  return begin(pattern, pattern.units(content), []);
}

/** What a template can begin with. */
export function beginnings(pattern: Pattern): readonly Follower[] {
  const out: Follower[] = [];
  begin(pattern, pattern.units(pattern.sequence), out);
  return out;
}

/** What can follow the unit at which a frame stands. */
export function followers(pattern: Pattern, frame: Frame, whole: boolean): readonly Follower[] {
  const out: Follower[] = [];
  let at: Frame | undefined = { ...frame, next: frame.next + 1 };
  for (; at !== undefined; at = at.up) {
    if (!begin(pattern, at.units.slice(at.next), out)) return out;
    if (at.inline === undefined) {
      out.push({ kind: at.up === undefined && !whole ? "open" : "end" });
      return out;
    }
  }
  return out;
}

/** Whether nothing fixed has to follow, so that the content alone decides where a match ends. */
export function endsHere(pattern: Pattern, frame: Frame, whole: boolean): boolean {
  if (whole) return false;
  let at: Frame | undefined = frame;
  for (let next = frame.next + 1; at !== undefined; at = at.up, next = at?.next ?? 0) {
    if (!begin(pattern, at.units.slice(next), [])) return false;
    if (at.inline === undefined) return at.up === undefined;
  }
  return false;
}
