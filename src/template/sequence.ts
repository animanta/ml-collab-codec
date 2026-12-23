import type { SchemaProfile } from "../core/schema.ts";
import { normalizeProjectedComponentProps } from "../core/normalize.ts";
import { publicId } from "../core/supplied.ts";
import { ROOT_ID, TEXT_TAG, children, textOf } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import { scalarText } from "./answers.ts";
import { TAGS, reject, within } from "./format.ts";
import type { ConditionResult } from "./evaluator.ts";
import { itemView, orderItems } from "./collection.ts";
import { isIsolated } from "./isolation.ts";
import type { Resolver } from "./resolve.ts";
import { available } from "./resolved.ts";
import type { Resolved, Slot } from "./resolved.ts";
import { pathOf, prop } from "./rows.ts";
import { placeKey } from "./units.ts";
import type { BoundProperty, Element, Link, Piece, Repeated, Sequence, Unit } from "./units.ts";

export interface Context {
  readonly scope: Resolved;
  /** What `from: "document"` reads here: the document or the nearest isolated region. */
  readonly base: Resolved;
  readonly up?: Context;
  /** Inside an isolated region that was reached from around it. */
  readonly sealed?: true;
  readonly within: readonly string[];
  /** Set while inside a variable or linked use. */
  readonly slot?: Omit<Piece, "start" | "link">;
  readonly link?: Link;
  readonly repeated?: Repeated;
}

export interface Draft {
  readonly units: Unit[];
  readonly pieces: Piece[];
  readonly places: Map<string, number>;
}

/** Reads stored rows as effective content and remembers where every part comes from. */
export class SequenceReader {
  private readonly scopes = new Map<string, Context>();

  constructor(
    readonly table: Table,
    readonly resolver: Resolver,
    protected readonly host: SchemaProfile,
  ) {}

  /** The scopes that variables below a stored row and its conditions read. */
  scopesOf(id: string): { readonly scope: Resolved; readonly base: Resolved } {
    return this.context(id);
  }

  /** Effective content of an ordinary element, a content answer or, for a template, a use. */
  content(id: string): Sequence {
    const use = this.table.get(id);
    const row = use?.tag === TAGS.use ? this.resolver.reader.regionOf(use) : use;
    return this.read(row ?? reject(id, "unknown element"), this.context(id));
  }

  root(): Element {
    return this.element(this.row(ROOT_ID), this.context(ROOT_ID));
  }

  /** Expand a linked use as it appears in its enclosing scope. */
  use(id: string): Sequence {
    const draft: Draft = { units: [], pieces: [], places: new Map() };
    const row = this.row(id);
    this.child(row, this.context(row.parentId ?? ROOT_ID), row.parentId ?? ROOT_ID, 0, draft);
    return { owner: id, ...draft };
  }

  private row(id: string): TableNode {
    return this.table.get(id) ?? reject(id, "unknown element");
  }

  protected context(id: string): Context {
    let row = this.row(id);
    while (row.tag !== TAGS.use && !isIsolated(row) && row.parentId !== null)
      row = this.row(row.parentId);
    const known = this.scopes.get(row.id);
    if (known !== undefined) return known;
    const outer = row.parentId === null ? undefined : this.context(row.parentId);
    const instance = outer === undefined ? [] : [...outer.scope.instance, row.id];
    const isolated = isIsolated(row);
    const scope = this.resolver.resolve(row.id, instance, isolated ? undefined : outer?.scope);
    const source = row.tag === TAGS.use ? this.resolver.reader.regionOf(row) : row;
    const base = isolated || isIsolated(source) ? scope : (outer?.base ?? scope);
    const context: Context = { scope, base, within: [] };
    this.scopes.set(row.id, context);
    return context;
  }

  protected read(owner: TableNode, context: Context): Sequence {
    const draft: Draft = { units: [], pieces: [], places: new Map() };
    this.walk(owner, context, draft);
    return { owner: owner.id, ...draft };
  }

  protected walk(parent: TableNode, context: Context, draft: Draft): void {
    const own = context.slot === undefined;
    const rows = children(this.table, parent.id);
    for (const [index, row] of rows.entries()) {
      if (own) draft.places.set(placeKey(parent.id, index), draft.units.length);
      this.child(row, context, parent.id, index, draft);
    }
    if (own) draft.places.set(placeKey(parent.id, rows.length), draft.units.length);
  }

