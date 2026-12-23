import type { SchemaProfile } from "../core/schema.ts";
import { COST, fits, propertyEdit, tokenAt, weighElement } from "./edits.ts";
import type { Edit, WordCounter } from "./edits.ts";
import { PartAligner } from "./align-parts.ts";
import { Frontier, Histories } from "./align-state.ts";
import type { Alignment, Frame, State } from "./align-state.ts";
import { followers } from "./followers.ts";
import type { Lessons, SequenceNumbers } from "./lessons.ts";
import { PropertyMatcher } from "./match-properties.ts";
import { mark } from "./marks.ts";
import type { Fact, Taken, Trail } from "./match-properties.ts";
import type { Budget, Extent } from "./match-state.ts";
import type { Pattern, PatternUnit } from "./pattern.ts";
import { isEdge, linkAcross, lockAt, pieceAt, skipEmpty } from "./text-edges.ts";
import { emptyRuns } from "./insertion.ts";
import type { Element, Hole, Repeat, Sequence } from "./units.ts";
import type { PartWeights } from "./weights.ts";
import { valueEnds } from "./value-ends.ts";

type Fixed = Extract<PatternUnit, { kind: "text" }>;

interface AlignerOptions {
  readonly budget: Budget;
  readonly words: WordCounter;
  readonly numbers: SequenceNumbers;
  readonly tolerance: number;
  readonly weights: PartWeights;
}

/**
 * Finds the cheapest changes that make content fit a template. States are visited in the order
 * of their cost, so the first complete alignment is a cheapest one.
 */
export class Aligner {
  private readonly frontier: Frontier;
  private readonly histories = new Histories();
  private readonly properties: PropertyMatcher;
  private readonly parts: PartAligner;
  private readonly start: State;

  constructor(
    private readonly pattern: Pattern,
    host: SchemaProfile,
    private readonly extent: Extent,
    lessons: Lessons,
    private readonly options: AlignerOptions,
  ) {
    const { numbers, tolerance, weights } = options;
    const { sequence: source, from: at } = extent;
    const template = pattern.sequence;
    this.properties = new PropertyMatcher(pattern, host);
    this.frontier = new Frontier(numbers, tolerance, weights.reserve(template));
    this.parts = new PartAligner(pattern, this.frontier, lessons, this.histories, weights);
    const units = pattern.units(template);
    const frame: Frame = { template, units, next: 0, skip: 0, source, at, context: 0 };
    this.start = {
      frame,
      trail: undefined,
      cost: 0,
      weight: weights.fixed,
      inserted: false,
      found: 0,
    };
  }

  /** Begin with the content, or with the root elements when these are two whole documents. */
  begin(roots?: { readonly template: Element; readonly source: Element }): void {
    const place = { sequence: this.extent.sequence, at: 0 };
    const compared =
      roots === undefined ? {} : this.compare(this.start, roots.template, roots.source, place);
    if (compared !== undefined) this.frontier.push({ ...this.start, ...compared });
  }

  /** The next alignment in order of cost, or undefined when none is left within the limits. */
  next(): Alignment | undefined {
    const { budget } = this.options;
    for (let state = this.frontier.pop(); state !== undefined; state = this.frontier.pop()) {
      if (budget.steps <= 0) return undefined;
      budget.steps -= 1;
      const end = this.advance(state);
      const { cost, weight } = state;
      if (end === undefined || end === state.short) continue;
      if (!this.frontier.isWithin(cost, weight)) continue;
      const facts: Fact[] = [];
      for (let { trail } = state; trail !== undefined; trail = trail.previous)
        facts.push(trail.fact);
      return { end, cost, weight, facts: facts.reverse() };
    }
    return undefined;
  }

  private bound({ source }: Frame): number {
    return source === this.extent.sequence ? this.extent.limit : source.units.length;
  }

  /** Content that has to be consumed to its end: an element or a whole document. */
  private closed({ up, inline }: Frame): boolean {
    if (inline !== undefined && up !== undefined) return this.closed(up);
    return up !== undefined || this.pattern.root !== undefined;
  }

