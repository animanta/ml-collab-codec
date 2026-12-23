import { DOCUMENT_LIMITS, normalizeDocument } from "../core/document-check.ts";
import { publicId } from "../core/supplied.ts";
import type { SchemaProfile } from "../core/schema.ts";
import { ROOT_ID, TEXT_TAG, children, textOf } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { ComponentNode, ContentItem, JsonObject, JsonValue } from "../core/types.ts";
import { scalarText } from "./answers.ts";
import { joinText, rekey, withoutVariables } from "./content.ts";
import { TAGS, TemplateError, reject } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import type { OwnerReads } from "./owners.ts";
import { Resolver } from "./resolve.ts";
import type { Resolved, Slot, TemplateInput } from "./resolve.ts";
import { keyCrossings } from "./isolation.ts";
import { ScopeReader, isIsolated, pathOf, prop } from "./scope.ts";
import type { Crossing } from "./scope.ts";

/** Bounds nested linked uses, whose expansion can grow faster than the document. */
const MAX_INSTANCES = 10_000;

export interface TemplateScope {
  /** Linked uses and isolated regions, outermost first. Empty for the document itself. */
  readonly instance: readonly string[];
  readonly region?: string;
  readonly inputs: readonly TemplateInput[];
  /** Answers and connections whose path has no use left. They stay until removed. */
  readonly unused: readonly string[];
  /** Projected content of a linked use or isolated region. */
  readonly content?: readonly ContentItem[];
}

export interface TemplateProjection {
  /** Host content. An unanswered variable stays in place as a `templateVariable` node. */
  readonly root: ComponentNode;
  readonly complete: boolean;
  /** The document's own scope first, then the others in document order. */
  readonly scopes: readonly TemplateScope[];
  /** Bindings whose element was deleted. */
  readonly detached: readonly string[];
}

/** An element with bound properties, as projected but before any key is renamed. */
export interface BoundNode {
  readonly row: TableNode;
  readonly scope: Resolved;
  readonly props: JsonObject;
}

export class Projector {
  readonly scopes: TemplateScope[] = [];
  readonly absent = new Map<string, Set<string>>();
  readonly resolver: Resolver;
  /** The outermost appearance of each scope, by owner. */
  readonly resolved = new Map<string, Resolved>();
  readonly bound: BoundNode[] = [];
  /** Isolated regions that directly contain a projected node, innermost first. */
  private readonly isolated = new Map<ComponentNode, string[]>();
  private readonly showing = new Set<Slot>();
  private nodes = 0;

  constructor(
    private readonly table: Table,
    private readonly host: SchemaProfile,
    reads: OwnerReads,
    /** A region whose references are examined as if it were already isolated. */
    private readonly candidate?: string,
  ) {
    this.resolver = new Resolver(new ScopeReader(table, host), host, reads);
  }

  document(): ComponentNode {
    const row = this.table.get(ROOT_ID) ?? reject(ROOT_ID, "table has no root");
    const scope = this.resolver.resolve(ROOT_ID, []);
    return this.node(row, scope, "", this.scope(scope, undefined));
  }

  keyCrossings(root: ComponentNode): readonly Crossing[] {
    return this.isolated.size === 0 ? [] : keyCrossings(root, this.host, this.isolated);
  }

  private readonly replaced = (node: ComponentNode, copy: ComponentNode): void => {
    const regions = this.isolated.get(node);
    if (regions !== undefined) this.isolated.set(copy, regions);
  };

  /** Render a scope and record it, keeping scopes in document order. */
  private scope(resolved: Resolved, owner: TableNode | undefined): ContentItem[] {
    if (this.scopes.length >= MAX_INSTANCES)
      reject(owner?.id ?? ROOT_ID, "linked uses expand beyond the supported limit");
    const { instance, inputs, unused } = resolved;
    const index = this.scopes.length;
    const base = { instance, inputs: [...inputs.values()], unused };
    this.scopes.push(base);
    const id = owner?.id ?? ROOT_ID;
    if ((this.resolved.get(id)?.instance.length ?? Infinity) > instance.length)
      this.resolved.set(id, resolved);
    if (owner === undefined) return this.render(children(this.table, ROOT_ID), resolved, "");
    const repeated = owner.tag === TAGS.use;
    const region = repeated ? this.resolver.reader.regionOf(owner) : owner;
    // An isolated region is shown in place, so only linked uses rename what they repeat.
    const prefix = instance
      .map((step) => (this.table.get(step)?.tag === TAGS.use ? `${step}/` : ""))
      .join("");
    const shown = joinText(this.render(children(this.table, region.id), resolved, prefix));
    const content = repeated ? rekey(shown, this.host, `${owner.id}/`, this.replaced) : shown;
    this.scopes[index] = { ...base, region: region.id, content };
    return content;
  }

  private render(rows: readonly TableNode[], scope: Resolved, prefix: string): ContentItem[] {
    return rows.flatMap((row) => this.item(row, scope, prefix));
  }

