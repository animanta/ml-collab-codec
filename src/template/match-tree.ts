import type { SchemaProfile } from "../core/schema.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { scalarText } from "./answers.ts";
import { canShowNothing } from "./followers.ts";
import { absentItem, groupsIn, hiddenItem, hideable, ownerOf } from "./match-groups.ts";
import type { Group, Run, Values } from "./match-groups.ts";
import type { KeyPair, Taken } from "./match-properties.ts";
import type { MatchCapture, MatchedCondition } from "./match-types.ts";
import type { Budget } from "./match-state.ts";
import type { Lesson } from "./lessons.ts";
import { missingRows } from "./missing-rows.ts";
import { pairItems } from "./pairing.ts";
import type { Pairing } from "./pairing.ts";
import type { Pattern } from "./pattern.ts";
import { computed, decide } from "./rules.ts";
import type { Decision, Input, Known, Target } from "./rules.ts";
import type { Optional, Sequence } from "./units.ts";

/** The template itself or one item, with everything that the places showing it say. */
export interface Node {
  readonly groups: readonly Group[];
  readonly collections: Map<string, Collected>;
  /** Path of the collection around it, for messages, and its position there. */
  readonly prefix: string;
  readonly index: readonly number[];
  readonly parent?: Node;
}

export interface Collected {
  readonly runs: readonly Run[];
  readonly pairing: Pairing;
  readonly items: readonly Node[];
}

interface Dispute {
  readonly node: Node;
  readonly path: string;
  readonly message: string;
  readonly captures: readonly Taken[];
  readonly other: readonly MatchCapture[];
}

interface Settings {
  readonly host: SchemaProfile;
  readonly budget: Budget;
  readonly inOrder: readonly string[];
}

/** Pairs the shown items, and judges every condition and computed value on what is then known. */
export class MatchTree {
  readonly root: Node;
  readonly disputes: Dispute[] = [];
  readonly conditions = new Map<Node, MatchedCondition[]>();
  /** The document around the match decides otherwise about a part of the template. */
  outside: "met" | "unmet" = "met";
  /** What would have to be different for this explanation to agree with itself. */
  readonly lessons: {
    decisions: Lesson["decisions"][number][];
    rows: Lesson["rows"][number][];
    kept: Taken[];
  } = { decisions: [], rows: [], kept: [] };
  private readonly nodes = new Map<Group, Node>();
  private names: ReadonlyMap<Group, string> | undefined;
  /** Items that one place leaves out although another shows them. */
  private readonly left: Group[] = [];
  private readonly waiting = new Map<Node, Set<string>>();

  constructor(
    private readonly pattern: Pattern,
    private readonly top: Group,
    /** Knows the document's own values. */
    private readonly values: Values,
    /** Knows only what the match recovered. */
    private readonly alone: Values,
    private readonly settings: Settings,
  ) {
    this.root = this.node([top], "", []);
    for (const group of [top, ...this.left].flatMap(groupsIn)) this.judge(group);
    const own = pattern.applies(values.known(top));
    if (own !== undefined) this.wait(this.root, own.waiting);
    for (const node of new Set(this.nodes.values())) this.derive(node);
  }

  private node(
    groups: readonly Group[],
    prefix: string,
    index: readonly number[],
    parent?: Node,
  ): Node {
    this.values.join(groups);
    this.alone.join(groups);
    const node: Node = {
      groups,
      collections: new Map(),
      prefix,
      index,
      ...(parent === undefined ? {} : { parent }),
    };
    for (const group of groups) this.nodes.set(group, node);
    const { model } = groups[0]?.scope ?? this.pattern.top;
    for (const path of model.collections.keys()) {
      const [first, ...others] = groups.flatMap(({ runs }) =>
        runs.filter(({ unit }) => unit.path === path),
      );
      if (first !== undefined) this.collect(node, path, [first, ...others]);
    }
    return node;
  }

