import assert from "node:assert/strict";
import {
  ChangeBuilder,
  CollectionAuthor,
  ROOT_ID,
  TemplateAuthor,
  canonicalJson,
  createAllocator,
  decodeDocumentJson,
  defineTemplateSchema,
  fromTable,
  matchTemplates,
  parseDocument,
  projectTemplate,
  schemaValidator,
  serializeDocument,
  templateValidator,
  toTable,
} from "ml-collab-codec";
import { component, object, value } from "../../examples/lib/composition.mjs";

/**
 * One kind of offer in two host formats: a letter that is all prose, and an order whose rows hold
 * nothing but properties. Everything a scenario needs to know about a format is in this file.
 */
const text = { type: "string" };
const count = { type: "integer", minimum: 0 };
const prose = { ...component(object()), content: { mode: "mixed" } };

const letter = {
  schema: defineTemplateSchema({
    id: "letter",
    version: "1",
    rootTag: "letter",
    components: {
      letter: component(object(), ["p", "list"]),
      list: component(object(), ["li"]),
      li: prose,
      p: prose,
    },
  }),
  price: ({ name, amount }) => `${name} costs ${amount} EUR`,
  delivery: ({ name, month }) => `In ${month} we deliver ${name}`,
  parts: {
    prices: (id, rows) => `<list id="${id}">${rows}</list>`,
    schedule: (id, rows) => `<list id="${id}">${rows}</list>`,
    price: (id, item) => `<li id="${id}">${letter.price(item)}</li>`,
    delivery: (id, item) => `<li id="${id}">${letter.delivery(item)}</li>`,
    total: (id, total) => `<p id="${id}">Total: ${total} EUR</p>`,
    approval: (id) => `<p id="${id}">A director has approved this.</p>`,
    card: (id) => `<p id="${id}">Pay by card.</p>`,
    transfer: (id, iban) => `<p id="${id}">Pay by transfer to ${iban}.</p>`,
    terms: (id, days) => `<p id="${id}">Due in ${days} days</p>`,
    reminder: (id, days) => `<p id="${id}">Reminder after ${days} days</p>`,
  },
  approval: (id) => ({ id, tag: "p", children: ["A director has approved this."] }),
  transfer: (id, iban) => ({ id, tag: "p", children: [`Pay by transfer to ${iban}.`] }),
  /** Mark the words that show `current` in an element. */
  mark(author, builder, element, _property, current, use) {
    const run = builder
      .read(element)
      .children.find((id) => builder.read(id).props.value?.includes(current));
    const [before] = builder.read(run).props.value.split(current);
    const from = [...before].length;
    author.markText({ run, from, to: from + [...String(current)].length }, use);
  },
  /** Change fixed words of the total. */
  reword: (builder, element) => builder.textReplace(builder.read(element).children[0], 0, 5, "Sum"),
  reworded: /Sum/gu,
};

const order = {
  schema: defineTemplateSchema({
    id: "order",
    version: "1",
    rootTag: "order",
    components: {
      order: component(object(), [
        ...["prices", "schedule", "total", "approval", "card", "transfer", "terms", "reminder"],
      ]),
      prices: component(object(), ["price"]),
      price: component(object({ service: text, amount: count })),
      schedule: component(object(), ["delivery"]),
      delivery: component(object({ service: text, month: text })),
      total: component(object({ amount: count, unit: text })),
      approval: component(object({ by: text })),
      card: component(object()),
      transfer: component(object({ iban: text })),
      terms: component(object({ days: count })),
      reminder: component(object({ days: count })),
    },
  }),
  parts: {
    prices: (id, rows) => `<prices id="${id}">${rows}</prices>`,
    schedule: (id, rows) => `<schedule id="${id}">${rows}</schedule>`,
    price: (id, { name, amount }) => `<price id="${id}" service="${name}" amount="${amount}" />`,
    delivery: (id, { name, month }) => `<delivery id="${id}" service="${name}" month="${month}" />`,
    total: (id, total) => `<total id="${id}" amount="${total}" unit="EUR" />`,
    approval: (id) => `<approval id="${id}" by="director" />`,
    card: (id) => `<card id="${id}" />`,
    transfer: (id, iban) => `<transfer id="${id}" iban="${iban}" />`,
    terms: (id, days) => `<terms id="${id}" days="${days}" />`,
    reminder: (id, days) => `<reminder id="${id}" days="${days}" />`,
  },
  approval: (id) => ({ id, tag: "approval", props: { by: "director" } }),
  transfer: (id, iban) => ({ id, tag: "transfer", props: { iban } }),
  mark: (author, _builder, element, property, _current, use) =>
    author.markProperty(element, property, use),
  reword: (builder, element) => builder.set(element, "unit", "USD"),
  reworded: /USD/gu,
};

export const hosts = { letter, order };

