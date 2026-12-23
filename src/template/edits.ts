import type { Mark, PropertyDifference } from "./match-properties.ts";
import type { Pattern, PatternUnit } from "./pattern.ts";
import type { Rule } from "./rules.ts";
import type { Element, Sequence } from "./units.ts";

/** One difference between a template and the content it is aligned with. */
export interface Edit {
  readonly kind: "edit";
  /**
   * - `wording`: fixed text differs, is missing or is extra.
   * - `missing`: an element, an optional part or a row of the template is absent.
   * - `extra`: the template has no place for an element, a variable or a conditional region.
   * - `value`: an input has no readable value here.
   * - `property`: a fixed property differs.
   */
  readonly change: "wording" | "missing" | "extra" | "value" | "property";
  /** The template element that asks for the change. */
  readonly site: string;
  readonly sequence: Sequence;
  /** Units to replace. An empty range is an insertion. */
  readonly from: number;
  readonly to: number;
  readonly text?: string;
  readonly path?: string;
  /** Scope of the template that owns the input. */
  readonly instance?: readonly string[];
  /** How the template computes the input. */
  readonly rule?: Rule;
  /** The repeated item that the change belongs to. */
  readonly item?: Mark;
  /** A whole part to add. `over` names the collection when it is one of its items. */
  readonly insert?: { readonly content: Sequence; readonly over?: string };
  /** The template element to add, or the source element whose property differs. */
  readonly element?: Element;
  readonly property?: PropertyDifference;
  /** The fixed text a wording change belongs to. Neighboring changes to it become one. */
  readonly part?: PatternUnit;
  /** The linked use or variable that shows this content, which cannot be edited in place. */
  readonly locked?: string;
}

/** Later alignment costs are compared as whole numbers. */
export const COST = {
  word: 10,
  mark: 5,
  space: 1,
  element: 10,
  extra: 20,
  value: 20,
  /** What a value says about a repeated item, less than a missing one costs. */
  input: 15,
  property: 10,
  /** Breaks ties for a value whose end nothing marks, more so if it ends with punctuation. */
  guess: 1,
  ragged: 2,
} as const;

interface Token {
  readonly kind: "word" | "mark" | "space";
  readonly text: string;
  /** Unit behind the token. */
  readonly to: number;
}

const WORD = /[\p{L}\p{N}_]/u;
const SPACE = /\s/u;
const ACCENT = /\p{M}/u;
/** Without spaces between words, every character counts as one. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** The word, space or punctuation mark that starts at a unit. */
export function tokenAt(units: Sequence["units"], at: number, limit: number): Token | undefined {
  const first = units[at];
  if (at >= limit || typeof first !== "string") return undefined;
  const kind = WORD.test(first) ? "word" : SPACE.test(first) ? "space" : "mark";
  const single = kind === "mark" || UNSPACED.test(first);
  let text = first;
  let to = at + 1;
  for (let next = to; next < limit; next += 1) {
    const unit = units[next];
    // An empty answer inside a word shows nothing.
    if (typeof unit === "object" && unit.kind === "blank" && unit.link.answered) continue;
    if (typeof unit !== "string") break;
    const joins =
      ACCENT.test(unit) ||
      (!single && (kind === "word" ? WORD.test(unit) && !UNSPACED.test(unit) : SPACE.test(unit)));
    if (!joins) break;
    text += unit;
    to = next + 1;
  }
  return { kind, text, to };
}

/** The end of a template word in the content. When a value follows, it may continue the word. */
export function fits(
  { units }: Sequence,
  at: number,
  limit: number,
  wanted: Token,
  beforeValue: boolean,
): number | undefined {
  const found = tokenAt(units, at, limit);
  if (found === undefined || found.kind !== wanted.kind) return undefined;
  if (found.text === wanted.text) return found.to;
  if (!beforeValue || !found.text.startsWith(wanted.text)) return undefined;
  let to = at;
  for (let left = [...wanted.text].length; left > 0; to += 1)
    if (typeof units[to] === "string") left -= 1;
  return to;
}

/** How much fixed content a template has, in the units of `COST`. */
export function weigh(pattern: Pattern, sequence: Sequence): number {
  let total = 0;
  for (const unit of pattern.units(sequence)) {
    if (unit.kind === "element") total += weighElement(pattern, unit);
    if (unit.kind !== "text") continue;
    for (let at = 0; ;) {
      const token = tokenAt(unit.points, at, unit.points.length);
      if (token === undefined) break;
      total += COST[token.kind];
      at = token.to;
    }
  }
  return total;
}

export function weighElement(pattern: Pattern, { props, content }: Element): number {
  return COST.element + Object.keys(props).length * COST.property + weigh(pattern, content);
}

/** Whole words of a sequence. One that touches a value or a varying part may continue there. */
function countWords(units: Sequence["units"]): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  for (let at = 0; at < units.length;) {
    const token = tokenAt(units, at, units.length);
    const next = token === undefined ? undefined : units[token.to];
    const ends =
      typeof next !== "object" || !["hole", "optional", "choice", "repeat"].includes(next.kind);
    if (token?.kind === "word" && ends) out.set(token.text, (out.get(token.text) ?? 0) + 1);
    at = token?.to ?? at + 1;
  }
  return out;
}

/** Rules out elements with other words before they are aligned. One search shares a counter. */
export class WordCounter {
  private readonly known = new WeakMap<Sequence, ReadonlyMap<string, number>>();

  /** The least that an alignment costs: words of the template that the content does not have. */
  lacking(template: Sequence, source: Sequence): number {
    const words = this.count(source);
    let total = 0;
    for (const [word, count] of this.count(template))
      total += COST.word * Math.max(0, count - (words.get(word) ?? 0));
    return total;
  }

  /**
   * Whether an element shares half of its fixed words. Otherwise it is another element. In a
   * repeated item, `values` counts what its inputs say, because few words may be fixed there.
   */
  resembles(template: Sequence, source: Sequence, values: number): boolean {
    let total = values;
    for (const count of this.count(template).values()) total += COST.word * count;
    return 2 * this.lacking(template, source) <= total;
  }

  private count(sequence: Sequence): ReadonlyMap<string, number> {
    const words = this.known.get(sequence) ?? countWords(sequence.units);
    this.known.set(sequence, words);
    return words;
  }
}

export function propertyEdit(
  property: PropertyDifference,
  { sequence, at }: { readonly sequence: Sequence; readonly at: number },
  element: Element,
  { locked, item }: Pick<Edit, "locked" | "item">,
): Edit {
  const { path, site, instance, rule } = property;
  return {
    kind: "edit",
    change: path === undefined ? "property" : "value",
    site,
    sequence,
    from: at,
    to: at,
    element,
    property,
    ...(path === undefined ? {} : { path }),
    ...(instance === undefined ? {} : { instance }),
    ...(rule === undefined ? {} : { rule }),
    ...(item === undefined ? {} : { item }),
    ...(locked === undefined ? {} : { locked }),
  };
}
