import { expect, test } from "bun:test";
import { ROOT_ID } from "../../src/index.ts";
import type { Table } from "../../src/index.ts";
import { plan } from "../support/collections.ts";
import { contract, open, save } from "../support/templates.ts";
import {
  binding,
  conditions,
  evidence,
  find,
  input,
  only,
  read,
  repeat,
  single,
  variable,
} from "../support/variants.ts";

const doc = (template: string, ...content: string[]): Table =>
  open(
    `<contract id="c"><templateRegion id="r">${template}</templateRegion>${content.join("")}</contract>`,
    contract,
  );
const values = (table: Table) =>
  find(table, contract).matches.map(({ rows, values: found }) => [rows, found]);

/** Fixed words around one row for each service. */
const listing = `<p id="h">Services</p>${repeat("m", "services", `<p id="p">${variable("v", "name")}: ${variable("w", "amount", "integer")}</p>`)}<p id="f">Total due</p>`;
const listed = (...rows: string[]): string =>
  ["Services", ...rows, "Total due"].map((text, index) => `<p id="p${index}">${text}</p>`).join("");

test("T05 Zero, one and many rows fit between a fixed header and footer", () => {
  for (const rows of [[], ["Design: 2"], ["Design: 2", "Review: 3", "Design: 2"]]) {
    const table = doc(listing, listed(...rows));
    const before = save(table, contract);
    const match = single(table, contract);
    expect(match.fit).toBe("exact");
    expect(match.values).toEqual({
      services: rows.map((row) => {
        const [name = "", amount] = row.split(": ");
        return { name, amount: Number(amount) };
      }),
    });
    expect(match.rows).toHaveLength(rows.length + 2);
    expect(match.missing).toEqual([]);
    expect(save(table, contract)).toBe(before);
  }
});

test("T05 Each item names the rows and the text it came from", () => {
  const match = single(doc(listing, listed("Design: 2", "Review: 3")), contract);
  const services = input(match, "services");
  expect(services).toMatchObject({ state: "proposed", contract: undefined, variables: [] });
  expect(services.captures).toMatchObject([
    { template: "m", parts: [{ node: "p1" }, { node: "p2" }] },
  ]);
  const [, review] = services.items;
  expect(review?.places).toEqual([
    {
      repeat: "m",
      position: 1,
      start: { parent: ROOT_ID, index: 3 },
      end: { parent: ROOT_ID, index: 4 },
      rows: ["p2"],
      evidence: [],
    },
  ]);
  expect(review?.inputs.map(({ path, captures }) => [path, captures[0]?.template])).toEqual([
    ["name", "v"],
    ["amount", "w"],
  ]);
});

test("T05 A row that does not fit is named, and rows before it are not reported as the whole", () => {
  const between = find(doc(listing, listed("Design: 2", "See below", "Review: 3")), contract);
  expect(between.matches).toEqual([]);
  expect(between.mismatches).toMatchObject([
    { kind: "structure", template: "v", path: "name", at: { parent: "p2", index: 0 } },
  ]);
  const invalid = find(doc(listing, listed("Design: 2", "Review: soon")), contract);
  expect(invalid.mismatches).toMatchObject([
    { kind: "constraint", path: "amount", at: { parent: "p2", index: 0, offset: 8 } },
  ]);
});

const lines = repeat(
  "m",
  "lines",
  `<p id="p">${variable("v", "voice")} — ${variable("w", "text")}</p>`,
);

test("T05 Ordered items end at content between them, which stays outside every match", () => {
  const table = doc(
    lines,
    '<p id="a">ALICE — Wait.</p><p id="b">BOB — Why?</p><p id="d">He sits down.</p><p id="e">ALICE — Listen.</p>',
  );
  const { matches } = find(table, contract);
  expect(matches.map(({ rows, values: found }) => [rows, found["lines"]])).toEqual([
    [
      ["a", "b"],
      [
        { voice: "ALICE", text: "Wait." },
        { voice: "BOB", text: "Why?" },
      ],
    ],
    [["e"], [{ voice: "ALICE", text: "Listen." }]],
  ]);
  // The gap lies between the end of one match and the start of the next.
  expect(matches.map(({ start, end }) => [start.index, end.index])).toEqual([
    [1, 3],
    [4, 5],
  ]);
  const resumed = find(table, contract, {}, { at: { parent: ROOT_ID, index: 3 } });
  expect(resumed.matches).toEqual([]);
  expect(resumed.mismatches).toMatchObject([{ at: { parent: "d" } }]);
});

