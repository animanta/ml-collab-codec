import { mapReferenceRoles } from "../composition/fragments.ts";
import { segments } from "../composition/native.ts";
import type { NodeSpec } from "../core/builder.ts";
import { TEXT_TAG, children, textOf } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { isJsonArray, isJsonObject } from "../core/types.ts";
import { TAGS, reject } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import type { BoundNode, Resolved } from "./resolved.ts";
import { prop } from "./rows.ts";
import { scopeOwner } from "./isolation.ts";

type Step = string | number;
type Rename = (role: "definition" | "reference", key: string) => string;

/** Rows rewritten with fresh IDs and keys. References among them follow, others stay as they are. */
export class Transplant {
  private readonly ids = new Map<string, string>();
  private readonly keys = new Map<string, string>();
  /** Keys inside answers, by answer row. An empty path addresses the text of the answer. */
  private readonly answers = new Map<string, Map<readonly Step[], string>>();
  /** Contracts and conditions that mention a renamed key, by element. */
  private readonly overrides = new Map<string, JsonObject>();

  constructor(
    private readonly table: Table,
    private readonly schema: TemplateSchema,
    newId: () => string,
    private readonly roots: readonly TableNode[],
    /** Projected elements whose properties, and possibly keys, come from answers. */
    bound: readonly BoundNode[] = [],
  ) {
    const collect: Rename = (role, key) => {
      if (role === "definition" && !this.keys.has(key)) this.keys.set(key, newId());
      return key;
    };
    const visit = (row: TableNode): void => {
      if (row.persisted) this.ids.set(row.id, newId());
      this.mapKeys(row, row.props, collect);
      children(table, row.id).forEach(visit);
    };
    roots.forEach(visit);
    const inside = bound.filter(({ row }) => this.ids.has(row.id));
    for (const { row, props } of inside) this.mapKeys(row, props, collect);
    for (const node of inside) this.renameBound(node);
  }

  id(old: string): string {
    return this.ids.get(old) ?? reject(old, "this element is not part of the copy");
  }

  specs(): (NodeSpec | string)[] {
    return this.roots.flatMap((row) => this.spec(row));
  }

  private mapKeys(row: TableNode, props: JsonObject, map: Rename): JsonObject {
    return mapReferenceRoles({ tag: row.tag, props }, this.schema.host, map);
  }

  /** A key shown by a linked use starts with the ID of that use. */
  private readonly rename = (_role: "definition" | "reference", key: string): string => {
    const known = this.keys.get(key);
    if (known !== undefined) return known;
    for (let end = key.indexOf("/"); end >= 0; end = key.indexOf("/", end + 1)) {
      const id = this.ids.get(key.slice(0, end));
      if (id !== undefined) return `${id}/${this.rename("reference", key.slice(end + 1))}`;
    }
    return key;
  };

  private spec(row: TableNode): (NodeSpec | string)[] {
    if (row.tag === TEXT_TAG) return [textOf(row)];
    const props: Record<string, JsonValue> = {
      ...this.mapKeys(row, row.props, this.rename),
      ...this.overrides.get(row.id),
    };
    if (row.tag === TAGS.binding) {
      // Its element was deleted. An element with the same ID elsewhere is a different one.
      const element = this.ids.get(prop(row, "element"));
      if (element === undefined) return [];
      props["element"] = element;
    }
    if (row.tag === TAGS.use) props["region"] = this.id(prop(row, "region"));
    let content = children(this.table, row.id).flatMap((item) => this.spec(item));
    for (const [path, key] of this.answers.get(row.id) ?? []) {
      if (path.length > 0) props["data"] = replaceAt(props["data"] ?? {}, path, key);
      else if (props["value"] !== undefined) props["value"] = key;
      else content = [key];
    }
    const id = this.ids.get(row.id);
    return [{ ...(id === undefined ? {} : { id }), tag: row.tag, props, children: content }];
  }

  /** Follow each renamed key of a bound property to the answer or contract that holds it. */
  private renameBound({ row, scope, props }: BoundNode): void {
    const mapped = this.mapKeys(row, props, this.rename);
    for (const binding of scope.bindings.get(row.id) ?? []) {
      const property = prop(binding, "property");
      const path = segments(prop(binding, "path"));
      for (const [leaf, key] of changedText(props[property], mapped[property]))
        this.renameAnswer(scope, [...path, ...leaf], key);
      const renameValue = (value: JsonValue): JsonValue =>
        this.mapKeys(row, { ...props, [property]: value }, this.rename)[property] ?? value;
      this.renameContracts(row, prop(binding, "path"), renameValue);
    }
  }

