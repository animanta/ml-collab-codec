import type { ChangeBuilder } from "../core/builder.ts";
import { publicId } from "../core/supplied.ts";
import { children, textOf } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import { TemplateAuthor } from "./author.ts";
import type { TextRange } from "./author.ts";
import { TAGS, isTemplateTag, reject, within } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import type {
  CapturedPart,
  ContentPosition,
  MatchedInput,
  MatchedItem,
  TemplateMatch,
} from "./match-types.ts";
import { isIsolated } from "./isolation.ts";
import { pathOf, prop } from "./rows.ts";

/** Content that becomes an answer without losing its identity. */
interface Move {
  /** The element that gets the answer. */
  readonly holder: string;
  readonly path: string;
  readonly parts: readonly CapturedPart[];
  readonly text: boolean;
}

/** Elements that stay as answers, and variables and repetitions that connections replace. */
function accountedFor(inputs: readonly MatchedInput[]) {
  const kept = new Set<string>();
  const linked = new Set<string>();
  const visit = ({ captures, contract, items }: MatchedInput): void => {
    for (const { variable, parts = [] } of captures) {
      if (variable !== undefined) linked.add(variable.site);
      else if (contract === undefined && items === undefined)
        for (const part of parts) if ("node" in part) kept.add(part.node);
    }
    for (const item of items ?? []) item.inputs.forEach(visit);
  };
  inputs.forEach(visit);
  return { kept, linked };
}

/** A connection shares the existing items as they are, so it cannot add a field to them. */
function refuseNewFields(path: string, items: readonly MatchedItem[]): void {
  for (const { inputs } of items)
    for (const input of inputs) {
      const field = `${path}.${input.path}`;
      if (input.variables.length > 0) continue;
      if (input.items !== undefined) refuseNewFields(field, input.items);
      const at = input.captures.flatMap(({ template, parts, property }) =>
        parts === undefined && property === undefined ? [] : [template],
      );
      if (at.length > 0 && input.state === "proposed")
        reject(at, `${field}: the existing collection does not show this field`, field);
    }
}

/** Moves matched content into an element that shows a template with its own answers. */
export class Conversion {
  private readonly before: Table;
  private readonly author: TemplateAuthor;
  private readonly holder: string;
  /** Pieces of split runs, by the run they came from. */
  private readonly start: { from: string; to: string; offset: number } | undefined;
  private readonly after: string | undefined;
  /** The sibling in front of the matched content. */
  private readonly ahead: string | undefined;

  constructor(
    private readonly builder: ChangeBuilder,
    schema: TemplateSchema,
    private readonly newId: () => string,
    private readonly match: TemplateMatch,
    /** Adds the linked use or copy. */
    insert: (parent: string, index: number) => string,
  ) {
    this.before = builder.current();
    this.author = new TemplateAuthor(builder, schema, newId);
    const { start, end } = this.range();
    this.after = this.divide(end);
    const first = this.divide(start);
    const run = this.child(start);
    if (start.offset !== undefined && first !== undefined)
      this.start = { from: run ?? "", to: first, offset: start.offset };
    const index = start.offset === undefined ? start.index : start.index + 1;
    this.ahead = builder.read(start.parent)?.children[index - 1];
    // Behind the first matched piece, so content that arrives in front of the match stays there.
    const empty = first === undefined || first === this.after;
    this.holder = insert(start.parent, empty ? index : index + 1);
  }

  run(): string {
    this.checkElements();
    const moves: Move[] = [];
    this.supply(this.holder, this.match.inputs, moves);
    // Later content first: splitting a run keeps the offsets of what precedes the split.
    const order = this.order();
    for (const move of moves.sort((a, b) => order(b) - order(a))) this.move(move);
    this.removeRest();
    return this.holder;
  }

  /** Supply the inputs of the template or of one new item. */
  private supply(holder: string, found: readonly MatchedInput[], moves: Move[]): void {
    const inputs = [...found].sort((a, b) => a.path.length - b.path.length);
    const filled: string[] = [];
    for (const input of inputs) {
      const whole = inputs.find((other) => other !== input && within(input.path, other.path));
      if (whole !== undefined && filled.includes(whole.path)) this.checkMember(whole, input);
      else if (this.fill(holder, input, inputs, moves)) filled.push(input.path);
    }
  }