  private advance(state: State): number | undefined {
    const { frame } = state;
    const unit = frame.units[frame.next];
    if (unit === undefined && frame.up !== undefined && frame.inline !== undefined) {
      this.parts.close(state, frame.up, frame.inline);
      return undefined;
    }
    if (state.stop === true && unit?.kind === "repeat") {
      this.parts.repeat(state, unit);
      return undefined;
    }
    const at = skipEmpty(frame.source, frame.at);
    const closed = this.closed(frame);
    if (unit === undefined && !closed)
      return frame.at === this.bound(frame) || isEdge(frame.source, frame.at)
        ? frame.at
        : undefined;
    if (unit === undefined && at === frame.source.units.length) {
      if (frame.up === undefined) return at;
      this.frontier.push({ ...state, frame: frame.up, inserted: false });
      return undefined;
    }
    // Later pushes of the same cost are visited first, so fitting content comes last.
    // What precedes a part of the template is removed before the part begins.
    const { inline } = frame;
    const opens = inline?.from === frame.at && frame.next === 0 && frame.skip === 0;
    const begun = !opens && (closed || frame.at > this.extent.from);
    if (begun && !state.inserted) this.remove(state, at);
    if (unit?.kind === "text") this.text(state, unit, at);
    else if (unit?.kind === "element") this.element(state, unit, at);
    else if (unit?.kind === "hole") this.hole(state, unit, frame.at);
    else if (unit?.kind === "optional") this.parts.optional(state, unit);
    else if (unit?.kind === "choice") this.parts.choice(state, unit);
    else if (unit?.kind === "repeat") this.parts.repeat(state, unit);
    // An input that a linked use inside the template leaves open cannot be repaired here.
    return undefined;
  }

  private edit(
    state: State,
    edit: Omit<Edit, "kind" | "sequence" | "locked" | "item">,
    cost: number,
    frame: Partial<Frame>,
    empty: readonly Repeat[] = [],
  ): void {
    const { source, locked, item } = state.frame;
    const own = locked ?? lockAt(source, edit.from, edit.to);
    const fact: Edit = {
      ...edit,
      kind: "edit",
      sequence: source,
      ...(item === undefined ? {} : { item }),
      ...(own === undefined ? {} : { locked: own }),
    };
    let trail: Trail = { fact, previous: state.trail };
    for (const unit of empty)
      for (const kind of ["run", "runEnd"] as const)
        trail = mark(trail, kind, unit, source, edit.from);
    this.frontier.push({
      ...state,
      frame: { ...state.frame, ...frame },
      trail,
      cost: state.cost + cost,
      inserted: edit.from === edit.to,
    });
  }

  /** Skip content that the template does not have. */
  private remove(state: State, at: number): void {
    const { frame } = state;
    const unit = at < this.bound(frame) ? frame.source.units[at] : undefined;
    if (unit === undefined) return;
    const site = frame.template.owner;
    const part = frame.units[frame.next];
    const token = tokenAt(frame.source.units, at, this.bound(frame));
    if (token === undefined)
      this.edit(state, { change: "extra", site, from: at, to: at + 1 }, COST.extra, { at: at + 1 });
    else {
      const fixed = part?.kind === "text" ? { part } : {};
      const edit = { change: "wording", site, from: at, to: token.to, text: "", ...fixed } as const;
      this.edit(state, edit, COST[token.kind], { at: token.to });
    }
  }

  private text(state: State, part: Fixed, at: number): void {
    const { frame } = state;
    const wanted = tokenAt(part.points, frame.skip, part.points.length);
    if (wanted === undefined) return;
    const limit = this.bound(frame);
    const done = wanted.to === part.points.length;
    const after = done ? { next: frame.next + 1, skip: 0 } : { skip: wanted.to };
    const site = pieceAt(frame.template, part.start + frame.skip)?.row ?? frame.template.owner;
    const edit = { change: "wording", site, part, text: wanted.text } as const;
    this.edit(state, { ...edit, from: at, to: at }, COST[wanted.kind], { ...after, at });
    const found = tokenAt(frame.source.units, at, limit);
    const value = done && frame.units[frame.next + 1]?.kind === "hole";
    const end = fits(frame.source, at, limit, wanted, value);
    if (end !== undefined)
      this.frontier.push({ ...state, inserted: false, frame: { ...frame, ...after, at: end } });
    else if (found?.kind === wanted.kind)
      this.edit(state, { ...edit, from: at, to: found.to }, COST[wanted.kind], {
        ...after,
        at: found.to,
      });
  }

