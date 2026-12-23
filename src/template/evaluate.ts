import { readPath, segments } from "../composition/native.ts";
import { canonicalJson } from "../core/change-codec.ts";
import type { SchemaProfile } from "../core/schema.ts";
import { ROOT_ID } from "../core/table.ts";
import type { ContentItem, JsonObject, JsonValue } from "../core/types.ts";
import { isJsonObject } from "../core/types.ts";
import { assign, effectiveValues, sameValue } from "./answers.ts";
import { joinText } from "./content.ts";
import { TAGS, TemplateError, within } from "./format.ts";
import { contractAt, inferInterface, problem } from "./interface.ts";
import type {
  Applicability,
  MatchCapture,
  MatchConflict,
  MatchedInput,
  SourceVariable,
  TemplateDefinition,
} from "./match-types.ts";
import type { KeyPair, Taken } from "./match-properties.ts";
import type { Pattern } from "./pattern.ts";
import type { Places } from "./places.ts";
import type { Contribution } from "./contribution.ts";
import type { ScopeReader } from "./scope.ts";
import type { Link, Sequence } from "./units.ts";

/** The names a key can have, innermost repetition first. */
export function keyNames({ key, within: uses }: KeyPair["source"]): string[] {
  return uses.map((_, depth) => [...uses.slice(0, uses.length - depth), key].join("/")).concat(key);
}

/** Keys declared inside the match may be renamed together. Any other reference has to be equal. */
export function brokenKey(pairs: readonly KeyPair[]): (KeyPair & { message: string }) | undefined {
  const renamed = new Map<string, string>();
  const own = new Set<string>();
  for (const { role, template, source } of pairs) {
    if (role !== "definition") continue;
    const target = keyNames(source)[0] ?? source.key;
    renamed.set(keyNames(template)[0] ?? template.key, target);
    own.add(target);
  }
  for (const pair of pairs) {
    if (pair.role !== "reference") continue;
    const inner = keyNames(pair.template).find((name) => renamed.has(name));
    const target = keyNames(pair.source);
    const fits =
      inner === undefined
        ? pair.template.key === pair.source.key && !target.some((name) => own.has(name))
        : target.find((name) => own.has(name)) === renamed.get(inner);
    if (!fits)
      return { ...pair, message: `reference "${pair.source.key}" leads to a different element` };
  }
  return undefined;
}

/** Shown content without identities, for comparison and for direct use by a tool. */
export function shown({ units }: Sequence, from = 0, to = units.length): ContentItem[] {
  return joinText(
    units.slice(from, to).flatMap((unit): ContentItem[] => {
      if (typeof unit === "string") return [unit];
      if (unit.kind === "blank")
        return unit.link.answered
          ? []
          : [{ tag: TAGS.variable, props: { path: unit.link.path }, content: [] }];
      if (unit.kind === "hole")
        return [{ tag: TAGS.variable, props: { path: unit.path }, content: [] }];
      if (unit.kind === "pending") return [{ tag: TAGS.region, props: {}, content: [] }];
      const props: Record<string, JsonValue> = { ...unit.props };
      for (const [name, { value }] of unit.bound) if (value !== undefined) props[name] = value;
      return [{ tag: unit.row.tag, props, content: shown(unit.content) }];
    }),
  );
}

const variableOf = ({ instance, path, site }: Link): SourceVariable => ({ instance, path, site });
const address = ({ instance, path }: SourceVariable): string => canonicalJson([instance, path]);

interface Evaluation {
  readonly inputs: readonly MatchedInput[];
  readonly values: JsonObject;
  readonly missing: readonly string[];
  readonly conflicts: readonly MatchConflict[];
}

/** Turns what one division of the content captured into inputs, values and conflicts. */
export class Evaluator {
  constructor(
    private readonly pattern: Pattern,
    private readonly places: Places,
    private readonly scopes: ScopeReader,
    private readonly host: SchemaProfile,
  ) {}

