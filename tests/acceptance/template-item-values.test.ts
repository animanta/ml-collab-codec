import { expect, test } from "bun:test";
import {
  ChangeBuilder,
  CollectionAuthor,
  ROOT_ID,
  TemplateAuthor,
  applyChanges,
  createAllocator,
  editsOnlyAnswers,
  planTemplateRename,
  projectTemplate,
  proposeRepairs,
} from "../../src/index.ts";
import type { Table, TemplateExpression } from "../../src/index.ts";
import { createTemplateAdmission } from "../../src/template/admission.ts";
import { arrange, plan } from "../support/collections.ts";
import { library, reuse } from "../support/pins.ts";
import { draft, ids, inputs, open, reopened, shown, sites } from "../support/templates.ts";

const show = (table: Table): string => shown(projectTemplate(table, plan), plan);
const lines = (table: Table): string[] =>
  [...show(table).matchAll(/>([^<>]+)</g)].flatMap(([, line]) => (line?.trim() ? [line] : []));

const cost: TemplateExpression = {
  multiply: [
    { read: "units", type: "integer" },
    { read: "rate", contract: { type: "string", "x-decimal": true } },
  ],
};

/** Units and rate in one paragraph, the cost computed from them, and the cost shown elsewhere. */
const table = open(
  `<plan id="doc"><p id="h">Tax <templateVariable id="t" path="tax" type="integer" /></p>
    <templateRepeat id="m" over="lines"><p id="p"><templateVariable id="u" path="units" /> x <templateVariable id="r" path="rate" /> = <templateVariable id="c" path="cost" /></p>
      <templateComputed id="k" path="cost"><script type="application/json">{"expression":${JSON.stringify(cost)}}</script></templateComputed></templateRepeat>
    <templateRepeat id="n" over="lines" order-by="cost" descending="true"><p id="q">Pay <templateVariable id="d" path="cost" /></p></templateRepeat>
    <templateAnswer id="x" path="tax" value="2" />
    <templateCollection id="s" path="lines">
      <templateItem id="a"><templateAnswer id="a1" path="units" value="3" /><templateAnswer id="a2" path="rate">0.50</templateAnswer></templateItem>
      <templateItem id="b"><templateAnswer id="b1" path="units" value="2" /><templateAnswer id="b2" path="rate">10.25</templateAnswer></templateItem>
    </templateCollection>
  </plan>`,
  plan,
);

test("T04 Each item computes its own amount, which every repetition can show and order by", () => {
  for (const copy of [table, ...reopened(table, plan)]) {
    expect(lines(copy)).toEqual([
      "Tax 2",
      "3 x 0.50 = 1.50",
      "2 x 10.25 = 20.50",
      "Pay 20.50",
      "Pay 1.50",
    ]);
    expect(projectTemplate(copy, plan).complete).toBe(true);
  }
  const more = draft(table, plan, (author) => author.setAnswer(["a"], "units", 100));
  expect(lines(more).slice(1)).toEqual([
    "100 x 0.50 = 50.00",
    "2 x 10.25 = 20.50",
    "Pay 50.00",
    "Pay 20.50",
  ]);
  const open = draft(table, plan, (author) => author.setAnswer(["b"], "rate", undefined));
  const projection = projectTemplate(open, plan);
  expect(projection.complete).toBe(false);
  const amount = projection.scopes
    .find(({ instance }) => instance[0] === "b")
    ?.inputs.find(({ path }) => path === "cost");
  expect(amount?.state).toBe("pending");
  expect(amount?.computed?.waitingFor).toEqual([{ instance: ["b"], path: "rate" }]);
});