  /** Both ends under one parent, so that the range is a run of siblings. */
  private range(): { start: ContentPosition; end: ContentPosition } {
    let { start, end } = this.match;
    const depth = (id: string): number => {
      const parent = this.before.get(id)?.parentId;
      return parent == null ? 0 : 1 + depth(parent);
    };
    const lift = (position: ContentPosition, edge: number, step: number): ContentPosition => {
      const region = this.before.get(position.parent);
      const parent = region?.parentId ?? undefined;
      if (
        region === undefined ||
        parent === undefined ||
        position.index !== edge ||
        position.offset
      )
        return reject(position.parent, "the match crosses the boundary of a named region");
      const index = this.before.get(parent)?.children.indexOf(region.id) ?? 0;
      return { parent, index: index + step };
    };
    while (start.parent !== end.parent) {
      if (depth(start.parent) >= depth(end.parent)) start = lift(start, 0, 0);
      else end = lift(end, this.before.get(end.parent)?.children.length ?? 0, 1);
    }
    return { start, end };
  }

  private child({ parent, index }: ContentPosition): string | undefined {
    return this.before.get(parent)?.children[index];
  }

  /** The child that begins at a position, splitting a text run when necessary. */
  private divide(position: ContentPosition): string | undefined {
    const id = this.child(position);
    return id === undefined || position.offset === undefined
      ? id
      : this.builder.split(id, position.offset);
  }

  /** Compares content by its position in the document. */
  private order(): (move: Move) => number {
    const places = new Map<string, number>();
    let units = 0;
    const visit = (row: TableNode): void => {
      places.set(row.id, units);
      units += 1 + [...textOf(row)].length;
      children(this.before, row.id).forEach(visit);
    };
    for (const id of this.match.rows) {
      const row = this.before.get(id);
      if (row !== undefined) visit(row);
    }
    return ({ parts: [part] }) => {
      if (part === undefined) return 0;
      return "run" in part ? (places.get(part.run) ?? 0) + part.from : (places.get(part.node) ?? 0);
    };
  }

  /** Existing template elements may only disappear when a connection takes their place. */
  private checkElements(): void {
    const { kept, linked } = accountedFor(this.match.inputs);
    const elements = new Set<string>();
    const visit = (row: TableNode): void => {
      if (kept.has(row.id)) return;
      // Everything that a connected collection repeats belongs to its own repetition.
      if (row.tag === TAGS.repeat && linked.has(row.id)) return;
      if (isTemplateTag(row.tag) && !linked.has(row.id))
        reject(row.id, "the conversion would discard this template element");
      elements.add(publicId(row) ?? row.id);
      children(this.before, row.id).forEach(visit);
    };
    for (const id of this.match.rows) {
      const row = this.before.get(id);
      if (row !== undefined) visit(row);
    }
    for (const row of this.before.values())
      if (row.tag === TAGS.binding && elements.has(prop(row, "element"))) {
        if (!linked.has(row.id))
          reject(row.id, "the conversion would discard this template element");
        this.builder.deleteNode(row.id);
      }
  }

  private checkMember(whole: MatchedInput, member: MatchedInput): void {
    const [owner] = whole.variables;
    const expected =
      owner === undefined ? undefined : owner.path + member.path.slice(whole.path.length);
    if (member.variables.some(({ path }) => path !== expected))
      reject(
        member.variables.map(({ site }) => site),
        `${member.path}: ${whole.path} already supplies this input`,
        member.path,
      );
  }

  /** Supply one input. Reports whether it now has an answer or a connection. */
  private fill(
    holder: string,
    { path, contract, variables, captures, value, state, items }: MatchedInput,
    inputs: readonly MatchedInput[],
    moves: Move[],
  ): boolean {
    const [variable, ...others] = variables;
    if (variable !== undefined) {
      if (others.length > 0)
        reject(
          variables.map(({ site }) => site),
          `${path}: corresponds to several variables, and only one can be connected`,
          path,
        );
      if (holder !== this.holder)
        reject(variable.site, `${path}: a new item cannot stay connected to this variable`, path);
      refuseNewFields(path, items ?? []);
      this.add(holder, TAGS.connection, { path, to: variable.path });
      return true;
    }
    if (state === "missing" || state === "computed" || state === "pending") return false;
    if (items !== undefined) {
      const collection = this.add(holder, TAGS.collection, { path });
      for (const { inputs: fields } of items)
        this.supply(this.add(collection, TAGS.item, {}), fields, moves);
      return true;
    }
    if (contract?.["const"] !== undefined) return false;
    if (contract === undefined) {
      moves.push({ holder, path, parts: captures[0]?.parts ?? [], text: false });
      return true;
    }
    const alone = inputs.every((other) => other.path === path || !within(other.path, path));
    const parts = captures.find((capture) => capture.parts !== undefined)?.parts ?? [];
    const runs = parts.flatMap((part) => ("run" in part ? [part] : []));
    // Moving the words keeps an edit that someone else makes to them meanwhile.
    if (alone && contract["type"] === "string" && runs.length > 0)
      moves.push({ holder, path, parts: runs, text: true });
    else if (value !== undefined) this.author.setAnswer([holder], path, value);
    return true;
  }

