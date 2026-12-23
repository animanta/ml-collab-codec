import { readPath, segments } from "./paths.ts";
import { canonicalJson } from "../core/change-codec.ts";
import type { SchemaProfile } from "../core/schema.ts";
import type { JsonObject } from "../core/types.ts";
import { assign } from "./answers.ts";
import { contractAt } from "./interface.ts";
import { checkTogether, compareMembers, incompatible } from "./match-checks.ts";
import type { Found } from "./match-checks.ts";
import type { Fact, KeyPair, Taken } from "./match-properties.ts";
import { Values, groupFacts, groupsIn, supplyImplied } from "./match-groups.ts";
import { MatchTree, sameResult } from "./match-tree.ts";
import type { Collected, Node } from "./match-tree.ts";
import type {
  ItemPlace,
  MatchCapture,
  MatchConflict,
  MatchedCondition,
  MatchedInput,
  MatchedItem,
  SourceVariable,
} from "./match-types.ts";
import type { Budget } from "./match-state.ts";
import type { Lesson } from "./lessons.ts";
import { MatchScopes } from "./match-scopes.ts";
import { existingCollection, existingItem, variableOf } from "./existing.ts";
import type { Member } from "./pairing.ts";
import type { Pattern, PatternScope } from "./pattern.ts";
import type { Places } from "./places.ts";
import { computed } from "./rules.ts";
import type { Known, Rule } from "./rules.ts";
import { shown } from "./shown.ts";
import { TemplateUses } from "./uses.ts";

const address = ({ instance, path }: SourceVariable): string => canonicalJson([instance, path]);

export interface Evaluation {
  readonly inputs: readonly MatchedInput[];
  readonly conditions: readonly MatchedCondition[];
  readonly values: JsonObject;
  readonly missing: readonly string[];
  readonly conflicts: readonly MatchConflict[];
}

/** What the rest of the evaluation of one match needs. */
interface Evaluated extends Evaluation {
  /** Keys as the template would write them for the items found. */
  readonly keys: readonly KeyPair[];
  /** The template's own condition and the parts inside it, judged with the document's values. */
  readonly known: Known;
  readonly outside: "met" | "unmet";
  readonly lesson: Lesson;
  readonly scopes: MatchScopes;
}

type Finished = Pick<Evaluation, "inputs" | "conditions" | "values" | "missing">;

/** Turns what one division of the content captured into inputs, values and conflicts. */
export class Evaluator {
  private readonly uses: TemplateUses;
  private tree!: MatchTree;
  private conflicts: MatchConflict[] = [];
  private finished = new Map<Node, Finished>();

  constructor(
    private readonly pattern: Pattern,
    private readonly places: Places,
    private readonly host: SchemaProfile,
    private readonly inOrder: readonly string[],
  ) {
    this.uses = new TemplateUses(pattern.table);
  }

  evaluate(facts: readonly Fact[], document: JsonObject, budget: Budget): Evaluated {
    const top = groupFacts(this.pattern, facts);
    const groups = groupsIn(top);
    supplyImplied(this.pattern, groups);
    const { host, inOrder } = this;
    const values = new Values(document);
    this.tree = new MatchTree(this.pattern, top, values, new Values(), { host, budget, inOrder });
    this.conflicts = [];
    this.finished = new Map();
    const finished = this.finish(this.tree.root);
    return {
      ...finished,
      conflicts: this.conflicts,
      keys: this.tree.keys(),
      known: this.tree.known(top),
      outside: this.tree.outside,
      lesson: this.tree.lessons,
      scopes: new MatchScopes(this.tree, top, groups, this.finished),
    };
  }

  private scope({ groups: [group] }: Node): PatternScope {
    return group?.scope ?? this.pattern.top;
  }

  /** Describe the inputs of the template or of one item. */
  private finish(node: Node): Finished {
    const { model } = this.scope(node);
    const conflicts: Found[] = this.tree.disputes
      .filter((dispute) => dispute.node === node)
      .map(({ path, message, captures, other }) => ({
        path,
        message,
        captures: [...captures.map((item) => this.capture(item)), ...other],
      }));
    const taken = node.groups.flatMap((group) => group.taken);
    let inputs = [...model.paths.keys()].map((path): MatchedInput => {
      const collected = node.collections.get(path);
      if (collected !== undefined) return this.collection(path, collected);
      const own = taken.filter((item) => item.path === path);
      return this.input(node, path, own, conflicts);
    });
    compareMembers(inputs, conflicts);
    checkTogether(model, inputs, conflicts);
    const disputed = new Set(conflicts.map(({ path }) => path));
    inputs = inputs.map((input) => {
      if (!disputed.has(input.path)) return input;
      const { value: _value, content: _content, ...others } = input;
      return { ...others, state: "conflict" };
    });
    this.conflicts.push(
      ...conflicts.map((conflict) => ({
        ...conflict,
        path: node.prefix + conflict.path,
        ...(node.index.length === 0 ? {} : { item: node.index }),
      })),
    );
    const values = collect(inputs);
    const conditions = this.tree.conditions.get(node) ?? [];
    const finished = { inputs, conditions, values, missing: this.missing(node, inputs, values) };
    this.finished.set(node, finished);
    return finished;
  }