test("T04 A computed field of an item accepts no answer and keeps its type without items", () => {
  const refused = sites(() => {
    const filled = draft(table, plan, (author) => author.setAnswer(["a"], "cost", "9"));
    projectTemplate(filled, plan);
  });
  expect(refused).toContain("k");
  const typed = (type: string): string =>
    `<plan id="doc"><templateRepeat id="m" over="x"><p id="p"><templateVariable id="v" path="y" type="${type}" /></p><templateComputed id="k" path="y"><script type="application/json">{"expression":{"add":[{"read":"z","type":"integer"},{"value":1}]}}</script></templateComputed></templateRepeat></plan>`;
  expect(projectTemplate(open(typed("integer"), plan), plan).complete).toBe(false);
  expect(sites(() => projectTemplate(open(typed("boolean"), plan), plan))).toEqual(["k", "v"]);
});

test("T04 An item reads the document, but not what a single repetition shares with it", () => {
  const build = (extra: string, tax: string): Table =>
    open(
      `<plan id="doc"><p id="h"><templateVariable id="t" path="tax" type="integer" /></p>
        <templateRepeat id="m" over="lines">${extra}<p id="p"><templateVariable id="v" path="sum" /></p><templateComputed id="k" path="sum"><script type="application/json">{"expression":{"add":[{"read":"net","type":"integer"},${tax}]}}</script></templateComputed></templateRepeat>
        <templateAnswer id="x" path="tax" value="2" />
        <templateCollection id="s" path="lines"><templateItem id="a"><templateAnswer id="a1" path="net" value="3" /></templateItem></templateCollection></plan>`,
      plan,
    );
  const reading = build("", '{"read":"tax","from":"document"}');
  expect(lines(reading)).toEqual(["2", "5"]);
  const later = draft(reading, plan, (author) => author.setAnswer([], "tax", 7));
  expect(lines(later)).toEqual(["7", "10"]);
  const { effects } = planTemplateRename(reading, plan, "tax", "vat");
  const renamed = applyChanges(
    reading,
    effects.map(({ change }) => change),
  );
  expect(lines(renamed)).toEqual(["2", "5"]);
  expect(Object.keys(inputs(renamed, plan))).toEqual(["vat", "lines"]);
  const admission = createTemplateAdmission(plan);
  expect(admission.validate(reading, [], reading)).toBeNull();
  const builder = new ChangeBuilder(reading, { replica: "z", seq: 1 });
  new TemplateAuthor(builder, plan, createAllocator("z")).setAnswer([], "tax", 7);
  expect(admission.validate(builder.current(), builder.changes, reading)).toBeNull();
  expect(admission.counts.full).toBe(2);
  const shared = build('<templateConnection id="l" path="tax" to="tax" />', '{"read":"tax"}');
  expect(sites(() => projectTemplate(shared, plan))).toEqual(["k", "l"]);
});

test("T04 Computing inside repeated content replaces the equal answer of every item", () => {
  const base = open(
    `<plan id="doc"><templateRepeat id="m" over="lines"><p id="p"><templateVariable id="a" path="one" type="integer" />+1=<templateVariable id="b" path="two" type="integer" /></p></templateRepeat>
      <templateCollection id="s" path="lines"><templateItem id="i"><templateAnswer id="i1" path="one" value="1" /><templateAnswer id="i2" path="two" value="2" /></templateItem><templateItem id="j"><templateAnswer id="j1" path="one" value="4" /><templateAnswer id="j2" path="two" value="5" /></templateItem></templateCollection></plan>`,
    plan,
  );
  const next: TemplateExpression = { add: [{ read: "one" }, { value: 1 }] };
  const derived = draft(base, plan, (author) => author.compute("two", next, "m"));
  expect(lines(derived)).toEqual(lines(base));
  expect([derived.has("i2"), derived.has("j2")]).toEqual([false, false]);
  const wrong = draft(base, plan, (author) => author.setAnswer(["j"], "two", 9));
  expect(sites(() => draft(wrong, plan, (author) => author.compute("two", next, "m")))).toContain(
    "j2",
  );
});

