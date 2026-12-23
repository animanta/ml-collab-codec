import type { Link, Piece, Sequence } from "./units.ts";

const WORD = /[\p{L}\p{N}\p{M}_]/u;
/** Scripts written without spaces give no hint about where a word ends. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const LETTER = /\p{L}/u;
const DIGIT = /\p{N}/u;
const SIGN = /[.,-]/u;
const MARK = /\p{M}/u;
const SPACE = /\s/u;

export function pieceAt({ pieces }: Sequence, unit: number): Piece | undefined {
  let low = 0;
  let high = pieces.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((pieces[middle]?.start ?? 0) <= unit) low = middle + 1;
    else high = middle;
  }
  return pieces[low - 1];
}

/** Empty answers show nothing, so fixed content continues past them. */
export function skipEmpty({ units }: Sequence, at: number): number {
  for (; ; at += 1) {
    const unit = units[at];
    if (typeof unit !== "object" || unit.kind !== "blank" || !unit.link.answered) return at;
  }
}

/** A match may start or end here: outside words, numbers, variables and linked uses. */
export function isEdge(sequence: Sequence, at: number): boolean {
  const { units } = sequence;
  const before = units[at - 1];
  const after = units[at];
  if (before === undefined || after === undefined) return true;
  const left = pieceAt(sequence, at - 1);
  const right = pieceAt(sequence, at);
  if (left?.atomic === true && left.row === right?.row) return false;
  if (typeof before !== "string" || typeof after !== "string") return true;
  if (MARK.test(after)) return false;
  if (DIGIT.test(after) && SIGN.test(before)) {
    const earlier = units[at - 2];
    return before !== "-" && !(typeof earlier === "string" && DIGIT.test(earlier));
  }
  const later = units[at + 1];
  if (DIGIT.test(before) && /[.,]/u.test(after) && typeof later === "string" && DIGIT.test(later))
    return false;
  if (UNSPACED.test(before) || UNSPACED.test(after)) return true;
  return !(WORD.test(before) && WORD.test(after));
}

/** Between two adjacent variables, a number may touch its unit, as in "30px". */
export function isUnitEdge({ units }: Sequence, at: number): boolean {
  const [before, after] = [units[at - 1], units[at]];
  return (
    typeof before === "string" &&
    typeof after === "string" &&
    ((DIGIT.test(before) && LETTER.test(after)) || (LETTER.test(before) && DIGIT.test(after)))
  );
}

/** A value whose end is a guess does not include surrounding space. */
export function isCut({ units }: Sequence, from: number, to: number): boolean {
  const first = units[from];
  const last = units[to - 1];
  return (
    !(typeof first === "string" && SPACE.test(first)) &&
    !(typeof last === "string" && SPACE.test(last))
  );
}

/** The one variable whose shown content is exactly this range. */
export function linkAcross(sequence: Sequence, from: number, to: number): Link | undefined {
  const link = pieceAt(sequence, from)?.link;
  if (link === undefined) return undefined;
  const has = (unit: number): boolean =>
    unit >= 0 && unit < sequence.units.length && pieceAt(sequence, unit)?.link === link;
  if (has(from - 1) || has(to)) return undefined;
  for (let unit = from; unit < to; unit += 1) if (!has(unit)) return undefined;
  return link;
}

export function siteAt(sequence: Sequence, at: number): string {
  return pieceAt(sequence, at)?.row ?? sequence.owner;
}

export function describe({ units }: Sequence, at: number, limit = units.length): string {
  const unit = at < limit ? units[at] : undefined;
  if (unit === undefined) return "the end of the content";
  if (typeof unit === "object" && unit.kind === "pending")
    return unit.over === undefined
      ? `the region ${unit.site}, whose condition is still open`
      : `the repetition ${unit.site}, whose collection is not supplied`;
  if (
    typeof unit === "object" &&
    (unit.kind === "optional" || unit.kind === "choice" || unit.kind === "repeat")
  )
    return "a part that the template can leave out";
  if (typeof unit === "object")
    return unit.kind === "element"
      ? `<${unit.row.tag}>`
      : `the unanswered variable ${unit.kind === "blank" ? unit.link.path : unit.path}`;
  const rest = units.slice(at, Math.min(at + 40, limit));
  const end = rest.findIndex((item) => typeof item !== "string");
  return `"${rest
    .slice(0, end < 0 ? rest.length : end)
    .map(String)
    .join("")}"`;
}

/** A variable or linked use that shows part of a range, or contains the position. */
export function lockAt(sequence: Sequence, from: number, to: number): string | undefined {
  const before = pieceAt(sequence, from - 1);
  if (from === to) {
    const after = pieceAt(sequence, from);
    return from > 0 && before?.atomic === true && before.row === after?.row
      ? (before.link?.site ?? before.row)
      : undefined;
  }
  for (let unit = from; unit < to; unit += 1) {
    const piece = pieceAt(sequence, unit);
    if (piece?.atomic === true) return piece.link?.site ?? piece.row;
  }
  return undefined;
}
