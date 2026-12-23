import assert from "node:assert/strict";
import {
  ChangeBuilder,
  TemplateAuthor,
  createAllocator,
  defineTemplateSchema,
  fromTable,
  parseDocument,
  projectTemplate,
  serializeDocument,
  toTable,
} from "ml-collab-codec";
import { component, object, value } from "./lib/composition.mjs";

const prose = { identity: "stable", props: { type: "object" }, content: { mode: "mixed" } };
const schema = defineTemplateSchema({
  id: "offer",
  version: "1",
  rootTag: "offer",
  components: {
    offer: component(object(), ["service", "p"]),
    service: component(
      object({ name: { type: "string" }, price: { type: "string", "x-decimal": true } }),
    ),
    p: prose,
  },
});
const { host, stored } = schema;
const open = (source) => toTable(value(parseDocument(source, stored)), createAllocator());
const save = (table) => serializeDocument(fromTable(table, stored.id, stored.version), stored);

let previews = 0;
const newId = createAllocator("template-");
function stage(table, edit) {
  const builder = new ChangeBuilder(table, { replica: "example", seq: ++previews });
  edit(new TemplateAuthor(builder, schema, newId), table);
  return builder.current();
}

const plain = open(`<offer id="o">
  <service id="audit" name="Audit" price="100.00" />
  <service id="support" name="Support" price="19.90" />
  <p id="sum">Total 142.68</p>
  <p id="card">Pay by card</p>
  <p id="bank">Pay by transfer</p>
</offer>`);

const offer = stage(plain, (author, table) => {
  // The words "142.68" become the total. It has to equal what the expression gives.
  const [run] = table.get("sum").children;
  author.markText({ run, from: 6, to: 12 }, { path: "total" });
  author.markProperty("audit", "price", { path: "audit" });
  author.markProperty("support", "price", { path: "support" });
  author.createChoice([{ region: author.nameRegion("support", "support"), option: "support" }], {
    path: "extras",
    select: "many",
  });
  author.createChoice(
    [
      { region: author.nameRegion("card", "card"), option: "card" },
      { region: author.nameRegion("bank", "bank"), option: "transfer" },
    ],
    { path: "payment", select: "one" },
  );
  author.setAnswer([], "extras.support", true).setAnswer([], "payment", "card");
  const net = {
    add: [
      { read: "audit" },
      { if: [{ read: "extras.support" }, { read: "support" }, { value: 0 }] },
    ],
  };
  author.compute("total", {
    round: { multiply: [net, { value: "1.19" }] },
    scale: 2,
    mode: "halfUp",
  });
});

/** The projected offer, always after a save and a fresh open. */
const project = (table) => projectTemplate(open(save(table)), schema);
const text = (table) =>
  serializeDocument(
    { schemaId: host.id, schemaVersion: host.version, root: project(table).root },
    host,
  );
const input = (table, path) => project(table).scopes[0].inputs.find((item) => item.path === path);

// 119.90 × 1.19 is 142.681, rounded only because the expression says so.
assert.equal(input(offer, "total").value, "142.68");
assert.match(text(offer), /Pay by card/);

const less = stage(offer, (author) =>
  author.setAnswer([], "extras.support", false).setAnswer([], "payment", "transfer"),
);
assert.doesNotMatch(text(less), /Support|card/);
assert.match(text(less), /Total 119\.00/);
// The price of the service that is left out stays stored.
assert.equal(input(less, "support").value, "19.90");
assert.equal(input(less, "support").dormant, true);

const unpriced = stage(less, (author) => author.setAnswer([], "audit", undefined));
assert.equal(project(unpriced).complete, false);
assert.deepEqual(input(unpriced, "total").computed.waitingFor, [{ instance: [], path: "audit" }]);

const back = stage(less, (author) =>
  author.setAnswer([], "extras.support", true).setAnswer([], "payment", "card"),
);
assert.equal(text(back), text(offer));
console.log(save(back));
console.log("TEMPLATE_CHOICES_OK");
