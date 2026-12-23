import {
  ChangeBuilder,
  OwnerAuthor,
  createAllocator,
  readOwner,
  resolveOwners,
  tableAtRevision,
} from "../../src/index.ts";
import type {
  OwnerLookup,
  OwnerRead,
  OwnerReads,
  PinnedReference,
  Table,
  TemplateSchema,
} from "../../src/index.ts";
import { open, quote, room } from "./templates.ts";

/** An independent document that owns one name, one price and an unanswered city. */
export function directory(authorize?: Parameters<typeof room>[2]) {
  const { authority, join } = room(
    open(
      `<quote id="people"><row id="r" unit="hour" />
        <templateBinding id="b1" element="people" property="client" path="person.name" />
        <templateBinding id="b2" element="r" property="price" path="person.rate" />
        <templateBinding id="b3" element="r" property="contact" path="person.contact" />
        <templateAnswer id="a1" path="person.name">Ada Lovelace</templateAnswer>
        <templateAnswer id="a2" path="person.rate" value="30" />
      </quote>`,
      quote,
    ),
    quote,
    authorize,
  );
  const pin = (field: string, revision = authority.getRevision()): PinnedReference => ({
    document: "doc",
    epoch: "epoch",
    revision,
    field,
  });
  /** The host's endpoint for one reader. Only the JSON result leaves the owner. */
  const as =
    (mayRead: boolean): OwnerLookup =>
    (reference) => {
      const read = (): OwnerRead => {
        if (!mayRead) return { status: "denied" };
        const table = tableAtRevision(authority, reference);
        return table === undefined ? { status: "missing" } : readOwner(table, quote, reference);
      };
      return Promise.resolve(JSON.parse(JSON.stringify(read())) as OwnerRead);
    };
  return { authority, join, pin, as };
}

let drafts = 0;

/** Stage a sharing edit on a detached builder. */
export async function share(
  table: Table,
  schema: TemplateSchema,
  lookup: OwnerLookup,
  edit: (author: OwnerAuthor) => void,
  candidates: readonly PinnedReference[] = [],
): Promise<{ table: Table; reads: OwnerReads }> {
  const reads = await resolveOwners(table, lookup, candidates);
  const builder = new ChangeBuilder(table, { replica: "share", seq: ++drafts });
  edit(new OwnerAuthor(builder, schema, createAllocator(`share${drafts}-`), reads));
  return { table: builder.current(), reads };
}
