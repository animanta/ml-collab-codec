import { readPath } from "../composition/native.ts";
import { DOCUMENT_LIMITS, normalizeDocument } from "../core/document-check.ts";
import { publicId } from "../core/supplied.ts";
import type { SchemaProfile } from "../core/schema.ts";
import { ROOT_ID, TEXT_TAG, children, textOf } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { ComponentNode, ContentItem, JsonValue } from "../core/types.ts";
import { scalarText } from "./answers.ts";
import { hiddenRegion, joinText, rekey, withoutHidden, withoutPlaceholders } from "./content.ts";
import { evaluate, readsOf } from "./expression.ts";
import type { ConditionResult, TemplateRead } from "./expression.ts";
import { TAGS, reject } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import type { OwnerReads } from "./owners.ts";
import { markLive, ownerOf } from "./resolved.ts";
import type {
  BoundNode,
  Resolved,
  Slot,
  TemplateCondition,
  TemplateInput,
  TemplateInputAddress,
} from "./resolved.ts";
import { Resolver } from "./resolve.ts";
import { isIsolated, keyCrossings, refuseCrossings } from "./isolation.ts";
import { ScopeReader, pathOf, prop } from "./scope.ts";
import type { Crossing } from "./isolation.ts";

/** Bounds nested linked uses, whose expansion can grow faster than the document. */
const MAX_INSTANCES = 10_000;

export interface TemplateScope {
  /** Linked uses and isolated regions, outermost first. Empty for the document itself. */
  readonly instance: readonly string[];
  readonly region?: string;
  readonly inputs: readonly TemplateInput[];
  /** Answers and connections whose path has no use left. They stay until removed. */
  readonly unused: readonly string[];
  /** Conditions of the regions in this scope, in document order. */
  readonly conditions: readonly TemplateCondition[];
  /** The linked use or isolated region lies in a region that is left out. */
  readonly dormant: boolean;
  /** Projected content of a linked use or isolated region. */
  readonly content?: readonly ContentItem[];
}

export interface TemplateProjection {
  /**
   * Host content. An unanswered variable stays in place as a `templateVariable` node, and a
   * region whose condition is pending as an empty `templateRegion` node.
   */
  readonly root: ComponentNode;
  readonly complete: boolean;
  /** The document's own scope first, then the others in document order. */
  readonly scopes: readonly TemplateScope[];
  /** Bindings whose element was deleted. */
  readonly detached: readonly string[];
}

interface Rendered {
  readonly scope: Resolved;
  readonly dormant: boolean;
  readonly region?: string;
  content?: readonly ContentItem[];
}

