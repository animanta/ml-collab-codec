import { normalizeDocument } from "../core/document-check.ts";
import type { Table } from "../core/table.ts";
import type { ComponentNode, ContentItem } from "../core/types.ts";
import { withoutHidden, withoutPlaceholders } from "./content.ts";
import { reject } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import { refuseCrossings } from "./isolation.ts";
import type { OwnerReads } from "./owners.ts";
import { checkPins } from "./pins.ts";
import { Projector } from "./project.ts";
import type { Resolver } from "./resolve.ts";
import type { TemplateCondition, TemplateInput } from "./resolved.ts";

export interface TemplateScope {
  /** Linked uses, isolated regions and collection items, outermost first. Empty for the document itself. */
  readonly instance: readonly string[];
  readonly region?: string;
  /** Path of the collection that holds the item. */
  readonly collection?: string;
  readonly inputs: readonly TemplateInput[];
  /** Answers and connections whose path has no use left. They stay until removed. */
  readonly unused: readonly string[];
  /** Conditions of the regions in this scope, in document order. */
  readonly conditions: readonly TemplateCondition[];
  /** The scope lies in a region that is left out, or no repetition shows the item. */
  readonly dormant: boolean;
  /** Projected content of the scope. For an item, from every repetition that shows it. */
  readonly content?: readonly ContentItem[];
}

export interface TemplateProjection {
  /**
   * Host content. An unanswered variable stays in place as a `templateVariable` node, and a
   * region whose condition is pending as an empty `templateRegion` node. A repetition whose
   * collection was never supplied leaves an empty `templateRepeat` node.
   */
  readonly root: ComponentNode;
  readonly complete: boolean;
  /** The document's own scope first, then the others in document order. */
  readonly scopes: readonly TemplateScope[];
  /** Bindings whose element was deleted. */
  readonly detached: readonly string[];
}
/**
 * Infer every scope's inputs and project the document from one snapshot. Nothing is written.
 * Supplied content always has to satisfy the host schema. A missing answer only makes the
 * result incomplete, and so does an answer of another document that `owners` does not supply.
 */
export function projectTemplate(
  table: Table,
  schema: TemplateSchema,
  owners?: OwnerReads,
): TemplateProjection {
  return evaluateTemplate(table, schema, owners).projection;
}

/**
 * The scopes of a staged edit whose answers are not written yet, so the projected content may
 * still break host rules. The author checks the finished edit.
 */
export function stagedScopes(
  table: Table,
  schema: TemplateSchema,
  owners: OwnerReads = new Map(),
): readonly TemplateScope[] {
  const projector = new Projector(table, schema.host, owners);
  projector.document();
  return projector.scopes();
}

export function evaluateTemplate(
  table: Table,
  schema: TemplateSchema,
  owners: OwnerReads = new Map(),
): { readonly projection: TemplateProjection; readonly resolver: Resolver } {
  const projector = new Projector(table, schema.host, owners);
  refuseCrossings(projector.resolver.reader.crossings);
  checkPins(table, schema);
  const built = projector.document();
  refuseCrossings(projector.keyCrossings(built));
  const root = { ...built, content: withoutHidden(built.content ?? []) };
  const { diagnostics } = normalizeDocument(
    withoutPlaceholders(root),
    schema.host,
    projector.absent,
  );
  const scopes = projector.scopes();
  // The definition may lie in a region or repetition that is still undecided.
  const undecided =
    projector.unsupplied ||
    scopes.some(({ conditions }) =>
      conditions.some(({ state, dormant }) => state === "pending" && !dormant),
    );
  const first = diagnostics.find(({ code }) => !undecided || code !== "danglingReference");
  if (first !== undefined) reject(first.path, `projected document: ${first.message}`);
  const projection = {
    root,
    complete: !undecided && projector.answered(),
    scopes,
    detached: projector.resolver.reader.detachedBindings().map(({ id }) => id),
  };
  return { projection, resolver: projector.resolver };
}
