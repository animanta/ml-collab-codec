import type { SchemaProfile } from "../core/schema.ts";
import { COST, fits, propertyEdit, tokenAt, weighElement } from "./edits.ts";
import type { Edit, WordCounter } from "./edits.ts";
import { PropertyMatcher } from "./match-properties.ts";
import type { Fact, Taken, Trail } from "./match-properties.ts";
import type { Budget, Extent } from "./match-state.ts";
import type { Pattern, PatternUnit } from "./pattern.ts";
import { isEdge, linkAcross, lockAt, pieceAt, skipEmpty } from "./text-edges.ts";
import type { Element, Hole, Sequence } from "./units.ts";
import { valueEnds } from "./value-ends.ts";

interface Frame {
  readonly template: Sequence;
  readonly units: readonly PatternUnit[];
  readonly next: number;
  /** Code points already accounted for inside the next fixed text. */
  readonly skip: number;
  readonly source: Sequence;
  readonly at: number;
  readonly locked?: string;
  readonly up?: Frame;
}

interface State {
  readonly frame: Frame;
  readonly trail: Trail | undefined;
  readonly cost: number;
  /** After an insertion nothing is removed at the same place, so every change has one order. */
  readonly inserted: boolean;
  /** What the inputs captured and which elements correspond. */
  readonly found: string;
}

interface Alignment {
  readonly end: number;
  readonly cost: number;
  readonly facts: readonly Fact[];
}

type Fixed = Extract<PatternUnit, { kind: "text" }>;

/**
 * Finds the cheapest changes that make content fit a template. States are visited in the order
 * of their cost, so the first complete alignment is a cheapest one.
 */
export class Aligner {
  private readonly queue: State[][] = [];
  private readonly best = new Map<string, { cost: number; readonly found: Set<string> }>();
  private readonly numbers = new Map<Sequence, number>();
  private readonly properties: PropertyMatcher;

  constructor(
    private readonly pattern: Pattern,
    host: SchemaProfile,
    private readonly budget: Budget,
    private readonly extent: Extent,
    private readonly limit: number,
    private readonly words: WordCounter,
  ) {
    this.properties = new PropertyMatcher(pattern, host);
    const { sequence: source, from: at } = extent;
    const template = pattern.sequence;
    const units = pattern.units(template);
    const frame: Frame = { template, units, next: 0, skip: 0, source, at };
    this.push({ frame, trail: undefined, cost: 0, inserted: false, found: "" });
  }

  /** Compare the root elements of two whole documents before their content. */
  root(template: Element, source: Element): void {
    const [state] = this.queue[0] ?? [];
    this.queue.length = 0;
    this.best.clear();
    if (state === undefined) return;
    const place = { sequence: this.extent.sequence, at: 0 };
    const compared = this.compare(state, template, source, place);
    if (compared !== undefined) this.push({ ...state, ...compared });
  }

  /** The next alignment in order of cost, or undefined when none is left within the limits. */
  next(): Alignment | undefined {
    for (let cost = 0; cost < this.queue.length; cost += 1)
      for (let state = this.queue[cost]?.pop(); state; state = this.queue[cost]?.pop()) {
        if (this.budget.steps <= 0) return undefined;
        this.budget.steps -= 1;
        const end = this.advance(state);
        if (end === undefined) continue;
        const facts: Fact[] = [];
        for (let { trail } = state; trail !== undefined; trail = trail.previous)
          facts.push(trail.fact);
        return { end, cost, facts: facts.reverse() };
      }
    return undefined;
  }

  private push(state: State): void {
    if (state.cost > this.limit) return;
    const { template, next, skip, source, at } = state.frame;
    const key = [this.number(template), next, skip, this.number(source), at, state.inserted].join();
    const known = this.best.get(key);
    if (known !== undefined && known.cost < state.cost) return;
    if (known === undefined || known.cost > state.cost)
      this.best.set(key, { cost: state.cost, found: new Set([state.found]) });
    else if (known.found.has(state.found)) return;
    else known.found.add(state.found);
    (this.queue[state.cost] ??= []).push(state);
  }

  private number(sequence: Sequence): number {
    const known = this.numbers.get(sequence) ?? this.numbers.size;
    this.numbers.set(sequence, known);
    return known;
  }

  private bound({ source }: Frame): number {
    return source === this.extent.sequence ? this.extent.limit : source.units.length;
  }

  /** Content that has to be consumed to its end: an element or a whole document. */
  private closed({ up }: Frame): boolean {
    return up !== undefined || this.pattern.root !== undefined;
  }

