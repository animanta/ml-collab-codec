import { expect, test } from "bun:test";
import { ROOT_ID } from "../../src/index.ts";
import type { Table } from "../../src/index.ts";
import { contract, inputs, open, sites } from "../support/templates.ts";
import {
  accept,
  acceptCopy,
  choice,
  conditions,
  derive,
  find,
  only,
  read,
  single,
  variable,
} from "../support/variants.ts";

const doc = (template: string, ...content: string[]): Table =>
  open(
    `<contract id="c"><templateRegion id="r">${template}</templateRegion>${content.join("")}</contract>`,
    contract,
  );
const amount = { read: "amount", type: "integer" };
const large = { greater: [amount, { value: 10_000 }] };

test("T05 Content shows or omits a conditional part, and the condition has to agree", () => {
  const approval = `<p id="p">Pay ${variable("v", "amount", "integer")}${only("w", large, " after approval")}</p>`;
  const table = doc(
    approval,
    '<p id="a">Pay 20000 after approval</p>',
    '<p id="b">Pay 5</p>',
    '<p id="x">Pay 20000</p>',
    '<p id="y">Pay 5 after approval</p>',
  );
  const { matches } = find(table, contract);
  expect(matches.map((match) => [match.rows, match.fit, conditions(match.conditions)])).toEqual([
    [["a"], "exact", [["w", true, "met"]]],
    [["b"], "exact", [["w", false, "unmet"]]],
    [["x"], "conflict", [["w", false, "met"]]],
    [["y"], "conflict", [["w", true, "unmet"]]],
  ]);
  const [, , conflict] = matches;
  expect(conflict?.conflicts[0]).toMatchObject({
    path: "amount",
    captures: [{ value: 20_000 }, {}],
  });
  const [first] = matches;
  if (first === undefined) throw new Error("expected a match");
  expect(inputs(accept(table, contract, first), contract, ["k0"])).toEqual({
    amount: ["answered", 20_000],
  });
});

test("T05 A part that is shown limits an amount the content does not say, without inventing it", () => {
  const table = doc(
    `<p id="p">Terms</p>${only("w", large, '<p id="q">Approval needed</p>')}`,
    '<p id="a">Terms</p><p id="b">Approval needed</p>',
  );
  const { matches } = find(table, contract);
  // The approval can belong to the terms or be unrelated content after them.
  expect(matches.map(({ rows }) => rows)).toEqual([["a", "b"], ["a"]]);
  for (const [index, match] of matches.entries()) {
    expect(match).toMatchObject({ fit: "exact", values: {}, missing: ["amount"] });
    expect(match.conditions).toEqual([
      { template: "w", shown: index === 0, state: "pending", waitingFor: ["amount"] },
    ]);
    expect(sites(() => accept(table, contract, match))).toEqual(["w"]);
  }
});

test("T05 A condition that compares with one value proposes that value", () => {
  const net = (value: unknown) => ({ equals: [{ read: "net" }, { value }] });
  const table = doc(
    `<p id="p">Pay</p>${only("w", net("monthly"), '<p id="q">Every month</p>')}${only("u", { read: "late", type: "boolean" }, '<p id="s">Late fee</p>')}`,
    '<p id="a">Pay</p><p id="b">Every month</p><p id="e">Late fee</p>',
  );
  const [match, ...others] = find(
    table,
    contract,
    {},
    { at: { parent: ROOT_ID, index: 1 } },
  ).matches;
  if (match === undefined) throw new Error("expected a match");
  expect(read(match)).toEqual({ net: ["proposed", "monthly"], late: ["proposed", true] });
  // The region that gives the value is named, not some content.
  expect(match.inputs[0]?.captures).toEqual([{ template: "w", value: "monthly" }]);
  // Absence says that `net` is something else, and that nothing is late.
  expect(others.map((other) => [other.rows, read(other)])).toEqual([
    [["a", "b"], { net: ["proposed", "monthly"], late: ["proposed", false] }],
    [["a"], { net: "missing", late: ["proposed", false] }],
  ]);
  const linked = accept(table, contract, match);
  expect(inputs(linked, contract, ["k0"])).toEqual({
    net: ["answered", "monthly"],
    late: ["answered", true],
  });
});

const payment = (select: "one" | "many"): string =>
  `<p id="p">Pay</p>${choice("h", "method", select, {
    card: '<p id="q">By card</p>',
    bank: `<p id="s">By bank in ${variable("v", "days", "integer")}</p>`,
  })}<p id="t">Thanks</p>`;

test("T05 The alternative that content shows is the proposed selection", () => {
  const table = doc(
    payment("one"),
    '<p id="a">Pay</p><p id="b">By bank in 5</p><p id="d">Thanks</p>',
    '<p id="e">Pay</p><p id="f">By card</p><p id="g">Thanks</p>',
  );
  const { matches } = find(table, contract);
  expect(matches.map(read)).toEqual([
    { days: ["proposed", 5], method: ["proposed", "bank"] },
    { days: "missing", method: ["proposed", "card"] },
  ]);
  // An input that only the other alternative shows is not needed.
  expect(matches.map(({ missing }) => missing)).toEqual([[], []]);
  for (const match of matches)
    for (const convert of [accept, acceptCopy]) convert(table, contract, match);
});

