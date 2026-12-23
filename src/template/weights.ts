import { COST, weigh, weighElement } from "./edits.ts";
import type { Pattern } from "./pattern.ts";
import type { Sequence } from "./units.ts";

/** Fixed content of a template, and of the parts that it shows only in some cases. */
export class PartWeights {
  private readonly reserves = new Map<Sequence, number>();

  /** Fixed content that every use shows. */
  readonly fixed: number;

  constructor(private readonly pattern: Pattern) {
    const { root, sequence } = pattern;
    this.fixed = root === undefined ? weigh(pattern, sequence) : weighElement(pattern, root);
  }

  /**
   * One item of a repetition. Its readable values speak for it as well, because the fixed
   * content of a table row is often nothing but the element itself.
   */
  item(content: Sequence): number {
    return this.part(content) + this.values(content);
  }

  /** What the readable values of some content add. */
  values(content: Sequence): number {
    return COST.input * this.inputs(content);
  }

  part(content: Sequence): number {
    return weigh(this.pattern, content);
  }

  /** The most that optional parts add, with one item of each repetition. */
  reserve(sequence: Sequence): number {
    const known = this.reserves.get(sequence);
    if (known !== undefined) return known;
    let total = 0;
    for (const unit of this.pattern.units(sequence)) {
      if (unit.kind === "element") total += this.reserve(unit.content);
      if (unit.kind === "optional") total += this.part(unit.content) + this.reserve(unit.content);
      if (unit.kind === "repeat") total += this.item(unit.content) + this.reserve(unit.content);
      if (unit.kind === "choice")
        for (const { content } of unit.alternatives)
          total += this.part(content) + this.reserve(content);
    }
    this.reserves.set(sequence, total);
    return total;
  }

  private inputs(sequence: Sequence): number {
    let count = 0;
    for (const unit of this.pattern.units(sequence)) {
      if (unit.kind === "hole") count += 1;
      if (unit.kind === "element")
        count +=
          this.inputs(unit.content) + [...unit.bound.values()].filter(({ open }) => open).length;
    }
    return count;
  }
}
