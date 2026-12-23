import { readPath } from "./paths.ts";
import type { Histories } from "./align-state.ts";
import type { Frame, Frontier, State } from "./align-state.ts";
import { COST } from "./edits.ts";
import type { Edit } from "./edits.ts";
import { endsHere } from "./followers.ts";
import { inputsOf } from "./insertion.ts";
import type { Lessons, MissingRow } from "./lessons.ts";
import { beforeItem, mark } from "./marks.ts";
import type { Fact, Trail } from "./match-properties.ts";
import type { Pattern } from "./pattern.ts";
import { lockAt, skipEmpty } from "./text-edges.ts";
import type { Choice, Optional, Repeat } from "./units.ts";
import type { PartWeights } from "./weights.ts";

/** Aligns the parts of a template that content can show, leave out or repeat. */
export class PartAligner {
  /** Places at which another item of a repetition fits without a further change. */
  private readonly continued = new Set<Trail>();

  constructor(
    private readonly pattern: Pattern,
    private readonly frontier: Frontier,
    private readonly lessons: Lessons,
    private readonly histories: Histories,
    private readonly weights: PartWeights,
  ) {}

  optional(state: State, unit: Optional): void {
    const { frame, trail } = state;
    const wanted = this.lessons.isShown(unit.site, frame.item);
    const up: Frame = { ...frame, next: frame.next + 1, skip: 0 };
    if (wanted !== true)
      this.frontier.push({ ...state, frame: up, trail: branch(trail, unit, false) });
    if (wanted === false) return;
    if (wanted === true) this.insert(state, unit, up);
    this.enter({ ...state, trail: branch(trail, unit, true) }, unit, up);
  }

  /** Every selection within the limits, in document order. */
  choice(state: State, unit: Choice): void {
    const { frame, trail } = state;
    const { alternatives, least, most, loose } = unit;
    const { chosen: begun = { next: 0, shown: [] }, ...place } = frame;
    const { next, shown } = begun;
    const alternative = alternatives[next];
    if (alternative === undefined) {
      if (shown.length < least && !loose) return;
      const fact = { kind: "chosen", unit, shown } as const;
      const after = { ...place, next: place.next + 1, skip: 0 };
      this.frontier.push({ ...state, frame: after, trail: { fact, previous: trail } });
      return;
    }
    const wanted = this.lessons.isShown(alternative.site, frame.item);
    const rest = (list: readonly string[]): Frame => ({
      ...place,
      chosen: { next: next + 1, shown: list },
    });
    if (wanted !== true)
      this.frontier.push({
        ...state,
        frame: rest(shown),
        trail: branch(trail, alternative, false),
      });
    if (wanted === false || shown.length >= most) return;
    const up = rest([...shown, alternative.site]);
    if (wanted === true || least > 0) {
      // The same for each, because its length says nothing about whether it was meant.
      const all = alternatives.map(({ content }) => this.weights.part(content));
      this.insert(state, alternative, up, Math.min(...all), Math.max(...all));
    }
    this.enter({ ...state, trail: branch(trail, alternative, true) }, alternative, up);
  }

  repeat(state: State, unit: Repeat): void {
    const { stop, ...open } = state;
    const { source, at } = state.frame;
    const run = state.frame.run ?? { from: at, shown: 0, added: 0 };
    const begun =
      state.frame.run === undefined ? mark(state.trail, "run", unit, source, at) : state.trail;
    const frame: Frame = { ...state.frame, run };
    const missing = this.lessons.rows(unit.site, frame.item, { sequence: source, from: run.from });
    if (stop === true) {
      if (run.added < missing.length || begun === undefined) return;
      // A new last row would join the rows that follow, which the caller did not mean.
      if (run.added > 0 && this.continued.has(begun)) return;
      const { run: _run, ...after } = frame;
      const shorter = this.continued.has(begun) && endsHere(this.pattern, frame, this.whole);
      this.frontier.push({
        ...open,
        frame: { ...after, next: frame.next + 1, skip: 0 },
        trail: mark(begun, "runEnd", unit, source, at),
        ...(shorter ? { short: at } : {}),
      });
      return;
    }
    const row = missing[run.added];
    if (row?.before === run.shown) {
      this.addRow({ ...open, frame, trail: begun }, unit, row);
      return;
    }
    this.frontier.push({ ...open, frame, trail: begun, stop: true });
    if (skipEmpty(source, at) >= source.units.length) return;
    const trail = mark(begun, "item", unit, source, at);
    this.enter({ ...open, frame, trail }, unit, frame, unit);
  }

  private get whole(): boolean {
    return this.pattern.root !== undefined;
  }