test("T05 Every way to divide the content into items is reported", () => {
  const words = `<p id="p">${repeat("m", "names", `${variable("v", "name")}, `)}and more</p>`;
  expect(values(doc(words, '<p id="a">Ada, Bo, and more</p>'))).toEqual([
    [["a"], { names: [{ name: "Ada" }, { name: "Bo" }] }],
    [["a"], { names: [{ name: "Ada, Bo" }] }],
  ]);
});

test("T05 A repetition that shows nothing is no match and never keeps the search busy", () => {
  const table = doc(lines, '<p id="a">Nobody speaks.</p>');
  const place = { at: { parent: ROOT_ID, index: 1 } };
  expect(find(table, contract, {}, place).matches).toEqual([]);
  // Items that can hide everything do not repeat without end either.
  const hidden = only("w", { read: "on", type: "boolean" }, '<p id="p">On</p>');
  const nested = doc(
    repeat("m", "groups", repeat("n", "rows", hidden)),
    '<p id="a">On</p><p id="b">On</p>',
  );
  const found = find(nested, contract, {}, place);
  expect(found.exhausted).toBeUndefined();
  // Two rows of one group or two groups of one row.
  const on = { on: true };
  expect(found.matches.map((match) => match.values["groups"])).toEqual([
    [{ rows: [on, on] }],
    [{ rows: [on] }, { rows: [on] }],
  ]);
});

test("T05 An exhausted search is distinct from content that does not fit", () => {
  const rows = Array.from({ length: 40 }, (_, index) => `Item ${index}: ${index}`);
  const table = doc(listing, listed(...rows));
  const stopped = find(table, contract, {}, undefined, { maxSteps: 200 });
  expect(stopped.matches).toEqual([]);
  expect(stopped.exhausted).toMatchObject({ limit: "steps", definition: "r" });
  const complete = find(table, contract);
  expect(complete.exhausted).toBeUndefined();
  expect(complete.matches).toHaveLength(1);
  const names = Array.from({ length: 12 }, () => "a, ").join("");
  const words = `<p id="p">${repeat("m", "names", `${variable("v", "name")}, `)}end</p>`;
  const many = find(doc(words, `<p id="a">${names}end</p>`), contract, {}, undefined, {
    maxMatches: 5,
  });
  expect(many.matches).toHaveLength(5);
  expect(many.exhausted).toMatchObject({ limit: "matches" });
});

test("T05 A thousand rows are read as one collection within the default limit", () => {
  const rows = Array.from({ length: 1000 }, (_, index) => `Item ${index}: ${index}`);
  const match = single(doc(listing, listed(...rows)), contract);
  expect(input(match, "services").items).toHaveLength(1000);
  // The rows are not reported again as shorter runs that begin further down.
  const open = doc(lines, ...rows.map((row, index) => `<p id="l${index}">A — ${row}</p>`));
  expect(input(single(open, contract), "lines").items).toHaveLength(1000);
});

test("T05 Conditions and nested collections are read for each item", () => {
  const scenes = repeat(
    "m",
    "scenes",
    `<p id="p"><em>${variable("v", "title")}</em></p>${repeat("n", "lines", `<p id="q">${variable("w", "voice")}: ${variable("x", "beats", "integer")}${only("y", { greater: [{ read: "beats" }, { value: 3 }] }, " (slow)")}</p>`)}`,
  );
  const table = doc(
    scenes,
    '<p id="a"><em>One</em></p><p id="b">AL: 5 (slow)</p><p id="d">BO: 1</p><p id="e"><em>Two</em></p>',
  );
  const match = single(table, contract);
  expect(match.values).toEqual({
    scenes: [
      {
        title: "One",
        lines: [
          { voice: "AL", beats: 5 },
          { voice: "BO", beats: 1 },
        ],
      },
      { title: "Two", lines: [] },
    ],
  });
  const [first] = input(match, "scenes").items;
  if (first === undefined) throw new Error("expected an item");
  expect(input(first, "lines").items.map((item) => conditions(item.conditions))).toEqual([
    [["y", true, "met"]],
    [["y", false, "unmet"]],
  ]);
  // A condition that fails inside an item names the item.
  const wrong = single(
    doc(scenes, '<p id="a"><em>One</em></p><p id="b">AL: 1 (slow)</p>'),
    contract,
  );
  expect(wrong.conflicts).toMatchObject([{ path: "scenes.lines.beats", item: [0, 0] }]);
});

