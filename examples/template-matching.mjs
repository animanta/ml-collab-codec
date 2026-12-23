import assert from "node:assert/strict";
import {
  Authority,
  Client,
  ROOT_ID,
  SequenceAllocator,
  TemplateAuthor,
  captureActionGuards,
  contentReads,
  createAllocator,
  defineTemplateSchema,
  linkMatch,
  matchTemplates,
  parseDocument,
  projectTemplate,
  serializeDocument,
  templateValidator,
  toTable,
} from "ml-collab-codec";
import { component, object, value } from "./lib/composition.mjs";

const schema = defineTemplateSchema({
  id: "agreement",
  version: "1",
  rootTag: "agreement",
  components: {
    agreement: component(object(), ["p"]),
    p: { ...component(object()), content: { mode: "mixed" } },
  },
});
const { stored, host } = schema;
const show = (table) =>
  serializeDocument(
    { schemaId: host.id, schemaVersion: host.version, root: projectTemplate(table, schema).root },
    host,
  );

// A named region, a paragraph written by hand, and one that already contains a shared variable.
const source = `<agreement id="a">
  <p id="p1"><templateRegion id="r" name="payment">Due in <templateVariable id="v1" path="days" type="integer" /> days</templateRegion></p>
  <p id="p2">Deposit: Due in 30 days.</p>
  <p id="p3">Balance: Due in <templateVariable id="v2" path="terms.days" type="integer" /> days.</p>
  <p id="p4">Reminder after <templateVariable id="v3" path="terms.days" /> days</p>
</agreement>`;
const table = toTable(value(parseDocument(source, stored)), createAllocator());

const definitions = [{ id: "payment", region: "r" }];
const { matches } = matchTemplates(table, schema, definitions, { within: ROOT_ID });
assert.deepEqual(
  matches.map(({ start, values, inputs: [days] }) => [
    start.parent,
    values,
    days.state,
    days.variables.map(({ path }) => path),
  ]),
  [
    // Recovered from plain text. It is a proposal until someone accepts it.
    ["p2", { days: 30 }, "proposed", []],
    // The same place in the wording, held by a variable that nobody has answered.
    ["p3", {}, "unresolved", ["terms.days"]],
  ],
);

// Accepting is a separate, guarded and undoable step.
const authority = Authority.create("agreement", "epoch", table, {
  schema: stored,
  validators: [templateValidator(schema)],
});
const client = new Client({
  ...authority.scope(),
  actor: "alice",
  allocator: SequenceAllocator.ephemeral("alice"),
  table,
  revision: authority.getRevision(),
});
const submit = () => {
  const { transition, receipt } = authority.submit(client.nextRequest(), { actor: "alice" });
  if (transition !== undefined) client.receive(transition);
  client.receive(receipt);
  assert.equal(receipt.outcome, "applied");
};
const newId = createAllocator("link-");
const [deposit, balance] = matches;
for (const match of [deposit, balance]) {
  const current = authority.getTable();
  const reads = contentReads(current, schema, [...match.rows, "r"]);
  client.transact((builder) => linkMatch(builder, schema, newId, match), {
    policy: "example.link/1",
    guards: captureActionGuards(current, reads),
  });
  submit();
}
assert.equal(show(authority.getTable()).includes("Deposit: Due in 30 days."), true);

// The balance kept its connection, so one answer fills both places.
client.transact((builder) =>
  new TemplateAuthor(builder, schema, newId).setAnswer([], "terms.days", 45),
);
submit();
const filled = show(authority.getTable());
assert.ok(filled.includes("Balance: Due in 45 days."));
assert.ok(filled.includes("Reminder after 45 days"));
console.log(filled);
console.log("TEMPLATE_MATCHING_OK");
