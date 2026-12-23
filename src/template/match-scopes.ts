import type { JsonObject } from "../core/types.ts";
import { ownerOf } from "./match-groups.ts";
import type { Group, Run } from "./match-groups.ts";
import type { Mark } from "./match-properties.ts";
import type { MatchTree, Node } from "./match-tree.ts";
import type { MatchedInput } from "./match-types.ts";
import type { PatternScope } from "./pattern.ts";
import type { Known } from "./rules.ts";

/** What a match says about the template itself or one item. */
interface ScopeView {
  /** Path of the collection around the item, with a point after it. */
  readonly prefix: string;
  /** Position of the item, from the outermost collection inward. Empty for the template. */
  readonly index: readonly number[];
  readonly inputs: readonly MatchedInput[];
  readonly values: JsonObject;
}

/** Leads from a place in the content to what a finished match knows there. */
export class MatchScopes {
  private readonly groups: ReadonlyMap<Mark, Group>;

  constructor(
    private readonly tree: MatchTree,
    private readonly top: Group,
    groups: readonly Group[],
    private readonly finished: ReadonlyMap<Node, Pick<ScopeView, "inputs" | "values">>,
  ) {
    this.groups = new Map(groups.flatMap((group) => (group.mark ? [[group.mark, group]] : [])));
  }

  private group(item: Mark | undefined): Group {
    return (item && this.groups.get(item)) ?? this.top;
  }

  /** The scope that owns an input. Undefined when a linked use inside the template keeps it. */
  view(item: Mark | undefined, instance?: readonly string[]): ScopeView | undefined {
    const group = this.group(item);
    const owner = instance === undefined ? group : ownerOf(group, instance);
    if (owner === undefined) return undefined;
    const node = this.tree.nodeOf(owner);
    const { inputs = [], values = {} } = this.finished.get(node) ?? {};
    const { prefix, index } = node;
    return { prefix, index, inputs, values };
  }

  scope(item: Mark | undefined): PatternScope {
    return this.group(item).scope;
  }

  /** The appearance of a repetition that shows an item. */
  run(item: Mark | undefined): Run | undefined {
    const group = this.group(item);
    let around = group.around;
    while (around !== undefined) {
      const run = around.runs.find(({ items }) => items.includes(group));
      if (run !== undefined) return run;
      around = around.around;
    }
    return undefined;
  }

  known(item: Mark | undefined): Known {
    return this.tree.known(this.group(item));
  }

  /** The names under which keys of the template belong to one item. */
  within(item: Mark | undefined, list: readonly string[]): readonly string[] {
    return this.tree.within(this.group(item), list);
  }
}
