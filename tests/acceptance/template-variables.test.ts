import { expect, test } from "bun:test";
import { ensureFreshBuild, root } from "../support/built.ts";
import { parseDocument, projectTemplate } from "../../src/index.ts";
import type { Table, TemplateAuthor } from "../../src/index.ts";
import {
  contract,
  draft,
  inputs,
  open,
  quote,
  reopened,
  room,
  run,
  save,
  shown,
  sites,
} from "../support/templates.ts";

const plain =
  '<contract id="c"><p id="p">Due in 30 days</p><p id="q">Bring 30 chairs</p><deadline id="d" days="30" /></contract>';

const markText = (table: Table) => (author: TemplateAuthor) =>
  author.markText(
    { run: run(table, "p"), from: 7, to: 9 },
    { path: "terms.days", type: "integer" },
  );
const markProperty = (author: TemplateAuthor) =>
  author.markProperty("d", "days", { path: "terms.days" });

function bothOrders(): Table[] {
  const base = open(plain, contract);
  const textFirst = draft(base, contract, markText(base), "a");
  const propertyFirst = draft(base, contract, markProperty, "a");
  return [
    draft(textFirst, contract, markProperty, "b"),
    draft(propertyFirst, contract, markText(propertyFirst), "b"),
  ];
}

test("T01 One value in text and a required property is one input in either authoring order", () => {
  for (const marked of bothOrders()) {
    expect(inputs(marked, contract)).toEqual({ "terms.days": ["answered", 30] });
    const projection = projectTemplate(marked, contract);
    expect(projection.complete).toBe(true);
    // The visible document is unchanged and equal values elsewhere stay independent.
    expect(shown(projection, contract)).toBe(plain);
    expect(projection.scopes[0]?.inputs[0]?.sites).toHaveLength(2);
    expect(projection.scopes[0]?.inputs[0]?.contract).toEqual({ type: "integer", minimum: 0 });
    expect([...marked.values()].filter(({ tag }) => tag === "templateAnswer")).toHaveLength(1);
    expect(marked.get("d")?.props["days"]).toBeUndefined();
  }
});

test("T01 Another value previews without a write, then saves and reopens from source and JSON", () => {
  for (const marked of bothOrders()) {
    const before = save(marked, contract);
    const preview = draft(marked, contract, (author) => author.setAnswer([], "terms.days", 45));
    const expected = plain.replace("Due in 30", "Due in 45").replace('days="30"', 'days="45"');
    expect(shown(projectTemplate(preview, contract), contract)).toBe(expected);
    expect(save(marked, contract)).toBe(before);
    for (const table of reopened(preview, contract)) {
      expect(shown(projectTemplate(table, contract), contract)).toBe(expected);
      expect(inputs(table, contract)).toEqual({ "terms.days": ["answered", 45] });
    }
  }
});

test("T01 Only an explicit binding lets a required property stay empty", () => {
  expect(parseDocument('<contract id="c"><deadline id="d" /></contract>', contract.stored).ok).toBe(
    false,
  );
  const [marked] = bothOrders();
  if (marked === undefined) throw new Error("expected a document");
  const empty = draft(marked, contract, (author) => author.setAnswer([], "terms.days", undefined));
  for (const table of [empty, ...reopened(empty, contract)]) {
    const projection = projectTemplate(table, contract);
    expect(projection.complete).toBe(false);
    expect(inputs(table, contract)).toEqual({ "terms.days": "unanswered" });
  }
  const binding = [...empty.values()].find(({ tag }) => tag === "templateBinding");
  expect(() =>
    draft(empty, contract, (_author, builder) => builder.deleteNode(binding?.id ?? "")),
  ).toThrow('"days" is required');
  // A bound property takes no value from the host's default.
  const optional = open(
    '<contract id="c"><deadline id="d" days="1" grace="5" /></contract>',
    contract,
  );
  const cleared = draft(optional, contract, (author) => {
    author.markProperty("d", "grace", { path: "grace" });
    author.setAnswer([], "grace", undefined);
  });
  expect(inputs(cleared, contract)).toEqual({ grace: "unanswered" });
  expect(projectTemplate(cleared, contract).complete).toBe(true);
});

