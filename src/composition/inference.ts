import { normalizeProjectedComponentProps } from "../core/normalize.ts";
import { defineDocumentSchema } from "../core/schema-document.ts";
import type { SchemaProfile } from "../core/schema.ts";
import { children } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { isJsonArray } from "../core/types.ts";
import { child, compile, contribute, entry } from "./contracts.ts";
import type { Entry } from "./contracts.ts";
import { readFragment, validateFragmentBindings } from "./fragments.ts";
import { draftVariantDiagnostics } from "./partial-variants.ts";
import { fail, record, segments, token } from "./native.ts";

export interface CompositionField {
  readonly id: string;
  readonly scope: string;
  readonly path: string;
  readonly label: JsonValue | undefined;
  readonly required: boolean;
  /** Required members contributed by this field's contract, subject to its condition. */
  readonly requiredMembers?: readonly string[];
  readonly condition: { readonly path: string; readonly equals: JsonValue } | undefined;
  readonly target: string | undefined;
  readonly property: string | undefined;
}

export interface CompositionInterface {
  readonly fields: readonly CompositionField[];
  readonly required: ReadonlyMap<string, readonly string[]>;
  readonly scopes: ReadonlyMap<string, SchemaProfile>;
}

function requiredPaths(node: Entry, prefix: string[] = []): string[] {
  const explicit = node.contract["required"];
  const paths = isJsonArray(explicit)
    ? explicit.map((name) => {
        if (typeof name !== "string" || !node.fields.has(name))
          fail(prefix.join("."), "required member must have a declaration");
        return [...prefix, name].join(".");
      })
    : [];
  for (const [name, field] of node.fields) paths.push(...requiredPaths(field, [...prefix, name]));
  return paths;
}

function fieldOf(row: TableNode): CompositionField {
  const { scope, path, label, required, when, target, property } = row.props;
  const targetId = target === undefined ? undefined : token(target, row.id);
  const propertyName = property === undefined ? undefined : token(property, row.id);
  if ((targetId === undefined) !== (propertyName === undefined))
    fail(row.id, "a binding needs both a fragment node and property");
  const condition = when === undefined ? undefined : record(when);
  const pathTest = condition?.["path"];
  const equals = condition?.["equals"];
  if (condition !== undefined && (typeof pathTest !== "string" || equals === undefined))
    fail(row.id, "condition needs a path and equals value");
  if (typeof pathTest === "string") segments(pathTest);
  return {
    condition:
      typeof pathTest === "string" && equals !== undefined ? { path: pathTest, equals } : undefined,
    id: row.id,
    scope: token(scope, row.id),
    path: token(path, row.id),
    label,
    required: required === true,
    target: targetId,
    property: propertyName,
  };
}

export function inferComposition(table: Table, definition: string): CompositionInterface {
  if (table.get(definition)?.tag !== "compositionDefinition")
    fail(definition, "unknown definition");
  const roots = new Map<string, Entry>();
  const fields = children(table, definition).map((row) => {
    const field = fieldOf(row);
    let scope = roots.get(field.scope);
    if (scope === undefined) {
      scope = entry();
      roots.set(field.scope, scope);
    }
    let node = scope;
    for (const part of segments(field.path)) node = child(node, part);
    if (row.props["contract"] === undefined) return field;
    const requiredMembers: string[] = [];
    contribute(node, record(row.props["contract"]), row.id, field.path, requiredMembers);
    return requiredMembers.length === 0 ? field : { ...field, requiredMembers };
  });
  for (const field of fields) {
    if (field.condition === undefined) continue;
    let input = roots.get(field.scope);
    for (const part of segments(field.condition.path)) input = input?.fields.get(part);
    if (input === undefined) fail(field.id, "condition references an unknown path");
  }
  const scopes = new Map<string, SchemaProfile>();
  for (const [scope, root] of roots) {
    try {
      scopes.set(
        scope,
        defineDocumentSchema({
          id: "composition-values",
          version: "1",
          rootTag: "values",
          components: {
            values: {
              identity: "none",
              content: { mode: "none" },
              props: compile(root, `${definition}.${scope}`),
            },
          },
        }),
      );
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      fail(definition, error.message);
    }
  }
  return {
    fields,
    scopes,
    required: new Map([...roots].map(([name, root]) => [name, requiredPaths(root)])),
  };
}

export function compileComposition(table: Table, definition: TableNode) {
  const model = inferComposition(table, definition.id);
  const fragment = readFragment(definition.props["fragment"], definition.id);
  validateFragmentBindings(fragment, model.fields);
  return { model, fragment };
}

export function normalizeValues(
  model: CompositionInterface,
  scope: string,
  values: JsonObject,
  at: string,
  project: (effective: JsonObject) => JsonObject,
  missing: Set<string>,
): JsonObject {
  const profile = model.scopes.get(scope);
  if (profile === undefined && model.scopes.size === 0 && Object.keys(values).length === 0)
    return {};
  if (profile === undefined) fail(at, `unknown scope "${scope}"`);
  const result = normalizeProjectedComponentProps(
    profile,
    "values",
    values,
    at,
    project,
    (schema, value, path) => draftVariantDiagnostics(schema, value, path, missing),
  );
  const first = result.diagnostics[0];
  if (first !== undefined) fail(first.path, first.message);
  return result.value;
}
