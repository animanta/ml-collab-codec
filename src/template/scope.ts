import type { SchemaProfile } from "../core/schema.ts";
import { publicId } from "../core/supplied.ts";
import { ROOT_ID, children } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { JsonObject } from "../core/types.ts";
import { isJsonObject } from "../core/types.ts";
import { checkChoice, choiceFacts, selected } from "./choice.ts";
import { parseExpression, readsOf } from "./expression.ts";
import type { Expression, TemplateRead } from "./expression.ts";
import { reroot } from "./contribution.ts";
import type { Contribution } from "./contribution.ts";
import { hostContract } from "./host-contract.ts";
import { isIsolated, isolation } from "./isolation.ts";
import type { Crossing } from "./isolation.ts";
import { TAGS, reject, within } from "./format.ts";
import { pathOf, prop } from "./rows.ts";

interface ScopeRows {
  /** `$root` or the ID of a linked use or isolated region. */
  readonly id: string;
  readonly variables: readonly TableNode[];
  readonly bindings: readonly TableNode[];
  readonly uses: readonly TableNode[];
  /** Isolated regions placed in this scope. They share none of its paths. */
  readonly isolated: readonly TableNode[];
  /** Regions with a condition, which is evaluated in this scope. */
  readonly conditional: readonly TableNode[];
  readonly choices: readonly TableNode[];
  /** Computed values in document order. */
  readonly computed: readonly TableNode[];
}

/** Reads template elements of one immutable table. Only isolated regions have their own scope. */
export class ScopeReader {
  private readonly scopes: Map<string, ScopeRows>;
  private readonly contributed: Map<string, readonly Contribution[]>;
  private readonly bound: readonly TableNode[];
  /** Conditions by region and computed values by their own row. */
  private readonly expressions: Map<string, Expression>;
  /** Bindings and linked uses whose target lies across the border of an isolated region. */
  readonly crossings: readonly Crossing[];

  constructor(
    readonly table: Table,
    private readonly host: SchemaProfile,
    earlier?: ScopeReader,
  ) {
    this.scopes = earlier?.scopes ?? new Map<string, ScopeRows>();
    this.contributed = earlier?.contributed ?? new Map<string, readonly Contribution[]>();
    this.expressions = earlier?.expressions ?? new Map<string, Expression>();
    if (earlier !== undefined) {
      this.bound = earlier.bound;
      this.crossings = earlier.crossings;
      return;
    }
    const rows = [...table.values()];
    this.bound = rows.filter(({ tag }) => tag === TAGS.binding);
    for (const row of rows) {
      const holder = row.parentId === null ? undefined : table.get(row.parentId);
      const parent = holder?.tag;
      if (
        row.tag === TAGS.answer &&
        row.parentId !== ROOT_ID &&
        parent !== TAGS.use &&
        !isIsolated(holder)
      )
        reject(
          row.id,
          "an answer belongs to the document root, a linked use or an isolated region",
          pathOf(row),
        );
      if (row.tag === TAGS.owner && row.parentId !== ROOT_ID && parent !== TAGS.use)
        reject(row.id, "an owner belongs to the document root or a linked use");
      if (row.tag === TAGS.pin && row.parentId !== ROOT_ID && !isIsolated(holder))
        reject(row.id, "a pinned region belongs to the document root or an isolated region");
      if (row.tag === TAGS.binding && row.parentId !== ROOT_ID && parent !== TAGS.region)
        reject(row.id, "a binding belongs to the document root or a region");
      if (row.tag === TAGS.use) this.regionOf(row);
      if (row.tag === TAGS.computed && row.parentId !== ROOT_ID && parent !== TAGS.region)
        reject(row.id, "a computed value belongs to the document root or a region");
      if (row.tag === TAGS.choice) checkChoice(table, row);
      this.express(row);
    }
    this.crossings = rows.flatMap((row) => {
      const from = isolation(table, row);
      if (row.tag === TAGS.owner && from.length > 0)
        return [{ at: [row.id], from, message: "this shared value crosses an isolated region" }];
      const target =
        row.tag === TAGS.use
          ? this.regionOf(row)
          : row.tag === TAGS.binding
            ? this.element(prop(row, "element"))
            : undefined;
      if (target === undefined) return [];
      return from[0] === isolation(table, target)[0]
        ? []
        : [
            {
              at: [row.id, target.id],
              from,
              message: `this ${row.tag === TAGS.use ? "linked use" : "binding"} crosses an isolated region`,
            },
          ];
    });
  }

