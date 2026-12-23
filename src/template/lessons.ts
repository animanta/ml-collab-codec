import type { JsonObject } from "../core/types.ts";
import type { Mark, Taken } from "./match-properties.ts";
import type { Sequence } from "./units.ts";

/** An item that one place lacks although another place of the same collection shows it. */
export interface MissingRow {
  /** How many of the items that this place shows come before it. */
  readonly before: number;
  /** What the other places say about the item. */
  readonly values: JsonObject;
}

interface Place {
  /** The part of the template. */
  readonly site: string;
  /** The shown item that contains it. */
  readonly item?: Mark;
}

/** Where some repeated content begins. */
export interface RunStart {
  readonly sequence: Sequence;
  readonly from: number;
}

/** Why one explanation contradicts itself, in terms that a further comparison can respect. */
export interface Lesson {
  /** Parts whose condition is decided by recovered values, against what the content shows. */
  readonly decisions: readonly (Place & { readonly shown: boolean })[];
  readonly rows: readonly (Place & {
    readonly start: RunStart;
    readonly missing: readonly MissingRow[];
  })[];
  /** Values behind the decisions. A repair that drops one of them would hide the contradiction. */
  readonly kept: readonly Taken[];
}

/** Everything learned so far about one place of the document. */
export class Lessons {
  private readonly shown = new Map<string, boolean>();
  private readonly missing = new Map<string, readonly MissingRow[]>();
  readonly kept: readonly Taken[];

  constructor(
    private readonly numbers: SequenceNumbers,
    lessons: readonly Lesson[] = [],
  ) {
    for (const { decisions, rows } of lessons) {
      for (const { shown, ...place } of decisions) this.shown.set(this.key(place), shown);
      for (const { missing, start, ...place } of rows)
        this.missing.set(this.runKey(place, start), missing);
    }
    this.kept = lessons.flatMap(({ kept }) => kept);
  }

  /** Tells whether two sets of lessons say the same, about the same reading of the content. */
  get text(): string {
    const kept = this.kept.map(({ site, path, value, property, range }) =>
      JSON.stringify([
        site,
        path,
        value,
        property,
        range && [this.numbers.of(range.sequence), range.from, range.to],
      ]),
    );
    return JSON.stringify([
      [...this.shown].sort(),
      [...this.missing].sort(),
      [...new Set(kept)].sort(),
    ]);
  }

  isShown(site: string, item: Mark | undefined): boolean | undefined {
    return this.shown.get(this.key({ site, ...(item && { item }) }));
  }

  rows(site: string, item: Mark | undefined, start: RunStart): readonly MissingRow[] {
    return this.missing.get(this.runKey({ site, ...(item && { item }) }, start)) ?? [];
  }

  private runKey(place: Place, { sequence, from }: RunStart): string {
    return `${this.key(place)}@${this.numbers.of(sequence)}:${from}`;
  }

  private key({ site, item }: Place): string {
    return item === undefined ? site : `${site}@${this.numbers.of(item.sequence)}:${item.at}`;
  }
}

/** Names sequences for as long as one search lasts. */
export class SequenceNumbers {
  private readonly known = new Map<Sequence, number>();

  of(sequence: Sequence): number {
    const number = this.known.get(sequence) ?? this.known.size;
    this.known.set(sequence, number);
    return number;
  }
}
