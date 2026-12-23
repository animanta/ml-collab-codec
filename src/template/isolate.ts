import { readPath } from "../composition/native.ts";
import type { ChangeBuilder, NodeSpec } from "../core/builder.ts";
import { children } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { JsonValue } from "../core/types.ts";
import { isJsonObject } from "../core/types.ts";
import { scalarText } from "./answers.ts";
import { Transplant } from "./transplant.ts";
import { overlaps } from "./computed.ts";
import { collectPins } from "./pin-move.ts";
import { TAGS, TemplateError, reject, within } from "./format.ts";
import type { TemplateDiagnostic, TemplateSchema } from "./format.ts";
import { inferInterface } from "./interface.ts";
import type { OwnerReads } from "./owners.ts";
import { Projector } from "./project.ts";
import type { Resolved } from "./resolved.ts";
import { keepContracts, objectOf, outermost, pruneMembers } from "./keep-contracts.ts";
import { pathOf, prop } from "./rows.ts";
import { ScopeReader } from "./scope.ts";
import { isIsolated, scopeOwner } from "./isolation.ts";
import type { Contribution } from "./contribution.ts";
import type { Crossing } from "./isolation.ts";

export interface IsolationChoice {
  /** Shared paths whose current answers the region may copy and own from now on. */
  readonly localize?: readonly string[];
}

interface Isolation {
  readonly localize: readonly string[];
  /** Only the region's own dependencies matter, because the source stays as it is. */
  readonly copying: boolean;
  readonly owners: OwnerReads | undefined;
}

/** Compile the isolation of a region into the builder. The caller checks the result. */
export function isolateRegion(
  builder: ChangeBuilder,
  schema: TemplateSchema,
  newId: () => string,
  region: string,
  { localize, copying, owners = new Map() }: Isolation,
): void {
  const before = builder.current();
  const row = before.get(region);
  if (row?.tag !== TAGS.region) reject(region, "this element is not a region");
  if (isIsolated(row)) return;
  const projector = new Projector(before, schema.host, owners, region);
  const keys = projector.keyCrossings(projector.document());
  const home = scopeOwner((id) => before.get(id), region);
  const scope = projector.resolved(home) ?? reject(region, "this region is never shown");

  collectBindings(builder, before, region);
  builder.set(region, "isolated", true);
  collectPins(builder, schema, newId, region);
  const reader = new ScopeReader(builder.current(), schema.host);
  const split: Split = {
    region,
    home,
    scope,
    inner: reader.contributions(region),
    outer: reader.contributions(home),
    links: [...reader.carriers(home).connections, ...reader.carriers(home).owners],
    repeats: (copying ? [] : repeats(before, region)).flatMap((use) =>
      projector.resolver.reader.contributions(use).map(({ path }) => ({ path, use })),
    ),
  };
  const unknown = localize.find((path) => !split.inner.some((use) => overlaps(use.path, path)));
  if (unknown !== undefined)
    reject(region, `${unknown}: the region does not use this path`, unknown);
  const matters = ({ from }: Crossing): boolean => !copying || from.includes(region);
  // There the document's inputs and the region's own differ, so they cannot become one scope.
  const distant = builder.read(home)?.tag === TAGS.use ? reader.documentReads(region) : [];
  const problems: TemplateDiagnostic[] = [
    ...[...new Map(distant.map((use) => [`${use.at} ${use.path}`, use])).values()].map(
      ({ at, path }) => ({
        at,
        message: `${path}: this condition reads the document past a linked use. Connect the input instead`,
      }),
    ),
    ...[...reader.crossings, ...keys]
      .filter(matters)
      .flatMap(({ at, message }) => at.map((id) => ({ at: id, message }))),
    ...(copying ? [] : lostComputations(split)),
    ...outermost(split.inner)
      .filter((path) => !localize.some((chosen) => within(path, chosen)))
      .flatMap((path) => sharedPath(split, path)),
  ];
  if (problems.length > 0) throw new TemplateError(problems);

  distribute(builder, schema, newId, split);
  const model = projector.resolver.model(home);
  const definitions = schema.host.definitions;
  keepContracts(builder, model, inferInterface(split.inner, definitions), region);
  if (copying) return;
  const rest = inferInterface(split.outer, definitions);
  keepContracts(builder, model, rest, home);
  pruneMembers(builder, home, rest);
}

/** One scope divided into the region and everything that stays outside. */
interface Split {
  readonly region: string;
  readonly home: string;
  readonly scope: Resolved;
  readonly inner: readonly Contribution[];
  readonly outer: readonly Contribution[];
  /** Connections and shared owners. Neither can cross the border. */
  readonly links: readonly TableNode[];
  /** Inputs of linked uses that repeat the region with their own answers. */
  readonly repeats: readonly { readonly path: string; readonly use: string }[];
}

/** A binding may be stored anywhere in its scope. Isolation needs it beside its element. */
export function collectBindings(builder: ChangeBuilder, table: Table, region: string): void {
  const inside = (id: string): boolean => {
    for (let row = table.get(id); row !== undefined; row = table.get(row.parentId ?? ""))
      if (row.id === region) return true;
    return false;
  };
  for (const row of table.values())
    if (row.tag === TAGS.binding && !inside(row.id) && inside(prop(row, "element")))
      builder.moveNode(row.id, region, builder.read(region)?.children.length ?? 0);
}

