import assert from "node:assert/strict";
import {
  ChangeBuilder,
  ROOT_ID,
  TemplateAuthor,
  createAllocator,
  defineTemplateSchema,
  evaluateCondition,
  fromTable,
  parseDocument,
  projectTemplate,
  serializeDocument,
  toTable,
} from "ml-collab-codec";
import { component, object, value } from "./lib/composition.mjs";

// Prices are exact decimals and the currency is an ordinary field. Both are the host's choice.
const schema = defineTemplateSchema({
  id: "offer",
  version: "1",
  rootTag: "offer",
  components: {
    offer: component(object({ installation: { type: "string", enum: ["yes", "no"] } }), [
      "service",
    ]),
    service: component(
      object({
        units: { type: "integer", minimum: 0 },
        price: { type: "string", "x-decimal": true },
        currency: { type: "string", enum: ["EUR", "USD"] },
      }),
    ),
  },
});
const { stored } = schema;
const open = (source) => toTable(value(parseDocument(source, stored)), createAllocator());
const save = (table) => serializeDocument(fromTable(table, stored.id, stored.version), stored);

let previews = 0;
const newId = createAllocator("template-");
function stage(table, edit) {
  const builder = new ChangeBuilder(table, { replica: "example", seq: ++previews });
  edit(new TemplateAuthor(builder, schema, newId));
  return builder.current();
}

const plain = open(
  '<offer id="o" installation="yes"><service id="s" units="12" price="12.50" currency="EUR" /></offer>',
);
let use;
const offer = stage(plain, (author) => {
  author.markProperty("o", "installation", { path: "installation" });
  for (const name of ["units", "price", "currency"]) author.markProperty("s", name, { path: name });
  const region = author.nameRegion("s", "s", "service");
  author.setCondition(region, {
    all: [
      { equals: [{ read: "installation", from: "document" }, { value: "yes" }] },
      { atLeast: [{ read: "units" }, { value: 10 }] },
      { not: { equals: [{ read: "price" }, { value: "10.5" }] } },
      { equals: [{ read: "currency" }, { value: "EUR" }] },
    ],
  });
  use = author.insertUse(ROOT_ID, 1, region);
  author.setAnswer([use], "units", 10).setAnswer([use], "currency", "EUR");
});

/** The state of the repeated service, always after a save and a fresh open. */
const check = (table) => projectTemplate(open(save(table)), schema).scopes[1].conditions[0];
assert.deepEqual(check(offer).waitingFor, [{ instance: [use], path: "price" }]);
const priced = (price) => stage(offer, (author) => author.setAnswer([use], "price", price));
assert.equal(check(priced("10.50")).state, "unmet");
assert.equal(check(priced("10.51")).state, "met");
const off = stage(priced("10.51"), (author) => author.setAnswer([], "installation", "no"));
assert.deepEqual(projectTemplate(off, schema).root.content, []);
const again = stage(off, (author) => author.setAnswer([], "installation", "yes"));
assert.equal(projectTemplate(again, schema).root.content[1].props.price, "10.51");

const limit = { atMost: [{ read: "duration" }, { value: 15000 }] };
const measured = (fact) =>
  evaluateCondition(limit, () => ({ contract: { type: "integer" }, ...fact }));
assert.deepEqual(
  [{}, { value: 15000 }, { value: 15001 }].map((fact) => measured(fact).state),
  ["pending", "met", "unmet"],
);
console.log(save(again));
console.log("TEMPLATE_CONDITIONS_OK");
