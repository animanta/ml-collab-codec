import assert from "node:assert/strict";
import {
  Authority,
  ChangeBuilder,
  OwnerAuthor,
  TemplateAuthor,
  createAllocator,
  defineTemplateSchema,
  fromTable,
  parseDocument,
  projectTemplate,
  readOwner,
  resolveOwners,
  serializeDocument,
  tableAtRevision,
  templateValidator,
  toTable,
} from "ml-collab-codec";
import { component, join, object, submit, value } from "./lib/composition.mjs";

const letters = defineTemplateSchema({
  id: "letter",
  version: "1",
  rootTag: "letter",
  components: {
    letter: component(object(), ["p"]),
    p: { ...component(object()), content: { mode: "mixed" } },
  },
});
const people = defineTemplateSchema({
  id: "person",
  version: "1",
  rootTag: "person",
  components: { person: component(object({ name: { type: "string" } }), []) },
});
const open = (source, { stored }) =>
  toTable(value(parseDocument(source, stored)), createAllocator());
const save = (table, { stored }) =>
  serializeDocument(fromTable(table, stored.id, stored.version), stored);

// The owner service. It alone holds the person document and decides who may read an answer.
const person = Authority.create(
  "people/ada",
  "2026",
  open(
    '<person id="a"><templateBinding id="b" element="a" property="name" path="name" /><templateAnswer id="n" path="name">Ada Lovelace</templateAnswer></person>',
    people,
  ),
  {
    schema: people.stored,
    validators: [templateValidator(people)],
    authorize: (actor) => actor === "registrar",
  },
);
const readers = new Set(["writer"]);
function serve(actor, reference) {
  if (!readers.has(actor)) return { status: "denied" };
  const table = tableAtRevision(person, reference);
  return table === undefined ? { status: "missing" } : readOwner(table, people, reference);
}
/** A client's transport. Only JSON crosses it. */
const lookupAs = (actor) => async (reference) =>
  JSON.parse(JSON.stringify(serve(actor, JSON.parse(JSON.stringify(reference)))));

let edits = 0;
async function stage(table, lookup, candidates, edit) {
  const owners = await resolveOwners(table, lookup, candidates);
  const builder = new ChangeBuilder(table, { replica: "example", seq: ++edits });
  const result = edit(new OwnerAuthor(builder, letters, createAllocator(`o${edits}-`), owners));
  return { table: builder.current(), owners, result };
}

// A writer links the name in a letter to the owner's current revision.
const pin = { document: "people/ada", epoch: "2026", revision: 0, field: "name" };
const letter = open(
  '<letter id="l"><p id="p">Dear <templateVariable id="v" path="recipient" /></p></letter>',
  letters,
);
const linked = await stage(letter, lookupAs("writer"), [pin], (author) =>
  author.link([], "recipient", pin),
);
const source = save(linked.table, letters);
assert.ok(!source.includes("Ada"));

// The registrar renames the person at the owner. Nobody else may.
function rename(actor, name) {
  const client = join(person, actor);
  client.transact((builder) =>
    new TemplateAuthor(builder, people, createAllocator("n")).setAnswer([], "name", name),
  );
  return submit(person, client).outcome;
}
assert.equal(rename("writer", "Ada K."), "rejected");
assert.equal(rename("registrar", "Ada King"), "applied");

// A fresh session needs only the saved letter and a lookup for its own reader.
const fresh = open(source, letters);
const read = async (table, actor) =>
  projectTemplate(table, letters, await resolveOwners(table, lookupAs(actor))).scopes[0].inputs[0];
assert.equal((await read(fresh, "writer")).value, "Ada Lovelace");
const hidden = await read(fresh, "visitor");
assert.deepEqual([hidden.state, hidden.owners[0].status], ["unavailable", "denied"]);

// Preview the newer revision, then keep the draft or drop it.
const next = { ...pin, revision: person.getRevision() };
const preview = await stage(fresh, lookupAs("writer"), [next], (author) =>
  author.selectRevision(linked.result, next),
);
assert.equal((await read(preview.table, "writer")).value, "Ada King");
assert.equal((await read(fresh, "writer")).value, "Ada Lovelace");
console.log(save(preview.table, letters));
console.log("SHARED_VALUES_OK");
