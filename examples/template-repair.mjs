import assert from "node:assert/strict";
import {
  Authority,
  Client,
  ROOT_ID,
  SequenceAllocator,
  captureActionGuards,
  contentReads,
  createAllocator,
  defineTemplateSchema,
  linkMatch,
  parseDocument,
  projectTemplate,
  proposeRepairs,
  repairMatch,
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

// A template, and a passage with other words, an extra remark and no signature.
const source = `<agreement id="a">
  <templateRegion id="r" name="payment"><p id="r1">Payment is due within <templateVariable id="v1" path="days" type="integer" /> days</p><p id="r2">Late payment adds interest every month</p><p id="r3">Signed by <templateVariable id="v2" path="name" /></p></templateRegion>
  <p id="p1">Payment is expected within 30 days</p>
  <p id="p2">(She pauses.)</p>
  <p id="p3">Late payment adds interest every month</p>
</agreement>`;
const table = toTable(value(parseDocument(source, stored)), createAllocator());
const [repair] = proposeRepairs(table, schema, [{ id: "payment", region: "r" }], {
  within: ROOT_ID,
}).repairs;

// Visible changes and proposed values are separate. Nothing has been written.
assert.deepEqual(
  repair.steps.map(({ id, kind, needs }) => [id, kind, needs]),
  [
    ["1", "wording", []],
    ["2", "extra", []],
    ["3", "missing", ["name"]],
  ],
);
assert.deepEqual([repair.values, repair.missing], [{ days: 30 }, ["name"]]);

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
const newId = createAllocator("new-");
const guarded = (ids) => ({
  policy: "example.repair/1",
  guards: captureActionGuards(
    authority.getTable(),
    contentReads(authority.getTable(), schema, [...ids, "r"]),
  ),
});

// Accept the wording first. The rest is checked again.
let rest;
client.transact((builder) => {
  [rest] = repairMatch(builder, schema, newId, repair, { accept: ["1"] }).repairs;
}, guarded(repair.rows));
submit();
assert.deepEqual(
  rest.steps.map(({ kind }) => kind),
  ["extra", "missing"],
);

// Accept the rest and convert in one undoable step.
const converted = client.transact((builder) => {
  const { matches } = repairMatch(builder, schema, newId, rest, { values: { name: "Ada" } });
  linkMatch(builder, schema, newId, matches[0]);
}, guarded(rest.rows));
submit();
const linked = authority.getTable();
assert.equal(projectTemplate(linked, schema).scopes.length, 2);
assert.ok(show(linked).includes("Signed by Ada"));
console.log(show(linked));

client.undo(converted.group);
submit();
const undone = show(authority.getTable());
assert.ok(undone.includes("Payment is due within 30 days"));
assert.ok(undone.includes("(She pauses.)"));
assert.equal(projectTemplate(authority.getTable(), schema).scopes.length, 1);
console.log("TEMPLATE_REPAIR_OK");
