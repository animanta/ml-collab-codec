import type { JsonObject, JsonValue } from "../core/types.ts";
import { compareKeys, orderKey } from "./collection.ts";
import type { OrderKey } from "./collection.ts";
import type { Edit } from "./edits.ts";
import type { Mark } from "./match-properties.ts";
import type { MatchScopes } from "./match-scopes.ts";
import { sameScope } from "./match-groups.ts";
import type { Run } from "./match-groups.ts";
import { readPath } from "./paths.ts";
import { pathOf } from "./rows.ts";
import { computed } from "./rules.ts";
import type { Known } from "./rules.ts";

/** The step being written. Its item decides which values and keys apply. */
export interface Step {
  readonly id: string;
  readonly edit: Edit;
}

interface Placed {
  readonly key: OrderKey;
  /** Position in the collection, which decides between equal values. */
  readonly stored: number;
}

interface NewRow extends Placed {
  readonly step: Step;
}

/**
 * Puts new rows where the template orders them, once the caller has supplied the values that
 * decide it. The search cannot know these values, so it adds such rows at the end.
 */
export class RowOrder {
  constructor(
    private readonly scopes: MatchScopes,
    private readonly definitions: JsonObject,
    private readonly items: Readonly<Record<string, JsonObject>>,
  ) {}

  /** The same steps, in the order in which their changes follow each other in the document. */
  arrange(steps: readonly Step[]): Step[] {
    const runs = new Map<Run, Step[]>();
    for (const step of steps) {
      const { insert, item } = step.edit;
      const run = insert?.over === undefined ? undefined : this.scopes.run(item);
      if (run?.unit.row.props["orderBy"] !== undefined)
        runs.set(run, [...(runs.get(run) ?? []), step]);
    }
    let out = [...steps];
    for (const [run, rows] of runs) out = this.place(run, rows, out);
    return out;
  }

  private place(run: Run, added: readonly Step[], steps: readonly Step[]): Step[] {
    const descending = run.unit.row.props["descending"] === true;
    const compare = (a: Placed, b: Placed): number =>
      compareKeys(a.key, b.key, descending) || a.stored - b.stored;
    const isNew = new Set(added.map(({ edit }) => edit.item));
    const rows = added
      .map((step): NewRow => ({ step, ...this.placed(run, step.edit.item, steps) }))
      .sort(compare);
    const shown = run.items.flatMap(({ mark, range }) =>
      mark === undefined || range === undefined || range.to === range.from || isNew.has(mark)
        ? []
        : [{ to: range.to, ...this.placed(run, mark, steps) }],
    );
    const out = steps.filter((step) => !added.includes(step));
    // The search adds rows at the end, so whatever it lists later belongs after all of them.
    const last = added.at(-1);
    const later = new Set(last && steps.slice(steps.indexOf(last)).map(({ id }) => id));
    for (const { step, ...row } of rows) {
      const at = shown.filter((other) => compare(other, row) <= 0).at(-1)?.to ?? run.range.from;
      const moved = { ...step, edit: { ...step.edit, from: at, to: at } };
      const next = out.findIndex(
        ({ id, edit: { sequence, from, to } }) =>
          sequence === step.edit.sequence &&
          (from > at || (from === at && (to > at || later.has(id)))),
      );
      out.splice(next < 0 ? out.length : next, 0, moved);
    }
    return out;
  }

  /** What decides the position of an item, with the values that any accepted step brings. */
  private placed(run: Run, item: Mark | undefined, steps: readonly Step[]): Placed {
    const { row } = run.unit;
    const view = this.scopes.view(item);
    const path = pathOf(row, "orderBy");
    const given = steps.flatMap(({ id, edit }) =>
      edit.item === item ? [this.items[id] ?? {}] : [],
    );
    const read = (name: string): JsonValue | undefined =>
      [...given, view?.values ?? {}]
        .map((values) => readPath(values, name))
        .find((value) => value !== undefined);
    const { model, rules, instance } = this.scopes.scope(item);
    const { decimal } = orderKey(row, { model, values: {} }, this.definitions);
    const rule = rules.get(path);
    const around = this.scopes.known(item);
    const known: Known = {
      ...around,
      input: (input) =>
        (sameScope(input.instance, instance) ? read(input.path) : undefined) ?? around.input(input),
    };
    const value = rule === undefined ? read(path) : computed(rule, known).value;
    const scalar = typeof value === "object" ? undefined : value;
    return { key: { value: scalar, decimal }, stored: view?.index.at(-1) ?? Infinity };
  }
}
