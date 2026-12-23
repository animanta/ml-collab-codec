import { DOCUMENT_LIMITS } from "../core/document-check.ts";
import { publicId } from "../core/supplied.ts";
import type { SchemaProfile } from "../core/schema.ts";
import { ROOT_ID, TEXT_TAG, children, textOf } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { ComponentNode, ContentItem, JsonValue } from "../core/types.ts";
import { scalarText } from "./answers.ts";
import { definitionKeys, hiddenRegion, joinText, rekey, withoutHidden } from "./content.ts";
import { itemView, orderItems } from "./collection.ts";
import { evaluate } from "./evaluator.ts";
import type { ConditionResult } from "./evaluator.ts";
import type { TemplateRead } from "./expression.ts";
import { TAGS, reject } from "./format.ts";
import type { OwnerReads } from "./owners.ts";
import { addresses, available, markLive, missingAnswers, sourcesOf } from "./resolved.ts";
import type { BoundNode, Resolved, Slot } from "./resolved.ts";
import type { TemplateScope } from "./projection.ts";
import { Interfaces } from "./infer.ts";
import { Resolver } from "./resolve.ts";
import { isIsolated, keyCrossings } from "./isolation.ts";
import type { Crossing } from "./isolation.ts";
import { pathOf, prop } from "./rows.ts";
import { ScopeReader } from "./scope.ts";

/** Bounds linked uses and shown items, whose expansion can grow faster than the document. */
const MAX_INSTANCES = 10_000;

interface Rendered {
  readonly scope: Resolved;
  dormant: boolean;
  readonly region?: string;
  readonly collection?: string;
  content?: readonly ContentItem[];
}

export class Projector {
  readonly rendered: Rendered[] = [];
  readonly absent = new Map<string, Set<string>>();
  readonly resolver: Resolver;
  readonly bound: BoundNode[] = [];
  /** Isolated regions that directly contain a projected node, innermost first. */
  private readonly isolated = new Map<ComponentNode, string[]>();
  private readonly showing = new Set<Slot>();
  /** Whether the content being rendered is shown. */
  private state: ConditionResult["state"] = "met";
  private nodes = 0;
  private instances = 0;
  private readonly items = new Map<Resolved, Rendered>();
  /** Keys that an answer supplies. They are data, so repeating an item does not rename them. */
  private readonly suppliedKeys = new Set<string>();
  /** A shown repetition has no collection yet, so the keys it will define are unknown. */
  unsupplied = false;

  constructor(
    private readonly table: Table,
    private readonly host: SchemaProfile,
    reads: OwnerReads,
    /** A region whose references are examined as if it were already isolated. */
    private readonly candidate?: string,
  ) {
    const reader = new ScopeReader(table, host);
    this.resolver = new Resolver(reader, reads, new Interfaces(reader, host));
  }

  document(): ComponentNode {
    const row = this.table.get(ROOT_ID) ?? reject(ROOT_ID, "table has no root");
    const scope = this.resolver.resolve(ROOT_ID, []);
    return this.node(row, scope, "", this.scope(scope));
  }

  /** Render an isolated region by itself, whether or not the document shows it. */
  region(id: string): ContentItem[] {
    const row = this.table.get(id);
    if (row === undefined || !isIsolated(row)) reject(id, "expected an isolated region");
    return this.scope(this.resolver.resolve(id, [id]), row);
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
    if (this.instances++ >= MAX_INSTANCES)
      reject(owner?.id ?? ROOT_ID, "linked uses expand beyond the supported limit");
    const dormant = this.state === "unmet";
    if (owner === undefined) {
      this.rendered.push({ scope, dormant });
      this.recordItems(scope);
      return this.render(children(this.table, ROOT_ID), scope, "");
    }
    const repeated = owner.tag === TAGS.use;
    const region = repeated ? this.resolver.reader.regionOf(owner) : owner;
    const record: Rendered = { scope, dormant, region: region.id };
    this.rendered.push(record);
    this.recordItems(scope);
    // An isolated region is shown in place, so only linked uses rename what they repeat.
    const inner = repeated ? `${prefix}${owner.id}/` : prefix;
    const shown = joinText(this.framed(region, scope, inner));
    const content = repeated ? rekey(shown, this.host, `${owner.id}/`, this.replaced) : shown;
    record.content = content;
    return content;
  }