/** A price table and a schedule that show the same services. */
const offer = (
  order: Parameters<typeof repeat>[3],
  prices: readonly string[],
  schedule: readonly string[],
): Table =>
  open(
    `<plan id="doc"><templateRegion id="r"><prices id="t">${repeat("m", "services", `<price id="p" amount="0" />${binding("b", "p", "label", "name")}`)}</prices><schedule id="s">${repeat("n", "services", `<delivery id="d">${variable("v", "name")} in ${variable("w", "month")}</delivery>`, order)}</schedule></templateRegion><prices id="t2">${prices.map((label, index) => `<price id="x${index}" label="${label}" amount="0" />`).join("")}</prices><schedule id="s2">${schedule.map((text, index) => `<delivery id="y${index}">${text}</delivery>`).join("")}</schedule></plan>`,
    plan,
  );

test("T05 Rows in two places are paired by what they say, without a key and in any order", () => {
  const table = offer(
    { orderBy: "month" },
    ["Review", "Design"],
    ["Design in April", "Review in May"],
  );
  const services = input(single(table, plan), "services");
  expect(services.state).toBe("proposed");
  expect(services.value).toEqual([
    { name: "Review", month: "May" },
    { name: "Design", month: "April" },
  ]);
  expect(services.items.map(evidence)).toEqual([
    [[], ["value name"]],
    [[], ["value name"]],
  ]);
  expect(services.items.map(({ places }) => places.map(({ position }) => position))).toEqual([
    [0, 1],
    [1, 0],
  ]);
});

test("T05 Rows that nothing tells apart stay unpaired until the caller trusts their order", () => {
  const table = offer(
    undefined,
    ["Design", "Design", "Review"],
    ["Design in April", "Design in May", "Review in June"],
  );
  const match = single(table, plan);
  const services = input(match, "services");
  expect(services.state).toBe("ambiguous");
  expect(services.unpaired?.map(({ place, candidates }) => [place.rows, candidates])).toEqual([
    [["y0"], [0, 1]],
    [["y1"], [0, 1]],
  ]);
  // The third row is not in doubt.
  expect(services.value).toEqual([
    { name: "Design" },
    { name: "Design" },
    { name: "Review", month: "June" },
  ]);
  expect(match.missing).toEqual(["services.month"]);
  const trusted = input(single(table, plan, { inOrder: ["services"] }), "services");
  expect(trusted.state).toBe("proposed");
  expect(trusted.items.map(evidence)).toEqual([
    [[], ["value name", "position"]],
    [[], ["value name", "position"]],
    [[], ["value name"]],
  ]);
});

test("T05 A reference pairs rows that otherwise look the same", () => {
  const keyed = (first: string, second: string): Table =>
    open(
      `<plan id="doc"><templateRegion id="r"><prices id="t">${repeat("m", "services", `<price id="p" amount="0" label="Design" />${binding("b", "p", "key", "key")}`)}</prices><schedule id="s">${repeat("n", "services", `<delivery id="d">${variable("w", "month")}</delivery>${binding("e", "d", "of", "key")}`, { orderBy: "month" })}</schedule></templateRegion><prices id="t2"><price id="x0" key="A" label="Design" amount="0" /><price id="x1" key="B" label="Design" amount="0" /></prices><schedule id="s2"><delivery id="y0" of="${first}">April</delivery><delivery id="y1" of="${second}">May</delivery></schedule></plan>`,
      plan,
    );
  const services = input(single(keyed("B", "A"), plan), "services");
  expect(services.value).toEqual([
    { key: "A", month: "May" },
    { key: "B", month: "April" },
  ]);
  expect(services.items.map(evidence)).toEqual([
    [[], ["key key"]],
    [[], ["key key"]],
  ]);
  expect(single(keyed("B", "B"), plan)).toMatchObject({
    fit: "conflict",
    conflicts: [{ path: "services", message: "the places do not show the same items" }],
  });
});

