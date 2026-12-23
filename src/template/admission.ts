import type { Change } from "../core/change.ts";
import { subtreeIds } from "../core/change.ts";
import type { CandidateValidator } from "../core/invariants.ts";
import { publicId } from "../core/supplied.ts";
import type { SchemaProfile } from "../core/schema.ts";
import { ROOT_ID, TEXT_TAG } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import { componentHasRoles } from "../core/validate.ts";
import { sameValue, scalarText } from "./answers.ts";
import { readPath } from "../composition/native.ts";
import { TAGS, TemplateError, isTemplateTag } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import { evaluateTemplate } from "./projection.ts";
import type { Resolver } from "./resolve.ts";
import type { Resolved } from "./resolved.ts";
import { pathOf, prop } from "./rows.ts";
import { isIsolated } from "./isolation.ts";

/** What stays true of a document while edits only fill answers or touch plain content. */
interface Structure {
  readonly resolver: Resolver;
  readonly bound: ReadonlySet<string>;
  /** Scopes whose sites accept any value that satisfies the inferred contract. */
  readonly simple: Map<string, boolean>;
}

interface TemplateAdmission {
  readonly validate: CandidateValidator;
  /** Whole-document projections and single scope evaluations performed so far. */
  readonly counts: { readonly full: number; readonly scopes: number };
}

function touchedRows(change: Change): string[] {
  switch (change.kind) {
    case "nodeInsert":
    case "nodeDelete":
      return [...subtreeIds(change.subtree)];
    case "split":
    case "merge":
      return [change.node, change.other];
    default:
      return [change.node];
  }
}

function subtree(table: Table, id: string): string[] {
  const out = [id];
  for (const next of out) out.push(...(table.get(next)?.children ?? []));
  return out;
}

/**
 * Assumes that `before` was admitted. The quick paths only ever accept. Whatever they cannot
 * decide gets the complete projection, which also produces every diagnostic.
 */
class Admission {
  full = 0;
  scopes = 0;
  /** `undefined` records an admitted document without template elements. */
  private readonly known = new WeakMap<Table, Structure | undefined>();

  constructor(private readonly schema: TemplateSchema) {}

  check(candidate: Table, changes: readonly Change[], before: Table): string | null {
    if (this.known.has(candidate)) return null;
    if (this.known.has(before)) {
      const structure = this.known.get(before);
      const filled = this.filledScopes(candidate, changes, before, structure);
      if (filled !== undefined && this.refill(candidate, before, structure, filled)) {
        this.known.set(candidate, structure);
        return null;
      }
    }
    if (![...candidate.values()].some(({ tag }) => isTemplateTag(tag))) {
      this.known.set(candidate, undefined);
      return null;
    }
    this.full += 1;
    try {
      const { resolver } = evaluateTemplate(candidate, this.schema);
      this.known.set(candidate, {
        resolver,
        bound: resolver.reader.boundElements(),
        simple: new Map(),
      });
      return null;
    } catch (error) {
      if (error instanceof TemplateError) return error.message;
      throw error;
    }
  }

  /** Owners of edited answers, or undefined when an edit can affect more than answers. */
  private filledScopes(
    candidate: Table,
    changes: readonly Change[],
    before: Table,
    structure: Structure | undefined,
  ): Set<string> | undefined {
    const owners = new Set<string>();
    for (const change of changes) {
      // A new container type can change where the text of a variable is allowed.
      if (change.kind === "setTag") return undefined;
      const rows =
        change.kind === "nodeMove"
          ? [...subtree(before, change.node), ...subtree(candidate, change.node)]
          : touchedRows(change);
      for (const id of rows)
        for (const table of [before, candidate]) {
          const row = table.get(id);
          if (row === undefined) continue;
          const effect = this.effect(table, row, structure?.bound);
          if (effect === "structure") return undefined;
          if (effect !== "none") owners.add(effect.owner);
        }
    }
    return owners;
  }

  private effect(
    table: Table,
    row: TableNode,
    bound: ReadonlySet<string> | undefined,
  ): "none" | "structure" | { readonly owner: string } {
    const answer =
      row.tag === TAGS.answer
        ? row
        : row.tag === TEXT_TAG && row.parentId !== null
          ? table.get(row.parentId)
          : undefined;
    if (answer?.tag === TAGS.answer) {
      const { parentId } = answer;
      const owned =
        parentId === ROOT_ID ||
        table.get(parentId ?? "")?.tag === TAGS.use ||
        isIsolated(table.get(parentId ?? ""));
      // An owner inside an item's answer is reached only through that item.
      const around = parentId === null ? undefined : table.get(parentId);
      if (around !== undefined && insideItem(table, around)) return "structure";
      const plain = answer.children.every((id) => table.get(id)?.tag === TEXT_TAG);
      return plain && owned && parentId !== null ? { owner: parentId } : "structure";
    }
    if (row.tag !== TEXT_TAG) {
      const id = publicId(row) ?? "";
      // Projected IDs and keys contain a slash, so other names can never collide with them.
      if (
        isTemplateTag(row.tag) ||
        id.includes("/") ||
        bound?.has(id) === true ||
        componentHasRoles(this.schema.host, row.tag)
      )
        return "structure";
    }
    // Regions and answers can appear in several places. Their content is not plain.
    for (let up = row.parentId; up !== null;) {
      const parent = table.get(up);
      if (parent === undefined || isTemplateTag(parent.tag)) return "structure";
      up = parent.parentId;
    }
    return "none";
  }

