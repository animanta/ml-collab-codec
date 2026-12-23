import type { Change, SubtreeRecord } from "../core/change.ts";
import { canonicalJson } from "../core/change-codec.ts";
import { ROOT_ID } from "../core/table.ts";
import type { Table } from "../core/table.ts";
import { TAGS, isTemplateTag } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import type { OwnerReads } from "./owners.ts";
import { projectTemplate } from "./projection.ts";
import { isIsolated } from "./isolation.ts";
import type { TemplateScope } from "./projection.ts";

export interface TemplateImpact {
  readonly instance: readonly string[];
  readonly change: "added" | "removed" | "changed" | "unchanged";
}

/** Compare every linked use and isolated region before and after a staged edit. Neither table is modified. */
export function previewTemplateImpact(
  before: Table,
  after: Table,
  schema: TemplateSchema,
  owners?: OwnerReads,
): readonly TemplateImpact[] {
  const uses = (table: Table): Map<string, TemplateScope> =>
    new Map(
      projectTemplate(table, schema, owners).scopes.flatMap((scope) =>
        scope.instance.length === 0 ? [] : [[canonicalJson(scope.instance), scope]],
      ),
    );
  const old = uses(before);
  const next = uses(after);
  const view = ({ content, inputs, conditions, dormant }: TemplateScope): string =>
    JSON.stringify([
      content,
      inputs.map(({ path, state, contract, dormant }) => [path, state, contract, dormant]),
      conditions,
      dormant,
    ]);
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
  return !isTemplateTag(record.tag) && record.children.every(plain);
}

/** An answer with plain content, or a collection of items that hold nothing but such answers. */
function supplied({ tag, children }: SubtreeRecord): boolean {
  if (tag === TAGS.answer) return children.every(plain);
  return (tag === TAGS.collection || tag === TAGS.item) && children.every(supplied);
}

/**
 * True when a request only fills, changes or clears answers. Hosts use it in `authorize` to
 * admit people who may fill a template but not edit it. An answer below a region that linked
 * uses can repeat is part of that region's shared content, so it does not count as filling. Adding,
 * removing and reordering the items of a collection does.
 */
export function editsOnlyAnswers(changes: readonly Change[], current: Table): boolean {
  const added = new Map<string, string>();
  const content = new Set<string>();
  const repeated = new Set(
    [...current.values()].flatMap(({ tag, props }) => (tag === TAGS.use ? [props["region"]] : [])),
  );
  const parentOf = (id: string): string | undefined => current.get(id)?.parentId ?? undefined;
  const fillable = (owner: string): boolean => {
    if (owner === ROOT_ID) return true;
    const row = current.get(owner);
    if ((added.get(owner) ?? row?.tag) === TAGS.item) return isData(owner);
    if (row?.tag !== TAGS.use && !isIsolated(row)) return false;
    for (let id = parentOf(owner); id !== undefined; id = parentOf(id)) {
      const around = current.get(id);
      if (around?.tag === TAGS.repeat || around?.tag === TAGS.pin) return false;
      if (around?.tag === TAGS.region && (!isIsolated(around) || repeated.has(id))) return false;
    }
    return true;
  };
  /** An answer, a collection or an item of someone who may fill it. */
  const isData = (id: string): boolean => {
    if (added.has(id)) return true;
    const [tag, owner] = [current.get(id)?.tag, parentOf(id)];
    if (owner === undefined) return false;
    if (tag === TAGS.item) return isData(owner);
    return (tag === TAGS.answer || tag === TAGS.collection) && fillable(owner);
  };
  const tagOf = (id: string): string | undefined => added.get(id) ?? current.get(id)?.tag;
  const isAnswer = (id: string): boolean => tagOf(id) === TAGS.answer && isData(id);
  const isItem = (id: string): boolean => tagOf(id) === TAGS.item && isData(id);
  const isCollection = (id: string): boolean => tagOf(id) === TAGS.collection && isData(id);
  const add = (record: SubtreeRecord): void => {
    if (!isTemplateTag(record.tag)) return;
    added.set(record.id, record.tag);
    record.children.forEach(add);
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
        const allowed = subtree.tag === TAGS.item ? isCollection(parent) : fillable(parent);
        if (supplied(subtree) && allowed) {
          add(subtree);
          return true;
        }
        if (!plain(subtree) || !holds(parent)) return false;
        content.add(subtree.id);
        return true;
      }
      case "nodeDelete":
        return supplied(change.subtree)
          ? isData(change.subtree.id)
          : inside(change.subtree.id) && plain(change.subtree);
      case "nodeMove":
        return isItem(change.node)
          ? isCollection(change.toParent)
          : inside(change.node) && holds(change.toParent);
      case "split":
        if (!inside(change.node)) return false;
        content.add(change.other);
        return true;
      case "merge":
      case "textInsert":
      case "textDelete":
        return inside(change.node);
      case "setTag":
        return inside(change.node) && !isTemplateTag(change.before) && !isTemplateTag(change.after);
      default:
        return isAnswer(change.node)
          ? change.path[0] !== "path"
          : inside(change.node) && !isTemplateTag(current.get(change.node)?.tag ?? "");
    }
  });
}
