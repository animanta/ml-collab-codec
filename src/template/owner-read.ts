import { applyChanges } from "../core/apply.ts";
import type { Authority } from "../core/authority.ts";
import { invertChanges } from "../core/change.ts";
import type { Table } from "../core/table.ts";
import type { TemplateSchema } from "./format.ts";
import type { OwnerRead, PinnedReference } from "./owners.ts";
import { projectTemplate } from "./projection.ts";

/**
 * The document at the exact revision of a reference, or undefined when this history cannot
 * recover it. Pruned revisions need a snapshot that the host kept.
 */
export function tableAtRevision(
  authority: Authority,
  { document, epoch, revision }: PinnedReference,
): Table | undefined {
  const { documentId, historyEpoch } = authority.scope();
  if (document !== documentId || epoch !== historyEpoch) return undefined;
  const later = authority.transitionsSince(revision);
  return later?.reduceRight(
    (table, { changes }) => applyChanges(table, invertChanges(changes)),
    authority.getTable(),
  );
}

/**
 * Read one answer from the owner document. Run this where the owner is stored, after
 * authorizing the reader for the reference, and return only the result.
 */
export function readOwner(
  table: Table,
  schema: TemplateSchema,
  { node, field }: PinnedReference,
): OwnerRead {
  const records = projectTemplate(table, schema).scopes.filter(
    ({ instance }) => instance.join("/") === (node ?? ""),
  );
  const [record] = records;
  const input = record?.inputs.find(({ path }) => path === field);
  // Document content has no JSON value that another document could hold.
  if (record === undefined || records.length > 1 || input?.contract === undefined)
    return { status: "missing" };
  if (input.owners !== undefined) return { status: "elsewhere" };
  const { value, state, contract } = input;
  const type = contract["type"];
  return {
    status: "read",
    ...(value === undefined || state === "unanswered" ? {} : { value }),
    ...(typeof type === "string" ? { type } : {}),
    instance: record.instance,
    ...(record.region === undefined ? {} : { region: record.region }),
  };
}
