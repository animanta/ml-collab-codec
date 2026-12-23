import type { SchemaProfile } from "../core/schema.ts";
import { endsHere, followers } from "./followers.ts";
import { fillings } from "./fillings.ts";
import type { Frame } from "./followers.ts";
import { PropertyMatcher } from "./match-properties.ts";
import type { Fact, Trail } from "./match-properties.ts";
import { beforeItem, mark } from "./marks.ts";
import type { Budget, Extent, Failure } from "./match-state.ts";
import type { Pattern, PatternUnit } from "./pattern.ts";
import type { Choice, Element, Hole, Optional, Repeat, Sequence } from "./units.ts";
import { describe, isEdge, siteAt, skipEmpty } from "./text-edges.ts";

interface State {
  readonly frame: Frame;
  readonly trail: Trail | undefined;
  /** Template parts satisfied so far. The furthest failure explains a mismatch best. */
  readonly progress: number;
  /** A repetition stopped here although the next item fits as well. Something has to follow. */
  readonly short?: number;
}

/**
 * Tries one template at one position. Every way to divide the content is a separate result.
 * An explicit stack keeps deep documents and long searches within bounds.
 */
export class Matcher {
  failure: Failure | undefined;
  private readonly stack: State[] = [];
  private readonly properties: PropertyMatcher;
  /** A whole document has to be consumed to its end. */
  private whole = false;
  /** Places at which another item of a repetition fits. */
  private readonly continued = new Set<Trail>();
  /** States that end a repetition. Everything that begins with one more item comes first. */
  private readonly stopping = new WeakSet<State>();

  constructor(
    private readonly pattern: Pattern,
    host: SchemaProfile,
    private readonly budget: Budget,
    private readonly extent: Extent,
  ) {
    this.properties = new PropertyMatcher(pattern, host);
    this.stack.push(this.begin(undefined, 0));
  }

  /** Compare a whole document, starting with its root element. */
  root(template: Element, source: Element): void {
    this.stack.length = 0;
    this.whole = true;
    const place = { sequence: this.extent.sequence, at: 0 };
    const result = this.properties.compare(template, source, place, undefined);
    if ("message" in result) this.record({ progress: 0, ...place, ...result });
    else this.stack.push(this.begin(result.trail, 1));
  }

  private begin(trail: Trail | undefined, progress: number): State {
    const { sequence: source, from: at } = this.extent;
    const template = this.pattern.sequence;
    const units = this.pattern.units(template);
    return { frame: { template, units, next: 0, source, at }, trail, progress };
  }

  /** The next complete division, or undefined when none is left or the budget is spent. */
  next(): { readonly end: number; readonly facts: readonly Fact[] } | undefined {
    for (let state = this.stack.pop(); state !== undefined; state = this.stack.pop()) {
      if (this.budget.steps <= 0) {
        this.stack.push(state);
        return undefined;
      }
      this.budget.steps -= 1;
      const end = this.advance(state);
      if (end === undefined || end === state.short) continue;
      if (end === this.extent.from && !this.whole) {
        this.fail(state, end, this.pattern.sequence.owner, 0, {
          message: "the template would show nothing here",
        });
        continue;
      }
      const facts: Fact[] = [];
      for (let { trail } = state; trail !== undefined; trail = trail.previous)
        facts.push(trail.fact);
      return { end, facts: facts.reverse() };
    }
    return undefined;
  }

  private limit({ source }: Frame): number {
    return source === this.extent.sequence ? this.extent.limit : source.units.length;
  }

  private advance(state: State): number | undefined {
    const { frame, progress } = state;
    const unit = frame.units[frame.next];
    if (unit === undefined) return this.close(state);
    if (unit.kind === "text") this.text(state, unit);
    else if (unit.kind === "element") this.element(state, unit);
    else if (unit.kind === "hole") this.hole(state, unit);
    else if (unit.kind === "optional") this.optional(state, unit);
    else if (unit.kind === "choice") this.choice(state, unit);
    else if (unit.kind === "repeat") this.repeat(state, unit);
    else {
      const [site, name] =
        unit.kind === "blank" ? [unit.link.site, unit.link.path] : [unit.site, undefined];
      this.fail(state, frame.at, site, progress, {
        ...(name === undefined ? {} : { path: name }),
        message: `${name ?? site}: the template itself leaves this part of a linked use open`,
      });
    }
    return undefined;
  }