  private element(state: State, element: Element, at: number): void {
    const { frame } = state;
    const { words, weights } = this.options;
    const next = { next: frame.next + 1, skip: 0 };
    const cost = weighElement(this.pattern, element);
    const missing = { change: "missing", site: element.site, element, from: at, to: at } as const;
    this.edit(state, missing, cost, { ...next, at }, emptyRuns(this.pattern, element.content));
    const found = at < this.bound(frame) ? frame.source.units[at] : undefined;
    if (typeof found !== "object" || found.kind !== "element" || found.row.tag !== element.row.tag)
      return;
    const values = frame.item === undefined ? 0 : weights.values(element.content);
    if (!words.resembles(element.content, found.content, values)) return;
    const locked = frame.locked ?? lockAt(frame.source, at, at + 1);
    const inside = { ...state, frame: { ...frame, ...(locked === undefined ? {} : { locked }) } };
    const compared = this.compare(inside, element, found, { sequence: frame.source, at });
    if (compared === undefined) return;
    const least = compared.cost + words.lacking(element.content, found.content);
    if (!this.frontier.allows({ ...state, cost: least })) return;
    this.frontier.push({
      ...state,
      ...compared,
      inserted: false,
      frame: {
        template: element.content,
        units: this.pattern.units(element.content),
        next: 0,
        skip: 0,
        source: found.content,
        at: 0,
        context: frame.context,
        ...(frame.item === undefined ? {} : { item: frame.item }),
        ...(frame.row === undefined ? {} : { row: frame.row }),
        ...(locked === undefined ? {} : { locked }),
        up: { ...frame, ...next, at: at + 1 },
      },
    });
  }

  private compare(
    state: State,
    element: Element,
    found: Element,
    place: { sequence: Sequence; at: number },
  ): Pick<State, "trail" | "cost" | "found"> | undefined {
    const edits: Edit[] = [];
    const result = this.properties.compare(element, found, place, state.trail, (property) => {
      edits.push(propertyEdit(property, place, found, state.frame));
    });
    if ("message" in result) return undefined;
    let { trail } = result;
    let { cost } = state;
    for (const edit of edits) {
      trail = { fact: edit, previous: trail };
      cost += edit.change === "value" ? COST.value : COST.property;
    }
    return { trail, cost, found: this.histories.add(state.found, found.site) };
  }

  /** Try every end of a value, and also that it is absent or unreadable. */
  private hole(state: State, hole: Hole, at: number): void {
    const { frame } = state;
    const { source } = frame;
    const next = { next: frame.next + 1, skip: 0 };
    const limit = this.bound(frame);
    const { path, site, instance, rule } = hole;
    const computed = rule === undefined ? {} : { rule };
    const value = { change: "value", site, path, instance, ...computed } as const;
    this.edit(state, { ...value, from: at, to: at }, COST.value, { ...next, at });
    const take = (to: number, cost: number, detail: Pick<Taken, "link" | "value">): void => {
      const range = { sequence: source, from: at, to };
      const fact: Taken = { kind: "taken", path, instance, site, range, ...computed, ...detail };
      this.frontier.push({
        ...state,
        frame: { ...frame, ...next, at: to },
        trail: { fact, previous: state.trail },
        cost: state.cost + cost,
        inserted: false,
        found: this.histories.add(state.found, `${site}:${at}-${to}`),
      });
    };
    const found = at < limit ? source.units[at] : undefined;
    if (typeof found === "object" && found.kind === "blank") {
      const empty = found.link.answered && !hole.content;
      const reading = empty ? this.pattern.readText(hole, "") : {};
      if (!("problem" in reading)) take(at + 1, 0, { link: found.link, ...reading });
      return;
    }
    const ends: (() => void)[] = [];
    const following = followers(this.pattern, frame, this.pattern.root !== undefined);
    const place = { source, at, limit, following };
    for (const { to, cost, text } of valueEnds(this.pattern, hole, place, this.options.budget)) {
      const link = linkAcross(source, at, to);
      const reading = hole.content ? {} : this.pattern.readText(hole, text);
      if (!("problem" in reading))
        ends.push(() => take(to, cost, { ...(link && { link }), ...reading }));
      else if (cost === 0)
        ends.push(() =>
          this.edit(state, { ...value, from: at, to }, COST.value, { ...next, at: to }),
        );
    }
    for (const end of ends.reverse()) end();
  }
}
