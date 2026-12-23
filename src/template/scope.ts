import { segments } from "../composition/native.ts";
import { getAtPath } from "../core/json-path.ts";
import type { SchemaProfile } from "../core/schema.ts";
import { publicId } from "../core/supplied.ts";
import { ROOT_ID, children } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { isJsonObject } from "../core/types.ts";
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
  /** `$root` or the ID of a linked use or isolated region. */
  readonly id: string;
  readonly variables: readonly TableNode[];
  readonly bindings: readonly TableNode[];
  readonly uses: readonly TableNode[];
  /** Isolated regions placed in this scope. They share none of its paths. */
  readonly isolated: readonly TableNode[];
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

export function isIsolated(row: TableNode | undefined): boolean {
  return row?.tag === TAGS.region && row.props["isolated"] === true;
}

/** Isolated regions around a row, innermost first. */
function isolation(table: Table, row: TableNode): string[] {
  const out: string[] = [];
  for (let id = row.parentId; id !== null; id = table.get(id)?.parentId ?? null)
    if (isIsolated(table.get(id))) out.push(id);
  return out;
}

/** The nearest owner of answers at or above `id`: a linked use, an isolated region or the root. */
export function ownerOf(read: (id: string) => TableNode | undefined, id: string): string {
  for (let row = read(id); row !== undefined; row = read(row.parentId ?? ROOT_ID)) {
    if (row.tag === TAGS.use || isIsolated(row)) return row.id;
    if (row.parentId === null) break;
  }
  return ROOT_ID;
}

/** A reference that enters or leaves an isolated region. */
export interface Crossing {
  /** The referring element, then its target. */
  readonly at: readonly string[];
  /** Isolated regions around the referring element. */
  readonly from: readonly string[];
  readonly message: string;
}

/** Resolve a declared property to its own schema, following a local `$ref`. */
function hostContract(host: SchemaProfile, tag: string, property: string): JsonObject | undefined {
  const component = host.standardProps[tag];
  if (component === undefined) return host.unknownComponents === "reject" ? undefined : {};
  let schema: JsonValue | undefined = getAtPath(component, ["properties", property]);
  if (schema === undefined)
    return host.components[tag]?.props.additional?.kind === "reject" ? undefined : {};
  for (let depth = 0; depth < 32 && isJsonObject(schema); depth++) {
    const { $ref: ref, ...rest }: JsonObject = schema;
    if (typeof ref !== "string") break;
    const target: JsonValue | undefined = host.definitions[ref.replace("#/$defs/", "")];
    schema = { ...(isJsonObject(target) ? target : {}), ...rest };
  }
  // A host default fills an absent property. It is not a decision by the template's author.
  return isJsonObject(schema)
    ? Object.fromEntries(
        Object.entries(schema).filter(
          ([key]) =>
            !key.startsWith("x-") &&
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

/** Reads template elements of one immutable table. Only isolated regions have their own scope. */
export class ScopeReader {
  private readonly scopes: Map<string, ScopeRows>;
  private readonly contributed: Map<string, readonly Contribution[]>;
  private readonly bound: readonly TableNode[];
  /** Bindings and linked uses whose target lies across the border of an isolated region. */
  readonly crossings: readonly Crossing[];

  constructor(
    readonly table: Table,
    private readonly host: SchemaProfile,
    earlier?: ScopeReader,
  ) {
    this.scopes = earlier?.scopes ?? new Map<string, ScopeRows>();
    this.contributed = earlier?.contributed ?? new Map<string, readonly Contribution[]>();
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
      if (row.tag === TAGS.binding && row.parentId !== ROOT_ID && parent !== TAGS.region)
        reject(row.id, "a binding belongs to the document root or a region");
      if (row.tag === TAGS.use) this.regionOf(row);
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

  regionOf(use: TableNode): TableNode {
    const region = this.table.get(prop(use, "region"));
    return region?.tag === TAGS.region
      ? region
      : reject(use.id, `linked use refers to missing region "${prop(use, "region")}"`);
  }

  scope(id: string): ScopeRows {
    const known = this.scopes.get(id);
    if (known !== undefined) return known;
    const variables: TableNode[] = [];
    const uses: TableNode[] = [];
    const isolated: TableNode[] = [];
    const elements = new Set<string>();
    const visit = (row: TableNode): void => {
      if (row.tag === TAGS.variable) variables.push(row);
      else if (row.tag === TAGS.use) uses.push(row);
      else if (isIsolated(row)) isolated.push(row);
      else {
        const address = publicId(row);
        if (address !== undefined) elements.add(address);
        children(this.table, row.id).forEach(visit);
      }
    };
    const owner = this.table.get(id);
    if (owner === undefined) reject(id, "unknown scope");
    if (id === ROOT_ID) visit(owner);
    else if (owner.tag !== TAGS.use) children(this.table, id).forEach(visit);
    else {
      // A linked use shows the region's content with its own answers, never the region's.
      const shared = children(this.table, this.regionOf(owner).id);
      shared.filter(({ tag }) => tag !== TAGS.answer).forEach(visit);
      this.carriers(id).answers.forEach(visit);
    }
    const rows = {
      id,
      variables,
      uses,
      isolated,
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
