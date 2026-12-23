import {
  ChangeBuilder,
  PinAuthor,
  createAllocator,
  readStructure,
  resolveStructures,
  tableAtRevision,
} from "../../src/index.ts";
import type {
  Authorizer,
  PinnedReference,
  StructureLookup,
  StructureRead,
  StructureReads,
  Table,
  TemplateSchema,
} from "../../src/index.ts";
import { room } from "./templates.ts";

/** A source document behind an endpoint. Only JSON leaves it. */
export function library(table: Table, schema: TemplateSchema, authorize?: Authorizer) {
  const { authority, join } = room(table, schema, authorize);
  const pin = (node: string, revision = authority.getRevision()): PinnedReference => ({
    document: "doc",
    epoch: "epoch",
    revision,
    node,
  });
  const as =
    (mayRead: boolean): StructureLookup =>
    (reference) => {
      const read = (): StructureRead => {
        if (!mayRead) return { status: "denied" };
        const at = tableAtRevision(authority, reference);
        return at === undefined ? { status: "missing" } : readStructure(at, schema, reference);
      };
      return Promise.resolve(JSON.parse(JSON.stringify(read())) as StructureRead);
    };
  return { authority, join, pin, as };
}

let drafts = 0;

/** Stage a reuse edit on a detached builder. */
export async function reuse(
  table: Table,
  schema: TemplateSchema,
  lookup: StructureLookup,
  candidates: readonly PinnedReference[],
  edit: (author: PinAuthor, builder: ChangeBuilder) => void,
): Promise<{ table: Table; reads: StructureReads }> {
  const reads = await resolveStructures(table, lookup, candidates);
  const builder = new ChangeBuilder(table, { replica: "reuse", seq: ++drafts });
  edit(new PinAuthor(builder, schema, createAllocator(`reuse${drafts}-`), reads), builder);
  return { table: builder.current(), reads };
}

/** The message of a refused edit. */
export async function failure(edit: Promise<unknown>): Promise<string> {
  try {
    await edit;
  } catch (error) {
    if (error instanceof Error) return error.message;
    throw error;
  }
  throw new Error("expected the edit to be refused");
}
