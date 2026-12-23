import { planSemanticAction } from "../composition/actions.ts";
import type { ActionChecks, SemanticPlan } from "../composition/actions.ts";
import { segments } from "../composition/native.ts";
import { renameContract } from "../composition/rename.ts";
import type { ActionRead } from "../core/action-guards.ts";
import { getAtPath } from "../core/json-path.ts";
import type { PropPath } from "../core/json-path.ts";
import { ROOT_ID } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { JsonValue } from "../core/types.ts";
import { isJsonObject } from "../core/types.ts";
import { expressionProperty, mapReads } from "./expression.ts";
import type { TemplateRead } from "./expression.ts";
import { TAGS, TemplateError, contractProblem, reject, within } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import { alternatives, optionPath } from "./choice.ts";
import { contractAt } from "./interface.ts";
import { evaluateTemplate } from "./projection.ts";
import type { Resolver } from "./resolve.ts";
import { pinsAround } from "./pins.ts";
import { pathOf } from "./rows.ts";
import { isIsolated } from "./isolation.ts";

const TEMPLATE_RENAME_POLICY = "template.rename/1";

interface Write {
  readonly node: string;
  readonly path: PropPath;
  readonly value: JsonValue | undefined;
}

class Renamer {
  readonly writes: Write[] = [];
  readonly reads: ActionRead[] = [];
  /** Rewritten expressions by row. One expression can read the path in two scopes. */
  private readonly expressions = new Map<string, JsonValue>();
  private readonly renamed = new Set<string>();
  private readonly visited = new Set<string>();
  private readonly keys: readonly string[];
  private readonly oldName: string;
  private readonly to: string;

  constructor(
    private readonly table: Table,
    private readonly resolver: Resolver,
    private readonly from: string,
    private readonly newName: string,
  ) {
    this.keys = segments(from);
    this.oldName = this.keys.at(-1) ?? "";
    this.to = [...this.keys.slice(0, -1), newName].join(".");
  }

  /** Rename in one scope. Linked uses follow when their region contains a renamed element. */
  scope(id: string): void {
    this.visited.add(id);
    const { from, to } = this;
    const { reader } = this.resolver;
    const { variables, bindings, uses, repeats, conditional, computed, choices } = reader.scope(id);
    const { answers, connections, owners, collections } = reader.carriers(id);
    const model = this.resolver.interfaces.model(id);
    if (model.content.has(to) || model.collections.has(to) || contractAt(model, to) !== undefined)
      reject(
        [
          ...new Set(
            [...model.paths].flatMap(([path, items]) =>
              within(path, to) || within(to, path) ? items.map(({ at }) => at) : [],
            ),
          ),
        ],
        `${to}: the path already exists`,
        to,
      );
    for (const row of [...answers, ...connections, ...owners, ...collections])
      if (within(pathOf(row), to)) reject(row.id, `${to}: the path already exists`, to);
    for (const row of variables) this.site(row);
    for (const row of bindings) {
      if (this.contains(pathOf(row)))
        reject(row.id, `${from}: the host names this member of a bound property`, from);
      this.site(row);
    }
    for (const row of [...choices, ...computed]) this.site(row);
    for (const row of choices) this.options(row);
    for (const row of [...conditional, ...computed])
      if (this.condition(row, (read) => read.from === undefined)) this.renamed.add(row.id);
    // The document owns these reads. A linked use may have its own input with the same path.
    for (const row of reader.addressing(id)) this.condition(row, (read) => read.from !== undefined);
    for (const row of answers) this.answer(row);
    for (const row of connections) this.connection(row, "path");
    for (const row of owners) {
      if (this.contains(pathOf(row)))
        reject(row.id, `${from}: another document names this member of a shared value`, from);
      const moved = this.moved(pathOf(row));
      if (moved !== undefined) this.write(row.id, ["path"], moved);
    }
    for (const row of collections) {
      const moved = this.moved(pathOf(row));
      if (moved !== undefined) this.write(row.id, ["path"], moved);
    }
    for (const row of repeats) {
      const moved = this.moved(pathOf(row, "over"));
      if (moved === undefined || this.renamed.has(row.id)) continue;
      this.renamed.add(row.id);
      this.write(row.id, ["over"], moved);
    }
    for (const use of [...uses, ...repeats])
      for (const row of reader.carriers(use.id).connections) this.connection(row, "to");
  }

  /** Every scope that shares a renamed element, starting with the owner of the path. */
  run(owner: string): void {
    this.scope(owner);
    if (this.renamed.size === 0 && this.expressions.size === 0)
      reject(this.from, "no variable, binding, choice, expression or connection uses this path");
    const { reader } = this.resolver;
    const uses = [...this.table.values()].filter(({ tag }) => tag === TAGS.use);
    // Linked uses of an isolated region have exactly its inputs.
    for (const use of uses) if (use.props["region"] === owner) this.scope(use.id);
    for (let found = true; found;) {
      const next = uses.find((use) => {
        if (this.visited.has(use.id)) return false;
        const scope = reader.scope(use.id);
        const { variables, bindings, conditional, computed, choices, repeats } = scope;
        const rows = [
          ...variables,
          ...bindings,
          ...conditional,
          ...repeats,
          ...computed,
          ...choices,
          ...[...scope.uses, ...repeats].flatMap(({ id }) => reader.carriers(id).connections),
        ];
        return rows.some(({ id }) => this.renamed.has(id));
      });
      if (next !== undefined) this.scope(next.id);
      found = next !== undefined;
    }
    for (const [id, next] of this.expressions) {
      const property = expressionProperty(this.table.get(id)?.tag ?? "");
      if (property !== undefined) this.write(id, [property], next);
    }
  }