  /** Evaluate the filled scopes and the linked uses connected to them. */
  private refill(
    table: Table,
    before: Table,
    structure: Structure | undefined,
    filled: ReadonlySet<string>,
  ): boolean {
    if (filled.size === 0) return true;
    if (structure === undefined) return false;
    const resolver = structure.resolver.over(structure.resolver.reader.over(table));
    const { reader } = resolver;
    // An answer that a condition reads can show or hide any region, also through a computed
    // value, so it is not a plain fill.
    const earlier = reader.hasExpressions()
      ? structure.resolver.over(structure.resolver.reader.over(before))
      : undefined;
    const steers = (id: string, now: Resolved, then: Resolved | undefined): boolean =>
      then !== undefined &&
      reader.steeringPaths(id).some((path) => {
        const [a, b] = [readPath(now.values, path), readPath(then.values, path)];
        return a === undefined || b === undefined ? a !== b : !sameValue(a, b);
      });
    const reaches = new Map<string, boolean>();
    const nested = (id: string): readonly TableNode[] => {
      const { uses, isolated } = reader.scope(id);
      return [...uses, ...isolated];
    };
    const below = (id: string): boolean => {
      const known = reaches.get(id);
      if (known !== undefined) return known;
      const inner = [...nested(id), ...reader.scope(id).repeats];
      const found = inner.some((owner) => filled.has(owner.id) || below(owner.id));
      reaches.set(id, found);
      return found;
    };
    const visit = (
      id: string,
      instance: readonly string[],
      outer?: Resolved,
      past?: Resolved,
      changed = false,
    ) => {
      const affected = filled.has(id) || (changed && reader.carriers(id).connections.length > 0);
      if (!affected && !below(id)) return true;
      const resolved = resolver.resolve(id, instance, outer);
      const previous = earlier?.resolve(id, instance, past);
      this.scopes += 1;
      if (affected && steers(id, resolved, previous)) return false;
      if (affected && !this.accepts(structure, id, table, resolved)) return false;
      // Items show an owner inside a repetition, or an input it shares, once each.
      const { repeats } = reader.scope(id);
      const repeated = repeats.some(
        (row) => below(row.id) || (affected && reader.carriers(row.id).connections.length > 0),
      );
      if (repeated) return false;
      return nested(id).every((owner): boolean =>
        visit(owner.id, [...instance, owner.id], resolved, previous, affected),
      );
    };
    try {
      return visit(ROOT_ID, []);
    } catch (error) {
      if (error instanceof TemplateError) return false;
      throw error;
    }
  }

  private accepts(structure: Structure, id: string, table: Table, scope: Resolved): boolean {
    const known = structure.simple.get(id) ?? this.isSimple(structure, id, table);
    structure.simple.set(id, known);
    return (
      known &&
      structure.resolver.reader.scope(id).variables.every((row) => {
        const input = scope.inputs.get(pathOf(row));
        return input?.value === undefined || scalarText(input.value) !== undefined;
      })
    );
  }

  /** Text sits directly in mixed host content, and no bound property has a wider effect. */
  private isSimple(structure: Structure, id: string, table: Table): boolean {
    const { host } = this.schema;
    const { variables, bindings } = structure.resolver.reader.scope(id);
    return (
      variables.every(({ parentId, props }) => {
        const parent = parentId === null ? undefined : table.get(parentId);
        const component = parent === undefined ? undefined : host.components[parent.tag];
        return component?.content.mode === "mixed" && props["type"] !== "content";
      }) &&
      bindings.every((row) => {
        const target = structure.resolver.reader.element(prop(row, "element"));
        return target === undefined || declares(host, target.tag, prop(row, "property"));
      })
    );
  }
}

function insideItem(table: Table, row: TableNode): boolean {
  for (let id = row.parentId; id !== null; id = table.get(id)?.parentId ?? null)
    if (table.get(id)?.tag === TAGS.item) return true;
  return false;
}

/** The property has its own schema, no reference role, and no limit on how many are present. */
function declares(host: SchemaProfile, tag: string, property: string): boolean {
  const standard = host.standardProps[tag];
  return (
    standard !== undefined &&
    host.components[tag]?.properties[property] !== undefined &&
    standard["minProperties"] === undefined &&
    standard["maxProperties"] === undefined &&
    !componentHasRoles(host, tag)
  );
}

export function createTemplateAdmission(schema: TemplateSchema): TemplateAdmission {
  const admission = new Admission(schema);
  return {
    validate: (candidate, changes, before) => admission.check(candidate, changes, before),
    get counts() {
      return { full: admission.full, scopes: admission.scopes };
    },
  };
}

/** Install beside the stored schema so direct edits meet the same rules as authored ones. */
export function templateValidator(schema: TemplateSchema): CandidateValidator {
  return createTemplateAdmission(schema).validate;
}
