import type { Change, SubtreeRecord } from "../core/change.ts";
import { canonicalJson } from "../core/change-codec.ts";
import type { CandidateValidator } from "../core/invariants.ts";
import { ROOT_ID } from "../core/table.ts";
import type { Table } from "../core/table.ts";
import { TAGS, TemplateError } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import { projectTemplate } from "./project.ts";
import { isIsolated } from "./scope.ts";
import type { TemplateScope } from "./projection.ts";

const tags = new Set<string>(Object.values(TAGS));

/** Install beside the stored schema so direct edits meet the same rules as authored ones. */
export function templateValidator(schema: TemplateSchema): CandidateValidator {
  return (candidate) => {
    if (![...candidate.values()].some(({ tag }) => tags.has(tag))) return null;
    try {
      projectTemplate(candidate, schema);
      return null;
    } catch (error) {
      if (error instanceof TemplateError) return error.message;
      throw error;
    }
  };
}

export interface TemplateImpact {
  readonly instance: readonly string[];
  readonly change: "added" | "removed" | "changed" | "unchanged";
}

/** Compare every linked use and isolated region before and after a staged edit. Neither table is modified. */
export function previewTemplateImpact(
  before: Table,
  after: Table,
  schema: TemplateSchema,
): readonly TemplateImpact[] {
  const uses = (table: Table): Map<string, TemplateScope> =>
    new Map(
      projectTemplate(table, schema).scopes.flatMap((scope) =>
        scope.instance.length === 0 ? [] : [[canonicalJson(scope.instance), scope]],
      ),
    );
  const old = uses(before);
  const next = uses(after);
  const view = ({ content, inputs }: TemplateScope): string =>
    JSON.stringify([content, inputs.map(({ path, state, contract }) => [path, state, contract])]);
  return [
    ...[...next].map(([key, scope]): TemplateImpact => {
      const previous = old.get(key);
      const change =
        previous === undefined ? "added" : view(previous) === view(scope) ? "unchanged" : "changed";
      return { instance: scope.instance, change };
    }),
    ...[...old].flatMap(([key, { instance }]): TemplateImpact[] =>
      next.has(key) ? [] : [{ instance, change: "removed" }],
    ),
  ];
}

function plain(record: SubtreeRecord): boolean {
  return !tags.has(record.tag) && record.children.every(plain);
}

/**
 * True when a request only fills, changes or clears answers. Hosts use it in `authorize` to
 * admit people who may fill a template but not edit it. An answer below a region that linked
 * uses can repeat is part of that region's shared content, so it does not count as filling.
 */
export function editsOnlyAnswers(changes: readonly Change[], current: Table): boolean {
  const added = new Set<string>();
  const content = new Set<string>();
  const repeated = new Set(
    [...current.values()].flatMap(({ tag, props }) => (tag === TAGS.use ? [props["region"]] : [])),
  );
  const parentOf = (id: string): string | undefined => current.get(id)?.parentId ?? undefined;
  const fillable = (owner: string): boolean => {
    if (owner === ROOT_ID) return true;
    const row = current.get(owner);
    if (row?.tag !== TAGS.use && !isIsolated(row)) return false;
    for (let id = parentOf(owner); id !== undefined; id = parentOf(id)) {
      const around = current.get(id);
      if (around?.tag === TAGS.region && (!isIsolated(around) || repeated.has(id))) return false;
    }
    return true;
  };
  const isAnswer = (id: string): boolean => {
    if (added.has(id)) return true;
    const owner = parentOf(id);
    return current.get(id)?.tag === TAGS.answer && owner !== undefined && fillable(owner);
  };
  /** Inside an answer, not the answer element itself. */
  const inside = (id: string): boolean => {
    if (content.has(id)) return true;
    for (let up = parentOf(id); up !== undefined; up = parentOf(up)) if (isAnswer(up)) return true;
    return false;
  };
  const holds = (id: string): boolean => isAnswer(id) || inside(id);
  return changes.every((change) => {
    switch (change.kind) {
      case "nodeInsert": {
        const { subtree, parent } = change;
        if (subtree.tag === TAGS.answer && fillable(parent) && subtree.children.every(plain)) {
          added.add(subtree.id);
          return true;
        }
        if (!plain(subtree) || !holds(parent)) return false;
        content.add(subtree.id);
        return true;
      }
      case "nodeDelete":
        return (
          holds(change.subtree.id) &&
          (isAnswer(change.subtree.id) || !tags.has(change.subtree.tag)) &&
          change.subtree.children.every(plain)
        );
      case "nodeMove":
        return inside(change.node) && holds(change.toParent);
      case "split":
        if (!inside(change.node)) return false;
        content.add(change.other);
        return true;
      case "merge":
      case "textInsert":
      case "textDelete":
        return inside(change.node);
      case "setTag":
        return inside(change.node) && !tags.has(change.before) && !tags.has(change.after);
      default:
        return isAnswer(change.node)
          ? change.path[0] !== "path"
          : inside(change.node) && !tags.has(current.get(change.node)?.tag ?? "");
    }
  });
}