test("T05 A choice of one needs exactly one alternative, a choice of many any number", () => {
  const variants = ["", '<p id="b">By card</p>', '<p id="b">By card</p><p id="e">By bank in 5</p>'];
  const found = (select: "one" | "many", content: string) =>
    find(doc(payment(select), `<p id="a">Pay</p>${content}<p id="d">Thanks</p>`), contract);
  expect(variants.map((content) => found("one", content).matches.length)).toEqual([0, 1, 0]);
  const inline = doc(
    `<p id="p">Pay ${choice("h", "method", "one", { card: "by card", bank: "by bank" })}</p>`,
    '<p id="a">Pay cash</p>',
  );
  expect(find(inline, contract).mismatches).toMatchObject([
    {
      kind: "structure",
      template: "h",
      path: "method",
      at: { parent: "a", index: 0, offset: 4 },
      message: 'method: expected one of card, bank but found "cash"',
    },
  ]);
  expect(
    variants.map((content) => found("many", content).matches.map(({ values }) => values["method"])),
  ).toEqual([
    [{ card: false, bank: false }],
    [{ card: true, bank: false }],
    [{ card: true, bank: true }],
  ]);
});

test("T05 Alternatives that look the same are all reported, and none is preferred", () => {
  const same = choice("h", "tone", "one", {
    formal: '<p id="p">Dear all</p>',
    plain: '<p id="q">Dear all</p>',
  });
  const table = doc(same, '<p id="a">Dear all</p>');
  const { matches } = find(table, contract);
  expect(matches.map(({ values, identities }) => [values, identities[0]?.template])).toEqual([
    [{ tone: "formal" }, "p"],
    [{ tone: "plain" }, "q"],
  ]);
  for (const match of matches)
    expect(inputs(accept(table, contract, match), contract, ["k0"])).toEqual({
      tone: ["answered", match.values["tone"] ?? null],
    });
});

test("T05 A value that the template computes is compared and never proposed", () => {
  const total = `<p id="p">${variable("v", "net", "integer")} plus ${variable("w", "tax", "integer")} is ${variable("x", "sum", "integer")}</p>${derive("k", "sum", { add: [{ read: "net" }, { read: "tax" }] })}`;
  const table = doc(total, '<p id="a">2 plus 3 is 5</p>', '<p id="b">2 plus 3 is 6</p>');
  const [match, other] = find(table, contract).matches;
  if (match === undefined) throw new Error("expected a match");
  expect(read(match)).toEqual({
    net: ["proposed", 2],
    tax: ["proposed", 3],
    sum: ["computed", 5],
  });
  expect(other).toMatchObject({
    fit: "conflict",
    conflicts: [{ path: "sum", message: "the template computes 5 here" }],
  });
  const linked = accept(table, contract, match);
  expect(inputs(linked, contract, ["k0"])).toMatchObject({ sum: ["computed", 5] });
  // Without its operands the result is only pending, so accepting it would lose the text.
  const alone = doc(
    `<p id="p">${variable("x", "sum", "integer")}</p>${derive("k", "sum", { add: [{ read: "net", type: "integer" }, { value: 1 }] })}`,
    '<p id="a">6</p>',
  );
  const pending = single(alone, contract);
  expect(pending).toMatchObject({ fit: "exact", missing: ["net"] });
  expect(read(pending)).toEqual({ sum: "pending", net: "missing" });
  expect(sites(() => accept(alone, contract, pending))).toEqual(["x"]);
});

test("T05 Hidden parts inside a hidden or shown part are judged at every level", () => {
  const nested = `<p id="p">Pay ${variable("v", "amount", "integer")}</p>${only("w", large, only("u", { read: "late", type: "boolean" }, '<p id="q">Late</p>'))}<p id="s">End</p>`;
  const table = doc(nested, '<p id="a">Pay 20000</p><p id="b">End</p>');
  const match = single(table, contract);
  // The outer condition holds, so only the inner one can explain why nothing is shown.
  expect(match.fit).toBe("exact");
  expect(conditions(match.conditions)).toEqual([
    ["w", false, "met"],
    ["u", false, "pending"],
  ]);
  expect(match.missing).toEqual(["late"]);
});

test("T05 A condition on a value of the document is judged with the document's own answer", () => {
  const local = { equals: [{ read: "country", from: "document" }, { value: "DE" }] };
  const table = (answer: string): Table =>
    doc(
      `<p id="p">Price</p>${only("w", local, '<p id="q">VAT included</p>')}<p id="s">End</p>`,
      '<p id="a">Price</p><p id="b">VAT included</p><p id="d">End</p>',
      `<templateAnswer id="x" path="country">${answer}</templateAnswer>`,
    );
  expect(single(table("DE"), contract).applicability.state).toBe("satisfied");
  // The words fit, but this document would not show them.
  expect(single(table("US"), contract)).toMatchObject({
    fit: "exact",
    applicability: { state: "unsatisfied" },
  });
});
