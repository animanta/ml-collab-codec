import { compile, contribute, entry } from "../composition/contracts.ts";
import type { Entry } from "../composition/contracts.ts";
import { segments } from "../composition/native.ts";
import { getAtPath } from "../core/json-path.ts";
import type { JsonSchema } from "../core/schema-definition.ts";
import type { SchemaProfile } from "../core/schema.ts";
import { defineDocumentSchema } from "../core/schema-document.ts";
import type { JsonObject } from "../core/types.ts";
import { isJsonObject } from "../core/types.ts";
import { TemplateError, contractProblem, reject, within } from "./format.ts";
import type { TemplateDiagnostic } from "./format.ts";
import { hasType } from "./contribution.ts";
import type { Contribution } from "./contribution.ts";

/** The typed inputs of one scope, inferred from its uses. */
export interface Interface {
  /** Object contract of every non-content path. */
  readonly contract: JsonObject;
  readonly profile: SchemaProfile;
  /** Used paths in first-use order, with their contributing rows. */
  readonly paths: ReadonlyMap<string, readonly Contribution[]>;
  readonly content: ReadonlySet<string>;
  /** Collections that repetitions show, with the interface that all of their items share. */
  readonly collections: ReadonlyMap<string, ItemInterface>;
  /** Members an object needs once any of it is supplied, by the path of the use that says so. */
  readonly required: ReadonlyMap<string, readonly string[]>;
}

export interface ItemInterface {
  /** Repetitions that show the items. Their choices and computed values belong to each item. */
  readonly repeats: readonly string[];
  readonly uses: readonly Contribution[];
  readonly model: Interface;
}

function child(node: Entry, path: string): Entry {
  for (const part of segments(path)) {
    const next = node.fields.get(part) ?? entry();
    node.fields.set(part, next);
    node = next;
  }
  return node;
}

/** A path is text only when none of its uses supplies a type. */
function defaultToText(node: Entry): void {
  if (node.fields.size === 0 && !hasType(node.contract))
    node.contract = { ...node.contract, type: "string" };
  for (const field of node.fields.values()) defaultToText(field);
}

type Contracts = Omit<Interface, "paths" | "collections">;

function build(items: readonly Contribution[], definitions: JsonObject): Contracts {
  const root = entry();
  root.contract = { type: "object" };
  const content = new Set(items.filter((item) => item.content).map(({ path }) => path));
  const collections = new Set(items.filter((item) => item.items).map(({ path }) => path));
  const required = new Map<string, string[]>();
  for (const { path, facts, at, items: inner } of items) {
    if (inner !== undefined && ![...collections].some((other) => crosses(path, other))) continue;
    if ([...collections].some((other) => within(path, other) || within(other, path)))
      throw new TypeError("a repeated collection cannot also be used as a value");
    if (content.has(path)) {
      if (hasType(facts)) throw new TypeError("document content cannot also have a value type");
      continue;
    }
    if ([...content].some((slot) => within(path, slot)))
      throw new TypeError("document content cannot contain a typed path");
    const members = required.get(path) ?? [];
    contribute(child(root, path), facts, at, path, members);
    if (members.length > 0) required.set(path, members);
  }
  defaultToText(root);
  const contract = compile(root, "inputs");
  const profile = defineDocumentSchema({
    id: "template-inputs",
    version: "1",
    rootTag: "values",
    $defs: definitions as Readonly<Record<string, JsonSchema>>,
    components: {
      values: { identity: "none", content: { mode: "none" }, props: contract },
    },
  });
  return { contract, profile, content, required };
}

/** Distinct paths of which one contains the other. */
function crosses(a: string, b: string): boolean {
  return a !== b && (within(a, b) || within(b, a));
}

export function problem(
  items: readonly Contribution[],
  definitions: JsonObject,
): string | undefined {
  try {
    build(items, definitions);
    return undefined;
  } catch (error) {
    return error instanceof TypeError ? error.message : contractProblem(error);
  }
}

/** Name the smallest pairs of uses that disagree, or every use when no pair explains it. */
function explain(items: readonly Contribution[], definitions: JsonObject, message: string): never {
  const found = new Map<string, TemplateDiagnostic>();
  for (const [index, b] of items.entries())
    for (const a of items.slice(0, index)) {
      if (!within(a.path, b.path) && !within(b.path, a.path)) continue;
      const pair = problem([a, b], definitions);
      if (pair === undefined) continue;
      for (const { at, path } of [a, b])
        if (!found.has(at)) found.set(at, { at, path, message: `${path}: ${pair}` });
    }
  if (found.size > 0) throw new TemplateError([...found.values()]);
  return reject([...new Set(items.map(({ at }) => at))], message);
}

export function inferInterface(items: readonly Contribution[], definitions: JsonObject): Interface {
  const message = problem(items, definitions);
  if (message !== undefined) explain(items, definitions, message);
  const paths = new Map<string, Contribution[]>();
  for (const item of items) {
    if (item.link === true) continue;
    const known = paths.get(item.path);
    if (known === undefined) paths.set(item.path, [item]);
    else known.push(item);
  }
  const shown = new Map<string, Contribution[]>();
  for (const item of items)
    if (item.items !== undefined) shown.set(item.path, [...(shown.get(item.path) ?? []), item]);
  const collections = new Map(
    [...shown].map(([path, places]) => {
      const uses = places.flatMap(({ items: inner }) => inner ?? []);
      const repeats = [...new Set(places.flatMap(({ repeat }) => repeat ?? []))];
      return [path, { uses, repeats, model: inferInterface(uses, definitions) }];
    }),
  );
  return { ...build(items, definitions), paths, collections };
}

export function contractAt(model: Interface, path: string): JsonObject | undefined {
  const keys = segments(path).flatMap((name) => ["properties", name]);
  const contract = getAtPath(model.contract, keys);
  return isJsonObject(contract) ? contract : undefined;
}
