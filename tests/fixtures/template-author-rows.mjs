/**
 * An author turns two existing rows into one collection by hand, on two host formats and through
 * the built package. The same plain document is then recognized by a known template, and both
 * ways give the same inputs. Follows docs/template-collections.md#adopt-rows-that-already-exist.
 *
 *   bun run build && node tests/fixtures/template-author-rows.mjs
 */
import assert from "node:assert/strict";
import { copyMatch, projectTemplate } from "ml-collab-codec";
import {
  author as pattern,
  document,
  hosts,
  offer,
  reopen,
  show,
  single,
  stage,
} from "./workflow-hosts.mjs";

const DESIGN = { name: "Design", amount: 200, month: "2027-05" };
const REVIEW = { name: "Review", amount: 300, month: "2027-04" };

/** What the author points at: word numbers in a sentence, or properties of a row. */
const extents = {
  letter: { price: { name: 0, amount: 2 }, delivery: { month: 1, name: 4 } },
  order: {
    price: { name: "service", amount: "amount" },
    delivery: { month: "month", name: "service" },
  },
};

/** Make one place of a row a variable. Its value is whatever the document says there. */
function mark({ author, builder }, element, extent, use) {
  if (typeof extent === "string") return author.markProperty(element, extent, use);
  // Earlier marks divide the sentence, so count the words over all of its runs.
  let words = 0;
  for (const run of builder.read(element).children)
    for (const { 0: word, index } of (builder.read(run).props.value ?? "").matchAll(/\S+/gu))
      if (words++ === extent)
        return author.markText({ run, from: index, to: index + word.length }, use);
  throw new Error(`${element} has no word ${extent}`);
}

/** Mark the last words first, so that the numbers of the others stay right. */
const fieldsOf = (row) =>
  Object.entries(row).sort(([, a], [, b]) => (typeof a === "number" ? b - a : 0));
const useOf = (path, field) => ({ path, ...(field === "amount" && { type: "integer" }) });

/** Take the values of a row that shows a further item, and remove the row. */
function take(schema, edit, element, row) {
  const { author, builder } = edit;
  for (const [field, extent] of fieldsOf(row))
    mark(edit, element, extent, useOf(`taken.${field}`, field));
  const [{ inputs }] = projectTemplate(builder.current(), schema).scopes;
  const values = {};
  for (const { path, value } of inputs)
    if (path.startsWith("taken.")) values[path.slice("taken.".length)] = value;
  for (const field of Object.keys(values)) author.setAnswer([], `taken.${field}`, undefined);
  for (const { id, tag, props } of [...builder.current().values()])
    if (tag === "templateBinding" && props.element === element) builder.deleteNode(id);
  builder.deleteNode(element);
  return values;
}

/**
 * The author says which rows show the same item: the first price and the second delivery, the
 * second price and the first delivery.
 */
function adopt(host, extent, plain) {
  let items;
  const table = stage(host, plain, (edit) => {
    const { author, builder, collections } = edit;
    for (const [field, at] of fieldsOf(extent.price))
      mark(edit, "t-price0", at, useOf(field, field));
    collections.repeat("t-price0", "t-price0", "services");
    const [first] = [...builder.current().values()].filter(({ tag }) => tag === "templateItem");
    const price = take(host.schema, edit, "t-price1", extent.price);
    const second = collections.insertItem([], "services", 1, price);
    const delivery = take(host.schema, edit, "t-delivery1", extent.delivery);
    author.setAnswer([first.id], "month", delivery.month);
    for (const [field, at] of fieldsOf(extent.delivery))
      mark(edit, "t-delivery0", at, useOf(field, field));
    const deliveries = collections.repeat("t-delivery0", "t-delivery0", "services", {
      item: second,
    });
    collections.setOrder(deliveries, { by: "month" });
    // Both rows of a pair have to name the same service.
    const { scopes } = projectTemplate(builder.current(), host.schema);
    const shown = scopes.find(({ instance }) => instance.at(-1) === first.id);
    assert.equal(delivery.name, shown.inputs.find(({ path }) => path === "name").value);
    items = [first.id, second];
  });
  return { table, items };
}

/** Values and types of the items in stored order. */
function servicesOf({ schema }, table) {
  const { scopes } = projectTemplate(table, schema);
  return scopes
    .filter(({ collection }) => collection === "services")
    .map(({ inputs }) =>
      Object.fromEntries(
        inputs.map(({ path, value, contract }) => [path, [contract.type, value]]).sort(),
      ),
    );
}

const found = Object.entries(hosts).map(([name, host]) => {
  // The schedule lists the deliveries by month, so in the reverse order of the prices.
  const plain = document(host, offer(host, "t", { items: [DESIGN, REVIEW] }));
  const { table, items } = adopt(host, extents[name], plain);
  assert.equal(show(host, table), show(host, plain));
  const services = servicesOf(host, table);

  const known = pattern(host, document(host, offer(host, "t", { items: [DESIGN] })), "t");
  const match = single(host, plain, known);
  assert.deepEqual(match.values.services, [DESIGN, REVIEW]);
  const accepted = stage(host, plain, ({ builder, newId }) =>
    copyMatch(builder, host.schema, newId, match),
  );
  assert.deepEqual(
    services.map((item) => Object.entries(item).map(([path, [, value]]) => [path, value])),
    match.values.services.map((item) => Object.entries(item).sort()),
  );
  assert.deepEqual(servicesOf(host, accepted), services);

  for (const again of [table, ...reopen(host, table)]) {
    assert.equal(show(host, again), show(host, plain));
    assert.deepEqual(servicesOf(host, again), services);
    // The ID of a shown row leads back to its item, so an edit works from either view.
    const { root } = projectTemplate(again, host.schema);
    const rowsOf = (id) => root.content.find((child) => child.id === id).content;
    const [prices, schedule] = [rowsOf("t-prices"), rowsOf("t-schedule")];
    for (const [row, index] of [
      [prices[0], 0],
      [prices[1], 1],
      [schedule[0], 1],
      [schedule[1], 0],
    ]) {
      const instance = row.id.split("/").slice(0, -1);
      assert.deepEqual(instance, [items[index]]);
      const edited = stage(host, again, ({ author }) =>
        author.setAnswer(instance, "name", "Audit"),
      );
      const changed = [DESIGN, REVIEW].map((item, at) =>
        at === index ? { ...item, name: "Audit" } : item,
      );
      assert.equal(
        show(host, edited),
        show(host, document(host, offer(host, "t", { items: changed }))),
      );
    }
  }
  return services;
});
assert.deepEqual(found[1], found[0]);
console.log("AUTHOR_ROWS_OK");