test("T01 Conflicting declarations and values name both sites", () => {
  const [marked] = bothOrders();
  if (marked === undefined) throw new Error("expected a document");
  const used = projectTemplate(marked, contract).scopes[0]?.inputs[0]?.sites ?? [];
  const mark = (selection: [number, number], type?: "boolean") => () =>
    draft(marked, contract, (author) =>
      author.markText(
        { run: run(marked, "q"), from: selection[0], to: selection[1] },
        { path: "terms.days", ...(type === undefined ? {} : { type }) },
      ),
    );
  expect(sites(mark([6, 8], "boolean"))).toEqual(["new0", ...used].sort());
  // "chairs" is not the current value.
  expect(sites(mark([9, 15]))).toEqual(["new0", ...used].sort());
  const words = open(
    '<contract id="c"><p id="p">Due in thirty days</p><deadline id="d" days="30" /></contract>',
    contract,
  );
  const prose = draft(words, contract, (author) =>
    author.markText({ run: run(words, "p"), from: 7, to: 13 }, { path: "terms.days" }),
  );
  expect(inputs(prose, contract)).toEqual({ "terms.days": ["answered", "thirty"] });
  expect(sites(() => draft(prose, contract, markProperty, "z"))).toEqual(["new1", "z0"]);
});

test("T01 Untyped prose accepts a type from a later binding, and concurrent answers never interleave", () => {
  const base = open(plain, contract);
  const { authority, join } = room(base, contract);
  const [alice, bob] = [join("alice"), join("bob")];
  alice.edit((author) =>
    author.markText({ run: run(base, "p"), from: 7, to: 9 }, { path: "terms.days" }),
  );
  expect(alice.submit().outcome).toBe("applied");
  expect(inputs(authority.getTable(), contract)).toEqual({ "terms.days": ["answered", "30"] });
  bob.edit((author) => author.markProperty("d", "days", { path: "terms.days" }));
  expect(bob.submit().outcome).toBe("applied");
  expect(inputs(authority.getTable(), contract)).toEqual({ "terms.days": ["answered", 30] });
  // Two people replace the number at once. Digits must not merge into 4560 or 6045.
  alice.edit((author) => author.setAnswer([], "terms.days", 45));
  bob.edit((author) => author.setAnswer([], "terms.days", 60));
  expect(alice.submit().outcome).toBe("applied");
  expect(inputs(authority.getTable(), contract)).toEqual({ "terms.days": ["answered", 45] });
  expect(bob.client.getStatus().retained.map(({ status }) => status)).toEqual(["conflict"]);
});

test("T01 Two people who first answer one path at once keep a single answer", () => {
  const base = open(plain, contract);
  const { authority, join } = room(base, contract);
  const [alice, bob] = [join("alice"), join("bob")];
  alice.edit(markText(base));
  bob.edit(markProperty);
  expect(alice.submit().outcome).toBe("applied");
  const receipt = bob.submit();
  expect(receipt.outcome).toBe("rejected");
  expect(receipt.reason).toContain("terms.days: more than one answer");
  bob.edit(markProperty);
  expect(bob.submit().outcome).toBe("applied");
  expect(shown(projectTemplate(authority.getTable(), contract), contract)).toBe(plain);
});

test("T01 Editing one declaration updates the inferred input", () => {
  const [marked] = bothOrders();
  if (marked === undefined) throw new Error("expected a document");
  const variable = [...marked.values()].find(({ tag }) => tag === "templateVariable");
  const narrowed = draft(marked, contract, (_author, builder) =>
    builder.set(variable?.id ?? "", "contract", { maximum: 60 }),
  );
  expect(projectTemplate(narrowed, contract).scopes[0]?.inputs[0]?.contract).toEqual({
    type: "integer",
    minimum: 0,
    maximum: 60,
  });
});

