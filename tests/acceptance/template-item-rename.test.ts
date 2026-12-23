import { expect, test } from "bun:test";
import {
  ROOT_ID,
  applyChanges,
  planTemplateRename,
  projectTemplate,
  submitSemanticPlan,
} from "../../src/index.ts";
import type { Table } from "../../src/index.ts";
import { plan, services } from "../support/collections.ts";
import { library, reuse } from "../support/pins.ts";
import { draft, inputs, open, reopened, room, shown, sites } from "../support/templates.ts";

const show = (table: Table): string => shown(projectTemplate(table, plan), plan);

function rename(table: Table, repeat: string, from: string, to: string): Table {
  const { effects } = planTemplateRename(table, plan, from, to, {}, repeat);
  const renamed = applyChanges(
    table,
    effects.map(({ change }) => change),
  );
  expect(show(renamed)).toBe(show(table));
  for (const copy of reopened(renamed, plan)) expect(show(copy)).toBe(show(table));
  return renamed;
}

const lines = `<plan id="doc"><p id="h">Tax <templateVariable id="t" path="units" type="integer" /></p>
    <templateRepeat id="m" over="lines"><p id="p"><templateVariable id="u" path="units" type="integer" /> gives <templateVariable id="c" path="cost" /></p>
      <templateComputed id="k" path="cost"><script type="application/json">{"expression":{"add":[{"read":"units"},{"read":"units","from":"document"}]}}</script></templateComputed></templateRepeat>
    <templateRepeat id="n" over="lines" order-by="units" descending="true"><p id="q">Pay <templateVariable id="d" path="cost" /></p></templateRepeat>
    <templateAnswer id="x" path="units" value="2" />
    <templateCollection id="s" path="lines">
      <templateItem id="a"><templateAnswer id="a1" path="units" value="3" /></templateItem>
      <templateItem id="b"><templateAnswer id="b1" path="units" value="4" /></templateItem>
    </templateCollection>
  </plan>`;

test("T04 Renaming a field reaches every place, order, computed value and item", () => {
  const { table, a, prices, deliveries } = services();
  for (const repeat of [prices, deliveries]) {
    const renamed = rename(rename(table, repeat, "name", "title"), repeat, "key", "code");
    expect(Object.keys(inputs(renamed, plan, [a])).sort()).toEqual([
      "amount",
      "code",
      "date",
      "title",
    ]);
    expect(renamed.get(deliveries)?.props["orderBy"]).toBe("code");
    expect(projectTemplate(renamed, plan).scopes.flatMap(({ unused }) => unused)).toEqual([]);
  }
  // The document has a path with the same name, which the expression reads as well.
  const base = open(lines, plan);
  const renamed = rename(base, "n", "units", "hours");
  expect(renamed.get("k")?.props["expression"]).toEqual({
    add: [{ read: "hours" }, { read: "units", from: "document" }],
  });
  expect(Object.keys(inputs(renamed, plan))).toEqual(["units", "lines"]);
  expect(Object.keys(inputs(renamed, plan, ["b"])).sort()).toEqual(["cost", "hours"]);
  // A field can be used for the order alone.
  const ordered = open(lines.replace('order-by="units"', 'order-by="rank"'), plan);
  expect(rename(ordered, "m", "rank", "place").get("n")?.props["orderBy"]).toBe("place");
});

test("T04 Renaming a field follows linked uses to their own and to shared collections", () => {
  const { table, a, b, prices } = services();
  let [own, joined] = ["", ""];
  const linked = draft(table, plan, (author, builder) => {
    author.setAnswer([a], "key", undefined);
    author.setAnswer([b], "key", undefined);
    const region = author.nameRegion(prices, prices);
    own = author.insertUse("t", 1, region);
    joined = author.insertUse("t", 2, region);
    author.connect(joined, "services", "offers");
    for (const [parent, path, id] of [
      [own, "services", "mine"],
      [ROOT_ID, "offers", "shared"],
    ] as const)
      builder.insertNode(parent, 0, {
        id: `${id}-all`,
        tag: "templateCollection",
        props: { path },
        children: [
          {
            id,
            tag: "templateItem",
            children: [
              { id: `${id}-name`, tag: "templateAnswer", props: { path: "name", value: id } },
            ],
          },
        ],
      });
  });
  const renamed = rename(linked, prices, "name", "title");
  expect(Object.keys(inputs(renamed, plan, [own, "mine"]))).toContain("title");
  expect(Object.keys(inputs(renamed, plan, ["shared"]))).toContain("title");
  expect(Object.keys(inputs(renamed, plan, [a]))).toContain("title");
});

