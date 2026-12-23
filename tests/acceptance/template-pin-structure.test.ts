import { expect, test } from "bun:test";
import { ROOT_ID, listPins, projectTemplate, readStructure } from "../../src/index.ts";
import type { ChangeBuilder, StructureLookup, Table } from "../../src/index.ts";
import { library, reuse } from "../support/pins.ts";
import {
  contract,
  draft as stage,
  ids,
  inputs,
  offer,
  open,
  quote,
  reopened,
  save,
  shown,
} from "../support/templates.ts";

const show = (table: Table): string => shown(projectTemplate(table, contract), contract);

let steps = 0;
/** Stage an edit with IDs of its own, so that one test can stage several in a row. */
const draft: typeof stage = (table, schema, edit, prefix = `x${++steps}-`) =>
  stage(table, schema, edit, prefix);

/** The type of `terms.days` comes from a paragraph outside, and the answer is 30. */
const terms = open(
  `<contract id="c">
    <templateRegion id="r" name="payment"><p id="p">Due in <templateVariable id="v" path="terms.days" /> days, <templateVariable id="g" path="tone"><script type="application/json">{"contract":{"default":"please"}}</script></templateVariable></p></templateRegion>
    <deadline id="d" /><templateBinding id="b" element="d" property="days" path="terms.days" />
    <templateAnswer id="a" path="terms.days" value="30" />
  </contract>`,
  contract,
);
const blank = open('<contract id="n"><p id="q">Annex</p></contract>', contract);

/** A named region that contains a clause and two filled uses of it, one connected in part. */
const nested = open(
  `<contract id="c"><templateRegion id="r">
    <templateRegion id="s"><p id="p">Pay <templateVariable id="v" path="who" /> in <templateVariable id="w" path="days" type="integer" /><templateVariable id="k" path="law"><script type="application/json">{"contract":{"const":"Dutch"}}</script></templateVariable></p></templateRegion>
    <templateUse id="u1" region="s"><templateAnswer id="x1" path="who">SECRET-A</templateAnswer><templateAnswer id="x2" path="days" value="7" /></templateUse>
    <templateUse id="u2" region="s"><templateAnswer id="x3" path="who">SECRET-B</templateAnswer><templateConnection id="k2" path="days" to="days" /></templateUse>
  </templateRegion><templateAnswer id="a" path="days" value="9" /><templateAnswer id="a2" path="who">SECRET-C</templateAnswer></contract>`,
  contract,
);

test("T02 Answers inside the source never leave it, and each can be given again", async () => {
  const source = library(nested, contract);
  const pin = source.pin("r");
  const read = await source.as(true)(pin);
  expect(JSON.stringify(read)).not.toMatch(/SECRET|"7"|"9"|templateAnswer/);
  const { table } = await reuse(blank, contract, source.as(true), [pin], (author) =>
    author.insertUse(ROOT_ID, 0, pin),
  );
  const [use = ""] = ids(table, "templateUse").filter((id) => table.get(id)?.parentId === ROOT_ID);
  expect(inputs(table, contract, [use])).toEqual({
    who: "unanswered",
    days: "unanswered",
    law: ["fixed", "Dutch"],
    "u1.who": "unanswered",
    "u1.days": "unanswered",
    "u2.who": "unanswered",
  });
  const filled = draft(table, contract, (author) => {
    for (const [path, value] of Object.entries({
      who: "Ada",
      days: 1,
      "u1.who": "Bo",
      "u1.days": 2,
      "u2.who": "Cy",
    }))
      author.setAnswer([use], path, value);
  });
  const text = show(filled).replace(/<[^>]*>/g, " ");
  expect(text).toMatch(/Pay Ada in 1Dutch\s+Pay Bo in 2Dutch\s+Pay Cy in 1Dutch/);
  expect(projectTemplate(filled, contract).complete).toBe(true);
  // A fixed decision stays fixed and the integer type still holds.
  for (const [path, value] of [
    ["law", "French"],
    ["u1.days", "soon"],
  ] as const) {
    const wrong = draft(filled, contract, (author) => author.setAnswer([use], path, value));
    expect(() => projectTemplate(wrong, contract)).toThrow(path);
  }
});

