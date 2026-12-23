import type { Frame as MatchFrame } from "./followers.ts";
import type { SequenceNumbers } from "./lessons.ts";
import type { Fact, Mark, Trail } from "./match-properties.ts";

/** What had been spent before a repeated item, which has to be recognizable by itself. */
interface RowStart {
  readonly cost: number;
  readonly weight: number;
  /** Fixed content of the item that it shows only in some cases. */
  readonly reserve: number;
}

export interface Frame extends MatchFrame {
  /** Code points already accounted for inside the next fixed text. */
  readonly skip: number;
  readonly locked?: string;
  readonly up?: Frame;
  readonly inline?: NonNullable<MatchFrame["inline"]> & { readonly cost: number };
  /** The innermost repeated item around this place. */
  readonly item?: Mark;
  readonly row?: RowStart;
  /** Items compared and items added so far, once the repetition at `next` has begun. */
  readonly run?: { readonly from: number; readonly shown: number; readonly added: number };
  /** Stands for the parts that contain this place and where they began. */
  readonly context: number;
}

export interface State {
  readonly frame: Frame;
  readonly trail: Trail | undefined;
  readonly cost: number;
  /** Fixed content of the template that was compared or added up to here. */
  readonly weight: number;
  /** After an insertion nothing is removed at the same place, so every change has one order. */
  readonly inserted: boolean;
  /** Stands for what the inputs captured, which parts are shown and which elements correspond. */
  readonly found: number;
  /** The repetition at `next` ends here. */
  readonly stop?: true;
  /** A repetition stopped here although the next item fits as well. Something has to follow. */
  readonly short?: number;
}

export interface Alignment {
  readonly end: number;
  readonly cost: number;
  readonly weight: number;
  readonly facts: readonly Fact[];
}

/** Gives equal histories the same number, so that long ones stay cheap to compare. */
export class Histories {
  private readonly known = new Map<string, number>();

  add(history: number, step: string): number {
    const key = `${history}|${step}`;
    const number = this.known.get(key) ?? this.known.size + 1;
    this.known.set(key, number);
    return number;
  }
}

/** Open states in the order of their cost. Only the cheapest ways to one place are kept. */
export class Frontier {
  private readonly queue: State[][] = [];
  private readonly best = new Map<string, { cost: number; readonly found: Set<number> }>();
  private cost = 0;

  constructor(
    private readonly numbers: SequenceNumbers,
    private readonly tolerance: number,
    /** Fixed content that the template shows only in some cases, with one item of each repetition. */
    private readonly reserve: number,
  ) {}

  /** Whether changes are in proportion to the fixed content they are compared with. */
  isWithin(cost: number, weight: number): boolean {
    return cost <= Math.floor(this.tolerance * Math.max(1, weight) + 1e-6);
  }

  /** Whether a state can still become an acceptable alignment. */
  allows({ cost, weight, frame: { row } }: Pick<State, "cost" | "weight" | "frame">): boolean {
    return (
      this.isWithin(cost, weight + this.reserve) &&
      (row === undefined || this.isWithin(cost - row.cost, weight - row.weight + row.reserve))
    );
  }

  push(state: State): void {
    if (!this.allows(state)) return;
    const { frame, inserted, stop = false, cost, found } = state;
    const { template, next, skip, source, at, context, chosen, run } = frame;
    const place = [this.numbers.of(template), next, skip, this.numbers.of(source), at, context];
    const parts = [chosen?.next, chosen?.shown.join(" "), run?.shown === 0, run?.added];
    const key = [...place, inserted, stop, ...parts].join();
    const known = this.best.get(key);
    if (known !== undefined && known.cost < cost) return;
    if (known === undefined || known.cost > cost)
      this.best.set(key, { cost, found: new Set([found]) });
    else if (known.found.has(found)) return;
    else known.found.add(found);
    (this.queue[cost] ??= []).push(state);
  }

  /** The cheapest open state, the latest one first. */
  pop(): State | undefined {
    for (; this.cost < this.queue.length; this.cost += 1) {
      const state = this.queue[this.cost]?.pop();
      if (state !== undefined) return state;
    }
    return undefined;
  }
}