const nested = `<plan id="doc">
    <templateRepeat id="m" over="days"><p id="p"><templateVariable id="v" path="name" />: <templateRepeat id="n" over="tasks"><templateConnection id="l" path="day" to="name" /><templateVariable id="w" path="name" /> on <templateVariable id="y" path="day" /></templateRepeat></p></templateRepeat>
    <templateRepeat id="o" over="days"><p id="q"><templateRepeat id="r" over="tasks"><templateVariable id="z" path="name" /></templateRepeat></p></templateRepeat>
    <templateCollection id="s" path="days"><templateItem id="a"><templateAnswer id="a1" path="name">May</templateAnswer>
      <templateCollection id="t" path="tasks"><templateItem id="i"><templateAnswer id="i1" path="name">Draw</templateAnswer></templateItem></templateCollection></templateItem></templateCollection>
  </plan>`;

test("T04 Items inside items keep their own fields apart", () => {
  const table = open(nested, plan);
  const names = (renamed: Table) =>
    ["v", "w", "z", "a1", "i1"].map((id) => renamed.get(id)?.props["path"]);
  const outer = rename(table, "m", "name", "date");
  expect(names(outer)).toEqual(["date", "name", "name", "date", "name"]);
  expect(outer.get("l")?.props).toEqual({ path: "day", to: "date" });
  const inner = rename(table, "r", "name", "title");
  expect(names(inner)).toEqual(["name", "title", "title", "name", "title"]);
  const collection = rename(table, "o", "tasks", "work");
  expect(["n", "r"].map((id) => collection.get(id)?.props["over"])).toEqual(["work", "work"]);
  expect(collection.get("t")?.props["path"]).toBe("work");
  // This place alone calls the outer name "day".
  const local = rename(table, "n", "day", "date");
  expect(local.get("l")?.props).toEqual({ path: "date", to: "name" });
  expect(names(local)).toEqual(names(table));
});

const script = (expression: unknown): string =>
  `<script type="application/json">${JSON.stringify({ expression })}</script>`;
const units = { read: "units", type: "integer" };
const summing = (total: unknown, items = '<templateAnswer id="a1" path="units" value="3" />') =>
  open(
    `<plan id="doc"><p id="t"><templateVariable id="v" path="total" /> <templateVariable id="w" path="units" /></p>
      <templateComputed id="k" path="total">${script(total)}</templateComputed>
      <templateAnswer id="x" path="units" value="2" />
      <templateCollection id="s" path="lines"><templateItem id="a">${items}</templateItem></templateCollection>
    </plan>`,
    plan,
  );

test("T04 Renaming a field follows the sums over its collection and no other", () => {
  const outside = { read: "units", from: "document", type: "integer" };
  const table = summing({ sum: "lines", of: { multiply: [units, outside] } });
  const renamed = rename(table, "s", "units", "hours");
  expect(renamed.get("k")?.props["expression"]).toEqual({
    sum: "lines",
    of: { multiply: [{ ...units, read: "hours" }, outside] },
  });
  expect(["a1", "x", "w"].map((id) => renamed.get(id)?.props["path"])).toEqual([
    "hours",
    "units",
    "units",
  ]);
  const both = summing({ sum: "lines", of: { multiply: [units, { ...units, read: "rate" }] } });
  expect(sites(() => planTemplateRename(both, plan, "units", "rate", {}, "s"))).toContain("k");

  // An item adds up the whole collection of the document, and an own one with the same name.
  const inner =
    '<templateAnswer id="a1" path="units" value="3" /><templateCollection id="n" path="lines">' +
    '<templateItem id="i"><templateAnswer id="i1" path="units" value="5" /></templateItem></templateCollection>';
  const own = { sum: "lines", of: units };
  const nestedSum = summing({ sum: "lines", of: { add: [units, own] } }, inner);
  const field = (at: string) => {
    const next = rename(nestedSum, at, "units", "hours");
    return [next.get("k")?.props["expression"], next.get("a1")?.props["path"]];
  };
  const hours = { ...units, read: "hours" };
  expect(field("s")).toEqual([{ sum: "lines", of: { add: [hours, own] } }, "hours"]);
  expect(field("n")).toEqual([
    { sum: "lines", of: { add: [units, { sum: "lines", of: hours }] } },
    "units",
  ]);
  const whole = rename(nestedSum, "s", "lines", "parts");
  expect(whole.get("k")?.props["expression"]).toEqual({
    sum: "lines",
    of: { add: [units, { sum: "parts", of: units }] },
  });
  expect(whole.get("n")?.props["path"]).toBe("parts");
});