  private item(row: TableNode, scope: Resolved, prefix: string): ContentItem[] {
    if (++this.nodes > DOCUMENT_LIMITS.maxNodes)
      reject(row.id, "linked uses expand beyond the supported limit");
    switch (row.tag) {
      case TEXT_TAG:
        return [textOf(row)];
      case TAGS.answer:
      case TAGS.binding:
      case TAGS.owner:
        return [];
      case TAGS.region:
        return this.region(row, scope, prefix);
      case TAGS.use:
        return this.scope(this.resolver.resolve(row.id, [...scope.instance, row.id], scope), row);
      case TAGS.variable:
        return this.variable(row, scope, prefix);
      default:
        return [this.node(row, scope, prefix)];
    }
  }

  private region(row: TableNode, scope: Resolved, prefix: string): ContentItem[] {
    const isolated = isIsolated(row);
    const items = isolated
      ? this.scope(this.resolver.resolve(row.id, [...scope.instance, row.id]), row)
      : this.render(children(this.table, row.id), scope, prefix);
    if (isolated || row.id === this.candidate)
      for (const item of items)
        if (typeof item !== "string")
          this.isolated.set(item, [...(this.isolated.get(item) ?? []), row.id]);
    return items;
  }

  private variable(row: TableNode, scope: Resolved, prefix: string): ContentItem[] {
    const path = pathOf(row);
    const input = scope.inputs.get(path);
    if (input === undefined || !available(input))
      return [{ id: prefix + row.id, tag: TAGS.variable, props: { path } }];
    const slot = scope.slots.get(path);
    if (slot === undefined) {
      const text = input.value === undefined ? undefined : scalarText(input.value);
      return [text ?? reject(row.id, `${path}: an array or object cannot appear as text`, path)];
    }
    if (this.showing.has(slot)) reject(row.id, `${path}: content contains itself`, path);
    this.showing.add(slot);
    // The first showing keeps the content's own identity. Repeats need distinct IDs and keys.
    const mark = slot.shown || prefix !== "" ? `${prefix}${row.id}/` : "";
    if (mark === "") slot.shown = true;
    const items = this.render(slot.nodes, slot.scope, mark);
    this.showing.delete(slot);
    return mark === "" ? items : rekey(items, this.host, `${row.id}/`, this.replaced);
  }

  private node(
    row: TableNode,
    scope: Resolved,
    prefix: string,
    content?: ContentItem[],
  ): ComponentNode {
    const address = publicId(row);
    const persisted = row.id === ROOT_ID ? address !== undefined : row.persisted;
    const id = persisted && address !== undefined ? prefix + address : undefined;
    const props: Record<string, JsonValue> = { ...row.props };
    const bindings = address === undefined ? [] : (scope.bindings.get(address) ?? []);
    if (bindings.length > 0) this.bound.push({ row, scope, props });
    for (const binding of bindings) {
      const input = scope.inputs.get(pathOf(binding));
      const name = prop(binding, "property");
      if (input?.value !== undefined && available(input)) props[name] = input.value;
      else if (id !== undefined)
        this.absent.set(id, (this.absent.get(id) ?? new Set<string>()).add(name));
    }
    // Keep the declared order, so a bound property prints where the host puts it.
    const declared = Object.keys(this.host.components[row.tag]?.properties ?? {});
    const order = [...new Set([...declared, ...Object.keys(props)])];
    return {
      ...(id === undefined ? {} : { id }),
      tag: row.tag,
      props: Object.fromEntries(
        order.flatMap((name) => (props[name] === undefined ? [] : [[name, props[name]]])),
      ),
      content: joinText(content ?? this.render(children(this.table, row.id), scope, prefix)),
    };
  }
}

function refuseCrossings(crossings: readonly Crossing[]): void {
  if (crossings.length > 0)
    throw new TemplateError(
      crossings.flatMap(({ at, message }) => at.map((id) => ({ at: id, message }))),
    );
}

function available({ state }: TemplateInput): boolean {
  return state !== "unanswered" && state !== "unavailable";
}

/**
 * Infer every scope's inputs and project the document from one snapshot. Nothing is written.
 * Supplied content always has to satisfy the host schema. A missing answer only makes the
 * result incomplete, and so does an answer of another document that `owners` does not supply.
 */
export function projectTemplate(
  table: Table,
  schema: TemplateSchema,
  owners?: OwnerReads,
): TemplateProjection {
  return evaluateTemplate(table, schema, owners).projection;
}

export function evaluateTemplate(
  table: Table,
  schema: TemplateSchema,
  owners: OwnerReads = new Map(),
): { readonly projection: TemplateProjection; readonly resolver: Resolver } {
  const projector = new Projector(table, schema.host, owners);
  refuseCrossings(projector.resolver.reader.crossings);
  const root = projector.document();
  refuseCrossings(projector.keyCrossings(root));
  const { diagnostics } = normalizeDocument(withoutVariables(root), schema.host, projector.absent);
  const first = diagnostics[0];
  if (first !== undefined) reject(first.path, `projected document: ${first.message}`);
  const projection = {
    root,
    complete: projector.scopes.every(({ inputs }) =>
      inputs.every(
        ({ state, optional }) => state !== "unavailable" && (state !== "unanswered" || optional),
      ),
    ),
    scopes: projector.scopes,
    detached: projector.resolver.reader.detachedBindings().map(({ id }) => id),
  };
  return { projection, resolver: projector.resolver };
}
