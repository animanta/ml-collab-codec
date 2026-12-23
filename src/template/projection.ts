import { normalizeDocument } from "../core/document-check.ts";
import type { Table } from "../core/table.ts";
import { withoutHidden, withoutPlaceholders } from "./content.ts";
import { reject } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import { refuseCrossings } from "./isolation.ts";
import type { OwnerReads } from "./owners.ts";
import { checkPins } from "./pins.ts";
import { Projector } from "./project.ts";
import type { TemplateProjection } from "./project.ts";
import type { Resolver } from "./resolve.ts";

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
  // The definition may lie in a region that is still undecided.
  const undecided = scopes.some(({ conditions }) =>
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