  private close(state: State): number | undefined {
    const { frame, trail, progress } = state;
    const { source, up, inline } = frame;
    if (up !== undefined && inline !== undefined) {
      this.closeInline(state, up, inline);
      return undefined;
    }
    if (up === undefined && !this.whole) {
      if (frame.at === this.limit(frame) || isEdge(source, frame.at)) return frame.at;
      this.fail(state, frame.at, frame.template.owner, progress, {
        message: "the template ends inside a word or inside linked content",
      });
      return undefined;
    }
    const at = skipEmpty(source, frame.at);
    if (at < source.units.length)
      this.fail(state, at, frame.template.owner, progress, {
        message: `unexpected ${describe(source, at)} after the end of the template's content`,
      });
    else if (up === undefined) return at;
    else this.stack.push({ ...state, frame: up, trail, progress: progress + 1 });
    return undefined;
  }

  /** An optional or repeated part has to show something. Only a selected alternative can be empty. */
  private closeInline(state: State, up: Frame, inline: NonNullable<Frame["inline"]>): void {
    const { at, source } = state.frame;
    const { from, repeat } = inline;
    if (at === from && up.chosen === undefined) return;
    const next = { ...state, frame: { ...up, at } };
    if (repeat === undefined) {
      this.stack.push(next);
      return;
    }
    const before = beforeItem(state.trail);
    if (before !== undefined) this.continued.add(before);
    this.stack.push({ ...next, trail: mark(state.trail, "itemEnd", repeat, source, at) });
  }

  /** Compare a part of the template with the content that follows, without entering an element. */
  private enter(
    state: State,
    content: Sequence,
    trail: Trail | undefined,
    up: Frame,
    repeat?: Repeat,
  ): State {
    const { source, at } = state.frame;
    const units = this.pattern.units(content);
    const inline = { from: at, ...(repeat === undefined ? {} : { repeat }) };
    const frame: Frame = { template: content, units, next: 0, source, at, up, inline };
    return { ...state, frame, trail };
  }

  private optional(state: State, unit: Optional): void {
    const { frame, trail } = state;
    const up = { ...frame, next: frame.next + 1 };
    const branch = (shown: boolean): Trail => ({
      fact: { kind: "branch", unit, shown },
      previous: trail,
    });
    this.stack.push({ ...state, frame: up, trail: branch(false) });
    this.stack.push(this.enter(state, unit.content, branch(true), up));
  }

  /** Every selection within the limits, in document order. */
  private choice(state: State, unit: Choice): void {
    const { frame, trail, progress } = state;
    const { alternatives, least, most, loose } = unit;
    const { chosen: begun = { next: 0, shown: [] }, ...place } = frame;
    const { next, shown } = begun;
    const alternative = alternatives[next];
    if (alternative === undefined) {
      if (shown.length < least && !loose) {
        const names = alternatives.map(({ option }) => option).join(", ");
        const found = describe(frame.source, frame.at, this.limit(frame));
        const message = `${unit.path}: expected ${least > 1 ? least : "one"} of ${names} but found ${found}`;
        // This says more than what the last alternative expected at the same place.
        this.fail(state, frame.at, unit.site, progress + 0.5, { path: unit.path, message });
        return;
      }
      const fact = { kind: "chosen", unit, shown } as const;
      const after = { ...place, next: place.next + 1 };
      this.stack.push({ ...state, frame: after, trail: { fact, previous: trail } });
      return;
    }
    const branch = (selected: boolean): Trail => ({
      fact: { kind: "branch", unit: alternative, shown: selected },
      previous: trail,
    });
    const rest = (list: readonly string[]): Frame => ({
      ...place,
      chosen: { next: next + 1, shown: list },
    });
    this.stack.push({ ...state, frame: rest(shown), trail: branch(false) });
    if (shown.length < most)
      this.stack.push(
        this.enter(state, alternative.content, branch(true), rest([...shown, alternative.site])),
      );
  }

