import { ChangeBuilder } from "../core/builder.ts";
import type { NodeSpec } from "../core/builder.ts";
import { createAllocator } from "../core/table.ts";
import type { Table } from "../core/table.ts";
import type { TemplateSchema } from "./format.ts";
import { isolateRegion } from "./isolate.ts";
import type { OwnerReads } from "./owners.ts";
import { rewriteRegion } from "./rewrite.ts";

/** An isolated copy of a region, ready to insert into any document of the same format. */
export function copyRegion(
  source: Table,
  schema: TemplateSchema,
  newId: () => string,
  region: string,
  localize: readonly string[],
  owners: OwnerReads = new Map(),
): NodeSpec {
  // Isolate a draft first, so a copy never depends on what surrounded its source.
  const draft = new ChangeBuilder(source, { replica: "template-copy", seq: 1 });
  isolateRegion(draft, schema, createAllocator("template-copy/"), region, {
    localize,
    copying: true,
    owners,
  });
  return rewriteRegion(draft.current(), schema, newId, region);
}
