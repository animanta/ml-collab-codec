import { expect, test } from "bun:test";
import { ensureFreshBuild, root } from "../support/built.ts";
import { applyChanges, planTemplateRename, projectTemplate, ROOT_ID } from "../../src/index.ts";
import type { JsonValue, Table, TemplateExpression } from "../../src/index.ts";
import { answer, input, priced, read, total } from "../support/computed.ts";
import {
  contract,
  draft,
  ids,
  inputs,
  offer,
  open,
  quote,
  reopened,
  room,
  run,
  shown,
  sites,
} from "../support/templates.ts";

test("T04 Amounts 2 and 3 total 5, and a changed amount changes every use of the total", () => {
  const table = total();
  // The total was an ordinary answer before. Now nothing is stored for it.
  expect(
    ids(table, "templateAnswer")
      .map((id) => table.get(id)?.props["path"])
      .sort(),
  ).toEqual(["a", "b"]);
  for (const copy of [table, ...reopened(table, contract)]) {
    const projection = projectTemplate(copy, contract);
    expect(projection.complete).toBe(true);
    expect(shown(projection, contract)).toContain("2 and 3 make 5");
    expect(input(copy, contract, "total")).toMatchObject({
      state: "computed",
      value: 5,
      contract: { type: "integer" },
      optional: false,
      computed: {
        reads: [
          { instance: [], path: "a" },
          { instance: [], path: "b" },
        ],
        waitingFor: [],
      },
    });
    const next = answer(copy, contract, { a: 40 });
    expect(shown(projectTemplate(next, contract), contract)).toContain("40 and 3 make 43");
    expect(shown(projectTemplate(next, contract), contract)).toContain('days="43"');
  }
});

test("T04 A missing amount leaves the total pending and is the only thing asked for", () => {
  const table = answer(total(), contract, { b: undefined });
  const projection = projectTemplate(table, contract);
  expect(projection.complete).toBe(false);
  expect(input(table, contract, "total")).toMatchObject({
    state: "pending",
    dormant: false,
    computed: { waitingFor: [{ instance: [], path: "b" }] },
  });
  expect(projection.root.content?.[1]).toMatchObject({ tag: "deadline", props: {} });
  // A condition on the total asks for the amount, not for the total.
  const guarded = draft(table, contract, (author) =>
    author.setCondition(author.nameRegion("d", "d"), {
      greater: [read("total"), { value: 1 }],
    }),
  );
  expect(projectTemplate(guarded, contract).scopes[0]?.conditions[0]).toMatchObject({
    state: "pending",
    reads: [{ instance: [], path: "total" }],
    waitingFor: [{ instance: [], path: "b" }],
  });
});

test("T04 A default never stands in for a total that is still unknown", () => {
  const table = draft(answer(total(), contract, { b: undefined }), contract, (_author, builder) => {
    const [variable = ""] = ids(total(), "templateVariable").filter(
      (id) => total().get(id)?.props["path"] === "total",
    );
    builder.set(variable, "contract", { default: 0 });
  });
  expect(input(table, contract, "total")).toMatchObject({ state: "pending" });
  expect(input(table, contract, "total")).not.toHaveProperty("value");
});

test("T04 Each linked use computes with its own answers on whole rows", () => {
  const { table, use } = priced();
  for (const copy of [table, ...reopened(table, offer)]) {
    expect(inputs(copy, offer)).toMatchObject({ amount: ["computed", "25.00"] });
    expect(inputs(copy, offer, [use])).toMatchObject({ amount: ["computed", "1.005"] });
  }
  // Rounding happens only where the expression declares it.
  const [region = ""] = ids(table, "templateRegion");
  const rounded = draft(table, offer, (author) => {
    const exact = { multiply: [read("units"), read("price")] };
    author.compute("amount", { round: exact, scale: 2, mode: "halfUp" }, region);
  });
  expect(ids(rounded, "templateComputed")).toHaveLength(1);
  expect(inputs(rounded, offer, [use])).toMatchObject({ amount: ["computed", "1.01"] });
});

test("T04 An optional amount counts only while its row is selected", () => {
  const base = open(
    '<offer id="o"><service id="s" units="1" price="5.00" currency="EUR" /><note id="n">Total 105.00</note></offer>',
    offer,
  );
  const table = draft(
    base,
    offer,
    (author) => {
      author.markProperty("s", "price", { path: "fee" });
      author.markText({ run: run(base, "n"), from: 6, to: 12 }, { path: "total" });
      author.createChoice([{ region: author.nameRegion("s", "s"), option: "support" }], {
        path: "extras",
        select: "many",
      });
      author.setAnswer([], "extras.support", true);
      author.compute("total", {
        add: [{ value: "100.00" }, { if: [read("extras.support"), read("fee"), { value: 0 }] }],
      });
    },
    "m",
  );
  const text = (current: Table) => shown(projectTemplate(current, offer), offer);
  expect(text(table)).toContain("Total 105.00");
  const off = answer(table, offer, { "extras.support": false });
  for (const copy of [off, ...reopened(off, offer)]) {
    expect(text(copy)).toContain("Total 100.00");
    expect(input(copy, offer, "fee")).toMatchObject({ value: "5.00", dormant: true });
    expect(projectTemplate(copy, offer).complete).toBe(true);
  }
  // The amount of a clause that is left out does not have to be known.
  const unknown = answer(off, offer, { fee: undefined });
  expect(projectTemplate(unknown, offer).complete).toBe(true);
  expect(input(answer(unknown, offer, { "extras.support": true }), offer, "total")).toMatchObject({
    state: "pending",
    computed: { waitingFor: [{ instance: [], path: "fee" }] },
  });
  expect(text(answer(off, offer, { "extras.support": true }))).toBe(text(table));
  // While the selection is unknown, only the selection is asked for.
  const undecided = answer(unknown, offer, { "extras.support": undefined });
  expect(input(undecided, offer, "total")?.computed?.waitingFor).toEqual([
    { instance: [], path: "extras.support" },
  ]);
});