  evaluate(taken: readonly Taken[]): Evaluation {
    const conflicts: MatchConflict[] = [];
    let inputs = [...this.pattern.model.paths.keys()].map((path) =>
      this.input(
        path,
        taken.filter((item) => item.path === path),
        conflicts,
      ),
    );
    this.compareMembers(inputs, conflicts);
    this.checkTogether(inputs, conflicts);
    const disputed = new Set(conflicts.map(({ path }) => path));
    inputs = inputs.map((input) => {
      if (!disputed.has(input.path)) return input;
      const { value: _value, content: _content, ...rest } = input;
      return { ...rest, state: "conflict" };
    });
    const values = collect(inputs);
    return { inputs, values, conflicts, missing: this.missing(inputs, values) };
  }

  private input(path: string, taken: readonly Taken[], conflicts: MatchConflict[]): MatchedInput {
    const captures = taken.map((item) => this.capture(item));
    const variables = new Map<string, SourceVariable>();
    for (const { link } of taken)
      if (link !== undefined) variables.set(address(link), variableOf(link));
    const open = taken.filter(({ link, value }) => link?.answered === false && value === undefined);
    const shownContent = taken.flatMap(({ range, link }) =>
      this.pattern.model.content.has(path) && range !== undefined && link?.answered !== false
        ? [shown(range.sequence, range.from, range.to)]
        : [],
    );
    const values = taken.flatMap(({ value }) => (value === undefined ? [] : [value]));
    const known = new Set([...values, ...shownContent].map(canonicalJson));
    const absent = taken.length - open.length - values.length - shownContent.length;
    const message =
      known.size > 1
        ? "its uses have different values"
        : open.length > 0 && known.size > 0
          ? "one use has a value and another is an unanswered variable"
          : open.length > 0 && variables.size > 1
            ? "its uses are different unanswered variables"
            : absent > 0 && absent < taken.length
              ? "one use is present and another is absent"
              : this.incompatible(path, taken);
    if (message !== undefined) conflicts.push({ path, message, captures });
    const [value] = values;
    const [content] = shownContent;
    return {
      path,
      contract: contractAt(this.pattern.model, path),
      state:
        open.length > 0
          ? "unresolved"
          : known.size === 0
            ? "missing"
            : variables.size > 0
              ? "current"
              : "proposed",
      ...(value === undefined ? {} : { value }),
      ...(content === undefined ? {} : { content }),
      variables: [...variables.values()],
      captures,
    };
  }

  private capture({ site, range, property, link, value }: Taken): MatchCapture {
    return {
      template: site,
      ...(range === undefined
        ? {}
        : { parts: this.places.parts(range.sequence, range.from, range.to) }),
      ...(property === undefined ? {} : { property }),
      ...(link === undefined ? {} : { variable: variableOf(link) }),
      ...(value === undefined ? {} : { value }),
    };
  }

  /** The template and an existing variable have to accept a common type and constraints. */
  private incompatible(path: string, taken: readonly Taken[]): string | undefined {
    const wanted = this.pattern.contributions.filter((item) => within(item.path, path));
    for (const { link } of taken) {
      if (link === undefined) continue;
      const moved = wanted.map((item): Contribution => ({
        ...item,
        path: link.path + item.path.slice(path.length),
      }));
      const existing = this.scopes
        .contributions(link.instance.at(-1) ?? ROOT_ID)
        .filter((item) => within(item.path, link.path) || within(link.path, item.path));
      const reason = problem([...existing, ...moved], this.host.definitions);
      if (reason !== undefined) return `${link.path} declares something else: ${reason}`;
    }
    return undefined;
  }