test("T04 Every item selects its own alternatives", () => {
  let first = "";
  let second = "";
  const built = draft(
    open('<plan id="doc"><p id="x">Call</p><p id="y">Mail</p></plan>', plan),
    plan,
    (author, builder) => {
      const collections = new CollectionAuthor(builder, plan, createAllocator("c"));
      const alternatives = [
        { region: author.nameRegion("x", "x"), option: "call" },
        { region: author.nameRegion("y", "y"), option: "mail" },
      ];
      const choice = author.createChoice(alternatives, { path: "by", select: "one" });
      author.setAnswer([], "by", "call");
      collections.repeat(choice, choice, "people");
      first =
        projectTemplate(builder.current(), plan).scopes[0]?.inputs.find(
          ({ path }) => path === "people",
        )?.items?.[0] ?? "";
      second = collections.insertItem([], "people", 1);
    },
  );
  expect(lines(built)).toEqual(["Call"]);
  expect(projectTemplate(built, plan).complete).toBe(false);
  const chosen = draft(built, plan, (author) => author.setAnswer([second], "by", "mail"), "b");
  expect(lines(chosen)).toEqual(["Call", "Mail"]);
  expect(projectTemplate(chosen, plan).complete).toBe(true);
  expect(inputs(chosen, plan, [first])).toEqual({ by: ["answered", "call"] });
  const wrong = draft(built, plan, (author) => author.setAnswer([second], "by", "fax"), "b");
  expect(() => projectTemplate(wrong, plan)).toThrow("by");
});

test("T04 Limits on a selection hold for each item and cannot be shared outward", () => {
  const many = (link: string): Table =>
    open(
      `<plan id="doc"><templateRepeat id="m" over="people">${link}<templateChoice id="c" path="via" select="many" maximum="1"><templateRegion id="r1" option="call"><p id="x">Call</p></templateRegion><templateRegion id="r2" option="mail"><p id="y">Mail</p></templateRegion></templateChoice></templateRepeat>
        <templateCollection id="s" path="people"><templateItem id="i"><templateAnswer id="i1" path="via.call" value="true" /></templateItem><templateItem id="j"><templateAnswer id="j1" path="via.mail" value="true" /></templateItem></templateCollection></plan>`,
      plan,
    );
  const table = many("");
  expect(lines(table)).toEqual(["Call", "Mail"]);
  expect(projectTemplate(table, plan).complete).toBe(true);
  const both = draft(table, plan, (author) => author.setAnswer(["i"], "via.mail", true), "b");
  expect(sites(() => projectTemplate(both, plan))).toContain("c");
  const shared = many('<templateConnection id="l" path="via" to="via" />');
  expect(sites(() => projectTemplate(shared, plan))).toEqual(["c", "l"]);
});