test("T04 Computed values that depend on each other name the whole cycle", () => {
  const direct = open(
    `<contract id="c">${["x reads y", "y reads z", "z reads x", "w reads x"]
      .map((rule) => rule.split(" reads "))
      .map(
        ([path = "", other = ""]) =>
          `<templateComputed id="${path}" path="${path}"><script type="application/json">{"expression":{"add":[{"read":"${other}"},{"value":1}]}}</script></templateComputed>`,
      )
      .join("")}</contract>`,
    contract,
  );
  expect(sites(() => projectTemplate(direct, contract))).toEqual(["x", "y", "z"]);
  expect(() => projectTemplate(direct, contract)).toThrow("x reads y reads z reads x");
  expect(() =>
    draft(total(), contract, (author) => author.compute("a1", { add: [read("a1"), read("a")] })),
  ).toThrow("a1 reads a1");
});

test("T04 A computed value can read another one in any order", () => {
  const base = open('<contract id="c"><p id="p">x</p></contract>', contract);
  const table = draft(base, contract, (author, builder) => {
    const add = (path: string, expression: JsonValue) =>
      builder.insertNode(ROOT_ID, 0, {
        id: path,
        tag: "templateComputed",
        props: { path, expression },
      });
    add("base", { multiply: [{ read: "n", type: "integer" }, { value: 2 }] });
    add("large", { greater: [{ read: "sum" }, { value: 10 }] });
    add("sum", { add: [{ read: "base" }, { value: 1 }] });
    author.setAnswer([], "n", 5);
  });
  expect(inputs(table, contract)).toMatchObject({
    base: ["computed", 10],
    sum: ["computed", 11],
    large: ["computed", true],
  });
});

test("T04 A linked use reads a total of its document, directly and through a connection", () => {
  const made = draft(
    total(),
    contract,
    (author) => {
      const region = author.nameRegion("p", "p");
      const use = author.insertUse(ROOT_ID, 2, region);
      author.setAnswer([use], "a", 1).setAnswer([use], "b", 1);
      author.compute(
        "share",
        { subtract: [{ read: "total", from: "document" }, read("a")] },
        region,
      );
    },
    "u",
  );
  const [use = ""] = ids(made, "templateUse");
  expect(inputs(made, contract)).toMatchObject({ share: ["computed", 3] });
  expect(inputs(made, contract, [use])).toMatchObject({ share: ["computed", 4] });

  // The outer total is an integer. The prose that shows it inside declares no type.
  const base = open(
    '<contract id="c"><p id="p">Sum 5</p><deadline id="d" days="5" /></contract>',
    contract,
  );
  const joined = draft(
    base,
    contract,
    (author) => {
      author.markText({ run: run(base, "p"), from: 4, to: 5 }, { path: "sum" });
      author.markProperty("d", "days", { path: "days" });
      author.setAnswer([], "n", 4);
      author.compute("days", { add: [{ read: "n", type: "integer" }, { value: 1 }] });
      const inner = author.insertUse(ROOT_ID, 2, author.nameRegion("p", "p"));
      author.connect(inner, "sum", "days");
    },
    "j",
  );
  const [inner = ""] = ids(joined, "templateUse");
  expect(inputs(joined, contract, [inner])).toEqual({ sum: ["computed", "5"] });
  const waiting = answer(joined, contract, { n: undefined });
  expect(inputs(waiting, contract, [inner])).toEqual({ sum: "pending" });
});

test("T04 A computed value has no answer, connection or second expression", () => {
  const table = total();
  const [computed = ""] = ids(table, "templateComputed");
  expect(sites(() => answer(table, contract, { total: 7 }))).toEqual([computed]);
  const { join } = room(table, contract);
  const [alice, bob] = [join("alice"), join("bob")];
  alice.client.transact((builder) =>
    builder.insertNode(ROOT_ID, 0, {
      id: "bad",
      tag: "templateAnswer",
      props: { path: "total", value: "7" },
    }),
  );
  expect(alice.submit().reason).toContain("computed here");
  bob.client.transact((builder) =>
    builder.insertNode(ROOT_ID, 0, {
      id: "twice",
      tag: "templateComputed",
      props: { path: "total", expression: { value: 1 } },
    }),
  );
  expect(bob.submit().reason).toContain("computed more than once");
  // Deriving a value that the document already states differently needs a decision.
  const base = open('<contract id="c"><p id="p">Total 9</p></contract>', contract);
  expect(() =>
    draft(base, contract, (author) => {
      author.markText({ run: run(base, "p"), from: 6, to: 7 }, { path: "total" });
      author.compute("total", { add: [{ value: 2 }, { value: 3 }] });
    }),
  ).toThrow("the answer is 9, but the expression gives 5");
});