test("T01 Structured rows infer nested inputs, enums and partial objects without any text", () => {
  const source =
    '<quote id="q" client="Ada"><row id="r" price="12.5" unit="hour"><script type="application/json">{"contact":{"city":"Oslo","name":"Bo"}}</script></row></quote>';
  const rows = open(source, quote);
  const marked = draft(rows, quote, (author) => {
    author.markProperty("r", "price", { path: "service.price" });
    author.markProperty("r", "unit", { path: "service.unit" });
    author.markProperty("r", "contact", { path: "customer" });
    author.markProperty("q", "client", { path: "account.name" });
  });
  expect(inputs(marked, quote)).toEqual({
    "service.price": ["answered", 12.5],
    "service.unit": ["answered", "hour"],
    customer: ["answered", { name: "Bo", city: "Oslo" }],
    "account.name": ["answered", "Ada"],
  });
  expect(shown(projectTemplate(marked, quote), quote)).toBe(source);
  const partial = draft(marked, quote, (author) =>
    author.setAnswer([], "customer.city", undefined),
  );
  for (const table of [partial, ...reopened(partial, quote)]) {
    const input = projectTemplate(table, quote).scopes[0]?.inputs.find(
      ({ path }) => path === "customer",
    );
    expect(input).toMatchObject({ state: "unanswered", missing: ["customer.city"] });
  }
  const refilled = draft(partial, quote, (author) =>
    author.setAnswer([], "customer.city", "Rome").setAnswer([], "service.unit", "day"),
  );
  expect(shown(projectTemplate(refilled, quote), quote)).toBe(
    source.replace("Oslo", "Rome").replace("hour", "day"),
  );
  const week = draft(marked, quote, (author) => author.setAnswer([], "service.unit", "week"));
  expect(() => projectTemplate(week, quote)).toThrow("service.unit");
});

test("T01 An explicit default can be overridden and a fixed constant cannot", () => {
  const source = (facts: string) =>
    `<contract id="c"><p id="p">Due in <templateVariable id="v" path="days" type="integer"><script type="application/json">{"contract":${facts}}</script></templateVariable> days</p></contract>`;
  const preset = open(source('{"default":14}'), contract);
  expect(inputs(preset, contract)).toEqual({ days: ["default", 14] });
  const later = draft(preset, contract, (author) => author.setAnswer([], "days", 20));
  expect(inputs(later, contract)).toEqual({ days: ["answered", 20] });
  const fixed = open(source('{"const":14}'), contract);
  expect(inputs(fixed, contract)).toEqual({ days: ["fixed", 14] });
  const changed = draft(fixed, contract, (author) => author.setAnswer([], "days", 20));
  expect(sites(() => projectTemplate(changed, contract))).toEqual(["new0", "v"]);
});

test("T01 Marking is one undoable step that keeps concurrent wording", () => {
  const base = open('<contract id="c"><p id="p">Pay Ada Lovelace today</p></contract>', contract);
  const { authority, join } = room(base, contract);
  const [alice, bob] = [join("alice"), join("bob")];
  const step = alice.edit((author) =>
    author.markText({ run: run(base, "p"), from: 4, to: 16 }, { path: "payee.name" }),
  );
  bob.client.transact((builder) => builder.textInsert(run(base, "p"), 7, " B."));
  expect(bob.submit().outcome).toBe("applied");
  expect(alice.submit().outcome).toBe("applied");
  expect(inputs(authority.getTable(), contract)).toEqual({
    "payee.name": ["answered", "Ada B. Lovelace"],
  });
  if (step.status !== "applied") throw new Error("expected an applied step");
  expect(alice.client.undo(step.group).status).toBe("requested");
  expect(alice.submit().outcome).toBe("applied");
  expect(save(authority.getTable(), contract)).toBe(
    '<contract id="c"><p id="p">Pay Ada B. Lovelace today</p></contract>',
  );
});

test("T01 The built package marks, reuses and reopens a document", () => {
  ensureFreshBuild();
  const result = Bun.spawnSync(["node", "examples/template-variables.mjs"], { cwd: root });
  expect(result.stderr.toString()).toBe("");
  expect(result.stdout.toString()).toContain("NATIVE_TEMPLATES_OK");
}, 60_000);