  private advance(state: State): number | undefined {
    const { frame } = state;
    const unit = frame.units[frame.next];
    const at = skipEmpty(frame.source, frame.at);
    const closed = this.closed(frame);
    if (unit === undefined && !closed)
      return frame.at === this.bound(frame) || isEdge(frame.source, frame.at)
        ? frame.at
        : undefined;
    if (unit === undefined && at === frame.source.units.length) {
      if (frame.up === undefined) return at;
      this.push({ ...state, frame: frame.up, inserted: false });
      return undefined;
    }
    // Later pushes of the same cost are visited first, so fitting content comes last.
    const begun = closed || frame.at > this.extent.from;
    if (begun && !state.inserted) this.remove(state, at);
    if (unit?.kind === "text") this.text(state, unit, at);
    else if (unit?.kind === "element") this.element(state, unit, at);
    else if (unit?.kind === "hole") this.hole(state, unit, frame.at);
    // An input that a linked use inside the template leaves open cannot be repaired here.
    return undefined;
  }

  private edit(
    state: State,
    edit: Omit<Edit, "kind" | "sequence" | "locked">,
    cost: number,
    frame: Partial<Frame>,
  ): void {
    const { source, locked } = state.frame;
    const own = locked ?? lockAt(source, edit.from, edit.to);
    const fact: Edit = {
      ...edit,
      kind: "edit",
      sequence: source,
      ...(own === undefined ? {} : { locked: own }),
    };
    this.push({
      frame: { ...state.frame, ...frame },
      trail: { fact, previous: state.trail },
      cost: state.cost + cost,
      inserted: edit.from === edit.to,
      found: state.found,
    });
  }

  /** Skip content that the template does not have. */
  private remove(state: State, at: number): void {
    const { frame } = state;
    const unit = at < this.bound(frame) ? frame.source.units[at] : undefined;
    if (unit === undefined) return;
    const site = frame.template.owner;
    const token = tokenAt(frame.source.units, at, this.bound(frame));
    if (token === undefined)
      this.edit(state, { change: "extra", site, from: at, to: at + 1 }, COST.extra, { at: at + 1 });
    else {
      const part = frame.units[frame.next];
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
      this.push({ ...state, inserted: false, frame: { ...frame, ...after, at: end } });
    else if (found?.kind === wanted.kind)
      this.edit(state, { ...edit, from: at, to: found.to }, COST[wanted.kind], {
        ...after,
        at: found.to,
      });
  }

  private element(state: State, element: Element, at: number): void {
    const { frame } = state;
    const next = { next: frame.next + 1, skip: 0 };
    const cost = weighElement(this.pattern, element);
    const missing = { change: "missing", site: element.site, element, from: at, to: at } as const;
    this.edit(state, missing, cost, { ...next, at });
    const found = at < this.bound(frame) ? frame.source.units[at] : undefined;
    if (typeof found !== "object" || found.kind !== "element" || found.row.tag !== element.row.tag)
      return;
    if (!this.words.resembles(element.content, found.content)) return;
    const locked = frame.locked ?? lockAt(frame.source, at, at + 1);
    const inside = { ...state, frame: { ...frame, ...(locked === undefined ? {} : { locked }) } };
    const compared = this.compare(inside, element, found, { sequence: frame.source, at });
    if (compared === undefined) return;
    if (compared.cost + this.words.lacking(element.content, found.content) > this.limit) return;
    this.push({
      ...compared,
      inserted: false,
      frame: {
        template: element.content,
        units: this.pattern.units(element.content),
        next: 0,
        skip: 0,
        source: found.content,
        at: 0,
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
      edits.push(propertyEdit(property, place, found, state.frame.locked));
    });
    if ("message" in result) return undefined;
    let { trail } = result;
    let { cost } = state;
    for (const edit of edits) {
      trail = { fact: edit, previous: trail };
      cost += edit.change === "value" ? COST.value : COST.property;
    }
    return { trail, cost, found: `${state.found}|${found.site}` };
  }

  /** Try every end of a value, and also that it is absent or unreadable. */
  private hole(state: State, hole: Hole, at: number): void {
    const { frame } = state;
    const { source } = frame;
    const next = { next: frame.next + 1, skip: 0 };
    const limit = this.bound(frame);
    const value = { change: "value", site: hole.site, path: hole.path } as const;
    this.edit(state, { ...value, from: at, to: at }, COST.value, { ...next, at });
    const take = (to: number, cost: number, detail: Pick<Taken, "link" | "value">): void => {
      const range = { sequence: source, from: at, to };
      const { path, site, instance } = hole;
      const fact: Taken = { kind: "taken", path, instance, site, range, ...detail };
      this.push({
        frame: { ...frame, ...next, at: to },
        trail: { fact, previous: state.trail },
        cost: state.cost + cost,
        inserted: false,
        found: `${state.found}|${hole.site}:${at}-${to}`,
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
    const place = { ...frame, at, limit, closed: this.closed(frame) };
    for (const { to, cost, text } of valueEnds(this.pattern, hole, place, this.budget)) {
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