test("T04 Renaming a field follows sums in linked uses and in the items themselves", () => {
  const table = open(
    `<plan id="doc">
      <templateRegion id="r"><p id="t"><templateVariable id="v" path="total" /></p>
        <templateComputed id="k" path="total">${script({ sum: "works", of: units })}</templateComputed></templateRegion>
      <templateUse id="u" region="r"><templateConnection id="l" path="works" to="lines" /></templateUse>
      <templateRepeat id="m" over="lines"><p id="p"><templateVariable id="c" path="rest" /></p>
        <templateComputed id="j" path="rest">${script({ subtract: [{ sum: "lines", from: "document", of: units }, units] })}</templateComputed></templateRepeat>
      <templateCollection id="s" path="lines"><templateItem id="a"><templateAnswer id="a1" path="units" value="3" /></templateItem></templateCollection>
      <templateCollection id="o" path="works"><templateItem id="b"><templateAnswer id="b1" path="units" value="4" /></templateItem></templateCollection>
    </plan>`,
    plan,
  );
  const hours = { ...units, read: "hours" };
  for (const owner of ["s", "m"]) {
    const next = rename(table, owner, "units", "hours");
    expect(next.get("j")?.props["expression"]).toEqual({
      subtract: [{ sum: "lines", from: "document", of: hours }, hours],
    });
    // The region also adds up "works" of the document, which the shared expression ties to it.
    expect(next.get("k")?.props["expression"]).toEqual({ sum: "works", of: hours });
    expect(["a1", "b1"].map((id) => next.get(id)?.props["path"])).toEqual(["hours", "hours"]);
  }
});

test("T04 A field keeps its name when the new one is taken or a pinned region uses the old", async () => {
  const table = open(nested, plan);
  const attempt = (owner: string, from: string, to: string) => () =>
    planTemplateRename(table, plan, from, to, {}, owner);
  expect(attempt("m", "name", "tasks")).toThrow("already exists");
  // The other place has no "day", but this one would then take the field from outside.
  expect(sites(attempt("r", "name", "day"))).toEqual(["y"]);
  expect(attempt("m", "missing", "other")).toThrow("no variable");
  expect(sites(attempt("a", "name", "title"))).toEqual(["a"]);

  const { table: offer, prices } = services();
  let region = "";
  const source = draft(offer, plan, (author) => (region = author.nameRegion(prices, prices)));
  const { pin, as } = library(source, plan);
  let use = "";
  const reference = pin(region);
  const { table: placed } = await reuse(table, plan, as(true), [reference], (author, builder) => {
    builder.insertNode(ROOT_ID, 0, { id: "prices", tag: "prices" });
    use = author.insertUse("prices", 0, reference);
  });
  const pinned = draft(placed, plan, (author) => author.connect(use, "services", "days"));
  expect(() => planTemplateRename(pinned, plan, "name", "title", {}, "m")).toThrow("pinned region");
});

test("T04 A new item or place makes a pending rename of a field stale", () => {
  const table = open(lines, plan);
  const item = {
    id: "z",
    tag: "templateItem",
    children: [{ id: "z1", tag: "templateAnswer", props: { path: "units", value: "9" } }],
  };
  const place = {
    id: "z",
    tag: "templateRepeat",
    props: { over: "lines" },
    children: [{ id: "zp", tag: "p", children: ["Row"] }],
  };
  for (const [parent, spec, outcome] of [
    ["s", item, "conflict"],
    ["doc", place, "conflict"],
    ["doc", { id: "z", tag: "p", children: ["Note"] }, "applied"],
  ] as const) {
    const { authority, join } = room(table, plan);
    const [alice, bob] = [join("alice"), join("bob")];
    const step = submitSemanticPlan(
      alice.client,
      planTemplateRename(table, plan, "units", "hours", {}, "m"),
    );
    bob.edit((_author, builder) =>
      builder.insertNode(parent === "doc" ? ROOT_ID : parent, 0, spec),
    );
    expect(bob.submit().outcome).toBe("applied");
    if (outcome === "conflict") {
      expect(alice.submit().reason).toBe("conflict: stale action reads");
      continue;
    }
    expect(alice.submit().outcome).toBe("applied");
    if (step.status !== "applied") throw new Error("expected an applied step");
    alice.client.undo(step.group);
    expect(alice.submit().outcome).toBe("applied");
    expect(Object.keys(inputs(authority.getTable(), plan, ["a"]))).toContain("units");
  }
});