  /** A captured object has to agree with separately captured members. */
  private compareMembers(inputs: readonly MatchedInput[], conflicts: MatchConflict[]): void {
    for (const whole of inputs)
      for (const member of inputs) {
        if (whole === member || !within(member.path, whole.path)) continue;
        if (whole.value === undefined || member.value === undefined) continue;
        const rest = member.path.slice(whole.path.length + 1);
        const inner = isJsonObject(whole.value) ? readPath(whole.value, rest) : undefined;
        if (inner !== undefined && sameValue(inner, member.value)) continue;
        const captures = [...whole.captures, ...member.captures];
        const message = `differs from the value inside ${whole.path}`;
        conflicts.push({ path: member.path, message, captures });
      }
  }

  private checkTogether(inputs: readonly MatchedInput[], conflicts: MatchConflict[]): void {
    if (conflicts.length > 0) return;
    const supplied = new Map(
      inputs.flatMap(({ path, value }) =>
        value === undefined ? [] : [[path, { value, at: path }] as const],
      ),
    );
    try {
      effectiveValues(this.pattern.model, supplied);
    } catch (error) {
      if (!(error instanceof TemplateError)) throw error;
      const [first] = error.diagnostics;
      const path = inputs.find((input) => input.path === first?.at)?.path ?? first?.path ?? "";
      const captures = inputs.flatMap((input) => (input.path === path ? input.captures : []));
      conflicts.push({ path, message: error.message, captures });
    }
  }

  private missing(inputs: readonly MatchedInput[], values: JsonObject): string[] {
    const optional = (path: string): boolean =>
      (this.pattern.model.paths.get(path) ?? []).every((use) => use.optional);
    const open = inputs.filter(
      ({ path, value, content, state }) =>
        value === undefined && content === undefined && (state !== "missing" || !optional(path)),
    );
    const members = [...this.pattern.model.required.values()].flat().filter((path) => {
      const owner = path.slice(0, path.lastIndexOf("."));
      return readPath(values, owner) !== undefined && readPath(values, path) === undefined;
    });
    return [...new Set([...open.map(({ path }) => path), ...members])];
  }
}

function collect(inputs: readonly MatchedInput[]): JsonObject {
  let values: JsonObject = {};
  for (const { path, value } of [...inputs].sort((a, b) => a.path.length - b.path.length))
    if (value !== undefined) values = assign(values, segments(path), value);
  return values;
}

function overlay(base: JsonObject, top: JsonObject): JsonObject {
  const out: Record<string, JsonValue> = { ...base };
  for (const [key, value] of Object.entries(top)) {
    const below = out[key];
    out[key] = isJsonObject(below) && isJsonObject(value) ? overlay(below, value) : value;
  }
  return out;
}

/** Check the caller's own requirements against recovered values and supplied facts. */
export class Requirements {
  private readonly model;
  private readonly paths: readonly string[];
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
    // The template's own facts supply a type that the caller did not repeat.
    this.model = inferInterface([...pattern.contributions, ...items], host.definitions);
    this.paths = [...new Set(items.map(({ path }) => path))];
    this.facts = facts;
  }

  /** `document` holds the values that a condition reads with `from: "document"`. */
  check({ inputs, values }: Evaluation, document: JsonObject): Applicability {
    const known = overlay(this.facts, values);
    const condition = this.pattern.condition(values, document);
    const pending = condition?.waitingFor.map(({ read }) => read) ?? [];
    const failed: { path: string; message: string }[] = [];
    for (const path of this.paths) {
      if (inputs.some((input) => input.path === path && input.content !== undefined)) continue;
      const value = readPath(known, path);
      if (value === undefined) {
        pending.push(path);
        continue;
      }
      try {
        effectiveValues(this.model, new Map([[path, { value, at: path }]]));
      } catch (error) {
        if (!(error instanceof TemplateError)) throw error;
        failed.push({ path, message: error.diagnostics[0]?.message ?? error.message });
      }
    }
    const state =
      failed.length > 0 || condition?.state === "unmet"
        ? "unsatisfied"
        : pending.length > 0
          ? "pending"
          : "satisfied";
    return {
      state,
      ...(condition === undefined ? {} : { condition: condition.state }),
      pending: [...new Set(pending)],
      failed,
    };
  }
}
