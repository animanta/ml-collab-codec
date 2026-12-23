import assert from "node:assert/strict";
import {
  Authority,
  ChangeBuilder,
  PinAuthor,
  TemplateAuthor,
  createAllocator,
  defineTemplateSchema,
  fromTable,
  listPins,
  parseDocument,
  projectTemplate,
  readStructure,
  resolveStructures,
  serializeDocument,
  tableAtRevision,
  templateValidator,
  toTable,
} from "ml-collab-codec";
import { component, join, object, submit, value } from "./lib/composition.mjs";

const schema = defineTemplateSchema({
  id: "agreement",
  version: "1",
  rootTag: "agreement",
  components: {
    agreement: component(object(), ["p"]),
    p: { ...component(object()), content: { mode: "mixed" } },
  },
});
const { stored } = schema;
const open = (source) => toTable(value(parseDocument(source, stored)), createAllocator());
const save = (table) => serializeDocument(fromTable(table, stored.id, stored.version), stored);
const text = (table) =>
  projectTemplate(table, schema)
    .root.content.map(({ content }) => content.map((item) => item.props?.path ?? item).join(""))
    .join(" / ");

// The library service. It alone holds the clause document, with an answer that stays there.
const clauses = Authority.create(
  "clauses",
  "2026",
  open(
    '<agreement id="c"><templateRegion id="payment"><p id="p">Due in <templateVariable id="v" path="days" type="integer" /> days</p></templateRegion><templateAnswer id="a" path="days" value="30" /></agreement>',
  ),
  {
    schema: stored,
    validators: [templateValidator(schema)],
    authorize: (actor) => actor === "lawyer",
  },
);
const readers = new Set(["writer"]);
function serve(actor, reference) {
  if (!readers.has(actor)) return { status: "denied" };
  const table = tableAtRevision(clauses, reference);
  return table === undefined ? { status: "missing" } : readStructure(table, schema, reference);
}
/** A client's transport. Only JSON crosses it. */
const lookupAs = (actor) => async (reference) =>
  JSON.parse(JSON.stringify(serve(actor, JSON.parse(JSON.stringify(reference)))));

let edits = 0;
async function reuse(table, lookup, candidates, edit) {
  const reads = await resolveStructures(table, lookup, candidates);
  const builder = new ChangeBuilder(table, { replica: "example", seq: ++edits });
  const result = edit(new PinAuthor(builder, schema, createAllocator(`p${edits}-`), reads));
  return { table: builder.current(), result };
}

// Use the clause twice at its current revision and fill each use on its own.
const pin = { document: "clauses", epoch: "2026", revision: 0, node: "payment" };
const empty = open('<agreement id="m" />');
const used = await reuse(empty, lookupAs("writer"), [pin], (author) => [
  author.insertUse("$root", 0, pin),
  author.insertUse("$root", 1, pin),
]);
const [first, second] = used.result;
assert.ok(!save(used.table).includes("30"));
const builder = new ChangeBuilder(used.table, { replica: "example", seq: ++edits });
new TemplateAuthor(builder, schema, createAllocator("answer-"))
  .setAnswer([first], "days", 14)
  .setAnswer([second], "days", 60);
const saved = save(builder.current());

// The lawyer edits the clause. The saved agreement opens offline and does not change.
const lawyer = join(clauses, "lawyer");
lawyer.transact((edit) => edit.textReplace(edit.read("p").children[0], 0, 3, "Payable"));
assert.equal(submit(clauses, lawyer).outcome, "applied");
const reopened = open(saved);
assert.equal(text(reopened), "Due in 14 days / Due in 60 days");

// Preview the newer revision for the first use. Its answer stays.
const next = { ...pin, revision: clauses.getRevision() };
const preview = await reuse(reopened, lookupAs("writer"), [next], (author) =>
  author.selectRevision(first, next),
);
assert.equal(text(preview.table), "Payable in 14 days / Due in 60 days");

// Check the sources. A reader without access to them still reads the agreement.
const status = async (actor) =>
  listPins(preview.table, await resolveStructures(preview.table, lookupAs(actor))).map(
    (item) => item.status,
  );
assert.deepEqual(await status("writer"), ["verified", "verified"]);
assert.deepEqual(await status("visitor"), ["denied", "denied"]);
await assert.rejects(
  reuse(reopened, lookupAs("visitor"), [next], (author) => author.insertUse("$root", 0, next)),
  /denied/,
);
console.log(save(preview.table));
console.log("PINNED_REGIONS_OK");