test("T02 Inputs of uses at every depth reach the pinned use under stable names", async () => {
  const deep = open(
    `<contract id="c"><templateRegion id="r" isolated="true">
      <templateRegion id="s"><templateRegion id="t"><p id="p"><templateVariable id="v" path="x" /></p></templateRegion><templateUse id="in" region="t"><templateAnswer id="x1" path="x">SECRET</templateAnswer></templateUse></templateRegion>
      <templateUse id="out" region="s"><templateAnswer id="x2" path="x">SECRET</templateAnswer></templateUse>
      <templateAnswer id="x3" path="x">SECRET</templateAnswer>
    </templateRegion></contract>`,
    contract,
  );
  const source = library(deep, contract);
  const pin = source.pin("r");
  const { table } = await reuse(blank, contract, source.as(true), [pin], (author) =>
    author.insertUse(ROOT_ID, 0, pin),
  );
  expect(save(table, contract)).not.toContain("SECRET");
  const use = ids(table, "templateUse").find((id) => table.get(id)?.parentId === ROOT_ID) ?? "";
  expect(Object.keys(inputs(table, contract, [use])).sort()).toEqual([
    "in.x",
    "out.in.x",
    "out.x",
    "x",
  ]);
  const filled = draft(table, contract, (author) =>
    ["x", "in.x", "out.x", "out.in.x"].forEach((path, index) =>
      author.setAnswer([use], path, `n${index}`),
    ),
  );
  expect(show(filled).replace(/<[^>]*>|\s/g, "")).toBe("n0n1n2n3Annex");
});

test("T02 A shared value and content inside the source become inputs without their owner", () => {
  const table = open(
    `<contract id="c"><templateRegion id="r"><templateRegion id="s"><p id="p"><templateVariable id="v" path="name" /></p><templateVariable id="w" path="body" type="content" /></templateRegion><p id="q"><templateVariable id="n" path="age" /></p>
      <templateUse id="u" region="s"><templateOwner id="o" path="name" type="string" document="people/ada" epoch="1" revision="2" field="name" /><templateAnswer id="x" path="body"><p id="z">PRIVATE</p></templateAnswer></templateUse></templateRegion>
      <templateOwner id="o2" path="age" type="integer" document="people/bo" epoch="1" revision="2" field="age" /></contract>`,
    contract,
  );
  const reference = { document: "doc", epoch: "e", revision: 0, node: "r" };
  const read = readStructure(table, contract, reference);
  const text = JSON.stringify(read);
  expect(read.status).toBe("read");
  expect(text).not.toMatch(/PRIVATE|people/);
  expect(text).toContain('"to":"u.name"');
  expect(text).toContain('"to":"u.body"');
  // The type that the other owner recorded still applies to the region's own input.
  expect(text).toContain('"contract":{"type":"integer"}');
});

test("T02 Rows keep their references in every use, and a lost key is refused", async () => {
  const table = open(
    `<quote id="q" client="Ada"><templateRegion id="r"><row id="a" key="k" price="2" unit="hour" /><row id="b" unit="day" /></templateRegion><row id="o" key="far" price="2" unit="hour" />
      <templateBinding id="b1" element="b" property="after" path="after"><script type="application/json">{"contract":{"default":"k"}}</script></templateBinding><templateBinding id="b2" element="b" property="price" path="price" />
      <templateAnswer id="x" path="price" value="3" /></quote>`,
    quote,
  );
  const source = library(table, quote);
  const pin = source.pin("r");
  const target = open(
    '<quote id="t" client="Bo"><row id="a" key="k" price="1" unit="day" /></quote>',
    quote,
  );
  const { table: used } = await reuse(target, quote, source.as(true), [pin], (author) => {
    author.insertUse(ROOT_ID, 1, pin);
    author.insertUse(ROOT_ID, 2, pin);
  });
  for (const copy of [used, ...reopened(used, quote)]) {
    const filled = draft(copy, quote, (author) =>
      ids(copy, "templateUse").forEach((use, index) => author.setAnswer([use], "price", index)),
    );
    const scopes = projectTemplate(filled, quote).scopes.slice(1);
    const keys = scopes.map(({ content = [] }) => {
      const [first, second] = content.filter((item) => typeof item !== "string");
      expect(second?.props["after"]).toBe(first?.props["key"] ?? "none");
      return first?.props["key"];
    });
    expect(new Set([...keys, "k"]).size).toBe(3);
  }
  const outward = draft(table, quote, (_author, builder) => {
    builder.set("b1", "contract", undefined);
    builder.insertNode(ROOT_ID, 0, {
      id: "y",
      tag: "templateAnswer",
      props: { path: "after" },
      children: ["far"],
    });
  });
  // An answer may point outside, because it stays behind. Stored content may not.
  expect(readStructure(outward, quote, pin).status).toBe("read");
  const fixed = draft(table, quote, (_author, builder) =>
    builder.set("b1", ["contract", "default"], "far"),
  );
  const refused = readStructure(fixed, quote, pin);
  expect(refused).toMatchObject({ status: "refused", diagnostics: [{ at: "r" }] });
});