  private renameAnswer(scope: Resolved, path: readonly Step[], key: string): void {
    for (const [from, { at }] of scope.supplied) {
      const start = segments(from);
      if (!start.every((name, index) => path[index] === name)) continue;
      const rest = path.slice(start.length);
      const row = this.table.get(at);
      if (row?.tag === TAGS.answer) {
        const known = this.answers.get(at) ?? new Map<readonly Step[], string>();
        this.answers.set(at, known.set(rest, key));
      } else if (row?.tag === TAGS.connection && scope.outer !== undefined)
        this.renameAnswer(scope.outer, [...segments(prop(row, "to")), ...rest], key);
    }
  }

  /** Defaults, fixed values, choices and conditions of the same input can name a key as well. */
  private renameContracts(
    element: TableNode,
    path: string,
    rename: (value: JsonValue) => JsonValue,
  ): void {
    const read = (id: string): TableNode | undefined => this.table.get(id);
    const owner = scopeOwner(read, element.id);
    const inContract = (contract: JsonObject): JsonObject => ({
      ...contract,
      ...Object.fromEntries(
        ["default", "const"].flatMap((name) =>
          contract[name] === undefined ? [] : [[name, rename(contract[name])]],
        ),
      ),
      ...(isJsonArray(contract["enum"]) ? { enum: contract["enum"].map(rename) } : {}),
    });
    for (const id of this.ids.keys()) {
      const row = read(id);
      if (row === undefined) continue;
      const { contract, when, expression } = { ...row.props, ...this.overrides.get(id) };
      const site = row.tag === TAGS.binding ? prop(row, "element") : id;
      if (scopeOwner(read, site) !== owner) continue;
      if (row.props["path"] === path && isJsonObject(contract))
        this.overrides.set(id, { contract: inContract(contract) });
      if (row.tag === TAGS.region && when !== undefined)
        this.overrides.set(id, {
          ...this.overrides.get(id),
          when: renameCondition(when, path, rename, inContract),
        });
      const choice = row.parentId === null ? undefined : read(row.parentId);
      if (choice?.tag === TAGS.choice && choice.props["path"] === path)
        this.overrides.set(id, {
          ...this.overrides.get(id),
          option: rename(prop(row, "option")),
        });
      if (row.tag !== TAGS.computed || expression === undefined) continue;
      const renamed = renameCondition(expression, path, rename, inContract);
      this.overrides.set(id, {
        expression: row.props["path"] === path ? renameResults(renamed, rename) : renamed,
      });
    }
  }
}

/** Rename keys that a condition compares with the input at `path`. */
function renameCondition(
  raw: JsonValue,
  path: string,
  rename: (value: JsonValue) => JsonValue,
  inContract: (contract: JsonObject) => JsonObject,
): JsonValue {
  const visit = (item: JsonValue): JsonValue => {
    if (isJsonArray(item)) {
      const compared = item.some((operand) => isJsonObject(operand) && operand["read"] === path);
      return item.map((operand) =>
        compared && isJsonObject(operand) && operand["value"] !== undefined
          ? { value: rename(operand["value"]) }
          : visit(operand),
      );
    }
    if (!isJsonObject(item)) return item;
    if (item["read"] !== undefined)
      return item["read"] === path && isJsonObject(item["contract"])
        ? { ...item, contract: inContract(item["contract"]) }
        : item;
    return Object.fromEntries(Object.entries(item).map(([name, member]) => [name, visit(member)]));
  };
  return visit(raw);
}

/** Rename keys that a computed value can itself have, in every branch of an `if`. */
function renameResults(raw: JsonValue, rename: (value: JsonValue) => JsonValue): JsonValue {
  if (!isJsonObject(raw)) return raw;
  const { if: branches, value } = raw;
  if (value !== undefined) return { value: rename(value) };
  if (!isJsonArray(branches)) return raw;
  const [test = null, ...results] = branches;
  return { if: [test, ...results.map((item) => renameResults(item, rename))] };
}

function changedText(
  before: JsonValue | undefined,
  after: JsonValue | undefined,
): [readonly Step[], string][] {
  if (typeof before === "string" && typeof after === "string")
    return before === after ? [] : [[[], after]];
  const below = (step: Step, a: JsonValue, b: JsonValue | undefined): [readonly Step[], string][] =>
    changedText(a, b).map(([path, key]) => [[step, ...path], key]);
  if (isJsonArray(before) && isJsonArray(after))
    return before.flatMap((item, index) => below(index, item, after[index]));
  if (isJsonObject(before) && isJsonObject(after))
    return Object.entries(before).flatMap(([name, item]) => below(name, item, after[name]));
  return [];
}

function replaceAt(value: JsonValue, path: readonly Step[], key: string): JsonValue {
  const [step, ...rest] = path;
  if (step === undefined) return key;
  if (isJsonArray(value))
    return value.map((item, index) => (index === step ? replaceAt(item, rest, key) : item));
  if (!isJsonObject(value) || value[step] === undefined) return value;
  return { ...value, [step]: replaceAt(value[step], rest, key) };
}