test("T05 One remaining row is paired with the one item left, and says so", () => {
  const table = open(
    `<plan id="doc"><templateRegion id="r"><prices id="t">${repeat("m", "services", `<price id="p" amount="0" />${binding("b", "p", "label", "name")}`)}</prices><schedule id="s">${repeat("n", "services", `<delivery id="d">${variable("w", "month")}</delivery>`)}</schedule></templateRegion><prices id="t2"><price id="x" label="Design" amount="0" /></prices><schedule id="s2"><delivery id="y">May</delivery></schedule></plan>`,
    plan,
  );
  const services = input(single(table, plan), "services");
  expect(services.value).toEqual([{ name: "Design", month: "May" }]);
  expect(services.items.map(evidence)).toEqual([[[], ["only"]]]);
});

test("T05 Places with other rows or another order than the template gives are in conflict", () => {
  const conflict = (...given: Parameters<typeof offer>) => single(offer(...given), plan).conflicts;
  expect(conflict(undefined, ["Design", "Review"], ["Design in May"])).toMatchObject([
    {
      path: "services",
      message: "one place shows 2 items and another 1",
      captures: [{ template: "m" }, { template: "n" }],
    },
  ]);
  expect(conflict(undefined, ["Design"], ["Review in May"])).toMatchObject([
    { message: "the places do not show the same items" },
  ]);
  expect(
    conflict(undefined, ["Design", "Review"], ["Review in April", "Design in May"]),
  ).toMatchObject([{ message: "n shows the items in another order than the template gives them" }]);
  expect(
    conflict({ descending: true }, ["Design", "Review"], ["Review in April", "Design in May"]),
  ).toEqual([]);
});

test("T05 A place that shows only some items says what the others are not", () => {
  const list = (names: readonly string[]): string =>
    `<p id="a">Services</p>${names.map((name, index) => `<p id="n${index}">${name}</p>`).join("")}<p id="b">Urgent</p>`;
  const urgent = only(
    "w",
    { read: "urgent", type: "boolean" },
    `<p id="u">${variable("x", "name")}</p>`,
  );
  const table = (...rows: string[]): Table =>
    doc(
      `<p id="h">Services</p>${repeat("m", "services", `<p id="p">${variable("v", "name")}</p>`)}<p id="g">Urgent</p>${repeat("n", "services", urgent)}<p id="f">End</p>`,
      list(["Design", "Review"]),
      ...rows.map((name) => `<p id="z">${name}</p>`),
      '<p id="e">End</p>',
    );
  expect(single(table("Review"), contract)).toMatchObject({
    fit: "exact",
    values: {
      services: [
        { name: "Design", urgent: false },
        { name: "Review", urgent: true },
      ],
    },
  });
  expect(single(table("Repair"), contract)).toMatchObject({ fit: "conflict" });
});

test("T05 An item without the field that a place sorts by is reported as incomplete", () => {
  const table = doc(
    repeat("m", "rows", `<p id="p">${variable("v", "name")}</p>`, { orderBy: "rank" }),
    '<p id="a">Ada</p><p id="b">Bo</p>',
  );
  const match = single(table, contract);
  expect(match).toMatchObject({ fit: "exact", missing: ["rows.rank"] });
  expect(input(match, "rows").items.map(read)).toEqual([
    { name: ["proposed", "Ada"], rank: "missing" },
    { name: ["proposed", "Bo"], rank: "missing" },
  ]);
});

test("T05 A tool can require a field of every item", () => {
  const table = doc(lines, '<p id="a">ALICE — Wait.</p>');
  const requires = [{ path: "lines.voice" }, { path: "lines.tone" }];
  expect(single(table, contract, { requires }).applicability).toEqual({
    state: "pending",
    pending: ["lines.tone"],
    failed: [],
  });
  const strict = [{ path: "lines.text", contract: { maxLength: 3 } }];
  expect(single(table, contract, { requires: strict }).applicability).toMatchObject({
    state: "unsatisfied",
    failed: [{ path: "lines.text" }],
  });
});