  /** Compare a part with the content that follows, without entering an element. */
  private enter(
    state: State,
    { site, content }: Pick<Optional, "site" | "content">,
    up: Frame,
    repeat?: Repeat,
  ): void {
    const { cost, weight: before, trail } = state;
    const { source, at } = state.frame;
    const fact = trail?.fact;
    const weight =
      before + (repeat === undefined ? this.weights.part(content) : this.weights.item(content));
    const { row, item, locked } = up;
    const reserve = this.weights.reserve(content);
    const inside =
      repeat !== undefined && fact?.kind === "item"
        ? { item: fact, row: { cost, weight: before, reserve } }
        : { ...(item && { item }), ...(row && { row }) };
    const chosen = up.chosen?.shown.join(" ") ?? "";
    const frame: Frame = {
      template: content,
      units: this.pattern.units(content),
      next: 0,
      skip: 0,
      source,
      at,
      up,
      inline: { from: at, cost, ...(repeat && { repeat }) },
      context: this.histories.add(up.context, `${site}:${at}:${chosen}`),
      ...inside,
      ...(locked === undefined ? {} : { locked }),
    };
    const found = this.histories.add(state.found, `+${site}:${at}`);
    this.frontier.push({ ...state, frame, weight, found });
  }

  /** Content that continues after a part. A part has to show something of its own. */
  close(state: State, up: Frame, inline: NonNullable<Frame["inline"]>): void {
    const { frame, cost, weight, trail } = state;
    const { at, source, row } = frame;
    const { from, repeat } = inline;
    if (at === from && (up.chosen === undefined || cost > inline.cost)) return;
    if (repeat === undefined) {
      // At least one word or element has to fit. Otherwise the part is absent, not different.
      const own = this.weights.part(frame.template);
      if (cost > inline.cost && cost - inline.cost > own - Math.min(own, COST.word)) return;
      this.frontier.push({ ...state, frame: { ...up, at } });
      return;
    }
    if (row !== undefined && !this.frontier.isWithin(cost - row.cost, weight - row.weight)) return;
    const before = beforeItem(trail);
    if (before !== undefined && cost === inline.cost) this.continued.add(before);
    const run = up.run ?? { from, shown: 0, added: 0 };
    const next = { ...up, at, run: { ...run, shown: run.shown + 1 } };
    this.frontier.push({
      ...state,
      frame: next,
      trail: mark(trail, "itemEnd", repeat, source, at),
    });
  }

  private edit(
    { source, at, item, locked }: Frame,
    { site, content }: Pick<Optional, "site" | "content">,
    of?: Edit["insert"],
  ): Edit {
    const own = locked ?? lockAt(source, at, at);
    return {
      kind: "edit",
      change: "missing",
      site,
      sequence: source,
      from: at,
      to: at,
      insert: of ?? { content },
      ...(item && { item }),
      ...(own === undefined ? {} : { locked: own }),
    };
  }

  /** Add a whole part that nothing in the content resembles. */
  private insert(
    state: State,
    unit: Optional,
    up: Frame,
    least = this.weights.part(unit.content),
    weight = least,
  ): void {
    const { frame, trail } = state;
    this.frontier.push({
      ...state,
      frame: up,
      trail: { fact: this.edit(frame, unit), previous: branch(trail, unit, true) },
      cost: state.cost + added(least),
      weight: state.weight + weight,
      inserted: true,
      found: this.histories.add(state.found, `+${unit.site}`),
    });
  }

  /** Add an item that another place shows. The values both places share are known from there. */
  private addRow(state: State, unit: Repeat, { values }: MissingRow): void {
    const { frame } = state;
    const { source, at, run = { from: at, shown: 0, added: 0 } } = frame;
    const start = mark(state.trail, "item", unit, source, at);
    const instance = [...unit.instance, unit.item];
    const known = inputsOf(this.pattern, unit.content).flatMap((input): Fact[] => {
      const value = readPath(values, input.path);
      return value === undefined || input.instance.join() !== instance.join()
        ? []
        : [{ kind: "taken", ...input, value }];
    });
    const { fact } = start;
    const inside = fact.kind === "item" ? { ...frame, item: fact } : frame;
    const edit = this.edit(inside, unit, { content: unit.content, over: unit.path });
    let trail: Trail = start;
    for (const item of [...known, edit]) trail = { fact: item, previous: trail };
    this.frontier.push({
      ...state,
      frame: { ...frame, run: { ...run, added: run.added + 1 } },
      trail: mark(trail, "itemEnd", unit, source, at),
      cost: state.cost + added(this.weights.part(unit.content)),
      weight: state.weight + this.weights.item(unit.content),
      inserted: true,
    });
  }
}

/** Adding a part that has to be there is one decision, however long the part is. */
const added = (weight: number): number => Math.max(1, Math.min(COST.value, weight));

const branch = (previous: Trail | undefined, unit: Optional, shown: boolean): Trail => ({
  fact: { kind: "branch", unit, shown },
  previous,
});