  private contains(path: string): boolean {
    return path !== this.from && within(this.from, path);
  }

  private moved(path: string): string | undefined {
    return within(path, this.from) ? this.to + path.slice(this.from.length) : undefined;
  }

  private write(node: string, path: PropPath, value: JsonValue | undefined): void {
    this.writes.push({ node, path, value });
  }

  private site(row: TableNode): void {
    if (this.renamed.has(row.id)) return;
    const path = pathOf(row);
    const moved = this.moved(path);
    if (moved !== undefined) {
      this.renamed.add(row.id);
      this.write(row.id, ["path"], moved);
    } else if (this.contains(path) && isJsonObject(row.props["contract"])) {
      const { contract } = row.props;
      const nested = this.keys.slice(segments(path).length);
      const next = renameContract(contract, nested, this.oldName, this.newName);
      if (next === contract) return;
      this.renamed.add(row.id);
      this.write(row.id, ["contract"], next);
    }
  }

  /** The path of an alternative of a choice of several ends in its option. */
  private options(choice: TableNode): void {
    if (choice.props["select"] === "one") return;
    for (const region of alternatives(this.table, choice)) {
      if (optionPath(choice, region) !== this.from || this.renamed.has(region.id)) continue;
      this.renamed.add(region.id);
      this.write(region.id, ["option"], this.newName);
    }
  }

  /** Returns whether a selected read changed. */
  private condition(row: TableNode, selected: (read: TemplateRead) => boolean): boolean {
    const property = expressionProperty(row.tag);
    const stored =
      this.expressions.get(row.id) ?? (property === undefined ? undefined : row.props[property]);
    if (stored === undefined) return false;
    const next = mapReads(stored, (read) => {
      if (!selected(read)) return read;
      const moved = this.moved(read.read);
      if (moved !== undefined) return { ...read, read: moved };
      if (!this.contains(read.read) || read.contract === undefined) return read;
      const nested = this.keys.slice(segments(read.read).length);
      const contract = renameContract(read.contract, nested, this.oldName, this.newName);
      return contract === read.contract ? read : { ...read, contract };
    });
    if (next === stored) return false;
    this.expressions.set(row.id, next);
    return true;
  }

  private answer(row: TableNode): void {
    const path = pathOf(row);
    const moved = this.moved(path);
    if (moved !== undefined) this.write(row.id, ["path"], moved);
    if (!this.contains(path)) return;
    const member = this.keys.slice(segments(path).length);
    const target = [...member.slice(0, -1), this.newName];
    this.reads.push(
      { node: row.id, property: "data", objectPath: member },
      { node: row.id, property: "data", objectPath: target },
    );
    if (getAtPath(row.props, ["data", ...target]) !== undefined)
      reject(row.id, `${this.to}: the answer already has this member`, this.to);
    const value = getAtPath(row.props, ["data", ...member]);
    if (value === undefined) return;
    this.write(row.id, ["data", ...member], undefined);
    this.write(row.id, ["data", ...target], value);
  }

  private connection(row: TableNode, side: "path" | "to"): void {
    const path = pathOf(row, side);
    // Its other end would need the same new member name, in a scope this rename does not own.
    if (this.contains(path))
      reject(row.id, `${this.from}: a connection shares the containing object`, this.from);
    const moved = this.moved(path);
    if (moved === undefined || this.writes.some((w) => w.node === row.id && w.path[0] === side))
      return;
    if (side === "to") this.renamed.add(row.id);
    this.write(row.id, [side], moved);
  }
}

/**
 * Rename one segment of a document path in every use, contract, answer and connection.
 * Submit the plan with `submitSemanticPlan`. A concurrent edit that adds or changes a use
 * of either path makes it stale, so a rename never splits one variable into two.
 */
export function planTemplateRename(
  table: Table,
  schema: TemplateSchema,
  from: string,
  newName: string,
  checks: ActionChecks = {},
  /** An isolated region whose own path is renamed, instead of a path of the document. */
  region: string = ROOT_ID,
): SemanticPlan {
  try {
    if (segments(newName).length !== 1) reject(newName, "expected one path segment", newName);
    if (segments(from).at(-1) === newName)
      reject(from, "the rename does not change the path", from);
  } catch (error) {
    if (error instanceof TemplateError) throw error;
    reject(from, contractProblem(error), from);
  }
  if (region !== ROOT_ID && !isIsolated(table.get(region)))
    reject(region, "only an isolated region has paths of its own", from);
  if (pinsAround(table, region).length > 0)
    reject(region, "a pinned region keeps the paths of its source", from);
  const renamer = new Renamer(table, evaluateTemplate(table, schema).resolver, from, newName);
  renamer.run(region);
  const to = [...segments(from).slice(0, -1), newName].join(".");
  const reads: ActionRead[] = [
    { node: ROOT_ID, templatePath: from },
    { node: ROOT_ID, templatePath: to },
    ...renamer.reads,
  ];
  return planSemanticAction(
    table,
    TEMPLATE_RENAME_POLICY,
    reads,
    {
      rule: "rename",
      apply: (builder) => {
        for (const { node, path, value } of renamer.writes) builder.set(node, path, value);
      },
    },
    [],
    checks,
  );
}