  /** Each item consumes content, so the number of items is bounded by the content. */
  private repeat(state: State, unit: Repeat): void {
    const { frame, trail } = state;
    const { source, at } = frame;
    const last = trail?.fact;
    const continues = last !== undefined && "unit" in last && last.unit === unit;
    const begun =
      continues && (last.kind === "itemEnd" || last.kind === "run")
        ? trail
        : mark(trail, "run", unit, source, at);
    if (begun === undefined) return;
    if (this.stopping.has(state)) {
      const shorter = this.continued.has(begun) && endsHere(this.pattern, frame, this.whole);
      this.stack.push({
        ...state,
        frame: { ...frame, next: frame.next + 1 },
        trail: mark(begun, "runEnd", unit, source, at),
        ...(shorter ? { short: at } : {}),
      });
      return;
    }
    const stop = { ...state, trail: begun };
    this.stopping.add(stop);
    this.stack.push(stop);
    if (skipEmpty(source, at) < this.limit(frame))
      this.stack.push(
        this.enter(state, unit.content, mark(begun, "item", unit, source, at), frame, unit),
      );
  }

  private text(state: State, unit: Extract<PatternUnit, { kind: "text" }>): void {
    const { frame } = state;
    let { at } = frame;
    const limit = this.limit(frame);
    for (const [offset, point] of unit.points.entries()) {
      at = skipEmpty(frame.source, at);
      if (at < limit && frame.source.units[at] === point) {
        at += 1;
        continue;
      }
      const rest = unit.points.slice(offset, offset + 40).join("");
      const site = siteAt(frame.template, unit.start + offset);
      this.fail(state, Math.min(at, limit), site, state.progress + offset, {
        message: `expected "${rest}" but found ${describe(frame.source, at, limit)}`,
      });
      return;
    }
    this.proceed(state, at, state.trail, unit.points.length);
  }

  private element(state: State, unit: Element): void {
    const { frame } = state;
    const at = skipEmpty(frame.source, frame.at);
    const limit = this.limit(frame);
    const found = at < limit ? frame.source.units[at] : undefined;
    if (typeof found !== "object" || found.kind !== "element" || found.row.tag !== unit.row.tag) {
      this.fail(state, at, unit.site, state.progress, {
        message: `expected <${unit.row.tag}> but found ${describe(frame.source, at, limit)}`,
      });
      return;
    }
    const place = { sequence: frame.source, at };
    const result = this.properties.compare(unit, found, place, state.trail);
    if ("message" in result) {
      this.record({ progress: state.progress, ...place, ...result });
      return;
    }
    this.stack.push({
      frame: {
        template: unit.content,
        units: this.pattern.units(unit.content),
        next: 0,
        source: found.content,
        at: 0,
        up: { ...frame, next: frame.next + 1, at: at + 1 },
      },
      trail: result.trail,
      progress: state.progress + 1,
    });
  }

  /** Try every end that the following template part allows, shortest first. */
  private hole(state: State, unit: Hole): void {
    const { frame, progress, trail } = state;
    const { source, at } = frame;
    const limit = this.limit(frame);
    const place = { sequence: source, from: at, limit };
    const following = followers(this.pattern, frame, this.whole);
    const { found, problem: message } = fillings(this.pattern, this.budget, unit, place, following);
    const { site, path } = unit;
    if (message !== undefined)
      this.record({ kind: "constraint", progress, site, sequence: source, at, path, message });
    else if (found.length === 0)
      this.fail(state, at, site, progress, {
        path,
        message: `${path}: no ${unit.content ? "content" : "text"} fits here, found ${describe(source, at, limit)}`,
      });
    for (const { fact, to } of found.reverse())
      this.proceed(state, to, { fact, previous: trail }, 1);
  }

  private proceed(state: State, at: number, trail: Trail | undefined, parts: number): void {
    const frame = { ...state.frame, next: state.frame.next + 1, at };
    this.stack.push({ frame, trail, progress: state.progress + parts });
  }

  private fail(
    { frame }: State,
    at: number,
    site: string,
    progress: number,
    detail: { readonly path?: string; readonly message: string },
  ): void {
    this.record({ kind: "structure", progress, site, sequence: frame.source, at, ...detail });
  }

  private record(failure: Failure): void {
    if (this.failure === undefined || failure.progress > this.failure.progress)
      this.failure = failure;
  }
}