/** Ordinary content without any template element. Every ID starts with `prefix`. */
export function offer({ parts }, prefix, content) {
  const { items, days = 30, payment = "card", iban = "DE1" } = content;
  const { schedule = byMonth(items), total = sum(items), approved = sum(items) > 1000 } = content;
  const id = (name) => `${prefix}-${name}`;
  const rows = (kind, list) => list.map((item, at) => parts[kind](id(`${kind}${at}`), item));
  return [
    parts.prices(id("prices"), rows("price", items).join("")),
    parts.schedule(id("schedule"), rows("delivery", schedule).join("")),
    parts.total(id("total"), total),
    ...(approved ? [parts.approval(id("approval"))] : []),
    payment === "card" ? parts.card(id("card")) : parts.transfer(id("transfer"), iban),
    parts.terms(id("terms"), days),
    parts.reminder(id("reminder"), days),
  ].join("");
}
const sum = (items) => items.reduce((total, { amount }) => total + amount, 0);
const byMonth = (items) => [...items].sort((a, b) => (a.month < b.month ? -1 : 1));

/**
 * Turn an ordinary offer with one service into a template, by marking what it already says. The
 * first price stands for every price, and the region gets the total, the limit and the choice.
 */
export function author(host, table, prefix) {
  const id = (name) => `${prefix}-${name}`;
  const amount = { path: "amount", type: "integer", contract: { minimum: 0 } };
  const days = { path: "terms.days", type: "integer", contract: { minimum: 0 } };
  let region;
  const marked = stage(host, table, ({ builder, author, collections }) => {
    const mark = (element, property, current, use) =>
      host.mark(author, builder, id(element), property, current, use);
    mark("price0", "service", "Design", { path: "name" });
    mark("price0", "amount", "200", amount);
    collections.repeat(id("price0"), id("price0"), "services");
    mark("delivery0", "month", "2027-05", { path: "month" });
    mark("delivery0", "service", "Design", { path: "name" });
    const deliveries = collections.repeat(id("delivery0"), id("delivery0"), "services");
    collections.setOrder(deliveries, { by: "month" });

    const at = builder.position(id("card")).index;
    builder.insertNode(ROOT_ID, at, host.approval(id("approval")));
    builder.insertNode(ROOT_ID, at + 2, host.transfer(id("transfer"), "DE1"));
    mark("transfer", "iban", "DE1", { path: "iban" });
    const approval = author.nameRegion(id("approval"), id("approval"));
    const alternatives = ["card", "transfer"].map((option) => ({
      region: author.nameRegion(id(option), id(option)),
      option,
    }));
    author.createChoice(alternatives, { path: "payment", select: "one" });
    author.setAnswer([], "payment", "card");

    mark("terms", "days", "30", days);
    mark("reminder", "days", "30", days);
    mark("total", "amount", "200", { path: "total", type: "integer" });
    region = author.nameRegion(id("prices"), id("reminder"), "offer");
    author.compute("total", { sum: "services", of: { read: "amount" } }, region);
    author.setCondition(approval, { greater: [{ read: "total" }, { value: 1000 }] });
  });
  return { table: marked, region };
}

export const open = ({ schema }, source) =>
  toTable(value(parseDocument(source, schema.stored)), createAllocator());
export const document = (host, ...offers) => {
  const { rootTag } = host.schema.host;
  return open(host, `<${rootTag} id="doc">${offers.join("")}</${rootTag}>`);
};
const model = (table, { stored }) => fromTable(table, stored.id, stored.version);
export const save = ({ schema }, table) => serializeDocument(model(table, schema), schema.stored);
/** Everything a document stores, whatever the order of its properties. */
export const stored = ({ schema }, table) => canonicalJson(model(table, schema));
/** The same document from tagged source and from JSON. */
export const reopen = (host, table) => [
  open(host, save(host, table)),
  toTable(
    value(
      decodeDocumentJson(JSON.parse(JSON.stringify(model(table, host.schema))), host.schema.stored),
    ),
    createAllocator(),
  ),
];
/** What a reader sees, without identities. */
export function show({ schema }, table, owners) {
  const { host } = schema;
  const { root } = projectTemplate(table, schema, owners);
  const source = serializeDocument({ schemaId: host.id, schemaVersion: host.version, root }, host);
  return source.replace(/ id="[^"]*"/gu, "");
}

let drafts = 0;
/** Edit a detached draft and check it as an authority would. */
export function stage({ schema }, table, edit) {
  const builder = new ChangeBuilder(table, { replica: "draft", seq: ++drafts });
  edit(tools(schema, builder, `d${drafts}-`));
  const after = builder.current();
  for (const check of [schemaValidator(schema.stored), templateValidator(schema)])
    assert.equal(check(after, builder.changes, table), null);
  return after;
}
export function tools(schema, builder, prefix) {
  const newId = createAllocator(prefix);
  return {
    builder,
    newId,
    author: new TemplateAuthor(builder, schema, newId),
    collections: new CollectionAuthor(builder, schema, newId),
  };
}

export const everywhere = { within: ROOT_ID };
export const search = ({ schema }, table, definition, options) =>
  matchTemplates(table, schema, [{ id: "offer", ...definition }], everywhere, options);
/** The only match, found by a complete search. */
export function single(host, table, definition, options) {
  const { matches, mismatches, exhausted } = search(host, table, definition, options);
  assert.equal(exhausted, undefined);
  assert.equal(matches.length, 1, JSON.stringify(mismatches));
  return matches[0];
}
export function inputOf({ schema }, table, instance, path, owners) {
  const { scopes } = projectTemplate(table, schema, owners);
  const scope = scopes.find((candidate) => candidate.instance.join("/") === instance.join("/"));
  return scope?.inputs.find((input) => input.path === path);
}