test("T04 An expression that does not fit its inputs is refused before any answer", () => {
  const { table } = priced();
  const compute = (expression: unknown) => () =>
    draft(table, offer, (author) => author.compute("x", expression as TemplateExpression));
  const refused: [unknown, string][] = [
    [{ add: [read("currency"), { value: 1 }] }, "needs integers or decimals, not currency (text)"],
    [{ multiply: [read("price"), { value: 0.2 }] }, "Write a fraction as text"],
    [{ add: [read("price"), { value: "ten" }] }, "needs integers or decimals"],
    [
      { add: [{ read: "rate", contract: { type: "number" } }, { value: 1 }] },
      "may hold a fraction",
    ],
    [{ if: [read("units"), { value: 1 }, { value: 2 }] }, '"if" needs a condition'],
    [{ if: [{ value: true }, read("units"), read("currency")] }, '"if" cannot give'],
    [{ add: [read("units")] }, "at least two operands"],
    [{ subtract: [read("units")] }, "two operands"],
    [{ if: [{ value: true }] }, "three operands"],
    [{ divide: [{ value: 1 }, { value: 2 }] }, 'unknown operator "divide"'],
    [{ round: read("price"), scale: 2 }, 'needs a "mode"'],
    [{ round: read("price"), mode: "halfUp" }, 'needs a "scale"'],
    [{ round: read("price"), scale: 2, mode: "halfUp", to: 1 }, 'does not accept "to"'],
  ];
  for (const [expression, message] of refused) expect(compute(expression)).toThrow(message);
  // A decimal total cannot feed an integer property. Both declarations are named.
  const [region = ""] = ids(table, "templateRegion");
  const clash = sites(() =>
    draft(answer(table, offer, { units: undefined }), offer, (author) =>
      author.compute("units", { multiply: [read("price"), { value: 2 }] }, region),
    ),
  );
  expect(clash.length).toBeGreaterThan(1);
});

test("T04 Renaming an input or a total rewrites the expressions that read it", () => {
  const rename = (table: Table, from: string, to: string) =>
    applyChanges(
      table,
      planTemplateRename(table, contract, from, to).effects.map(({ change }) => change),
    );
  const table = rename(rename(total(), "a", "first"), "total", "sum");
  expect(inputs(table, contract)).toMatchObject({ first: ["answered", 2], sum: ["computed", 5] });
  expect(table.get(ids(table, "templateComputed")[0] ?? "")?.props).toEqual({
    path: "sum",
    expression: { add: [{ read: "first" }, { read: "b" }] },
  });
});

test("T04 Admission recomputes on a fill and enforces the host's limits on the result", () => {
  const { authority, join } = room(total(), contract);
  const [alice, bob] = [join("alice"), join("bob")];
  alice.edit((author) => author.setAnswer([], "a", 10));
  bob.edit((author) => author.setAnswer([], "b", 20));
  expect([alice.submit().outcome, bob.submit().outcome]).toEqual(["applied", "applied"]);
  expect(inputs(authority.getTable(), contract)).toMatchObject({ total: ["computed", 30] });
  // The host requires a nonnegative number of days.
  alice.edit((author) => author.setAnswer([], "a", -50));
  expect(alice.submit().reason).toContain("total");
  expect(inputs(authority.getTable(), contract)).toMatchObject({ total: ["computed", 30] });
});

test("T04 A fill that changes a computed condition elsewhere gets the complete check", () => {
  const base = open(
    '<quote id="q" client="Ada"><row id="a" key="k" price="2" unit="hour" /><row id="b" after="k" price="3" unit="day" /></quote>',
    quote,
  );
  const table = draft(base, quote, (author) => {
    const region = author.nameRegion("a", "a");
    author.compute("many", { greater: [{ read: "n", type: "integer" }, { value: 1 }] });
    author.setAnswer([], "n", 2);
    author.setCondition(region, { read: "many" });
  });
  const guest = room(table, quote).join("guest");
  guest.edit((author) => author.setAnswer([], "n", 1));
  // Hiding the first row would leave a dangling reference.
  expect(guest.submit().reason).toContain("no matching definition");
});

test("T04 The built package selects and computes in a reopened document", () => {
  ensureFreshBuild();
  const result = Bun.spawnSync(["node", "examples/template-choices.mjs"], { cwd: root });
  expect(result.stderr.toString()).toBe("");
  expect(result.stdout.toString()).toContain("TEMPLATE_CHOICES_OK");
}, 60_000);
