import type { ChangeBuilder } from "../core/builder.ts";
import { getAtPath } from "../core/json-path.ts";
import type { TableNode } from "../core/table.ts";
import type { JsonValue } from "../core/types.ts";
import { isJsonObject } from "../core/types.ts";
import { segments } from "../composition/native.ts";
import { AnswerStore } from "./answer-store.ts";
import type { AnswerTarget } from "./answer-store.ts";
import { answerText, sameValue, scalarText } from "./answers.ts";
import { collectionCopy } from "./collection-copy.ts";
import { overlaps } from "./computed.ts";
import { TAGS, TemplateError, reject, within } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import { scopeOwner } from "./isolation.ts";
import type { OwnerReads } from "./owners.ts";
import { projectTemplate } from "./projection.ts";
import { pathOf } from "./rows.ts";
import { ScopeReader } from "./scope.ts";
import type { Contribution } from "./contribution.ts";

export interface RepeatOptions {
  /** The existing item that the selection shows. The first one unless given. */
  readonly item?: string;
  /** Paths that stay outside. Every item shows the same answer. */
  readonly shared?: readonly string[];
  /** Paths also used outside whose current answer the item copies and owns from now on. */
  readonly fields?: readonly string[];
}

export interface ItemOrder {
  /** A scalar field of the item. The stored order applies unless given. */
  readonly by?: string;
  readonly descending?: boolean;
}

/** Addresses a collection as `TemplateScope.instance` and an input path. */
export interface CollectionAddress {
  readonly instance: readonly string[];
  readonly path: string;
}

/**
 * Edits that repeat content over an ordered collection. Like `TemplateAuthor`, use one inside
 * `client.transact` or over a detached builder.
 */
export class CollectionAuthor {
  private readonly store: AnswerStore;

  constructor(
    private readonly builder: ChangeBuilder,
    private readonly schema: TemplateSchema,
    private readonly newId: () => string,
    private readonly owners?: OwnerReads,
  ) {
    this.store = new AnswerStore(builder, newId);
  }

  /**
   * Show adjacent siblings once for each item of the collection `over`. The selection stands for
   * one item, which takes the current answers of its variables. Without a collection, one with
   * that single item is created. A path also used elsewhere has to be listed as shared or field.
   */
  repeat(
    first: string,
    last: string,
    over: string,
    { item, shared = [], fields = [] }: RepeatOptions = {},
  ): string {
    const { parent, index, ids } = this.store.range(first, last);
    const id = this.newId();
    this.builder.insertNode(parent, index, { id, tag: TAGS.repeat, props: { over } });
    ids.forEach((node, position) => this.builder.moveNode(node, id, position));
    this.store.collectBindings(id);
    const reader = new ScopeReader(this.builder.current(), this.schema.host);
    const inner = reader.contributions(id);
    const outer = reader.contributions(scopeOwner((row) => this.builder.read(row), parent));
    for (const path of [...shared, ...fields])
      if (!inner.some((use) => overlaps(use.path, path)))
        reject(id, `${path}: the selection does not use this path`, path);
    const derived = inner.flatMap(({ path, computed }) => (computed === true ? [path] : []));
    const own = [...new Set(inner.map(({ path }) => path))].filter(
      (path) => ![...shared, ...derived].some((chosen) => within(path, chosen)),
    );
    this.refuseUndecided(inner, outer, own, fields);
    for (const path of shared)
      this.store.append(id, {
        id: this.newId(),
        tag: TAGS.connection,
        props: { path, to: path },
      });
    for (const target of this.store.targets(parent, over)) {
      const chosen = this.selectedItem(target, item);
      for (const path of own)
        for (const source of this.store.targets(parent, path))
          this.capture(source, { scope: chosen, path }, outer);
    }
    this.check();
    return id;
  }

  /** Choose the order in which one repetition shows its items. The collection keeps its own. */
  setOrder(repeat: string, { by, descending }: ItemOrder): this {
    if (this.store.row(repeat).tag !== TAGS.repeat) reject(repeat, "expected a repetition");
    this.builder.set(repeat, "orderBy", by);
    this.builder.set(repeat, "descending", descending === true ? true : undefined);
    this.check();
    return this;
  }

  /** Supply a collection without items. Until then the repetitions that show it are unanswered. */
  supplyEmpty(instance: readonly string[], path: string): string {
    const target = this.store.locate(instance, path);
    if (this.store.collection(target) !== undefined)
      reject(target.scope, `${path}: the collection already exists`, path);
    const id = this.create(target);
    this.check();
    return id;
  }

  /** Add an item at a stored position and return its permanent ID. */
  insertItem(
    instance: readonly string[],
    path: string,
    index: number,
    answers: Readonly<Record<string, JsonValue>> = {},
  ): string {
    const target = this.store.locate(instance, path);
    const id = this.newId();
    const collection = this.store.collection(target)?.id ?? this.create(target);
    this.builder.insertNode(collection, index, { id, tag: TAGS.item });
    for (const [field, value] of Object.entries(answers)) {
      segments(field);
      this.store.write(id, field, value);
    }
    this.check();
    return id;
  }

