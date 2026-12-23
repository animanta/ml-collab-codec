import { ROOT_ID, children } from "../core/table.ts";
import type { TableNode } from "../core/table.ts";
import type { JsonValue } from "../core/types.ts";
import { expressionProperty, mapItemReads } from "./expression.ts";
import type { Expression, TemplateRead } from "./expression.ts";
import { TAGS, reject, within } from "./format.ts";
import { isIsolated } from "./isolation.ts";
import { pinsAround } from "./pins.ts";
import { pathOf } from "./rows.ts";
import type { ScopeReader } from "./scope.ts";

/** Paths of the collections that an expression adds up in its own scope. */
function summed(expression: Expression | undefined): string[] {
  switch (expression?.kind) {
    case "round":
      return summed(expression.operand);
    case "operation":
      return expression.operands.flatMap(summed);
    case "sum":
      return expression.read.from === undefined ? [expression.read.read] : [];
    default:
      return [];
  }
}

/** Scopes by the elements placed in them. A linked use repeats those of its region. */
function scopesByElement(reader: ScopeReader): ReadonlyMap<string, readonly string[]> {
  const out = new Map<string, string[]>();
  const owners = [...reader.table.values()].filter(
    (row) =>
      row.tag === TAGS.use || row.tag === TAGS.repeat || row.tag === TAGS.item || isIsolated(row),
  );
  for (const id of [ROOT_ID, ...owners.map((row) => row.id)]) {
    const { uses, repeats, conditional, computed } = reader.scope(id);
    for (const row of [...uses, ...repeats, ...conditional, ...computed]) {
      const known = out.get(row.id);
      if (known === undefined) out.set(row.id, [id]);
      else known.push(id);
    }
  }
  return out;
}

/** One collection, followed through connections, linked uses and the items that hold it. */
class Places {
  readonly repeats = new Map<string, TableNode>();
  readonly items = new Set<string>();
  /** Its paths differ between scopes that share it through connections. */
  readonly paths = new Set<string>();
  private readonly seen = new Set<string>();

  constructor(
    private readonly reader: ScopeReader,
    private readonly around: ReadonlyMap<string, readonly string[]>,
  ) {}

  /** Repetitions and items, which are the scopes of its fields. */
  get members(): readonly string[] {
    return [...this.repeats.keys(), ...this.items];
  }

  has(scope: string, path: string): boolean {
    return this.seen.has(JSON.stringify([scope, path]));
  }

  show(repeat: TableNode): void {
    if (this.repeats.has(repeat.id)) return;
    this.repeats.set(repeat.id, repeat);
    this.addAround(repeat.id, pathOf(repeat, "over"));
  }

  /** The collection that `scope` knows as `path`. */
  add(scope: string, path: string): void {
    if (this.has(scope, path)) return;
    this.seen.add(JSON.stringify([scope, path]));
    this.paths.add(path);
    const { reader } = this;
    const { repeats, uses, conditional, computed } = reader.scope(scope);
    const { collections, connections } = reader.carriers(scope);
    for (const repeat of repeats) if (pathOf(repeat, "over") === path) this.show(repeat);
    for (const { id } of [...conditional, ...computed])
      if (summed(reader.expression(id)).includes(path)) this.addAround(id, path);
    for (const row of collections)
      if (pathOf(row) === path)
        for (const item of children(reader.table, row.id)) this.items.add(item.id);
    for (const inner of [...uses, ...repeats])
      for (const link of reader.carriers(inner.id).connections) {
        const to = pathOf(link, "to");
        if (within(path, to)) this.add(inner.id, pathOf(link) + path.slice(to.length));
      }
    const link = connections.find((row) => within(path, pathOf(row)));
    if (link !== undefined)
      this.addAround(scope, pathOf(link, "to") + path.slice(pathOf(link).length));
    else for (const id of this.siblings(scope)) this.add(id, path);
  }

  private addAround(element: string, path: string): void {
    for (const scope of this.around.get(element) ?? []) this.add(scope, path);
  }

  /** A nested collection has the same name in every place and item of the collection around it. */
  private siblings(scope: string): readonly string[] {
    const row = this.reader.table.get(scope);
    const places = new Places(this.reader, this.around);
    if (row?.tag === TAGS.repeat) places.show(row);
    else if (row?.tag === TAGS.item) places.hold(this.reader.table.get(row.parentId ?? ""));
    return places.members;
  }

  hold(collection: TableNode | undefined): void {
    if (collection !== undefined) this.add(collection.parentId ?? ROOT_ID, pathOf(collection));
  }
}

/** Whether a repetition takes this path from its surroundings instead of from its items. */
export function takesFromOutside(reader: ScopeReader, id: string, path: string): boolean {
  return reader.carriers(id).connections.some((row) => within(path, pathOf(row)));
}

/** Every place that shows, stores or adds up one collection. */
export class ItemPlaces {
  readonly repeats: readonly TableNode[];
  readonly items: readonly string[];
  readonly paths: readonly string[];
  private readonly around: ReadonlyMap<string, readonly string[]>;
  private readonly places: Places;

  /** `owner` is a repetition or the stored collection. */
  constructor(
    private readonly reader: ScopeReader,
    owner: TableNode,
  ) {
    this.around = scopesByElement(reader);
    this.places = new Places(reader, this.around);
    if (owner.tag === TAGS.repeat) this.places.show(owner);
    else this.places.hold(owner);
    this.repeats = [...this.places.repeats.values()];
    this.items = [...this.places.items];
    this.paths = [...this.places.paths];
    const pinned = this.repeats.find(({ id }) => pinsAround(reader.table, id).length > 0);
    if (pinned !== undefined)
      reject(pinned.id, "a pinned region shows these items and keeps the paths of its source");
  }

  /** Rewrite what sums in any scope read from these items. Returns changed expressions by row. */
  mapSums(map: (read: TemplateRead, at: string) => TemplateRead): ReadonlyMap<string, JsonValue> {
    const out = new Map<string, JsonValue>();
    /** A linked use reads the expression in more than one scope. */
    interface Place {
      readonly scopes: readonly string[];
      readonly ours: boolean;
    }
    const enter = ({ scopes }: Place, path: string): Place => {
      const found = new Places(this.reader, this.around);
      for (const scope of scopes) found.add(scope, path);
      const ours = scopes.some((scope) => this.places.has(scope, path));
      return { scopes: found.members, ours };
    };
    for (const [id, scopes] of this.around) {
      const property = expressionProperty(this.reader.table.get(id)?.tag ?? "");
      const stored = property && this.reader.table.get(id)?.props[property];
      if (stored === undefined) continue;
      const document = [...new Set(scopes.map((scope) => this.reader.baseOf(scope)))];
      const next = mapItemReads<Place>(
        stored,
        { scopes, ours: false },
        {
          document: { scopes: document, ours: false },
          enter,
          map: (read, { ours }) => (ours ? map(read, id) : read),
        },
      );
      if (next !== stored) out.set(id, next);
    }
    return out;
  }
}