  private add(parent: string, tag: string, props: Readonly<Record<string, string>>): string {
    const id = this.newId();
    const index = this.builder.read(parent)?.children.length ?? 0;
    return this.builder.insertNode(parent, index, { id, tag, props });
  }

  /** Cut a range out of its run, which may itself be the rest of a run split at the start. */
  private cut({ run, from, to }: TextRange): string {
    const moved = this.start?.from === run ? this.start : undefined;
    const id = moved?.to ?? run;
    const shift = moved?.offset ?? 0;
    if (to - shift < [...textOf(this.builder.read(id))].length) this.builder.split(id, to - shift);
    return from === shift ? id : this.builder.split(id, from - shift);
  }

  private move({ holder, path, parts, text }: Move): void {
    const answer = this.add(holder, TAGS.answer, { path });
    const ids = [...parts]
      .reverse()
      .map((part) => ("run" in part ? this.cut(part) : part.node))
      .reverse();
    if (!text) this.connectOuter(holder, ids);
    ids.forEach((id, index) => this.builder.moveNode(id, answer, index));
  }

  /** Variables inside moved content keep their owner through connections of the same name. */
  private connectOuter(holder: string, ids: readonly string[]): void {
    const table = this.builder.current();
    const outer = new Map<string, string>();
    const elements = new Set<string>();
    const visit = (row: TableNode): void => {
      // An isolated region depends on nothing around it.
      if (isIsolated(row)) return;
      elements.add(row.id);
      if (row.props["when"] !== undefined && row.tag === TAGS.region)
        reject(row.id, "a region with a condition cannot move into an answer");
      if (row.tag === TAGS.choice || row.tag === TAGS.computed)
        reject(row.id, "a choice or computed value cannot move into an answer");
      if (row.tag === TAGS.variable) outer.set(pathOf(row), row.id);
      if (row.tag === TAGS.connection) outer.set(pathOf(row, "to"), row.id);
      else children(table, row.id).forEach(visit);
    };
    for (const id of ids) {
      const row = table.get(id);
      if (row !== undefined) visit(row);
    }
    for (const row of table.values())
      if (row.tag === TAGS.binding && elements.has(prop(row, "element")))
        outer.set(pathOf(row), row.id);
    const known = children(table, this.holder).flatMap((row) =>
      row.tag === TAGS.connection && pathOf(row) === pathOf(row, "to") ? [pathOf(row)] : [],
    );
    if (outer.size > 0 && holder !== this.holder)
      reject([...outer.values()], "an item cannot depend on variables outside it");
    if (outer.size > 0 && this.builder.read(this.holder)?.tag !== TAGS.use)
      reject([...outer.values()], "a copy cannot depend on variables outside it");
    for (const [path, site] of [...outer].sort(([a], [b]) => a.length - b.length)) {
      if (this.match.inputs.some((input) => within(input.path, path) || within(path, input.path)))
        reject(site, `${path}: the template has its own input of this name`, path);
      if (known.some((prefix) => within(path, prefix))) continue;
      known.push(path);
      this.add(holder, TAGS.connection, { path, to: path });
    }
  }

  private removeRest(): void {
    const { parent } = this.builder.position(this.holder);
    const siblings = this.builder.read(parent)?.children ?? [];
    const start = this.ahead === undefined ? 0 : siblings.indexOf(this.ahead) + 1;
    const end = this.after === undefined ? siblings.length : siblings.indexOf(this.after);
    for (const id of siblings.slice(start, end)) {
      if (id === this.holder) continue;
      if (this.builder.read(id)?.tag === TAGS.region)
        reject(id, "the match contains a named region");
      this.builder.deleteNode(id);
    }
  }
}
