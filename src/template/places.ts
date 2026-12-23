import { ROOT_ID, TEXT_TAG, children, textOf } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import { TAGS, reject } from "./format.ts";
import type { CapturedPart, ContentPosition } from "./match-types.ts";
import { scopeOwner } from "./isolation.ts";
import { placeKey } from "./units.ts";
import type { SequenceReader } from "./sequence.ts";
import type { Sequence } from "./units.ts";
import { pieceAt } from "./text-edges.ts";

const holder = (row: TableNode): boolean =>
  ![TAGS.region, TAGS.use, TAGS.pin, TEXT_TAG].some((tag) => tag === row.tag);

/** Reads the content around stored positions once per table. */
export class Places {
  private readonly sequences = new Map<string, Sequence>();

  constructor(
    readonly table: Table,
    readonly reader: SequenceReader,
  ) {}

  /** Resolve the root's public ID and refuse unknown rows. */
  row(id: string): TableNode {
    const root = this.table.get(ROOT_ID);
    return (root?.rootId === id ? root : this.table.get(id)) ?? reject(id, "unknown element");
  }

  /** The content that a row's children belong to. A region is part of the element around it. */
  around(id: string): Sequence {
    let row = this.row(id);
    const owner = this.table.get(scopeOwner((at) => this.table.get(at), row.id));
    if (owner?.tag === TAGS.repeat || owner?.tag === TAGS.item)
      reject(id, "repeated content is searched where it is shown, not inside the repetition");
    while (row.tag === TAGS.region && row.parentId !== null) row = this.row(row.parentId);
    if (!holder(row) || row.tag === TAGS.variable)
      reject(id, `<${row.tag}> holds no document content`);
    const known = this.sequences.get(row.id);
    if (known !== undefined) return known;
    const sequence = this.reader.content(row.id);
    this.sequences.set(row.id, sequence);
    return sequence;
  }

  locate({ parent, index, offset = 0 }: ContentPosition): { sequence: Sequence; unit: number } {
    const row = this.row(parent);
    const sequence = this.around(parent);
    const unit = sequence.places.get(placeKey(row.id, index));
    if (unit === undefined) return reject(parent, `no position ${index} in this content`);
    if (offset === 0) return { sequence, unit };
    const run = this.table.get(row.children[index] ?? "");
    if (run?.tag !== TEXT_TAG || offset < 0 || offset > [...textOf(run)].length)
      return reject(run?.id ?? parent, `no offset ${offset} in this content`);
    return { sequence, unit: unit + offset };
  }

  /** The position before a unit, or after the last one. */
  before(sequence: Sequence, unit: number): ContentPosition {
    const piece = unit < sequence.units.length ? pieceAt(sequence, unit) : undefined;
    if (piece === undefined)
      return { parent: sequence.owner, index: this.row(sequence.owner).children.length };
    const { parent, index, atomic, start } = piece;
    return { parent, index, ...(atomic || unit === start ? {} : { offset: unit - start }) };
  }

  /** The position after everything up to a unit, inside the same region as the last of it. */
  after(sequence: Sequence, unit: number): ContentPosition {
    const piece = pieceAt(sequence, unit - 1);
    if (piece === undefined) return this.before(sequence, unit);
    const { parent, index, atomic, start } = piece;
    const next = sequence.places.get(placeKey(parent, index + 1)) ?? unit;
    return atomic || unit >= next
      ? { parent, index: index + 1 }
      : { parent, index, offset: unit - start };
  }

  /** Stored children and text ranges behind a stretch of units. */
  parts(sequence: Sequence, from: number, to: number): CapturedPart[] {
    const out: CapturedPart[] = [];
    let last: string | undefined;
    for (let unit = from; unit < to;) {
      const piece = pieceAt(sequence, unit);
      if (piece === undefined) break;
      const { row, start, parent, index } = piece;
      const next = Math.min(to, sequence.places.get(placeKey(parent, index + 1)) ?? to);
      if (row !== last)
        out.push(
          this.table.get(row)?.tag === TEXT_TAG
            ? { run: row, from: unit - start, to: next - start }
            : { node: row },
        );
      last = row;
      unit = Math.max(next, unit + 1);
    }
    return out;
  }

  /** Every element and content answer below a row that can hold a match, in document order. */
  containers(id: string, from: number, to: number): string[] {
    const out: string[] = [];
    const visit = (row: TableNode): void => {
      if (row.tag === TEXT_TAG || row.tag === TAGS.repeat || row.tag === TAGS.collection) return;
      if (this.hidden(row)) return;
      if (holder(row) && row.children.length > 0) out.push(row.id);
      for (const child of children(this.table, row.id)) visit(child);
    };
    children(this.table, this.row(id).id).slice(from, to).forEach(visit);
    return out;
  }

  /** Pinned regions and content that a condition leaves out are not in the current view. */
  private hidden(row: TableNode): boolean {
    return (
      row.tag === TAGS.pin ||
      (row.tag === TAGS.region &&
        this.reader.condition(row.id, this.reader.scopesOf(row.id)) !== "met")
    );
  }

  inside(id: string, ancestor: string): boolean {
    for (let row = this.table.get(id); row !== undefined; row = this.table.get(row.parentId ?? ""))
      if (row.id === ancestor) return true;
    return false;
  }
}