/** Linked uses of the regions that share a scope with this one. */
function repeats(table: Table, region: string): string[] {
  const around = new Set<string>();
  let row = table.get(table.get(region)?.parentId ?? "");
  while (row !== undefined && row.tag !== TAGS.use) {
    around.add(row.id);
    if (isIsolated(row)) break;
    row = table.get(row.parentId ?? "");
  }
  return [...table.values()].flatMap((use) =>
    use.tag === TAGS.use && around.has(prop(use, "region")) ? [use.id] : [],
  );
}

function sharedPath(split: Split, path: string): TemplateDiagnostic[] {
  const near = (uses: readonly Contribution[]): string[] =>
    uses.filter((use) => overlaps(use.path, path)).map(({ at }) => at);
  const outside = [
    ...near(split.outer),
    ...split.links.filter((row) => overlaps(pathOf(row), path)).map(({ id }) => id),
    ...split.repeats.filter((input) => overlaps(input.path, path)).map(({ use }) => use),
  ];
  if (outside.length === 0) return [];
  const message = `${path}: shared across the border of the region`;
  return [...new Set([...near(split.inner), ...outside])].map((at) => ({ at, path, message }));
}

/** Localizing copies a value inwards. It cannot give the outside a value computed inside. */
function lostComputations({ inner, outer }: Split): TemplateDiagnostic[] {
  return inner.flatMap(({ path, at, computed }) => {
    const users = outer.filter((use) => computed === true && overlaps(use.path, path));
    if (users.length === 0) return [];
    const message = `${path}: computed inside the region and used outside. Compute it outside`;
    return [...new Set([at, ...users.map((use) => use.at)])].map((id) => ({
      at: id,
      path,
      message,
    }));
  });
}

/** Move answers that only the region uses and copy those it shares. */
function distribute(
  builder: ChangeBuilder,
  schema: TemplateSchema,
  newId: () => string,
  split: Split,
): void {
  const { region, home, scope, inner, outer, links } = split;
  const table = builder.current();
  const paths = outermost(inner);
  const bound = new Set(
    [...table.values()].flatMap((row) => (row.tag === TAGS.binding ? [row.props["element"]] : [])),
  );
  /** Content with variables of its own depends on more than the path that was chosen. */
  const plainCopy = (nodes: readonly TableNode[]): (NodeSpec | string)[] => {
    const visit = (row: TableNode): void => {
      if (bound.has(row.id) || Object.values<string>(TAGS).includes(row.tag))
        reject(row.id, "content that contains variables cannot be localized");
      children(table, row.id).forEach(visit);
    };
    nodes.forEach(visit);
    return new Transplant(table, schema, newId, nodes).specs();
  };
  const add = (path: string, carrier: Partial<NodeSpec>): void => {
    const spec = { ...carrier, id: newId(), tag: TAGS.answer, props: { ...carrier.props, path } };
    builder.insertNode(region, builder.read(region)?.children.length ?? 0, spec);
  };
  for (const row of children(table, home)) {
    if (row.tag !== TAGS.answer) continue;
    const at = pathOf(row);
    const wanted = paths.filter((path) => overlaps(path, at));
    if (wanted.length === 0) continue;
    if (!outer.some(({ path }) => overlaps(path, at))) {
      builder.moveNode(row.id, region, builder.read(region)?.children.length ?? 0);
      continue;
    }
    if (wanted.some((path) => within(at, path))) {
      add(at, { props: row.props, children: plainCopy(children(table, row.id)) });
      continue;
    }
    for (const path of wanted) {
      const data = row.props["data"];
      const value = isJsonObject(data) ? readPath(data, path.slice(at.length + 1)) : undefined;
      if (value !== undefined) add(path, carrierOf(value));
    }
  }
  // Outside, the value stays computed. The region keeps the value it has now.
  for (const { path, value } of scope.computations.values())
    if (value !== undefined && !inner.some((use) => use.computed === true && use.path === path))
      if (paths.some((used) => overlaps(used, path))) add(path, carrierOf(value));
  for (const row of links) {
    const at = pathOf(row);
    for (const path of paths.filter((candidate) => overlaps(candidate, at))) {
      if (scope.inputs.get(path)?.state === "unavailable")
        reject(row.id, `${path}: the shared value is not available to copy`, path);
      const source = within(at, path) ? at : path;
      const slot = scope.slots.get(source);
      const linked = scope.supplied.get(at)?.value;
      const value =
        source === at || linked === undefined
          ? linked
          : readPath(objectOf(linked), source.slice(at.length + 1));
      if (slot !== undefined) add(source, { children: plainCopy(slot.nodes) });
      else if (value !== undefined) add(source, carrierOf(value));
    }
  }
}

function carrierOf(value: JsonValue): Partial<NodeSpec> {
  if (typeof value === "string") return { children: value === "" ? [] : [value] };
  const scalar = scalarText(value);
  return { props: scalar === undefined ? { data: value } : { value: scalar } };
}
