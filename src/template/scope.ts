import { segments } from "../composition/native.ts";
import { getAtPath } from "../core/json-path.ts";
import type { SchemaProfile } from "../core/schema.ts";
import { publicId } from "../core/supplied.ts";
import { ROOT_ID, children } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { isJsonObject } from "../core/types.ts";
import { parseExpression, readsOf } from "./expression.ts";
import type { Expression, TemplateRead } from "./expression.ts";
import { TAGS, contractProblem, reject, within } from "./format.ts";

/** One use of a path, with the contract facts it contributes. */
export interface Contribution {
  readonly path: string;
  readonly facts: JsonObject;
  readonly content: boolean;
  /** Row that contributes, prefixed by the linked uses it was reached through. */
  readonly at: string;
  /** The host schema may omit this property, so an answer is not needed. */
  readonly optional: boolean;
  /** Records the type of a value owned by another document. It is not a use of the path. */
  readonly link?: true;
}

interface ScopeRows {
  /** `$root` or the ID of a linked use. */
  readonly id: string;
  readonly variables: readonly TableNode[];
  readonly bindings: readonly TableNode[];
  readonly uses: readonly TableNode[];
  /** Regions with a condition, which is evaluated in this scope. */
  readonly conditional: readonly TableNode[];
}

export function prop(row: TableNode, name: string): string {
  const value = row.props[name];
  return typeof value === "string" ? value : reject(row.id, `expected text in "${name}"`);
}

export function pathOf(row: TableNode, name = "path"): string {
  const path = prop(row, name);
  try {
    segments(path);
  } catch (error) {
    reject(row.id, contractProblem(error), path);
  }
  return path;
}

/** Follow local `$ref`s of one schema. Members keep theirs. */
export function resolveReference(
  schema: JsonValue | undefined,
  definitions: JsonObject,
): JsonValue | undefined {
  for (let depth = 0; depth < 32 && isJsonObject(schema); depth++) {
    const { $ref: ref, ...rest }: JsonObject = schema;
    if (typeof ref !== "string") break;
    const target: JsonValue | undefined = definitions[ref.replace("#/$defs/", "")];
    schema = { ...(isJsonObject(target) ? target : {}), ...rest };
  }
  return schema;
}

/** Resolve a declared property to its own schema, following a local `$ref`. */
function hostContract(host: SchemaProfile, tag: string, property: string): JsonObject | undefined {
  const component = host.standardProps[tag];
  if (component === undefined) return host.unknownComponents === "reject" ? undefined : {};
  let schema: JsonValue | undefined = getAtPath(component, ["properties", property]);
  if (schema === undefined)
    return host.components[tag]?.props.additional?.kind === "reject" ? undefined : {};
  schema = resolveReference(schema, host.definitions);
  // A host default fills an absent property. It is not a decision by the template's author.
  return isJsonObject(schema)
    ? Object.fromEntries(
        Object.entries(schema).filter(
          ([key]) =>
            // Other annotations describe the property, not the value.
            (!key.startsWith("x-") || key === "x-decimal") &&
            ![
              "default",
              "title",
              "description",
              "examples",
              "deprecated",
              "readOnly",
              "writeOnly",
              "$comment",
            ].includes(key),
        ),
      )
    : {};
}

/** Reads template elements of one immutable table. Regions stay transparent to their scope. */
export class ScopeReader {
  private readonly scopes: Map<string, ScopeRows>;
  private readonly contributed: Map<string, readonly Contribution[]>;
  private readonly bound: readonly TableNode[];
  private readonly conditions: Map<string, Expression>;