  private collect(node: Node, path: string, runs: readonly [Run, ...Run[]]): void {
    const full = `${node.prefix}${path}`;
    const { budget, host, inOrder } = this.settings;
    const options = {
      values: this.alone,
      budget,
      definitions: host.definitions,
      inOrder: inOrder.includes(full),
    };
    const pairing = pairItems(runs, options);
    const members = pairing.items.map((item) => item.map(({ group }) => group));
    const settled = runs.filter(
      (run) => run.partial && pairing.unpaired.every((shown) => shown.run !== run),
    );
    for (const [at, item] of pairing.items.entries())
      for (const run of settled) {
        if (item.some((member) => member.run === run)) continue;
        const group = hiddenItem(this.pattern, run);
        members[at]?.push(group);
        this.left.push(group);
      }
    const child = (groups: readonly Group[], at: number): Node =>
      this.node(groups, `${full}.`, [...node.index, at], node);
    const items = members.map(child);
    // The template cannot order items without these fields, so they are needed like shown ones.
    for (const { item, field } of pairing.unsorted) {
      const found = items[item];
      const [group] = found?.groups ?? [];
      if (found === undefined || group === undefined) continue;
      const rule = group.scope.rules.get(field);
      if (rule === undefined) this.await(found, field);
      else this.wait(found, computed(rule, this.values.known(group)).waiting);
    }
    for (const { group, candidates } of pairing.unpaired) child([group], candidates[0] ?? -1);
    for (const values of [this.values, this.alone]) values.list(node.groups, path, members);
    node.collections.set(path, { runs, pairing, items });
    if (pairing.problem === undefined) return;
    this.dispute(node, path, pairing.problem, {
      other: runs.map(({ unit }) => ({ template: unit.site })),
    });
    for (const { run, missing } of missingRows(runs, options))
      this.lessons.rows.push({ ...placeOf(run.around, run.unit.site), start: run.range, missing });
  }

  private dispute(
    node: Node,
    path: string,
    message: string,
    { captures = [], other = [] }: Partial<Pick<Dispute, "captures" | "other">>,
  ): void {
    this.disputes.push({ node, path, message, captures, other });
  }

  /** The item or template that owns an input, as seen from a group. */
  private owner(group: Group, { instance, of }: Input): Node {
    const owner = ownerOf((of as Group | undefined) ?? group, instance);
    return (owner && this.nodes.get(owner)) ?? this.root;
  }

  private wait(near: Node, targets: readonly Target[]): string[] {
    const [group = this.top] = near.groups;
    return targets.flatMap((target) => {
      if (target.kind === "document") return [target.path];
      if (target.kind !== "input") return [];
      const node = this.owner(group, target);
      this.await(node, target.path);
      return [node.prefix + target.path];
    });
  }

  private await(node: Node, path: string): void {
    this.waiting.set(node, (this.waiting.get(node) ?? new Set<string>()).add(path));
  }

  isAwaited(node: Node, path: string): boolean {
    return this.waiting.get(node)?.has(path) === true;
  }

  /** Compare what a group shows with what its conditions and fixed computations say. */
  private judge(group: Group): void {
    const known = this.values.known(group);
    for (const { unit, shown } of group.branches) this.check(group, unit, shown);
    for (const item of group.derived) {
      const result = item.rule === undefined ? undefined : computed(item.rule, known).value;
      if (result !== undefined && item.value !== undefined && !sameResult(result, item.value))
        this.dispute(
          this.nodeOf(group),
          item.path,
          `the template computes ${String(result)} here`,
          {
            captures: [item],
          },
        );
    }
  }

  nodeOf(group: Group): Node {
    return this.nodes.get(group) ?? this.root;
  }

  private check(group: Group, unit: Optional, shown: boolean): void {
    const node = this.nodeOf(group);
    const decision = decide(unit.rule, this.values.known(group));
    const list = this.conditions.get(node) ?? [];
    this.conditions.set(node, list);
    list.push({
      template: unit.site,
      shown,
      state: decision.state,
      waitingFor: [...new Set(this.wait(node, decision.waiting))],
    });
    if (agrees(decision, shown)) return;
    if (!shown && canShowNothing(this.pattern, unit.content)) {
      const { length } = this.lessons.decisions;
      this.checkSilent(group, unit.content);
      // A part inside can only be shown together with what contains it.
      if (this.lessons.decisions.length > length) this.learn(group, unit.site, true);
      return;
    }
    const own = decide(unit.rule, this.alone.known(group));
    if (agrees(own, shown)) this.outside = "unmet";
    else this.contradict(group, own, unit.site, shown);
  }

