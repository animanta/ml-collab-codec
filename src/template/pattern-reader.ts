import { readPath } from "./paths.ts";
import { canonicalJson } from "../core/change-codec.ts";
import type { SchemaProfile } from "../core/schema.ts";
import { makeRow } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import { alternatives } from "./choice.ts";
import type { TemplateRead } from "./expression.ts";
import { TAGS, reject } from "./format.ts";
import type { Resolver } from "./resolve.ts";
import type { Resolved } from "./resolved.ts";
import { pathOf, prop } from "./rows.ts";
import { computed, decide } from "./rules.ts";
import type { Fields, Known, Rule, Target } from "./rules.ts";
import { SequenceReader } from "./sequence.ts";
import type { Context, Draft } from "./sequence.ts";
import type { Choice, Link, Optional, Piece } from "./units.ts";

const NOTHING: Known = {
  input: () => undefined,
  document: () => undefined,
  items: () => undefined,
};

/**
 * Reads a template: its variables become holes, and whatever depends on its inputs becomes a
 * unit that the content decides. Values fixed inside the template keep their effect.
 */
export class PatternReader extends SequenceReader {
  /** Regions that the template itself leaves out. */
  readonly absent = new Set<string>();
  /** Scopes that hold inputs, by instance. */
  private readonly owners = new Map<string, Context>();
  private readonly top: Context;

  constructor(
    table: Table,
    resolver: Resolver,
    host: SchemaProfile,
    /** The scope to read as a template. */
    scope: string,
    /** What `from: "document"` reads around the template. */
    private readonly document: Resolved,
    /** Items that stand for any one item, with the path of their collection. */
    private readonly probes: ReadonlyMap<string, string>,
  ) {
    super(table, resolver, host);
    this.top = this.context(scope);
    this.owners.set(canonicalJson(this.top.scope.instance), this.top);
  }

  /** Computed values that a scope of the template owns. */
  rules(instance: readonly string[]): ReadonlyMap<string, Rule> {
    const owner = this.owners.get(canonicalJson(instance));
    if (owner === undefined) return new Map();
    const { computations } = owner.scope.item ?? owner.scope;
    return new Map([...computations].map(([path, { row }]) => [path, this.rule(row, owner)]));
  }

  /** The condition of the template itself. */
  conditionOf(region: string): Rule | undefined {
    return this.resolver.reader.expression(region) === undefined
      ? undefined
      : this.rule(region, this.top);
  }

  protected override site(context: Context, id: string): string {
    return [...context.within.filter((part) => !this.probes.has(part)), id].join("/");
  }

  private isOpen(at: Context): boolean {
    return (
      this.probes.has((at.scope.item ?? at.scope).id) ||
      (at.up === undefined && at.sealed === undefined)
    );
  }

  private rule(id: string, context: Context): Rule {
    const expression = this.resolver.reader.expression(id) ?? reject(id, "expected an expression");
    const { interfaces, completion } = this.resolver;
    const target = (read: TemplateRead): Target => {
      const { at } = this.source(read, context);
      return at === undefined ? { kind: "document", path: read.read } : this.target(read.read, at);
    };
    return {
      at: id,
      expression,
      declared: (model, read) => interfaces.declared(model, read),
      read: (read) => {
        const { scope } = this.source(read, context);
        return { fact: completion.fact(read, scope), target: target(read) };
      },
      collection: (read) => {
        const { at, scope } = this.source(read, context);
        const found = this.target(read.read, at ?? this.top);
        const { name, owner } = this.owner(read.read, at ?? this.top);
        const { model } = (at === undefined ? scope : owner).model.collections.get(name) ?? {};
        const own = scope.model.collections.get(read.read)?.model;
        const items = found.kind === "fixed" ? owner.collections.get(name)?.items : undefined;
        return {
          target: at === undefined ? { kind: "document", path: read.read } : found,
          model: own ?? model,
          ...(items === undefined ? {} : { items: items.map(fieldsOf) }),
        };
      },
    };
  }

  /** Where a read begins. Without `at`, it leaves the template. */
  private source(
    { from }: TemplateRead,
    context: Context,
  ): { readonly scope: Resolved; readonly at?: Context } {
    if (from === undefined) return { scope: context.scope, at: context };
    const { base } = context;
    if (base === this.top.scope) return { scope: base, at: this.top };
    if (base === this.top.base) return { scope: this.document };
    return { scope: base, at: { scope: base, base, sealed: true, within: [] } };
  }

  private owner(path: string, context: Context) {
    const { at, name, instance } = this.climb(path, context);
    return { at, name, instance, owner: at.scope.item ?? at.scope };
  }

  private target(path: string, context: Context): Target {
    const { at, name, instance, owner } = this.owner(path, context);
    const computation = owner.computations.get(name);
    const open = this.isOpen(at);
    if (computation !== undefined) {
      const rule = this.rule(computation.row, at);
      return { kind: "computed", rule, ...(open ? { input: { instance, path: name } } : {}) };
    }
    if (open) return { kind: "input", instance, path: name };
    const value = readPath(owner.values, name);
    return { kind: "fixed", ...(value === undefined ? {} : { value }) };
  }

