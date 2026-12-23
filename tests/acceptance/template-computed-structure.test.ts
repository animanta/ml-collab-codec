import { expect, test } from "bun:test";
import {
  createAllocator,
  linkMatch,
  matchTemplates,
  projectTemplate,
  ROOT_ID,
} from "../../src/index.ts";
import type { Table, TemplateExpression } from "../../src/index.ts";
import { answer, priced, read, total } from "../support/computed.ts";
import {
  contract,
  draft,
  ids,
  inputs,
  offer,
  open,
  quote,
  run,
  shown,
} from "../support/templates.ts";

test("T02 A computed value moves with an isolated region and is copied with its inputs", () => {
  const { table } = priced();
  const [region = ""] = ids(table, "templateRegion");
  const [use = ""] = ids(table, "templateUse");
  const alone = draft(table, offer, (_author, builder) => builder.deleteNode(use));
  let copy = "";
  const both = draft(alone, offer, (author) => {
    copy = author.copyRegion(alone, region, ROOT_ID, 1);
    author.setAnswer([copy], "units", 4);
  });
  expect(inputs(both, offer, [copy])).toMatchObject({ amount: ["computed", "50.00"] });
  expect(inputs(both, offer)).toMatchObject({ amount: ["computed", "25.00"] });

  // The total stays outside. The isolated phrase keeps the value it has now.
  const phrase = draft(total(), contract, (author) => {
    author.isolateRegion(author.nameRegion("d", "d"), { localize: ["total"] });
  });
  const [isolated = ""] = ids(phrase, "templateRegion");
  const later = answer(phrase, contract, { a: 100 });
  expect(inputs(later, contract)).toMatchObject({ total: ["computed", 103] });
  expect(inputs(later, contract, [isolated])).toEqual({ total: ["answered", 5] });
  // A total computed inside cannot serve a use outside.
  const inside = draft(total(), contract, (_author, builder) => {
    const [computed = ""] = ids(total(), "templateComputed");
    builder.insertNode(ROOT_ID, 0, { id: "r", tag: "templateRegion", props: {} });
    builder.moveNode(computed, "r", 0);
    builder.moveNode("p", "r", 0);
  });
  expect(() =>
    draft(inside, contract, (author) => author.isolateRegion("r", { localize: ["total"] })),
  ).toThrow("Compute it outside");
});

test("T06 A converted match keeps the total that its content and other uses take part in", () => {
  const base = open(
    '<contract id="c"><p id="p">Pay 2 now</p><p id="q">Pay 3 now</p><p id="s">5</p></contract>',
    contract,
  );
  let region = "";
  const table = draft(base, contract, (author) => {
    author.markText({ run: run(base, "p"), from: 4, to: 5 }, { path: "first", type: "integer" });
    region = author.nameRegion("p", "p");
    author.markText({ run: run(base, "q"), from: 4, to: 5 }, { path: "second", type: "integer" });
    author.markText({ run: run(base, "s"), from: 0, to: 1 }, { path: "sum" });
    author.compute("sum", { add: [read("first"), read("second")] });
  });
  const { matches } = matchTemplates(table, contract, [{ id: "pay", region }], {
    at: { parent: ROOT_ID, index: 1 },
  });
  const [match] = matches;
  if (match === undefined) throw new Error("expected a match");
  const linked = draft(
    table,
    contract,
    (_author, builder) => linkMatch(builder, contract, createAllocator("link"), match),
    "x",
  );
  const text = (current: Table) =>
    shown(projectTemplate(current, contract), contract).replace(/ id="[^"]*"/gu, "");
  expect(text(linked)).toBe(text(table));
  expect(text(answer(linked, contract, { second: 40 }))).toContain("<p>42</p>");
  // A value that the template itself computes needs no answer.
  const deriving = draft(
    table,
    contract,
    (author) => author.compute("next", { add: [read("first"), { value: 1 }] }, region),
    "y",
  );
  const [derived] = matchTemplates(deriving, contract, [{ id: "pay", region }], {
    at: { parent: ROOT_ID, index: 1 },
  }).matches;
  expect(derived?.inputs.map(({ path, state, value }) => [path, state, value])).toEqual([
    ["first", "current", 3],
    ["next", "computed", 4],
  ]);
});

test("T02 A copy renames the keys that its choices and expressions give to a reference", () => {
  const rows = ["a", "b", "c"].map((id) => `<row id="${id}" key="${id}" price="1" unit="day" />`);
  const base = open(
    `<quote id="q" client="Ada">${rows.join("")}<row id="d" after="a" price="1" unit="day" /></quote>`,
    quote,
  );
  let copy = "";
  const source = draft(base, quote, (author) => {
    author.markProperty("d", "after", { path: "after" });
    author.setAnswer([], "early", true);
    const flag: TemplateExpression = { read: "early", type: "boolean" };
    author.compute(
      "after",
      { if: [flag, { value: "a" }, { value: "b" }] },
      author.nameRegion("a", "d"),
    );
  });
  const [region = ""] = ids(source, "templateRegion");
  const table = draft(
    source,
    quote,
    (author) => {
      copy = author.copyRegion(source, region, ROOT_ID, 1);
    },
    "k",
  );
  for (const early of [true, false]) {
    const root = projectTemplate(answer(table, quote, { early }, [copy]), quote).root.content ?? [];
    const copied = root.slice(4).flatMap((item) => (typeof item === "string" ? [] : [item.props]));
    expect(copied[3]?.["after"]).toBe(copied[early ? 0 : 1]?.["key"]);
    expect(copied[3]?.["after"]).not.toBe("a");
  }
});
