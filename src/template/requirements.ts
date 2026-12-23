import { readPath, segments } from "./paths.ts";
import type { SchemaProfile } from "../core/schema.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { isJsonObject } from "../core/types.ts";
import { effectiveValues } from "./answers.ts";
import type { Contribution } from "./contribution.ts";
import type { Evaluation } from "./evaluate.ts";
import { TemplateError, within } from "./format.ts";
import { inferInterface } from "./interface.ts";
import type { Interface } from "./interface.ts";
import type { Applicability, MatchedItem, TemplateDefinition } from "./match-types.ts";
import type { Pattern } from "./pattern.ts";
import type { Known } from "./rules.ts";

function overlay(base: JsonObject, top: JsonObject): JsonObject {
  const out: Record<string, JsonValue> = { ...base };
  for (const [key, value] of Object.entries(top)) {
    const below = out[key];
    out[key] = isJsonObject(below) && isJsonObject(value) ? overlay(below, value) : value;
  }
  return out;
}

interface Result {
  readonly pending: string[];
  readonly failed: { readonly path: string; readonly message: string }[];
}

/** What a caller needs from one scope, and from each item of its collections. */
class Needs {
  private readonly model: Interface;
  private readonly paths: readonly string[];
  private readonly collections = new Map<string, Needs>();

  constructor(
    template: readonly Contribution[],
    shared: Interface,
    needs: readonly Contribution[],
    definitions: JsonObject,
  ) {
    const own: Contribution[] = [];
    const inner = new Map<string, Contribution[]>();
    for (const need of needs) {
      const collection = [...shared.collections.keys()].find((path) => within(need.path, path));
      if (collection === undefined) own.push(need);
      else {
        const list = inner.get(collection) ?? [];
        inner.set(collection, list);
        // The collection itself only has to be there.
        if (need.path !== collection)
          list.push({ ...need, path: need.path.slice(collection.length + 1) });
      }
    }
    // The template's own facts supply a type that the caller did not repeat.
    this.model = inferInterface([...template, ...own], definitions);
    this.paths = [...new Set(own.map(({ path }) => path))];
    for (const [path, list] of inner) {
      const items = shared.collections.get(path);
      if (items !== undefined)
        this.collections.set(path, new Needs(items.uses, items.model, list, definitions));
    }
  }

  check(
    { inputs, values }: Pick<MatchedItem, "inputs" | "values">,
    prefix: string,
    { pending, failed }: Result,
  ): void {
    for (const path of this.paths) {
      if (inputs.some((input) => input.path === path && input.content !== undefined)) continue;
      const value = readPath(values, path);
      if (value === undefined) {
        pending.push(prefix + path);
        continue;
      }
      try {
        effectiveValues(this.model, new Map([[path, { value, at: path }]]));
      } catch (error) {
        if (!(error instanceof TemplateError)) throw error;
        failed.push({
          path: prefix + path,
          message: error.diagnostics[0]?.message ?? error.message,
        });
      }
    }
    for (const [path, needs] of this.collections) {
      const input = inputs.find((item) => item.path === path);
      if (input?.items === undefined || input.value === undefined || input.unpaired !== undefined)
        pending.push(prefix + path);
      for (const item of input?.items ?? [])
        needs.check(item, `${prefix}${path}.`, { pending, failed });
    }
  }
}

/** Check the caller's own requirements against recovered values and supplied facts. */
export class Requirements {
  private readonly needs: Needs;
  private readonly facts: JsonObject;

  constructor(
    { id, requires = [], facts = {} }: TemplateDefinition,
    private readonly pattern: Pattern,
    host: SchemaProfile,
  ) {
    const items = requires.flatMap(({ path, type, contract }): Contribution[] => {
      segments(path);
      const parts = [contract ?? {}, ...(type === undefined ? [] : [{ type }])];
      return parts.map((part) => ({ path, facts: part, content: false, at: id, optional: false }));
    });
    const { contributions, model } = pattern.top;
    this.needs = new Needs(contributions, model, items, host.definitions);
    this.facts = facts;
  }

  /** `known` includes the values that a condition reads with `from: "document"`. */
  check({
    inputs,
    values,
    known,
    outside,
  }: Evaluation & { known: Known; outside: "met" | "unmet" }): Applicability {
    const condition = this.pattern.applies(known);
    const pending = (condition?.waiting ?? []).flatMap((target) =>
      target.kind === "input" || target.kind === "document" ? [target.path] : [],
    );
    const failed: { path: string; message: string }[] = [];
    this.needs.check({ inputs, values: overlay(this.facts, values) }, "", { pending, failed });
    const unmet = condition?.state === "unmet" || outside === "unmet";
    const state =
      failed.length > 0 || unmet ? "unsatisfied" : pending.length > 0 ? "pending" : "satisfied";
    return {
      state,
      ...(condition === undefined ? {} : { condition: condition.state }),
      pending: [...new Set(pending)],
      failed,
    };
  }
}