  /** List the items a scope owns after it. Items it only shares are listed with their owner. */
  private recordItems(scope: Resolved): void {
    for (const [collection, { items }] of scope.collections)
      for (const item of items) {
        if (this.items.has(item)) continue;
        const record = { scope: item, dormant: true, collection, content: [] };
        this.items.set(item, record);
        this.rendered.push(record);
        this.recordItems(item);
      }
  }

  private repeat(row: TableNode, scope: Resolved, prefix: string): ContentItem[] {
    const path = pathOf(row, "over");
    this.use(scope, path, true);
    const collection = scope.collections.get(path);
    if (collection === undefined) {
      if (this.state !== "unmet") this.unsupplied = true;
      return [{ id: prefix + row.id, tag: TAGS.repeat, props: { over: path }, content: [] }];
    }
    const { connections } = this.resolver.reader.carriers(row.id);
    const items = orderItems(row, collection.items, this.host.definitions);
    return items.flatMap((item) => {
      if (this.instances++ >= MAX_INSTANCES)
        reject(row.id, "repetitions expand beyond the supported limit");
      if (row.props["orderBy"] !== undefined) this.use(item, pathOf(row, "orderBy"), true);
      const view = itemView(connections, item, scope);
      const inner = `${prefix}${item.id}/`;
      const shown = joinText(this.render(children(this.table, row.id), view, inner));
      const content = rekey(shown, this.host, `${item.id}/`, this.replaced, this.suppliedKeys);
      const record = this.items.get(item);
      if (record !== undefined) {
        record.content = [...(record.content ?? []), ...content];
        if (this.state !== "unmet") record.dormant = false;
      }
      return content;
    });
  }

  /** Every region is rendered, so an answer that is out of use still has to be valid. */
  private framed(row: TableNode, scope: Resolved, prefix: string): ContentItem[] {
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
    const expression = this.resolver.reader.expression(row.id);
    if (expression === undefined) return "met";
    const source = ({ from }: TemplateRead): Resolved => (from === undefined ? scope : scope.base);
    const { result, skipped } = evaluate(
      expression,
      (read) => this.resolver.fact(read, source(read)),
      row.id,
    );
    const dormant = this.state === "unmet";
    const { reads, live, waiting } = sourcesOf(expression, result, skipped, source);
    if (!dormant) for (const read of live) markLive(read.scope, read.path);
    // Content that is shown twice evaluates its regions twice in the scope that owns it.
    const owner = scope.item ?? scope;
    const through = scope.instance.filter((id) => !owner.instance.includes(id));
    const region = [...through, row.id].join("/");
    const earlier = owner.conditions.get(region);
    owner.conditions.set(region, {
      region,
      state: result.state,
      reads: addresses(reads),
      waitingFor: missingAnswers(waiting),
      dormant: dormant && earlier?.dormant !== false,
    });
    return result.state;
  }

  /** Uses are known only after the whole document has been rendered. */
  scopes(): TemplateScope[] {
    return this.rendered.map(({ scope, dormant, region, collection, content }) => ({
      instance: scope.instance,
      ...(region === undefined ? {} : { region }),
      ...(collection === undefined ? {} : { collection }),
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
        const open = state === "unanswered" || state === "pending";
        return state !== "unavailable" && (!open || !scope.needed.has(path));
      }),
    );
  }

  private use(scope: Resolved, path: string, needed: boolean): void {
    if (this.state === "unmet") return;
    markLive(scope, path, needed);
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
      case TAGS.connection:
      case TAGS.collection:
      case TAGS.computed:
      case TAGS.pin:
        return [];
      case TAGS.repeat:
        return this.repeat(row, scope, prefix);
      case TAGS.choice:
        return this.render(children(this.table, row.id), scope, prefix);
      case TAGS.region:
        return isIsolated(row)
          ? this.scope(this.resolver.resolve(row.id, [...scope.instance, row.id]), row, prefix)
          : this.framed(row, scope, prefix);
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
      if (input?.value !== undefined && available(input)) {
        props[name] = input.value;
        for (const key of definitionKeys(
          { tag: row.tag, props: { [name]: input.value } },
          this.host,
        ))
          this.suppliedKeys.add(key);
      } else if (id !== undefined)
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
