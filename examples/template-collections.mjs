import assert from "node:assert/strict";
import {
  ChangeBuilder,
  CollectionAuthor,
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

// A price table and a delivery schedule show the same services in different layouts.
const text = { type: "string" };
const schema = defineTemplateSchema({
  id: "offer",
  version: "1",
  rootTag: "offer",
  components: {
    offer: component(object({}), ["prices", "schedule"]),
    prices: component(object({}), ["price"]),
    price: component(object({ service: text, amount: { type: "integer", minimum: 0 } })),
    schedule: component(object({}), ["delivery"]),
    delivery: component(object({ service: text, date: text })),
  },
});
const { stored } = schema;
const open = (source) => toTable(value(parseDocument(source, stored)), createAllocator());
const save = (table) => serializeDocument(fromTable(table, stored.id, stored.version), stored);

let previews = 0;
const newId = createAllocator("template-");
function stage(table, edit) {
  const builder = new ChangeBuilder(table, { replica: "example", seq: ++previews });
  edit(
    new TemplateAuthor(builder, schema, newId),
    new CollectionAuthor(builder, schema, newId),
    builder,
  );
  return builder.current();
}

const plain = open(
  '<offer id="o"><prices id="p"><price id="row" service="Service" amount="2" /></prices>' +
    '<schedule id="s"><delivery id="slot" service="Service" date="May" /></schedule></offer>',
);
let deliveries;
let review;
const offer = stage(plain, (author, collections) => {
  author.markProperty("row", "service", { path: "name" });
  author.markProperty("row", "amount", { path: "amount" });
  collections.repeat("row", "row", "services");
  author.markProperty("slot", "service", { path: "name" });
  author.markProperty("slot", "date", { path: "date" });
  deliveries = collections.repeat("slot", "slot", "services");
  collections.setOrder(deliveries, { descending: true });
  review = collections.insertItem([], "services", 1, { name: "Service", amount: 3, date: "June" });
});

/** The shown rows, always after a save and a fresh open. */
const shown = (table) =>
  projectTemplate(open(save(table)), schema).root.content.map(({ content }) =>
    content.map(({ props }) => Object.values(props).join(" ")),
  );
assert.deepEqual(shown(offer), [
  ["Service 2", "Service 3"],
  ["Service June", "Service May"],
]);

// The projected ID names the item, so an edit in either region finds its answer.
const [, schedule] = projectTemplate(offer, schema).root.content;
const instance = schedule.content[0].id.split("/").slice(0, -1);
assert.deepEqual(instance, [review]);
const renamed = stage(offer, (author) => author.setAnswer(instance, "name", "Review"));
const moved = stage(renamed, (_author, collections) => collections.moveItem(review, 0));
assert.deepEqual(shown(moved), [
  ["Review 3", "Service 2"],
  ["Service May", "Review June"],
]);

// A total in prose or in a row adds up the items, whichever places show them.
const priced = stage(moved, (author, _collections, builder) => {
  const total = { id: "sum", tag: "price", props: { service: "Total", amount: 5 } };
  builder.insertNode("p", 1, total);
  author.markProperty("sum", "amount", { path: "total" });
  author.compute("total", { sum: "services", of: { read: "amount" } });
});
assert.deepEqual(shown(priced)[0], ["Review 3", "Service 2", "Total 5"]);
const added = stage(priced, (_author, collections) =>
  collections.insertItem([], "services", 2, { name: "Audit", amount: 4, date: "July" }),
);
assert.deepEqual(shown(added)[0], ["Review 3", "Service 2", "Audit 4", "Total 9"]);
console.log(save(added));
console.log("TEMPLATE_COLLECTIONS_OK");
