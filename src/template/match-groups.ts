import { readPath, segments } from "./paths.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { assign } from "./answers.ts";
import { canShowNothing } from "./followers.ts";
import type { Branch, Chosen, Fact, KeyPair, Mark, Taken } from "./match-properties.ts";
import type { Pattern, PatternScope } from "./pattern.ts";
import { computed, decide, implied } from "./rules.ts";
import type { Fields, Known } from "./rules.ts";
import type { Optional, Repeat, Sequence } from "./units.ts";

/** What the content says in one scope of a template: the template itself or one shown item. */
export interface Group {
  readonly scope: PatternScope;
  /** The scope around the repetition that shows the item. */
  readonly around?: Group;
  /** The item that stands for this one in the template. */
  readonly probe?: string;
  /** Where the comparison began the item. */
  readonly mark?: Mark;
  readonly taken: Taken[];
  readonly branches: Branch[];
  readonly chosen: Chosen[];
  readonly keys: KeyPair[];
  readonly runs: Run[];
  /** Values shown here that a linked use inside the template derives for itself. */
  readonly derived: Taken[];
  readonly range?: Range;
}

export interface Range {
  readonly sequence: Sequence;
  readonly from: number;
  /** Set when the item ends. */
  to: number;
}

/** One appearance of a repetition with the items it shows, in the order of the content. */
export interface Run {
  readonly unit: Repeat;
  readonly items: readonly Group[];
  readonly range: Range;
  /** The scope that shows the repetition. */
  readonly around: Group;
  /** An item can be there without showing anything, so this place may show fewer items. */
  readonly partial: boolean;
}

interface OpenRun {
  readonly unit: Repeat;
  readonly items: Group[];
  readonly from: number;
}

function empty(scope: PatternScope, more: Partial<Group> = {}): Group {
  const lists = { taken: [], branches: [], chosen: [], keys: [], runs: [], derived: [] };
  return { scope, ...lists, ...more };
}

