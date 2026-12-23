import assert from "node:assert/strict";
import {
  ChangeBuilder,
  ROOT_ID,
  TemplateAuthor,
  copyMatch,
  createAllocator,
  defineTemplateSchema,
  matchTemplates,
  parseDocument,
  projectTemplate,
  proposeRepairs,
  repairMatch,
  toTable,
} from "ml-collab-codec";
import { component, object, value } from "./lib/composition.mjs";

const text = { type: "string" };
const schema = defineTemplateSchema({
  id: "offer",
  version: "1",
  rootTag: "offer",
  components: {
    offer: component(object({}), ["prices", "schedule", "note"]),
    prices: component(object({}), ["price"]),
    price: component(object({ service: text, amount: { type: "integer", minimum: 0 } })),
    schedule: component(object({}), ["delivery"]),
    delivery: component(object({ service: text, month: text })),
    note: component(object({ kind: text })),
  },
});
const open = (source) => toTable(value(parseDocument(source, schema.stored)), createAllocator());
const json = (properties) =>
  `<script type="application/json">${JSON.stringify(properties)}</script>`;

// The template shows one collection twice and asks for approval of a large deposit.
const library = open(
  '<offer id="l"><templateRegion id="r"><prices id="p"><templateRepeat id="m" over="services">' +
    '<price id="row" /><templateBinding id="b1" element="row" property="service" path="name" />' +
    '<templateBinding id="b2" element="row" property="amount" path="amount" /></templateRepeat></prices>' +
    `<schedule id="s"><templateRepeat id="n" over="services">${json({ orderBy: "month" })}` +
    '<delivery id="slot" /><templateBinding id="b3" element="slot" property="service" path="name" />' +
    '<templateBinding id="b4" element="slot" property="month" path="month" /></templateRepeat></schedule>' +
    `<templateRegion id="w">${json({ when: { greater: [{ read: "deposit", type: "integer" }, { value: 10_000 }] } })}` +
    '<note id="q" kind="approval" /></templateRegion><note id="end" kind="end" /></templateRegion></offer>',
);

// Somebody wrote the same kind of document by hand. No row has a key.
const written = open(
  '<offer id="o"><prices id="p1"><price id="x1" service="Review" amount="300" />' +
    '<price id="x2" service="Design" amount="200" /></prices>' +
    '<schedule id="s1"><delivery id="y1" service="Design" month="2027-04" />' +
    '<delivery id="y2" service="Review" month="2027-05" /></schedule><note id="z" kind="end" /></offer>',
);
const definition = { id: "offer", table: library, region: "r" };
const {
  matches: [match],
} = matchTemplates(written, schema, [definition], { within: ROOT_ID });
assert.deepEqual(match.values, {
  services: [
    { name: "Review", amount: 300, month: "2027-05" },
    { name: "Design", amount: 200, month: "2027-04" },
  ],
});
// Both places list the services in another order. The name shows which rows belong together.
const services = match.inputs.find(({ path }) => path === "services");
assert.deepEqual(
  services.items.map(({ places }) => places.map(({ rows, evidence }) => [...rows, ...evidence])),
  [
    [["x1"], ["y2", { kind: "value", path: "name", value: "Review" }]],
    [["x2"], ["y1", { kind: "value", path: "name", value: "Design" }]],
  ],
);
// There is no approval note, so the deposit is at most 10,000. Nothing says how much it is.
assert.deepEqual(match.conditions, [
  { template: "w", shown: false, state: "pending", waitingFor: ["deposit"] },
]);
assert.deepEqual(match.missing, ["deposit"]);

let steps = 0;
const newId = createAllocator("new-");
function stage(table, edit) {
  const builder = new ChangeBuilder(table, { replica: "example", seq: ++steps });
  edit(builder);
  return builder.current();
}

// A template without that condition can be accepted. Its items then feed both places.
const plain = stage(library, (builder) => builder.deleteNode("w"));
const [ready] = matchTemplates(written, schema, [{ ...definition, table: plain }], {
  within: ROOT_ID,
}).matches;
let copy;
const accepted = stage(written, (builder) => {
  copy = copyMatch(builder, schema, newId, ready).id;
});
const [review] = projectTemplate(accepted, schema).scopes.filter(({ collection }) => collection);
const renamed = stage(accepted, (builder) =>
  new TemplateAuthor(builder, schema, newId).setAnswer(review.instance, "name", "Final review"),
);
assert.equal(review.instance[0], copy);
assert.equal(JSON.stringify(projectTemplate(renamed, schema).root).split("Final review").length, 3);

// Somebody forgot one delivery. The price table says which one, but not when it is due.
const short = stage(written, (builder) => builder.deleteNode("y2"));
const { repairs } = proposeRepairs(short, schema, [definition], { within: ROOT_ID });
const [repair] = repairs;
assert.equal(repairs.length, 1);
assert.deepEqual(
  repair.steps.map(({ kind, item, needs, at }) => ({ kind, item, needs, at })),
  [{ kind: "missing", item: [0], needs: ["services.month"], at: { parent: "s1", index: 1 } }],
);
let result;
const complete = stage(short, (builder) => {
  result = repairMatch(builder, schema, newId, repair, { items: { 1: { month: "2027-05" } } });
});
assert.equal(result.matches[0].fit, "exact");
const added = complete.get("s1").children.map((id) => complete.get(id).props);
assert.deepEqual(added, [
  { service: "Design", month: "2027-04" },
  { service: "Review", month: "2027-05" },
]);
console.log("TEMPLATE_ROWS_OK");