  /** Move an item within its collection, to the gap `index` of the current order. */
  moveItem(item: string, index: number): this {
    this.builder.moveNode(item, this.collectionOf(item), index);
    this.check();
    return this;
  }

  /** Remove an item with its answers from every repetition that shows it. */
  removeItem(item: string): this {
    this.collectionOf(item);
    this.builder.deleteNode(item);
    this.check();
    return this;
  }

  /** Copy a collection to an address without one. Later edits of either leave the other alone. */
  copyCollection(from: CollectionAddress, to: CollectionAddress): string {
    const source = this.store.collection(this.store.locate(from.instance, from.path));
    if (source === undefined) reject(from.path, `${from.path}: no such collection`, from.path);
    const target = this.store.locate(to.instance, to.path);
    const table = this.builder.current();
    const spec = collectionCopy(table, this.schema, this.newId, source, target.path);
    const id = this.builder.insertNode(
      target.scope,
      this.store.row(target.scope).children.length,
      spec,
    );
    this.check();
    return id;
  }

  private check(): void {
    projectTemplate(this.builder.current(), this.schema, this.owners);
  }

  private create({ scope, path }: AnswerTarget): string {
    const id = this.newId();
    this.store.append(scope, { id, tag: TAGS.collection, props: { path } });
    return id;
  }

  private collectionOf(item: string): string {
    const { tag, parentId } = this.store.row(item);
    return tag === TAGS.item && parentId !== null
      ? parentId
      : reject(item, "expected an item of a collection");
  }

  private selectedItem(target: AnswerTarget, item: string | undefined): string {
    const collection = this.store.collection(target);
    if (item !== undefined) {
      if (collection?.children.includes(item) !== true)
        reject(item, `${target.path}: this collection has no such item`, target.path);
      return item;
    }
    const first = collection?.children[0];
    if (first !== undefined) return first;
    const parent = collection?.id ?? this.create(target);
    return this.builder.insertNode(parent, 0, { id: this.newId(), tag: TAGS.item });
  }

  private refuseUndecided(
    inner: readonly Contribution[],
    outer: readonly Contribution[],
    own: readonly string[],
    fields: readonly string[],
  ): void {
    const undecided = own.filter((path) => !fields.some((chosen) => within(path, chosen)));
    const problems = undecided.flatMap((path) => {
      const outside = outer.filter((use) => overlaps(use.path, path));
      const inside = inner.filter((use) => use.path === path);
      const message = `${path}: also used outside the selection. List it as shared or as a field`;
      return outside.length === 0
        ? []
        : [...inside, ...outside].map(({ at }) => ({ at, path, message }));
    });
    if (problems.length > 0)
      throw new TemplateError([...new Map(problems.map((item) => [item.at, item])).values()]);
  }

  /** Give the item the answer that the selection showed, and drop the one no longer used. */
  private capture(
    source: AnswerTarget,
    target: AnswerTarget,
    outer: readonly Contribution[],
  ): void {
    const { path } = source;
    const near = (tag: string, scope: string, at: string): TableNode | undefined =>
      this.store.carriers(scope, tag).find((row) => overlaps(pathOf(row), at));
    const link = near(TAGS.owner, source.scope, path) ?? near(TAGS.connection, source.scope, path);
    if (link !== undefined)
      reject(link.id, `${path}: the value belongs to another owner. List it as shared`, path);
    const row = near(TAGS.answer, source.scope, path) ?? near(TAGS.collection, source.scope, path);
    if (row === undefined) return;
    const used = outer.some((use) => overlaps(use.path, pathOf(row)));
    const taken = near(row.tag, target.scope, target.path);
    if (taken === undefined && !used) {
      this.builder.moveNode(row.id, target.scope, this.store.row(target.scope).children.length);
      return;
    }
    const value = this.valueAt(row, path);
    if (taken === undefined) {
      if (value === undefined)
        reject(row.id, `${path}: only a value can be copied into the item`, path);
      this.store.write(target.scope, target.path, value);
      return;
    }
    const current = this.valueAt(taken, target.path);
    if (value === undefined || current === undefined || !sameValue(plain(value), plain(current)))
      reject([row.id, taken.id], `${path}: the item already has a different answer`, path);
    if (!used) this.builder.deleteNode(row.id);
  }

  /** The stored value of a path that this answer holds, or undefined for content. */
  private valueAt(row: TableNode, path: string): JsonValue | undefined {
    const at = pathOf(row);
    if (row.tag !== TAGS.answer || !within(path, at)) return undefined;
    const data = row.props["data"];
    if (data === undefined)
      return path === at ? answerText(this.builder.current(), row) : undefined;
    if (path === at) return data;
    return isJsonObject(data) ? getAtPath(data, segments(path.slice(at.length + 1))) : undefined;
  }
}

/** A stored scalar and a member of an object spell the same value differently. */
function plain(value: JsonValue): JsonValue {
  return scalarText(value) ?? value;
}