  private express(row: TableNode): void {
    const { when, option, expression } = row.props;
    if (row.tag === TAGS.computed && expression !== undefined)
      this.expressions.set(row.id, parseExpression(expression, row.id));
    if (row.tag !== TAGS.region) return;
    const own = when === undefined ? undefined : parseExpression(when, row.id);
    const choice = this.table.get(row.parentId ?? "");
    if (choice?.tag === TAGS.choice) this.expressions.set(row.id, selected(choice, row, own));
    else if (option !== undefined)
      reject(row.id, 'only an alternative of a choice has an "option"');
    else if (own !== undefined) this.expressions.set(row.id, own);
  }

  regionOf(use: TableNode): TableNode {
    const region = this.table.get(prop(use, "region"));
    if (region?.tag !== TAGS.region)
      reject(use.id, `linked use refers to missing region "${prop(use, "region")}"`);
    if (region.props["option"] !== undefined)
      reject([use.id, region.id], "one alternative cannot be repeated without its choice");
    return region;
  }

  /**
   * The scope that `from: "document"` reads from another scope. An isolated region stands in
   * for the document, and so does a linked use that repeats one.
   */
  baseOf(id: string): string {
    const owner = this.table.get(id) ?? reject(id, "unknown scope");
    const region = owner.tag === TAGS.use ? this.regionOf(owner) : owner;
    return id === ROOT_ID || isIsolated(region) ? id : (isolation(this.table, owner)[0] ?? ROOT_ID);
  }

  /** Regions and computed values that read the inputs of this scope with `from: "document"`. */
  addressing(id: string): readonly TableNode[] {
    const owner = this.table.get(id);
    const region = owner?.tag === TAGS.use ? this.regionOf(owner) : owner;
    if (region === undefined || (id !== ROOT_ID && !isIsolated(region))) return [];
    return [...this.expressions.keys()].flatMap((at) => {
      const row = this.table.get(at);
      if (row === undefined) return [];
      const root = isIsolated(row) ? at : (isolation(this.table, row)[0] ?? ROOT_ID);
      return root === region.id ? [row] : [];
    });
  }

  /** The condition of a region or the expression of a computed value. */
  expression(id: string): Expression | undefined {
    return this.expressions.get(id);
  }

  /** Whether a filled answer can have an effect other than at the uses of its input. */
  hasExpressions(): boolean {
    return this.expressions.size > 0;
  }

  /**
   * Paths whose value can change more than the scope that holds them: those that conditions
   * read, and those of the document that a computed value elsewhere reads.
   */
  steeringPaths(id: string): readonly string[] {
    const { conditional } = this.scope(id);
    return this.expressionReads(id, conditional).map(({ path }) => path);
  }

  scope(id: string): ScopeRows {
    const known = this.scopes.get(id);
    if (known !== undefined) return known;
    const variables: TableNode[] = [];
    const uses: TableNode[] = [];
    const isolated: TableNode[] = [];
    const conditional: TableNode[] = [];
    const choices: TableNode[] = [];
    const computed: TableNode[] = [];
    const elements = new Set<string>();
    const visit = (row: TableNode): void => {
      if (row.tag === TAGS.variable) variables.push(row);
      else if (row.tag === TAGS.use) uses.push(row);
      else if (isIsolated(row)) isolated.push(row);
      else if (row.tag !== TAGS.pin) {
        const address = publicId(row);
        if (address !== undefined) elements.add(address);
        if (row.tag === TAGS.choice) choices.push(row);
        if (row.tag === TAGS.computed) computed.push(row);
        else if (this.expressions.has(row.id)) conditional.push(row);
        for (const child of children(this.table, row.id)) visit(child);
      }
    };
    const owner = this.table.get(id);
    if (owner === undefined) reject(id, "unknown scope");
    if (id === ROOT_ID) visit(owner);
    else if (owner.tag !== TAGS.use) {
      if (this.expressions.has(id)) conditional.push(owner);
      children(this.table, id).forEach(visit);
    } else {
      const region = this.regionOf(owner);
      if (this.expressions.has(region.id)) conditional.push(region);
      // A linked use shows the region's content with its own answers, never the region's.
      const shared = children(this.table, region.id);
      shared.filter(({ tag }) => tag !== TAGS.answer).forEach(visit);
      this.carriers(id).answers.forEach(visit);
    }
    const rows = {
      id,
      variables,
      uses,
      isolated,
      conditional,
      choices,
      computed,
      bindings: this.bound.filter((row) => elements.has(prop(row, "element"))),
    };
    this.scopes.set(id, rows);
    return rows;
  }

  /** Read from the current table, because filling changes them without changing any use. */
  carriers(id: string) {
    const own = children(this.table, id);
    return {
      answers: own.filter(({ tag }) => tag === TAGS.answer),
      connections: own.filter(({ tag }) => tag === TAGS.connection),
      owners: own.filter(({ tag }) => tag === TAGS.owner),
    };
  }