test("T02 A pinned repetition brings no items, and each use has its own", async () => {
  const source = library(
    open(
      `<plan id="doc"><templateRegion id="r"><templateRepeat id="m" over="staff"><p id="p"><templateVariable id="v" path="name" /> is <templateVariable id="w" path="age" type="integer" /></p></templateRepeat>
        <templateRegion id="t"><templateRepeat id="n" over="pets"><p id="q"><templateVariable id="x" path="name" /></p></templateRepeat></templateRegion>
        <templateUse id="u" region="t"><templateCollection id="cu" path="pets"><templateItem id="SECRET-1"><templateAnswer id="a1" path="name">SECRET-CAT</templateAnswer></templateItem></templateCollection></templateUse></templateRegion>
        <templateCollection id="cs" path="staff"><templateItem id="SECRET-2"><templateAnswer id="a2" path="name">SECRET-ADA</templateAnswer><templateAnswer id="a3" path="age" value="41" /></templateItem></templateCollection></plan>`,
      plan,
    ),
    plan,
  );
  const pin = source.pin("r");
  const read = await source.as(true)(pin);
  expect(read.status).toBe("read");
  expect(JSON.stringify(read)).not.toMatch(/SECRET|41|templateItem|templateCollection/);
  const blank = open('<plan id="new"><p id="z">End</p></plan>', plan);
  const { table } = await reuse(blank, plan, source.as(true), [pin], (author) =>
    author.insertUse(ROOT_ID, 0, pin),
  );
  const use = ids(table, "templateUse").find((id) => table.get(id)?.parentId === ROOT_ID) ?? "";
  expect(inputs(table, plan, [use])).toEqual({
    staff: "unanswered",
    pets: "unanswered",
    "u.pets": "unanswered",
  });
  const filled = arrange(table, plan, (author) => {
    author.insertItem([use], "staff", 0, { name: "Bo", age: 7 });
    author.insertItem([use], "pets", 0, { name: "Rex" });
    author.insertItem([use], "u.pets", 0, { name: "Tom" });
  });
  expect(lines(filled)).toEqual(["Bo is 7", "Rex", "Tom", "End"]);
  expect(() =>
    arrange(table, plan, (author) => author.insertItem([use], "staff", 0, { age: "old" })),
  ).toThrow("age");
  // Items stored inside the pinned region itself are refused.
  const pinned = ids(table, "templateRegion")[0] ?? "";
  expect(() =>
    arrange(table, plan, (_author, builder) => {
      builder.insertNode(pinned, 0, {
        id: "bad",
        tag: "templateCollection",
        props: { path: "staff" },
      });
      projectTemplate(builder.current(), plan);
    }),
  ).toThrow("a pinned region holds no answers");
});

test("T04 Items from outside an isolated region cannot compute from its document", () => {
  const build = (from: string): Table =>
    open(
      `<plan id="doc"><templateRegion id="r" isolated="true"><templateRepeat id="m" over="lines"><p id="p"><templateVariable id="v" path="sum" /></p><templateComputed id="k" path="sum"><script type="application/json">{"expression":{"add":[{"read":"net","type":"integer"},{"read":"tax","type":"integer"${from}}]}}</script></templateComputed></templateRepeat></templateRegion>
        <templateUse id="u" region="r"><templateConnection id="l" path="lines" to="lines" /></templateUse></plan>`,
      plan,
    );
  expect(projectTemplate(build(""), plan).complete).toBe(false);
  expect(sites(() => projectTemplate(build(',"from":"document"'), plan))).toEqual(["k", "l"]);
});

test("T04 A person who may only fill cannot change how items compute", () => {
  const allowed = (edit: (author: TemplateAuthor) => void): boolean => {
    const builder = new ChangeBuilder(table, { replica: "f", seq: 1 });
    edit(new TemplateAuthor(builder, plan, createAllocator("f")));
    return editsOnlyAnswers(builder.changes, table);
  };
  expect(allowed((author) => author.setAnswer(["a"], "units", 5))).toBe(true);
  expect(allowed((author) => author.compute("cost", { read: "rate" }, "m"))).toBe(false);
});

test("T06 A repair leaves repeated content between two passages in place", () => {
  const between = open(
    `<plan id="doc"><templateRegion id="r"><p id="p1">Payment is due within five days</p><p id="p2">Signed by all parties today</p></templateRegion>
      <p id="q1">Payment is due within five days</p><templateRepeat id="m" over="people"><p id="x"><templateVariable id="v" path="name" /></p></templateRepeat><p id="q2">Signed by all parties today</p>
      <templateCollection id="s" path="people"><templateItem id="a"><templateAnswer id="a1" path="name">Ada</templateAnswer></templateItem></templateCollection></plan>`,
    plan,
  );
  const { repairs } = proposeRepairs(between, plan, [{ id: "r", region: "r" }], {
    within: ROOT_ID,
  });
  const blockers = repairs.flatMap(({ steps }) => steps.flatMap(({ blocker }) => blocker ?? []));
  expect(blockers).toContainEqual({
    at: ["m"],
    message: "one stored row shows this in every item, so it cannot be edited here",
  });
  expect(repairs.some(({ rows }) => rows.includes("x"))).toBe(false);
});