test("T02 A region that needs its surroundings is refused without naming them", () => {
  const reference = { document: "doc", epoch: "e", revision: 0, node: "r" };
  const outside = open(
    '<contract id="c"><templateRegion id="far"><p id="p">Far</p></templateRegion><templateRegion id="r"><templateUse id="u" region="far" /></templateRegion></contract>',
    contract,
  );
  const read = readStructure(outside, contract, reference);
  expect(read).toMatchObject({ status: "refused", diagnostics: [{ at: "u" }] });
  expect(JSON.stringify(read)).not.toContain("far");

  const inner = (props: string): Table =>
    open(
      `<contract id="c"><templateRegion id="r"><templateRegion id="s" isolated="true"><p id="p"><templateVariable id="v" path="x" />${props}</p></templateRegion></templateRegion></contract>`,
      contract,
    );
  expect(readStructure(inner(""), contract, reference)).toMatchObject({
    status: "refused",
    diagnostics: [{ at: "s" }, { at: "v" }],
  });
  const constant = open(
    '<contract id="c"><templateRegion id="r"><templateRegion id="s" isolated="true"><p id="p"><templateVariable id="v" path="x"><script type="application/json">{"contract":{"const":"NL"}}</script></templateVariable></p></templateRegion></templateRegion></contract>',
    contract,
  );
  expect(readStructure(constant, contract, reference).status).toBe("read");
});

test("T02 Pins of pins are self-contained, and a cycle is refused", async () => {
  const base = library(terms, contract);
  const first = base.pin("r");
  // Document "mid" places the pinned payment terms inside a region of its own.
  const frame = open(
    '<contract id="m"><templateRegion id="f"><p id="t">Frame</p></templateRegion></contract>',
    contract,
  );
  const mid = await reuse(frame, contract, base.as(true), [first], (author) =>
    author.insertUse("f", 1, first),
  );
  const middle = { document: "mid", epoch: "e", revision: 4, node: "f" };
  const readMid: StructureLookup = (reference) =>
    Promise.resolve(readStructure(mid.table, contract, reference));
  const { table } = await reuse(blank, contract, readMid, [middle], (author) =>
    author.insertUse(ROOT_ID, 0, middle),
  );
  expect(
    listPins(table)
      .map(({ reference }) => reference.document)
      .sort(),
  ).toEqual(["doc", "mid"]);
  const outer = ids(table, "templateUse").find((id) => table.get(id)?.parentId === ROOT_ID) ?? "";
  const [days = ""] = Object.keys(inputs(table, contract, [outer])).filter((path) =>
    path.endsWith("terms.days"),
  );
  for (const copy of reopened(table, contract))
    expect(show(draft(copy, contract, (author) => author.setAnswer([outer], days, 12)))).toContain(
      "Due in 12 days, please",
    );

  // The pinned region cannot be pinned again from here. Its source is the one to use.
  const [pinned] = listPins(table);
  expect(readStructure(table, contract, { ...middle, node: pinned?.region ?? "" }).status).toBe(
    "elsewhere",
  );

  // "doc" now reuses the frame that contains its own earlier region.
  const [answer = ""] = ids(terms, "templateAnswer");
  expect(answer).toBe("a");
  const back = await reuse(terms, contract, readMid, [middle], (author) =>
    author.insertUse("r", 1, middle),
  );
  const cyclic = readStructure(back.table, contract, { ...first, revision: 1 });
  expect(cyclic).toMatchObject({ status: "refused", diagnostics: [{ at: "r" }] });
  expect(JSON.stringify(cyclic)).toContain("earlier revision of itself");
  // Under another node the same content is finite, so it stays usable.
  expect(show(back.table)).toContain("Frame");
});

