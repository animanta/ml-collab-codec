import type { SchemaProfile } from "../core/schema.ts";
import { normalizeProjectedComponentProps } from "../core/normalize.ts";
import { publicId } from "../core/supplied.ts";
import { ROOT_ID, TEXT_TAG, children, textOf } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import { scalarText } from "./answers.ts";
import { TAGS, reject } from "./format.ts";
import { evaluate } from "./evaluator.ts";
import type { ConditionResult } from "./evaluator.ts";
import { isIsolated } from "./isolation.ts";
import type { Resolver } from "./resolve.ts";
import { available } from "./resolved.ts";
import type { Resolved, Slot } from "./resolved.ts";
import { pathOf, prop } from "./rows.ts";
import { placeKey } from "./units.ts";
import type { BoundProperty, Element, Link, Piece, Sequence, Unit } from "./units.ts";

interface Context {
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
}

interface Draft {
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
    private readonly host: SchemaProfile,
    /** Read the outermost scope as a template: its variables become holes, whatever they hold. */
    private readonly pattern: boolean,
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

  private context(id: string): Context {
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

  private read(owner: TableNode, context: Context): Sequence {
    const draft: Draft = { units: [], pieces: [], places: new Map() };
    this.walk(owner, context, draft);
    return { owner: owner.id, ...draft };
  }

  private walk(parent: TableNode, context: Context, draft: Draft): void {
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
        // Matching repeated units needs a search of its own. Until then nothing fits here.
        draft.pieces.push({ ...piece(), atomic: true });
        draft.units.push({ kind: "pending", site: [...context.within, row.id].join("/") });
        return;
      case TAGS.choice:
        return this.walk(row, context, draft);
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

  private region(row: TableNode, context: Context, piece: Piece, draft: Draft): void {
    if (!isIsolated(row)) return this.shown(row, context, piece, draft);
    const scope = this.resolver.resolve(row.id, [...context.scope.instance, row.id]);
    const { up: _up, ...rest } = context;
    this.shown(row, { ...rest, scope, base: scope, sealed: true }, piece, draft);
  }

  private shown(row: TableNode, context: Context, piece: Piece, draft: Draft): void {
    const state = this.condition(row.id, context);
    if (state === "met") return this.walk(row, context, draft);
    if (state === "unmet") return;
    draft.pieces.push({ ...piece, atomic: true });
    draft.units.push({ kind: "pending", site: [...context.within, row.id].join("/") });
  }

  /** Whether a region is shown in the scope that repeats or contains it. */
  condition(
    region: string,
    { scope, base }: Pick<Context, "scope" | "base">,
  ): ConditionResult["state"] {
    const expression = this.resolver.reader.expression(region);
    if (expression === undefined) return "met";
    return evaluate(
      expression,
      (read) => this.resolver.fact(read, read.from === undefined ? scope : base),
      region,
    ).result.state;
  }

  private variable(row: TableNode, context: Context, draft: Draft): void {
    const own = this.link(pathOf(row), row, context);
    const link = context.link ?? own;
    const start = draft.units.length;
    const piece = { ...(context.slot ?? reject(row.id, "variable has no place")), start, link };
    if (this.pattern && own.open) {
      const content = row.props["type"] === "content";
      draft.pieces.push(piece);
      draft.units.push({ kind: "hole", site: own.site, path: own.path, content });
      return;
    }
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

  /** Content of an answer reads variables of the scope that supplied it. */
  private slot(slot: Slot, row: TableNode, shown: Context, draft: Draft): void {
    let owner = shown;
    while (owner.scope !== slot.scope)
      owner = owner.up ?? reject(row.id, "content comes from an unrelated scope");
    const { slot: place, link } = shown;
    const context: Context = {
      scope: owner.scope,
      base: owner.base,
      ...(owner.sealed === undefined ? {} : { sealed: owner.sealed }),
      within: shown.within.length === 0 ? [] : [...shown.within, row.id],
      ...(owner.up === undefined ? {} : { up: owner.up }),
      ...(place === undefined ? {} : { slot: place }),
      ...(link === undefined ? {} : { link }),
    };
    for (const [index, node] of slot.nodes.entries())
      this.child(node, context, node.parentId ?? "", index, draft);
  }

  /** Follow connections outward as far as they lead. */
  private link(path: string, row: TableNode, context: Context): Link {
    const input = context.scope.inputs.get(path);
    const answered = input !== undefined && available(input);
    let at: Context = context;
    let name = path;
    for (; at.up !== undefined; at = at.up) {
      const to = at.scope.inputs.get(name)?.connectedTo;
      if (to === undefined) break;
      name = to;
    }
    return {
      site: [...context.within, row.id].join("/"),
      row,
      instance: at.scope.instance,
      path: name,
      open: at.up === undefined && at.sealed === undefined,
      answered,
      ...(input?.value === undefined || !answered ? {} : { value: input.value }),
    };
  }

  private element(row: TableNode, context: Context): Element {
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
      site: [...context.within, row.id].join("/"),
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