export function sameScope(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/** The scope at or around a group that owns an input. */
export function ownerOf(group: Group, instance: readonly string[]): Group | undefined {
  let at: Group | undefined = group;
  while (at !== undefined && !sameScope(at.scope.instance, instance)) at = at.around;
  return at;
}

/** Sort what one comparison found by the scope of the template that it belongs to. */
export function groupFacts(pattern: Pattern, facts: readonly Fact[]): Group {
  const top = empty(pattern.top);
  let group = top;
  const open: OpenRun[] = [];
  for (const fact of facts) {
    switch (fact.kind) {
      case "taken": {
        const owner = ownerOf(group, fact.instance);
        if (owner === undefined) group.derived.push(fact);
        else owner.taken.push(fact);
        break;
      }
      case "branch":
        group.branches.push(fact);
        break;
      case "chosen":
        group.chosen.push(fact);
        break;
      case "key":
        group.keys.push(fact);
        break;
      case "run":
        open.push({ unit: fact.unit, items: [], from: fact.at });
        break;
      case "item": {
        const { item, instance } = fact.unit;
        const range = { sequence: fact.sequence, from: fact.at, to: fact.at };
        const scope = pattern.scope([...instance, item]);
        group = empty(scope, { around: group, probe: item, mark: fact, range });
        break;
      }
      case "itemEnd": {
        if (group.range !== undefined) group.range.to = fact.at;
        open.at(-1)?.items.push(group);
        group = group.around ?? top;
        break;
      }
      case "runEnd": {
        const run = open.pop();
        if (run === undefined) break;
        const { unit, items, from } = run;
        const range = { sequence: fact.sequence, from, to: fact.at };
        const partial = canShowNothing(pattern, unit.content);
        const found = { unit, items, range, around: group, partial };
        (ownerOf(group, unit.instance) ?? group).runs.push(found);
        break;
      }
      default:
    }
  }
  return top;
}

/** The parts of some content that a condition or a selection can hide. */
export function hideable(pattern: Pattern, content: Sequence): Optional[] {
  return pattern
    .units(content)
    .flatMap((unit) =>
      unit.kind === "optional" ? [unit] : unit.kind === "choice" ? [...unit.alternatives] : [],
    );
}

/** An item as a place shows it that hides everything in it. */
export function absentItem(pattern: Pattern, unit: Repeat, around: Group): Group {
  const group = empty(pattern.scope([...unit.instance, unit.item]), { around, probe: unit.item });
  for (const part of hideable(pattern, unit.content))
    group.branches.push({ kind: "branch", unit: part, shown: false });
  for (const part of pattern.units(unit.content))
    if (part.kind === "choice") group.chosen.push({ kind: "chosen", unit: part, shown: [] });
  return group;
}

/** The same with what follows from it, for an item that another place shows. */
export function hiddenItem(pattern: Pattern, { unit, around, range }: Run): Group {
  const group = absentItem(pattern, unit, around);
  for (const part of pattern.units(unit.content))
    if (part.kind === "repeat")
      (ownerOf(group, part.instance) ?? group).runs.push({
        unit: part,
        items: [],
        range: { ...range, to: range.from },
        around: group,
        partial: canShowNothing(pattern, part.content),
      });
  supplyImplied(pattern, [group]);
  return group;
}

/** Every group inside another one, itself first. */
export function groupsIn(group: Group): Group[] {
  return [group, ...group.runs.flatMap(({ items }) => items.flatMap(groupsIn))];
}

/** Known values of each group, by the scope that owns them. */
export class Values {
  private readonly own = new Map<Group, JsonObject>();
  private readonly items = new Map<Group, ReadonlyMap<string, readonly (readonly Group[])[]>>();

  /** `document` holds the values that `from: "document"` reads, when they are known. */
  constructor(private readonly document: JsonObject = {}) {}

  of(group: Group): JsonObject {
    const known = this.own.get(group) ?? this.merged([group]);
    this.own.set(group, known);
    return known;
  }

  /** Record which groups show each item of a collection. */
  list(owners: readonly Group[], path: string, items: readonly (readonly Group[])[]): void {
    for (const owner of owners)
      this.items.set(owner, new Map([...(this.items.get(owner) ?? []), [path, items]]));
  }

  /** The items of a collection as an expression reads them. */
  private fields(owner: Group, path: string): readonly Fields[] | undefined {
    return this.items
      .get(owner)
      ?.get(path)
      ?.flatMap((groups): Fields[] => {
        const [group] = groups;
        if (group === undefined) return [];
        const { instance, rules } = group.scope;
        return [
          {
            read: (field) => {
              const known = this.known(group);
              const input = { instance, path: field, of: group };
              const rule = rules.get(field);
              const value =
                (rule === undefined ? undefined : computed(rule, known).value) ??
                known.input(input);
              return {
                target:
                  rule === undefined
                    ? { kind: "input", ...input }
                    : { kind: "computed", rule, input, known },
                ...(value === undefined ? {} : { value }),
              };
            },
            items: (field) => this.fields(group, field),
          },
        ];
      });
  }

  /** What several groups say together. The first value of a path counts. */
  merged(groups: readonly Group[]): JsonObject {
    let values: JsonObject = {};
    const taken = groups.flatMap((group) => group.taken);
    for (const { path, value } of taken.sort((a, b) => a.path.length - b.path.length))
      if (value !== undefined && readPath(values, path) === undefined)
        values = assign(values, segments(path), value);
    return values;
  }

  /** From now on, groups that show the same item know what each of them says. */
  join(groups: readonly Group[]): void {
    const values = this.merged(groups);
    for (const group of groups) this.own.set(group, values);
  }

  /** Let a group read what others say about its item. */
  share(from: Group, to: Group): void {
    this.own.set(to, this.of(from));
  }

  known(group: Group): Known {
    return {
      input: ({ instance, path }) => {
        const owner = ownerOf(group, instance);
        return owner === undefined ? undefined : readPath(this.of(owner), path);
      },
      document: (path) => readPath(this.document, path),
      items: (input) => {
        const owner = ownerOf(group, input.instance);
        return owner === undefined ? undefined : this.fields(owner, input.path);
      },
    };
  }

  add(group: Group, taken: Taken): void {
    group.taken.push(taken);
    this.own.delete(group);
  }
}

/**
 * Add the values that follow from what the content shows: the selected alternative, or an input
 * that a condition compares with one value. Each one stays attributed to the region it came from.
 */
export function supplyImplied(pattern: Pattern, groups: readonly Group[]): void {
  const values = new Values();
  const give = (group: Group, site: string, instance: readonly string[], path: string) => {
    const owner = ownerOf(group, instance);
    return (value: JsonValue): boolean => {
      // Content that an unanswered variable already occupies says more than the condition.
      if (owner === undefined || owner.taken.some((item) => item.path === path)) return false;
      if (owner.scope.rules.has(path) || "problem" in pattern.check(instance, path, value))
        return false;
      values.add(owner, { kind: "taken", path, instance, site, value });
      return true;
    };
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const group of groups) {
      for (const { unit, shown } of group.branches) {
        // Something that would show nothing anyway does not say what its condition gives.
        if (!shown && canShowNothing(pattern, unit.content)) continue;
        for (const { instance, path, value } of implied(unit.rule, shown, values.known(group)))
          if (give(group, unit.site, instance, path)(value)) changed = true;
      }
      for (const choice of group.chosen) {
        const [option, ...others] = openOptions(pattern, choice, values.known(group));
        if (option === undefined || others.length > 0) continue;
        const { site, instance, path } = choice.unit;
        if (give(group, site, instance, path)(option)) changed = true;
      }
    }
  }
}

/** The options of a choice of one that agree with the alternatives shown. */
function openOptions(pattern: Pattern, { unit, shown }: Chosen, known: Known): string[] {
  if (unit.select !== "one" || known.input(unit) !== undefined) return [];
  return unit.alternatives.flatMap(({ option }) => {
    const chosen: Known = {
      ...known,
      input: (input) =>
        input.path === unit.path && sameScope(input.instance, unit.instance)
          ? option
          : known.input(input),
    };
    const fits = unit.alternatives.every(({ rule, site, content }) => {
      const { state } = decide(rule, chosen);
      if (state === "pending") return true;
      return shown.includes(site)
        ? state === "met"
        : state === "unmet" || canShowNothing(pattern, content);
    });
    return fits ? [option] : [];
  });
}