  private child(
    row: TableNode,
    context: Context,
    parent: string,
    index: number,
    draft: Draft,
  ): void {
    const here = { parent, index, row: row.id };
    const place = context.slot ?? { ...here, atomic: row.tag in expanding };
    const piece = (): Piece => ({
      ...place,
      start: draft.units.length,
      ...(context.link === undefined ? {} : { link: context.link }),
      ...(context.repeated === undefined ? {} : { repeated: context.repeated }),
    });
    switch (row.tag) {
      case TAGS.answer:
      case TAGS.binding:
      case TAGS.connection:
      case TAGS.owner:
      case TAGS.collection:
      case TAGS.computed:
      case TAGS.pin:
        return;
      case TAGS.repeat:
        return this.repeat(row, { ...context, slot: { ...place, atomic: true } }, piece(), draft);
      case TAGS.choice:
        return this.choice(row, context, piece(), draft);
      case TAGS.region:
        return this.region(row, context, piece(), draft);
      case TAGS.use: {
        const instance = [...context.scope.instance, row.id];
        const scope = this.resolver.resolve(row.id, instance, context.scope);
        const within = [...context.within, row.id];
        const source = this.resolver.reader.regionOf(row);
        const base = isIsolated(source) ? scope : context.base;
        const inner: Context = { ...context, scope, base, up: context, within, slot: place };
        return this.shown(source, inner, piece(), draft);
      }
      case TAGS.variable:
        return this.variable(row, { ...context, slot: place }, draft);
      case TEXT_TAG: {
        const points = [...textOf(row)];
        if (points.length > 0) draft.pieces.push(piece());
        for (const point of points) draft.units.push(point);
        return;
      }
      default:
        draft.pieces.push(piece());
        draft.units.push(this.element(row, context));
    }
  }

  /** Show the content once for each item, in the order that this repetition asks for. */
  protected repeat(row: TableNode, context: Context, piece: Piece, draft: Draft): void {
    const path = pathOf(row, "over");
    const site = this.site(context, row.id);
    const collection = context.scope.collections.get(path);
    if (collection === undefined) {
      draft.pieces.push({ ...piece, atomic: true });
      draft.units.push({ kind: "pending", site, over: path });
      return;
    }
    const items = orderItems(row, collection.items, this.host.definitions);
    const { name, instance } = this.climb(path, context);
    const shared = {
      collection: { site, instance, path: name },
      items: items.map(({ id }) => id),
    };
    for (const item of items)
      this.walk(
        row,
        { ...this.inItem(row, item, context), repeated: { ...shared, item: item.id } },
        draft,
      );
  }

  /** Repeated content reads one item and, through connections, the scope around it. */
  protected inItem(row: TableNode, item: Resolved, context: Context): Context {
    const { connections } = this.resolver.reader.carriers(row.id);
    const scope = itemView(connections, item, context.scope);
    return { ...context, scope, up: context, within: [...context.within, item.id] };
  }

  protected choice(row: TableNode, context: Context, _piece: Piece, draft: Draft): void {
    this.walk(row, context, draft);
  }

  protected site(context: Context, id: string): string {
    return [...context.within, id].join("/");
  }

  private region(row: TableNode, context: Context, piece: Piece, draft: Draft): void {
    if (!isIsolated(row)) return this.shown(row, context, piece, draft);
    const scope = this.resolver.resolve(row.id, [...context.scope.instance, row.id]);
    const { up: _up, ...rest } = context;
    this.shown(row, { ...rest, scope, base: scope, sealed: true }, piece, draft);
  }

  protected shown(row: TableNode, context: Context, piece: Piece, draft: Draft): void {
    const state = this.condition(row.id, context);
    if (state === "met") return this.walk(row, context, draft);
    if (state === "unmet") return;
    draft.pieces.push({ ...piece, atomic: true });
    draft.units.push({ kind: "pending", site: this.site(context, row.id) });
  }

  /** Whether a region is shown in the scope that repeats or contains it. */
  condition(
    region: string,
    { scope, base }: Pick<Context, "scope" | "base">,
  ): ConditionResult["state"] {
    return this.resolver.completion.condition(region, scope, base)?.state ?? "met";
  }