  private input(
    node: Node,
    path: string,
    taken: readonly Taken[],
    conflicts: Found[],
  ): MatchedInput {
    const scope = this.scope(node);
    const rule = scope.rules.get(path);
    if (rule !== undefined) return this.derived(node, path, rule, taken, conflicts);
    const captures = taken.map((item) => this.capture(item));
    const variables = new Map<string, SourceVariable>();
    for (const { link } of taken)
      if (link !== undefined) variables.set(address(link), variableOf(link));
    const open = taken.filter(({ link, value }) => link?.answered === false && value === undefined);
    const shownContent = taken.flatMap(({ range, link }) =>
      scope.model.content.has(path) && range !== undefined && link?.answered !== false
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
              : incompatible(
                  this.places.reader.resolver,
                  this.host.definitions,
                  scope,
                  path,
                  taken,
                );
    if (message !== undefined) conflicts.push({ path, message, captures });
    const [value] = values;
    const [content] = shownContent;
    return {
      path,
      contract: contractAt(scope.model, path),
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

  /** The template computes this input. The content can only agree or disagree. */
  private derived(
    node: Node,
    path: string,
    rule: Rule,
    taken: readonly Taken[],
    conflicts: Found[],
  ): MatchedInput {
    const captures = taken.map((item) => this.capture(item));
    const [group] = node.groups;
    const value = group && computed(rule, this.tree.known(group)).value;
    const other = taken.find((item) => item.value !== undefined && !sameResult(item.value, value));
    if (value !== undefined && other !== undefined)
      conflicts.push({ path, message: `the template computes ${String(value)} here`, captures });
    return {
      path,
      contract: contractAt(this.scope(node).model, path),
      state: value === undefined ? "pending" : "computed",
      ...(value === undefined ? {} : { value }),
      variables: [],
      captures,
    };
  }

  private collection(path: string, { runs, pairing, items }: Collected): MatchedInput {
    const captures = runs.map((run): MatchCapture => {
      const variable = existingCollection(run);
      const { sequence, from, to } = run.range;
      return {
        template: run.unit.site,
        parts: this.places.parts(sequence, from, to),
        ...(variable === undefined ? {} : { variable }),
      };
    });
    const variables = new Map(
      captures.flatMap(({ variable }) =>
        variable === undefined ? [] : [[address(variable), variable] as const],
      ),
    );
    const found = items.map((node, index): MatchedItem => {
      const members = pairing.items[index] ?? [];
      const known = new Set(members.flatMap(({ group }) => existingItem(group)?.item ?? []));
      const [item] = known;
      const { inputs, conditions, values, missing } = this.finish(node);
      return {
        ...(item === undefined || known.size > 1 ? {} : { item }),
        places: members.map((member) => this.place(member)),
        inputs,
        values,
        missing,
        conditions,
      };
    });
    const unpaired = pairing.unpaired.map(({ candidates, ...member }) => ({
      place: this.place({ ...member, evidence: [] }),
      candidates,
    }));
    return {
      path,
      contract: undefined,
      state: unpaired.length > 0 ? "ambiguous" : variables.size > 0 ? "current" : "proposed",
      value: found.map(({ values }) => values),
      items: found,
      ...(unpaired.length === 0 ? {} : { unpaired }),
      variables: [...variables.values()],
      captures,
    };
  }

  private place({ run, position, group, evidence }: Member): ItemPlace {
    const { sequence, from, to } = group.range ?? run.range;
    return {
      repeat: run.unit.site,
      position,
      start: this.places.before(sequence, from),
      end: this.places.after(sequence, to),
      rows: this.places
        .parts(sequence, from, to)
        .map((part) => ("node" in part ? part.node : part.run)),
      evidence,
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

  private missing(node: Node, inputs: readonly MatchedInput[], values: JsonObject): string[] {
    const { model, contributions, rules } = this.scope(node);
    const hidden = this.tree.hidden(node);
    const needed = (path: string): boolean =>
      this.tree.isAwaited(node, path) ||
      contributions.some(
        (use) => use.path === path && !use.optional && this.uses.isShown(use.at, hidden),
      );
    const open = inputs.filter(
      ({ path, value, content, state }) =>
        value === undefined &&
        content === undefined &&
        !rules.has(path) &&
        (state !== "missing" || needed(path)),
    );
    const members = [...model.required.values()].flat().filter((path) => {
      const owner = path.slice(0, path.lastIndexOf("."));
      return readPath(values, owner) !== undefined && readPath(values, path) === undefined;
    });
    const ofItems = inputs.flatMap(({ path, items = [] }) =>
      items.flatMap(({ missing }) => missing.map((name) => `${path}.${name}`)),
    );
    return [...new Set([...open.map(({ path }) => path), ...members, ...ofItems])];
  }
}

function collect(inputs: readonly MatchedInput[]): JsonObject {
  let values: JsonObject = {};
  for (const { path, value } of [...inputs].sort((a, b) => a.path.length - b.path.length))
    if (value !== undefined) values = assign(values, segments(path), value);
  return values;
}