  /** Content whose condition holds can be absent only if everything inside it is hidden. */
  private checkSilent(group: Group, content: Sequence): void {
    for (const inner of hideable(this.pattern, content)) this.check(group, inner, false);
    for (const unit of this.pattern.units(content)) {
      if (unit.kind !== "repeat") continue;
      const node = this.owner(group, unit);
      const items = node.collections.get(unit.path)?.items;
      if (items === undefined) this.await(node, unit.path);
      else if (items.length > 0 && !canShowNothing(this.pattern, unit.content))
        this.dispute(node, unit.path, "a place that shows these items is missing", {
          other: [{ template: unit.site }],
        });
      else
        for (const item of items) {
          const absent = absentItem(this.pattern, unit, group);
          const [shown] = item.groups;
          this.nodes.set(absent, item);
          if (shown !== undefined)
            for (const values of [this.values, this.alone]) values.share(shown, absent);
          this.checkSilent(absent, unit.content);
        }
    }
  }

  private contradict(group: Group, { reads }: Decision, site: string, shown: boolean): void {
    this.learn(group, site, !shown);
    for (const { path: name, ...input } of reads)
      for (const { taken } of this.owner(group, { ...input, path: name }).groups)
        this.lessons.kept.push(...taken.filter((item) => item.path === name));
    const [read] = reads;
    const owner = read === undefined ? this.root : this.owner(group, read);
    const path = read?.path ?? "";
    this.dispute(
      owner,
      path,
      shown
        ? "this part is shown, but its condition does not hold for these values"
        : "this part is missing, but its condition holds for these values",
      {
        captures: owner.groups.flatMap(({ taken }) => taken.filter((item) => item.path === path)),
        other: [{ template: site }],
      },
    );
  }

  private learn(group: Group, site: string, shown: boolean): void {
    this.lessons.decisions.push({ ...placeOf(group, site), shown });
  }

  /** Inputs of computed values that the content shows are needed as well. */
  private derive(node: Node): void {
    const [group] = node.groups;
    if (group === undefined) return;
    for (const [path, rule] of group.scope.rules)
      if (node.groups.some(({ taken }) => taken.some((item) => item.path === path)))
        this.wait(node, computed(rule, this.values.known(group)).waiting);
  }

  known(group: Group): Known {
    return this.values.known(group);
  }

  /** Every value that an item or the template itself recovered. */
  recovered(node: Node): JsonObject {
    return this.alone.merged(node.groups);
  }

  /** Regions of the template that are left out for a node. */
  hidden(node: Node): ReadonlySet<string> {
    const out = new Set(this.pattern.absent);
    for (let at: Node | undefined = node; at !== undefined; at = at.parent)
      for (const { branches } of at.groups)
        for (const { unit, shown } of branches) if (!shown) out.add(unit.site);
    return out;
  }

  /**
   * Keys as the template would write them. A key belongs to one appearance of an item, so a
   * reference to it leads nowhere from the item's other places.
   */
  keys(): KeyPair[] {
    return groupsIn(this.top).flatMap((group) =>
      group.keys.map((pair) => ({
        ...pair,
        template: { ...pair.template, within: this.within(group, pair.template.within) },
      })),
    );
  }

  within(group: Group, list: readonly string[]): readonly string[] {
    this.names ??= new Map(groupsIn(this.top).map((item, at) => [item, `${item.probe}#${at}`]));
    const around = new Map<string, string>();
    for (let at: Group | undefined = group; at !== undefined; at = at.around)
      if (at.probe !== undefined) around.set(at.probe, this.names.get(at) ?? at.probe);
    return list.map((id) => around.get(id) ?? id);
  }
}

const placeOf = ({ mark }: Group, site: string) => ({ site, ...(mark && { item: mark }) });

function agrees({ state }: Decision, shown: boolean): boolean {
  return state === "pending" || (state === "met") === shown;
}

/** Whether a computed value and what the content shows for it are the same. */
export function sameResult(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
  return a !== undefined && b !== undefined && scalarText(a) === scalarText(b);
}