  protected variable(row: TableNode, context: Context, draft: Draft): void {
    const own = this.link(pathOf(row), row, context);
    const link = context.link ?? own;
    const start = draft.units.length;
    const piece = {
      ...(context.slot ?? reject(row.id, "variable has no place")),
      ...(context.repeated === undefined ? {} : { repeated: context.repeated }),
      start,
      link,
    };
    if (this.leaveOpen(own, row, piece, draft)) return;
    const shown: Context = { ...context, link };
    const slot = context.scope.slots.get(pathOf(row));
    if (own.answered && slot !== undefined) this.slot(slot, row, shown, draft);
    else if (own.answered) {
      const points = [...(own.value === undefined ? "" : (scalarText(own.value) ?? ""))];
      if (points.length > 0) draft.pieces.push(piece);
      for (const point of points) draft.units.push(point);
    }
    if (draft.units.length > start) return;
    draft.pieces.push(piece);
    draft.units.push({ kind: "blank", link });
  }

  /** A template leaves places for values. Other content shows what the variable holds. */
  protected leaveOpen(_own: Link, _row: TableNode, _piece: Piece, _draft: Draft): boolean {
    return false;
  }

  /** Content of an answer reads variables of the scope that supplied it. */
  private slot(slot: Slot, row: TableNode, shown: Context, draft: Draft): void {
    let owner = shown;
    while ((owner.scope.item ?? owner.scope) !== slot.scope)
      owner = owner.up ?? reject(row.id, "content comes from an unrelated scope");
    const { slot: place, link } = shown;
    const context: Context = {
      scope: slot.scope,
      base: owner.base,
      ...(owner.sealed === undefined ? {} : { sealed: owner.sealed }),
      within: shown.within.length === 0 ? [] : [...shown.within, row.id],
      ...(owner.up === undefined ? {} : { up: owner.up }),
      ...(place === undefined ? {} : { slot: place }),
      ...(link === undefined ? {} : { link }),
      ...(shown.repeated === undefined ? {} : { repeated: shown.repeated }),
    };
    for (const [index, node] of slot.nodes.entries())
      this.child(node, context, node.parentId ?? "", index, draft);
  }

  /** Follow connections outward to the scope that owns an input. */
  protected climb(path: string, context: Context) {
    let at = context;
    let name = path;
    while (at.up !== undefined) {
      const link = at.scope.links.find((candidate) => within(name, candidate.path));
      if (link === undefined) break;
      name = link.to + name.slice(link.path.length);
      at = at.up;
    }
    return { at, name, instance: (at.scope.item ?? at.scope).instance };
  }

  protected link(path: string, row: TableNode, context: Context): Link {
    const input = context.scope.inputs.get(path);
    const answered = input !== undefined && available(input);
    const { at, name, instance } = this.climb(path, context);
    return {
      site: this.site(context, row.id),
      row,
      instance,
      path: name,
      open: at.up === undefined && at.sealed === undefined,
      answered,
      ...(input?.value === undefined || !answered ? {} : { value: input.value }),
    };
  }

  protected element(row: TableNode, context: Context): Element {
    const address = publicId(row);
    const bound = new Map<string, BoundProperty>();
    for (const binding of address === undefined ? [] : (context.scope.bindings.get(address) ?? []))
      bound.set(prop(binding, "property"), {
        ...this.link(pathOf(binding), binding, context),
        optional: !(this.host.components[row.tag]?.props.required ?? []).includes(
          prop(binding, "property"),
        ),
      });
    const names = new Set(bound.keys());
    const { value } = normalizeProjectedComponentProps(
      this.host,
      row.tag,
      row.props,
      row.id,
      undefined,
      undefined,
      names,
    );
    const read = (): Sequence => this.read(row, context);
    let content: Sequence | undefined;
    return {
      kind: "element",
      row,
      site: this.site(context, row.id),
      within: context.within,
      props: Object.fromEntries(Object.entries(value).filter(([name]) => !names.has(name))),
      bound,
      get content() {
        return (content ??= read());
      },
    };
  }
}

const expanding: Readonly<Record<string, true>> = { [TAGS.use]: true, [TAGS.variable]: true };
