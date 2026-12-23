import type { SchemaProfile } from "../core/schema.ts";
import { PropertyMatcher } from "./match-properties.ts";
import type { Fact, Taken, Trail } from "./match-properties.ts";
import type { Pattern, PatternUnit } from "./pattern.ts";
import type { Element, Hole, Sequence } from "./units.ts";
import {
  describe,
  isCut,
  isEdge,
  isUnitEdge,
  linkAcross,
  siteAt,
  skipEmpty,
} from "./text-edges.ts";

/** One level of nesting. `up` continues after the element that contains it. */
interface Frame {
  readonly template: Sequence;
  readonly units: readonly PatternUnit[];
  readonly next: number;
  readonly source: Sequence;
  readonly at: number;
  readonly up?: Frame;
}

interface State {
  readonly frame: Frame;
  readonly trail: Trail | undefined;
  /** Template parts satisfied so far. The furthest failure explains a mismatch best. */
  readonly progress: number;
}

export interface Failure {
  readonly kind: "structure" | "constraint" | "reference";
  readonly progress: number;
  readonly site: string;
  readonly sequence: Sequence;
  readonly at: number;
  readonly path?: string;
  readonly message: string;
}

export interface Budget {
  steps: number;
}

/** Text or elements between two units of one sequence. */
export interface Extent {
  readonly sequence: Sequence;
  readonly from: number;
  /** The match may not read beyond this unit. */
  readonly limit: number;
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
      if (end === undefined) continue;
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
    else
      this.fail(state, frame.at, unit.link.site, progress, {
        path: unit.link.path,
        message: `${unit.link.path}: the template itself leaves this input of a linked use open`,
      });
    return undefined;
  }

  private close({ frame, trail, progress }: State): number | undefined {
    const { source, up } = frame;
    const state = { frame, trail, progress };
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
    else this.stack.push({ frame: up, trail, progress: progress + 1 });
    return undefined;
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
    const { frame } = state;
    const { source, at } = frame;
    const limit = this.limit(frame);
    const found = at < limit ? source.units[at] : undefined;
    const base = { kind: "taken", path: unit.path, site: unit.site } as const;
    const advance = (to: number, fact: Taken): State =>
      this.after(state, to, { fact, previous: state.trail }, 1);
    if (typeof found === "object" && found.kind === "blank") {
      const range = { sequence: source, from: at, to: at + 1 };
      const reading =
        found.link.answered && !unit.content ? this.pattern.readText(unit.path, "") : undefined;
      if (reading !== undefined && "problem" in reading) {
        this.constraint(state, unit, at, reading.problem);
        return;
      }
      this.stack.push(advance(at + 1, { ...base, range, link: found.link, ...reading }));
      return;
    }
    const ends: State[] = [];
    let text = "";
    for (let to = at + 1; to <= limit; to += 1) {
      const last = source.units[to - 1];
      if (typeof last === "string") text += last;
      else if (!unit.content) break;
      if (this.budget.steps <= 0) break;
      this.budget.steps -= 1;
      if (!this.mayEnd(state, at, to, limit)) continue;
      const link = linkAcross(source, at, to);
      const range = { sequence: source, from: at, to };
      const fact = { ...base, range, ...(link === undefined ? {} : { link }) };
      const reading = unit.content ? undefined : this.pattern.readText(unit.path, text);
      if (reading !== undefined && "problem" in reading)
        this.constraint(state, unit, at, reading.problem);
      else ends.push(advance(to, { ...fact, ...reading }));
    }
    if (ends.length === 0)
      this.fail(state, at, unit.site, state.progress, {
        path: unit.path,
        message: `${unit.path}: no ${unit.content ? "content" : "text"} fits here, found ${describe(source, at, limit)}`,
      });
    for (const end of ends.reverse()) this.stack.push(end);
  }

  private mayEnd({ frame }: State, from: number, to: number, limit: number): boolean {
    const { source, units, next, up } = frame;
    const following = units[next + 1];
    const at = skipEmpty(source, to);
    const unit = at < limit ? source.units[at] : undefined;
    if (following === undefined && (up !== undefined || this.whole))
      return at === source.units.length;
    if (following?.kind === "text") return unit === following.points[0];
    if (following?.kind === "element")
      return (
        typeof unit === "object" && unit.kind === "element" && unit.row.tag === following.row.tag
      );
    // Nothing fixed follows, so only the content itself can say where a value ends.
    const edge = isEdge(source, to) || (following !== undefined && isUnitEdge(source, to));
    return to === limit || (edge && isCut(source, from, to));
  }

  private after(state: State, at: number, trail: Trail | undefined, parts: number): State {
    const { frame, progress } = state;
    return { frame: { ...frame, next: frame.next + 1, at }, trail, progress: progress + parts };
  }

  private proceed(state: State, at: number, trail: Trail | undefined, parts: number): void {
    this.stack.push(this.after(state, at, trail, parts));
  }

  private constraint(state: State, unit: Hole, at: number, message: string): void {
    const { progress, frame } = state;
    const { site, path } = unit;
    this.record({ kind: "constraint", progress, site, sequence: frame.source, at, path, message });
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