test("T02 The digest depends on content, not on IDs, text runs or explicit defaults", () => {
  const reference = { document: "doc", epoch: "e", revision: 0, node: "r" };
  const digest = (table: Table, node = "r"): string => {
    const read = readStructure(table, contract, { ...reference, node });
    if (read.status !== "read") throw new Error(JSON.stringify(read));
    return read.digest;
  };
  const table = open(
    '<contract id="c"><templateRegion id="r" name="Größe"><p id="p">Größe 漢 😀 <em>very</em> long</p><deadline id="d" days="3" label="" /></templateRegion></contract>',
    contract,
  );
  const [run = ""] = table.get("p")?.children ?? [];
  const split = draft(table, contract, (_author, builder) => {
    builder.split(run, 3);
    builder.insertNode("p", 0, "");
  });
  for (const same of [split, ...reopened(split, contract)])
    expect(digest(same)).toBe(digest(table));
  const copied = draft(table, contract, (author) => author.copyRegion(table, "r", ROOT_ID, 1));
  const isolated = draft(table, contract, (author) => author.isolateRegion("r"));
  const copy = ids(copied, "templateRegion").find((id) => id !== "r") ?? "";
  expect(new Set([digest(table), digest(isolated), digest(copied, copy)]).size).toBe(1);
  for (const edit of [
    (builder: ChangeBuilder) => builder.textInsert(run, 0, "x"),
    (builder: ChangeBuilder) => builder.set("d", "days", 4),
    (builder: ChangeBuilder) => builder.set("d", "grace", 6),
    (builder: ChangeBuilder) => builder.moveNode("d", "r", 0),
  ])
    expect(digest(draft(table, contract, (_author, builder) => edit(builder)))).not.toBe(
      digest(table),
    );
});

test("T02 Choices and computed values keep working in a pinned region", async () => {
  const base = open(
    '<offer id="o"><service id="s1" name="Work" currency="EUR" units="1" price="12.50" /><note id="n1">Card</note><note id="n2">Bank</note><note id="n3">Total <templateVariable id="v" path="total" />, tax <templateVariable id="w" path="tax" /></note></offer>',
    offer,
  );
  const table = draft(base, offer, (author) => {
    author.markProperty("s1", "price", { path: "price" });
    author.setAnswer([], "rate", "2.00");
    const card = author.nameRegion("n1", "n1");
    const bank = author.nameRegion("n2", "n2");
    author.createChoice(
      [
        { region: card, option: "card" },
        { region: bank, option: "bank" },
      ],
      { path: "payment", select: "one" },
    );
    const region = author.nameRegion("s1", "n3", "price");
    author.compute("total", { add: [{ read: "price" }, { value: "1.00" }] }, region);
    // The tax is computed outside, so the pinned region needs it as an input.
    author.compute("tax", {
      multiply: [{ read: "rate", contract: { type: "string", "x-decimal": true } }, { value: "2" }],
    });
    author.setAnswer([], "payment", "card");
  });
  const region = ids(table, "templateRegion").find((id) => table.get(id)?.props["name"]) ?? "";
  const source = library(table, offer);
  const pin = source.pin(region);
  const blankOffer = open('<offer id="z" />', offer);
  const { table: used } = await reuse(blankOffer, offer, source.as(true), [pin], (author) =>
    author.insertUse(ROOT_ID, 0, pin),
  );
  expect(save(used, offer)).not.toMatch(/12\.50|>card</);
  const [use = ""] = ids(used, "templateUse");
  for (const copy of reopened(used, offer)) {
    const filled = draft(copy, offer, (author) =>
      author
        .setAnswer([use], "price", "3.25")
        .setAnswer([use], "payment", "bank")
        .setAnswer([use], "tax", "0.50"),
    );
    const projection = projectTemplate(filled, offer);
    expect(projection.complete).toBe(true);
    const text = shown(projection, offer).replace(/<[^>]*>/g, " ");
    expect(text).toMatch(/^\s+Bank\s+Total 4.25, tax 0.50\s+$/);
    expect(inputs(filled, offer, [use])).toMatchObject({ total: ["computed", "4.25"] });
  }
});

test("T02 Computed values of a nested use need no input of their own", () => {
  const table = open(
    '<contract id="c"><templateRegion id="r"><templateRegion id="s"><p id="p"><templateVariable id="v" path="sum" /></p></templateRegion><templateUse id="u" region="s"><templateAnswer id="x" path="n" value="4" /></templateUse></templateRegion></contract>',
    contract,
  );
  const computed = draft(table, contract, (author) => {
    author.compute("sum", { add: [{ read: "n", type: "integer" }, { value: 1 }] }, "s");
  });
  const read = readStructure(computed, contract, {
    document: "doc",
    epoch: "e",
    revision: 0,
    node: "r",
  });
  const text = JSON.stringify(read);
  expect(read.status).toBe("read");
  expect(text).toContain('"to":"u.n"');
  expect(text).not.toContain("u.sum");
});