export class Projector {
  readonly rendered: Rendered[] = [];
  readonly absent = new Map<string, Set<string>>();
  readonly resolver: Resolver;
  readonly bound: BoundNode[] = [];
  /** Isolated regions that directly contain a projected node, innermost first. */
  private readonly isolated = new Map<ComponentNode, string[]>();
  /** What `from: "document"` reads: the document, or the isolated region being rendered. */
  private base: Resolved | undefined;
  private readonly showing = new Set<Slot>();
  /** Whether the content being rendered is shown. */
  private state: ConditionResult["state"] = "met";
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
    return this.node(row, scope, "", this.scope(scope));
  }

  /** The outermost appearance of a scope. */
  resolved(id: string): Resolved | undefined {
    const found = this.rendered.filter(({ scope }) => scope.id === id).map(({ scope }) => scope);
    return found.sort((a, b) => a.instance.length - b.instance.length)[0];
  }

  keyCrossings(root: ComponentNode): readonly Crossing[] {
    return this.isolated.size === 0 ? [] : keyCrossings(root, this.host, this.isolated);
  }

  private readonly replaced = (node: ComponentNode, copy: ComponentNode): void => {
    const regions = this.isolated.get(node);
    if (regions !== undefined) this.isolated.set(copy, regions);
  };

  /** Render a scope and record it, keeping scopes in document order. */
  private scope(scope: Resolved, owner?: TableNode, prefix = ""): ContentItem[] {
    if (this.rendered.length >= MAX_INSTANCES)
      reject(owner?.id ?? ROOT_ID, "linked uses expand beyond the supported limit");
    const dormant = this.state === "unmet";
    if (owner === undefined) {
      this.base = scope;
      this.rendered.push({ scope, dormant });
      return this.render(children(this.table, ROOT_ID), scope, "");
    }
    const repeated = owner.tag === TAGS.use;
    const region = repeated ? this.resolver.reader.regionOf(owner) : owner;
    const record: Rendered = { scope, dormant, region: region.id };
    this.rendered.push(record);
    // An isolated region is shown in place, so only linked uses rename what they repeat.
    const inner = repeated ? `${prefix}${owner.id}/` : prefix;
    const { base } = this;
    if (isIsolated(region)) this.base = scope;
    const shown = joinText(this.region(region, scope, inner));
    this.base = base;
    const content = repeated ? rekey(shown, this.host, `${owner.id}/`, this.replaced) : shown;
    record.content = content;
    return content;
  }

  /** Every region is rendered, so an answer that is out of use still has to be valid. */
  private region(row: TableNode, scope: Resolved, prefix: string): ContentItem[] {
    const items = this.conditional(row, scope, prefix);
    if (isIsolated(row) || row.id === this.candidate)
      for (const item of items)
        if (typeof item !== "string")
          this.isolated.set(item, [...(this.isolated.get(item) ?? []), row.id]);
    return items;
  }

  private conditional(row: TableNode, scope: Resolved, prefix: string): ContentItem[] {
    const rows = children(this.table, row.id);
    const state = this.condition(row, scope);
    if (state === "met") return this.render(rows, scope, prefix);
    const outer = this.state;
    if (outer !== "unmet") this.state = state;
    const content = this.render(rows, scope, prefix);
    this.state = outer;
    return [hiddenRegion(prefix + row.id, state, content)];
  }

  private condition(row: TableNode, scope: Resolved): ConditionResult["state"] {
    const expression = this.resolver.reader.condition(row.id);
    if (expression === undefined) return "met";
    const source = ({ from }: TemplateRead): Resolved =>
      from === undefined ? scope : (this.base ?? scope);
    const { state, waitingFor } = evaluate(
      expression,
      (read) => this.resolver.fact(read, source(read)),
      row.id,
    );
    const dormant = this.state === "unmet";
    const reads = readsOf(expression);
    const addresses = (list: readonly TemplateRead[]): TemplateInputAddress[] => {
      const owners = list.map((read) => ownerOf(source(read), read.read));
      return [...new Map(owners.map((owner) => [JSON.stringify(owner), owner])).values()];
    };
    if (!dormant)
      for (const read of reads)
        if (waitingFor.includes(read) || readPath(source(read).values, read.read) !== undefined)
          markLive(source(read), read.read);
    // Content that is shown twice evaluates its regions twice in the scope that owns it.
    const earlier = scope.conditions.get(row.id);
    scope.conditions.set(row.id, {
      region: row.id,
      state,
      reads: addresses(reads),
      waitingFor: addresses(waitingFor),
      dormant: dormant && earlier?.dormant !== false,
    });
    return state;
  }

  /** Uses are known only after the whole document has been rendered. */
  scopes(): TemplateScope[] {
    return this.rendered.map(({ scope, dormant, region, content }) => ({
      instance: scope.instance,
      ...(region === undefined ? {} : { region }),
      inputs: [...scope.inputs.values()].map((input) => ({
        ...input,
        dormant: !scope.live.has(input.path),
      })),
      unused: scope.unused,
      conditions: [...scope.conditions.values()],
      dormant,
      ...(content === undefined ? {} : { content: withoutHidden(content) }),
    }));
  }

  /** Whether every shown use has its answer. Pending conditions are judged separately. */
  answered(): boolean {
    return this.rendered.every(({ scope }) =>
      [...scope.live].every((path) => {
        const state = scope.inputs.get(path)?.state;
        return state !== "unavailable" && (state !== "unanswered" || !scope.needed.has(path));
      }),
    );
  }

  private use(scope: Resolved, path: string, needed: boolean): void {
    if (this.state === "unmet") return;
    markLive(scope, path);
    if (needed) scope.needed.add(path);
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
        return isIsolated(row)
          ? this.scope(this.resolver.resolve(row.id, [...scope.instance, row.id]), row, prefix)
          : this.region(row, scope, prefix);
      case TAGS.use: {
        const inner = this.resolver.resolve(row.id, [...scope.instance, row.id], scope);
        return this.scope(inner, row, prefix);
      }
      case TAGS.variable:
        return this.variable(row, scope, prefix);
      default:
        return [this.node(row, scope, prefix)];
    }
  }

  private variable(row: TableNode, scope: Resolved, prefix: string): ContentItem[] {
    const path = pathOf(row);
    this.use(scope, path, true);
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
      const required = this.host.components[row.tag]?.props.required ?? [];
      this.use(scope, pathOf(binding), required.includes(name));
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

function available({ state }: Pick<TemplateInput, "state">): boolean {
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
  const built = projector.document();
  refuseCrossings(projector.keyCrossings(built));
  const root = { ...built, content: withoutHidden(built.content ?? []) };
  const { diagnostics } = normalizeDocument(
    withoutPlaceholders(root),
    schema.host,
    projector.absent,
  );
  const scopes = projector.scopes();
  // The definition may lie in a region that is still undecided.
  const undecided = scopes.some(({ conditions }) =>
    conditions.some(({ state, dormant }) => state === "pending" && !dormant),
  );
  const first = diagnostics.find(({ code }) => !undecided || code !== "danglingReference");
  if (first !== undefined) reject(first.path, `projected document: ${first.message}`);
  const projection = {
    root,
    complete: !undecided && projector.answered(),
    scopes,
    detached: projector.resolver.reader.detachedBindings().map(({ id }) => id),
  };
  return { projection, resolver: projector.resolver };
}