  protected override link(path: string, row: TableNode, context: Context): Link {
    const { value: own, ...link } = super.link(path, row, context);
    const { at } = this.climb(path, context);
    const target = this.target(path, context);
    if (target.kind === "computed") {
      const { rule } = target;
      if (this.isOpen(at)) return { ...link, open: true, rule };
      const { value } = computed(rule, NOTHING);
      return value === undefined
        ? { ...link, open: false, answered: false, rule }
        : { ...link, open: false, answered: true, value };
    }
    return { ...link, open: this.isOpen(at), ...(own === undefined ? {} : { value: own }) };
  }

  protected override leaveOpen(own: Link, row: TableNode, piece: Piece, draft: Draft): boolean {
    const { site, path, instance, rule, open } = own;
    if (!open && rule === undefined) return false;
    const content = row.props["type"] === "content";
    draft.pieces.push(piece);
    draft.units.push({
      kind: "hole",
      site,
      path,
      instance,
      content,
      ...(rule === undefined ? {} : { rule }),
    });
    return true;
  }

  protected override shown(row: TableNode, context: Context, piece: Piece, draft: Draft): void {
    if (this.resolver.reader.expression(row.id) === undefined)
      return this.walk(row, context, draft);
    const rule = this.rule(row.id, context);
    const { state, waiting } = decide(rule, NOTHING);
    if (state === "met") return this.walk(row, context, draft);
    const site = this.site(context, row.id);
    if (state === "unmet") {
      this.absent.add(site);
      return;
    }
    draft.pieces.push({ ...piece, atomic: true });
    draft.units.push(
      waiting.every(({ kind }) => kind === "fixed")
        ? { kind: "pending", site }
        : { kind: "optional", site, rule, content: this.read(row, context) },
    );
  }

  protected override choice(row: TableNode, context: Context, piece: Piece, draft: Draft): void {
    const { at, name, instance } = this.climb(pathOf(row), context);
    if (!this.isOpen(at) || (at.scope.item ?? at.scope).computations.has(name))
      return this.walk(row, context, draft);
    const { select, minimum, maximum } = row.props;
    const regions = alternatives(this.table, row);
    const found = regions.flatMap((region): (Optional & { option: string })[] => {
      const rule = this.rule(region.id, context);
      const site = this.site(context, region.id);
      if (decide(rule, NOTHING).state === "unmet") {
        this.absent.add(site);
        return [];
      }
      const content = this.read(region, context);
      return [{ kind: "optional", site, rule, content, option: prop(region, "option") }];
    });
    const unit: Choice = {
      kind: "choice",
      site: this.site(context, row.id),
      path: name,
      instance,
      alternatives: found,
      select: select === "one" ? "one" : "many",
      least: select === "one" ? 1 : typeof minimum === "number" ? minimum : 0,
      most: select === "one" ? 1 : typeof maximum === "number" ? maximum : Infinity,
      loose: regions.some(({ props }) => props["when"] !== undefined),
    };
    draft.pieces.push({ ...piece, atomic: true });
    draft.units.push(unit);
  }

  protected override repeat(row: TableNode, context: Context, piece: Piece, draft: Draft): void {
    const [item] = context.scope.collections.get(pathOf(row, "over"))?.items ?? [];
    if (item === undefined || !this.probes.has(item.id))
      return super.repeat(row, context, piece, draft);
    const { name, instance } = this.climb(pathOf(row, "over"), context);
    const inner = this.inItem(row, item, context);
    this.owners.set(canonicalJson(item.instance), inner);
    draft.pieces.push({ ...piece, atomic: true });
    draft.units.push({
      kind: "repeat",
      site: this.site(context, row.id),
      row,
      path: name,
      instance,
      item: item.id,
      content: this.read(row, inner),
    });
  }
}

/** Items that a linked use inside the template has of its own. */
function fieldsOf(item: Resolved): Fields {
  return {
    read: (path) => {
      const value = readPath(item.values, path);
      const target = { kind: "fixed", ...(value === undefined ? {} : { value }) } as const;
      return { target, ...(value === undefined ? {} : { value }) };
    },
    items: (path) => item.collections.get(path)?.items.map(fieldsOf),
  };
}

type Collections = ReadonlyMap<string, { readonly model: { readonly collections: Collections } }>;

/** Rows that give every collection of a template one item to read its content with. */
export function probeRows(collections: Collections, holder: string): TableNode[] {
  const rows: TableNode[] = [];
  const add = (list: Collections, parent: string): string[] =>
    [...list].map(([path, { model }]) => {
      const id = `$probe${rows.length}`;
      const item = `$item${rows.length}`;
      // Reserve the names before the rows of nested collections take theirs.
      const place = rows.push(makeRow(id, TAGS.collection, { path }, parent, [item], true));
      rows.push(makeRow(item, TAGS.item, {}, id, [], true));
      rows[place] = makeRow(item, TAGS.item, {}, id, add(model.collections, item), true);
      return id;
    });
  add(collections, holder);
  return rows;
}
