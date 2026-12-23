import type { Budget } from "./match-state.ts";

/** Assign every shown item to a different item. Undefined when that is impossible. */
export class Assignment {
  readonly items: number[] = [];
  private readonly holders = new Map<number, number>();

  constructor(
    private readonly candidates: readonly (readonly number[])[],
    private readonly budget: Budget,
  ) {}

  complete(): boolean {
    return this.candidates.every((_, shown) => this.place(shown, new Set()));
  }

  private spend(): boolean {
    this.budget.steps -= 1;
    return this.budget.steps > 0;
  }

  private place(shown: number, seen: Set<number>): boolean {
    for (const item of this.candidates[shown] ?? []) {
      if (seen.has(item)) continue;
      if (!this.spend()) return false;
      seen.add(item);
      const holder = this.holders.get(item);
      if (holder !== undefined && !this.place(holder, seen)) continue;
      this.holders.set(item, shown);
      this.items[shown] = item;
      return true;
    }
    return false;
  }

  /** Whether every complete assignment gives this shown item the same partner. */
  isCertain(shown: number): boolean {
    const own = this.items[shown];
    // Some others could trade places and leave this partner free.
    const queue = [shown];
    const seen = new Set(queue);
    for (const at of queue)
      for (const item of this.candidates[at] ?? []) {
        if (item === this.items[at]) continue;
        if (item === own || !this.spend()) return false;
        const holder = this.holders.get(item);
        // An item that nobody holds could take this place as well.
        if (holder === undefined) return false;
        if (seen.has(holder)) continue;
        seen.add(holder);
        queue.push(holder);
      }
    return true;
  }
}