  constructor(
    readonly table: Table,
    private readonly host: SchemaProfile,
    earlier?: ScopeReader,
  ) {
    this.scopes = earlier?.scopes ?? new Map<string, ScopeRows>();
    this.contributed = earlier?.contributed ?? new Map<string, readonly Contribution[]>();
    this.conditions = earlier?.conditions ?? new Map<string, Expression>();
    if (earlier !== undefined) {
      this.bound = earlier.bound;
      return;
    }
    const rows = [...table.values()];
    this.bound = rows.filter(({ tag }) => tag === TAGS.binding);
    for (const row of rows) {
      const parent = row.parentId === null ? undefined : table.get(row.parentId)?.tag;
      if (row.tag === TAGS.answer && row.parentId !== ROOT_ID && parent !== TAGS.use)
        reject(row.id, "an answer belongs to the document root or a linked use");
      if (row.tag === TAGS.owner && row.parentId !== ROOT_ID && parent !== TAGS.use)
        reject(row.id, "an owner belongs to the document root or a linked use");
      if (row.tag === TAGS.binding && row.parentId !== ROOT_ID && parent !== TAGS.region)
        reject(row.id, "a binding belongs to the document root or a region");
      if (row.tag === TAGS.use) this.regionOf(row);
      const when = row.tag === TAGS.region ? row.props["when"] : undefined;
      if (when !== undefined) this.conditions.set(row.id, parseExpression(when, row.id));
    }
  }

  regionOf(use: TableNode): TableNode {
    const region = this.table.get(prop(use, "region"));
    return region?.tag === TAGS.region
      ? region
      : reject(use.id, `linked use refers to missing region "${prop(use, "region")}"`);
  }

  /** The condition of a region, or undefined when the region is always shown. */
  condition(region: string): Expression | undefined {
    return this.conditions.get(region);
  }

  hasConditions(): boolean {
    return this.conditions.size > 0;
  }

  /** Paths of this scope that conditions read, wherever the conditions are. */
  conditionPaths(id: string): readonly string[] {
    return this.conditionReads(this.scope(id)).map(({ path }) => path);
  }

  scope(id: string): ScopeRows {
    const known = this.scopes.get(id);
    if (known !== undefined) return known;
    const variables: TableNode[] = [];
    const uses: TableNode[] = [];
    const conditional: TableNode[] = [];
    const elements = new Set<string>();
    const visit = (row: TableNode): void => {
      if (row.tag === TAGS.variable) variables.push(row);
      else if (row.tag === TAGS.use) uses.push(row);
      else {
        const address = publicId(row);
        if (address !== undefined) elements.add(address);
        if (this.conditions.has(row.id)) conditional.push(row);
        for (const child of children(this.table, row.id)) visit(child);
      }
    };
    const owner = this.table.get(id);
    if (owner === undefined) reject(id, "unknown scope");
    if (id === ROOT_ID) visit(owner);
    else {
      visit(this.regionOf(owner));
      this.carriers(id).answers.forEach(visit);
    }
    const rows = {
      id,
      variables,
      uses,
      conditional,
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
    out.push(...this.conditionReads(scope));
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

  /**
   * Reads of a condition are uses like any other. The document also collects every read
   * addressed to it, once for each region however often that region is repeated.
   */
  private conditionReads({ id, conditional }: ScopeRows): Contribution[] {
    const reads = (at: string, wanted: (read: TemplateRead) => boolean): Contribution[] => {
      const condition = this.conditions.get(at);
      const found = condition === undefined ? [] : readsOf(condition).filter(wanted);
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
    const local = conditional.flatMap((row) => reads(row.id, ({ from }) => from === undefined));
    if (id !== ROOT_ID) return local;
    const outer = [...this.conditions.keys()].flatMap((at) =>
      reads(at, ({ from }) => from !== undefined),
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

/** Express an inner contribution at the outer path its connection names. */
function reroot(item: Contribution, connection: TableNode, use: string): Contribution[] {
  const from = pathOf(connection);
  const to = pathOf(connection, "to");
  const at = `${use}/${item.at}`;
  if (within(item.path, from)) return [{ ...item, at, path: to + item.path.slice(from.length) }];
  if (!within(from, item.path)) return [];
  const member = from
    .slice(item.path.length + 1)
    .split(".")
    .flatMap((name) => ["properties", name]);
  const facts = getAtPath(item.facts, member);
  return isJsonObject(facts) ? [{ ...item, at, path: to, facts }] : [];
}

export function hasType(facts: JsonObject): boolean {
  return ["type", "enum", "const", "oneOf", "anyOf", "properties", "$ref"].some(
    (key) => facts[key] !== undefined,
  );
}