  /** The same uses and contracts over a later table that only filled or edited plain content. */
  over(table: Table): ScopeReader {
    return new ScopeReader(table, this.host, this);
  }

  /** IDs of bound elements, including deleted ones. */
  boundElements(): ReadonlySet<string> {
    return new Set(this.bound.map((row) => prop(row, "element")));
  }

  /** Bindings whose element no longer exists have no effect. Undoing the deletion revives them. */
  detachedBindings(): readonly TableNode[] {
    return this.bound.filter((row) => this.element(prop(row, "element")) === undefined);
  }

  element(id: string): TableNode | undefined {
    const root = this.table.get(ROOT_ID);
    return root?.rootId === id ? root : this.table.get(id);
  }

  contributions(id: string, active: readonly string[] = []): readonly Contribution[] {
    const known = this.contributed.get(id);
    if (known !== undefined) return known;
    if (active.includes(id)) reject(id, "a region cannot contain a linked use of itself");
    const scope = this.scope(id);
    const out: Contribution[] = scope.variables.flatMap((row) => this.own(row, {}, false));
    for (const row of scope.bindings) {
      const target = this.element(prop(row, "element"));
      const property = prop(row, "property");
      if (target === undefined) continue;
      const contract = hostContract(this.host, target.tag, property);
      if (contract === undefined)
        reject(row.id, `<${target.tag}> has no property "${property}"`, pathOf(row));
      if (target.props[property] !== undefined)
        reject(row.id, `"${property}" is bound but "${target.id}" also stores a value`);
      const required = this.host.components[target.tag]?.props.required ?? [];
      out.push(...this.own(row, contract, !required.includes(property)));
    }
    out.push(...this.expressionReads(id, [...scope.conditional, ...scope.computed]));
    for (const row of scope.choices) {
      const facts = choiceFacts(this.table, row);
      if (facts !== undefined)
        out.push({ path: pathOf(row), facts, at: row.id, content: false, optional: false });
    }
    // The type follows once the inputs of the expression have theirs. See `Resolver.model`.
    for (const row of scope.computed)
      out.push(...this.own(row, {}, false).map((item) => ({ ...item, computed: true as const })));
    const targets = new Map<string, string>();
    for (const row of scope.bindings) {
      const key = JSON.stringify([row.props["element"], row.props["property"]]);
      const previous = targets.get(key);
      if (previous !== undefined) reject([previous, row.id], "the same property is bound twice");
      targets.set(key, row.id);
    }
    for (const use of scope.uses) {
      const inner = this.contributions(use.id, [...active, id]);
      for (const connection of this.carriers(use.id).connections)
        out.push(...inner.flatMap((item) => reroot(item, connection, use.id)));
    }
    const used = out.map(({ path }) => path);
    for (const row of this.carriers(id).owners) {
      const path = pathOf(row);
      if (used.some((use) => within(use, path) || within(path, use)))
        out.push(...this.own(row, {}, true).map((item) => ({ ...item, link: true as const })));
    }
    this.contributed.set(id, out);
    return out;
  }

  documentReads(id: string): readonly Contribution[] {
    return this.expressionReads(id, []);
  }

  /**
   * Reads of an expression are uses like any other. The document also collects every read
   * addressed to it, once for each row however often its region is repeated.
   */
  private expressionReads(id: string, rows: readonly TableNode[]): Contribution[] {
    const reads = (at: string, wanted: (read: TemplateRead) => boolean): Contribution[] => {
      const expression = this.expressions.get(at);
      const found = expression === undefined ? [] : readsOf(expression).filter(wanted);
      return found.flatMap(({ read: path, type, contract }) =>
        [contract ?? {}, type === undefined ? {} : { type }].map((facts) => ({
          path,
          facts,
          at,
          content: false,
          optional: false,
        })),
      );
    };
    const local = rows.flatMap((row) => reads(row.id, ({ from }) => from === undefined));
    const outer = this.addressing(id).flatMap((row) =>
      reads(row.id, ({ from }) => from !== undefined),
    );
    return [...local, ...outer];
  }

  /** Host facts, an authored contract and a plain type merge like facts from separate uses. */
  private own(row: TableNode, host: JsonObject, optional: boolean): Contribution[] {
    const path = pathOf(row);
    const { type, contract } = row.props;
    const content = type === "content";
    if (content && row.tag === TAGS.binding)
      reject(row.id, "a property cannot hold document content", path);
    const parts = [
      host,
      ...(isJsonObject(contract) ? [contract] : []),
      ...(type === undefined || content ? [] : [{ type }]),
    ];
    return parts.map((facts) => ({ path, at: row.id, content, optional, facts }));
  }
}
