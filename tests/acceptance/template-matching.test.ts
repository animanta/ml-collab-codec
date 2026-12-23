import { expect, test } from "bun:test";
import { matchTemplates, ROOT_ID } from "../../src/index.ts";
import type { MatchPlace, Table, TemplateDefinition, TemplateSchema } from "../../src/index.ts";
import { contract, draft, inputs, open, quote, run, save, sites } from "../support/templates.ts";

const everywhere: MatchPlace = { within: ROOT_ID };

const search = (
  table: Table,
  schema: TemplateSchema,
  definitions: (Partial<TemplateDefinition> & { region?: string })[],
  place: MatchPlace = everywhere,
  limits = {},
) =>
  matchTemplates(
    table,
    schema,
    definitions.map((definition) => ({ id: definition.region ?? "document", ...definition })),
    place,
    limits,
  );

const doc = (...parts: string[]): Table =>
  open(`<contract id="c">${parts.join("")}</contract>`, contract);
/** A paragraph pattern with a fixed prefix. `days` is an integer. */
const due =
  '<templateRegion id="r"><p id="rp">Due in <templateVariable id="rv" path="days" type="integer" /> days</p></templateRegion>';

test("T05 A cursor consumes one paragraph, resumes after it and explains the next mismatch", () => {
  const table = doc(due, '<p id="a">Due in 30 days</p><p id="b">Payable in 30 days</p>');
  const before = save(table, contract);
  const first = search(table, contract, [{ region: "r" }], { at: { parent: ROOT_ID, index: 1 } });
  expect(first.mismatches).toEqual([]);
  expect(first.exhausted).toBeUndefined();
  const [match] = first.matches;
  expect(match).toMatchObject({
    start: { parent: ROOT_ID, index: 1 },
    end: { parent: ROOT_ID, index: 2 },
    rows: ["a"],
    fit: "exact",
    values: { days: 30 },
    missing: [],
    identities: [{ template: "rp", source: "a" }],
  });
  expect(match?.inputs).toEqual([
    {
      path: "days",
      contract: { type: "integer" },
      state: "proposed",
      value: 30,
      variables: [],
      captures: [{ template: "rv", parts: [{ run: run(table, "a"), from: 7, to: 9 }], value: 30 }],
    },
  ]);
  if (match === undefined) throw new Error("expected a match");
  const next = search(table, contract, [{ region: "r" }], { at: match.end });
  expect(next.matches).toEqual([]);
  expect(next.mismatches).toMatchObject([
    {
      kind: "structure",
      template: run(table, "rp"),
      at: { parent: "b", index: 0 },
      message: 'expected "Due in " but found "Payable in 30 days"',
    },
  ]);
  expect(save(table, contract)).toBe(before);
  // The region's own paragraph is not reported by a search.
  expect(search(table, contract, [{ region: "r" }]).matches.map(({ rows }) => rows)).toEqual([
    ["a"],
  ]);
});

test("T05 Field constraints and unreadable values are reported as such", () => {
  const strict = due.replace(
    ' type="integer" />',
    '><script type="application/json">{"contract":{"type":"integer","maximum":60}}</script></templateVariable>',
  );
  const table = doc(strict, '<p id="a">Due in thirty days</p><p id="b">Due in 90 days</p>');
  for (const [index, message] of [
    [1, '"thirty" does not convert'],
    [2, "60"],
  ] as const) {
    const { matches, mismatches } = search(table, contract, [{ region: "r" }], {
      at: { parent: ROOT_ID, index },
    });
    expect(matches).toEqual([]);
    expect(mismatches).toMatchObject([{ kind: "constraint", template: "rv", path: "days" }]);
    expect(mismatches[0]?.message).toContain(message);
  }
});

const shared =
  '<templateRegion id="r"><p id="rp">Due in <templateVariable id="rv" path="days" /> days</p><deadline id="rd" /><templateBinding id="rb" element="rd" property="days" path="days" /></templateRegion>';

test("T05 Text and a property that share an input agree or report both uses", () => {
  const table = doc(
    shared,
    '<p id="a">Due in 30 days</p><deadline id="ad" days="30" />',
    '<p id="b">Due in 30 days</p><deadline id="bd" days="45" />',
  );
  const { matches } = search(table, contract, [{ region: "r" }]);
  expect(matches.map(({ rows, fit, values }) => [rows, fit, values])).toEqual([
    [["a", "ad"], "exact", { days: 30 }],
    [["b", "bd"], "conflict", {}],
  ]);
  const [conflict] = matches[1]?.conflicts ?? [];
  expect(conflict).toMatchObject({
    path: "days",
    captures: [
      { template: "rv", value: 30, parts: [{ run: run(table, "b") }] },
      { template: "rb", value: 45, property: { node: "bd", name: "days" } },
    ],
  });
  expect(matches[1]?.missing).toEqual(["days"]);
});

const phrase =
  '<p id="host">Terms: <templateRegion id="r">Due in <templateVariable id="rv" path="days" type="integer" /> days</templateRegion>.</p>';

test("T05 An unanswered variable corresponds to the template's input and gains no answer", () => {
  const table = doc(
    phrase,
    '<p id="a">Note: Due in <templateVariable id="v" path="terms.days" type="integer" /> days, please.</p>',
    '<p id="b">Within <templateVariable id="w" path="terms.days" /></p>',
  );
  const before = save(table, contract);
  const { matches } = search(table, contract, [{ region: "r" }]);
  expect(matches).toHaveLength(1);
  expect(matches[0]).toMatchObject({
    start: { parent: "a", index: 0, offset: 6 },
    end: { parent: "a", index: 2, offset: 5 },
    fit: "exact",
    values: {},
    missing: ["days"],
    inputs: [
      {
        path: "days",
        state: "unresolved",
        variables: [{ instance: [], path: "terms.days", site: "v" }],
      },
    ],
  });
  expect(matches[0]?.inputs[0]?.value).toBeUndefined();
  expect(save(table, contract)).toBe(before);
  expect(inputs(table, contract)["terms.days"]).toBe("unanswered");
  // Once answered, the same variable is reported with its current value, not as a proposal.
  const filled = draft(table, contract, (author) => author.setAnswer([], "terms.days", 45));
  expect(search(filled, contract, [{ region: "r" }]).matches[0]).toMatchObject({
    values: { days: 45 },
    missing: [],
    inputs: [{ state: "current", value: 45, variables: [{ path: "terms.days" }] }],
  });
});

test("T05 Incompatible declarations and mixed answers are conflicts", () => {
  const typed = doc(
    phrase,
    '<p id="a">Due in <templateVariable id="v" path="flag" type="boolean" /> days</p>',
  );
  const [match] = search(typed, contract, [{ region: "r" }]).matches;
  expect(match?.fit).toBe("conflict");
  expect(match?.conflicts[0]?.message).toContain("flag declares something else");
  const half = doc(
    shared,
    '<p id="a">Due in <templateVariable id="v" path="terms.days" /> days</p><deadline id="ad" days="30" />',
  );
  const [mixed] = search(half, contract, [{ region: "r" }]).matches;
  expect(mixed?.inputs[0]).toMatchObject({ state: "conflict" });
  expect(mixed?.values).toEqual({});
  expect(mixed?.conflicts[0]?.message).toContain("unanswered variable");
});

test("T05 Every definition and every division of the content is kept", () => {
  const table = doc(
    '<templateRegion id="pair"><p id="x"><templateVariable id="x1" path="first" /> and <templateVariable id="x2" path="second" /></p></templateRegion>',
    '<templateRegion id="any"><p id="y"><templateVariable id="y1" path="text" /></p></templateRegion>',
    '<p id="a">salt and pepper and oil</p>',
  );
  const place = { within: ROOT_ID, from: 2 };
  const { matches } = search(table, contract, [{ region: "pair" }, { region: "any" }], place);
  expect(matches.map(({ definition, values }) => [definition.id, values])).toEqual([
    ["pair", { first: "salt", second: "pepper and oil" }],
    ["pair", { first: "salt and pepper", second: "oil" }],
    ["any", { text: "salt and pepper and oil" }],
  ]);
  const capped = search(table, contract, [{ region: "pair" }, { region: "any" }], place, {
    maxMatches: 1,
  });
  expect(capped.matches).toHaveLength(1);
  expect(capped.exhausted).toMatchObject({ limit: "matches", definition: "pair" });
  const stopped = search(table, contract, [{ region: "pair" }], place, { maxSteps: 3 });
  expect(stopped.matches).toEqual([]);
  expect(stopped.exhausted).toEqual({
    limit: "steps",
    definition: "pair",
    at: { parent: ROOT_ID, index: 2 },
  });
});

test("T05 Repeated text stays attributed to its own occurrence", () => {
  const table = doc(
    phrase,
    '<p id="a">Due in 5 days or Due in 50 days, not Overdue in 5 days</p><p id="b">Due in 5 days</p>',
  );
  const { matches } = search(table, contract, [{ region: "r" }]);
  expect(matches.map(({ start, values }) => [start.parent, start.offset ?? 0, values])).toEqual([
    ["a", 0, { days: 5 }],
    ["a", 17, { days: 50 }],
    ["b", 0, { days: 5 }],
  ]);
  const inner = search(table, contract, [{ region: "r" }], { within: "b" });
  expect(inner.matches.map(({ rows }) => rows)).toEqual([[run(table, "b")]]);
});

test("T05 A value at the end of a phrase does not split words or numbers", () => {
  const pay =
    '<p id="host"><templateRegion id="r">Pay <templateVariable id="v" path="n" type="number" /></templateRegion></p>';
  for (const [text, found] of [
    ["Pay 12.5 now", [12.5]],
    ["Pay 1,200 now", []],
    ["Pay 12. Then go", [12]],
    ["Pay 12px", []],
    ["Pay -3", [-3]],
    ["お支払い Pay 7円", [7]],
  ] as const) {
    const { matches } = search(doc(pay, `<p id="a">${text}</p>`), contract, [{ region: "r" }]);
    expect(matches.map(({ values }) => values["n"])).toEqual([...found]);
  }
});

test("T05 Adjacent variables divide between words or between a number and its unit", () => {
  const size =
    '<templateRegion id="r"><p id="s"><templateVariable id="n" path="size" type="number" /><templateVariable id="u" path="unit" /></p></templateRegion>';
  const { matches } = search(doc(size, '<p id="a">30px</p>'), contract, [{ region: "r" }]);
  expect(matches.map(({ values }) => values)).toEqual([{ size: 30, unit: "px" }]);
});

const rowsPattern =
  '<templateRegion id="r"><row id="p1" key="k" unit="hour" /><row id="p2" after="k" price="3" unit="day" /><templateBinding id="b" element="p1" property="price" path="service.price" /></templateRegion>';

test("T05 Structured rows match with keys renamed together, and a wrong reference is explained", () => {
  const table = open(
    `<quote id="q" client="Ada">${rowsPattern}<row id="a1" key="m" price="8" unit="hour" /><row id="a2" after="m" price="3" unit="day" /><row id="b1" key="n" price="9" unit="hour" /><row id="b2" after="m" price="3" unit="day" /></quote>`,
    quote,
  );
  const { matches } = search(table, quote, [{ region: "r" }]);
  expect(matches.map(({ rows, values }) => [rows, values])).toEqual([
    [["a1", "a2"], { service: { price: 8 } }],
  ]);
  expect(matches[0]?.identities).toEqual([
    { template: "p1", source: "a1" },
    { template: "p2", source: "a2" },
  ]);
  const wrong = search(table, quote, [{ region: "r" }], { at: { parent: ROOT_ID, index: 3 } });
  expect(wrong.mismatches).toMatchObject([{ kind: "reference", template: "p2" }]);
  const day = search(table, quote, [{ region: "r" }], { at: { parent: ROOT_ID, index: 2 } });
  expect(day.mismatches[0]?.message).toBe('"key" is "k" in the template and absent here');
});

test("T05 A whole document is a template for another document", () => {
  const template = open(
    '<quote id="t"><row id="tr" unit="hour" /><templateBinding id="b1" element="t" property="client" path="client" /><templateBinding id="b2" element="tr" property="price" path="price" /><templateBinding id="b3" element="tr" property="contact" path="contact" /><templateAnswer id="ans" path="client" value="Someone" /></quote>',
    quote,
  );
  const target = open(
    '<quote id="q" client="Ada"><row id="a" price="2" unit="hour" /></quote>',
    quote,
  );
  const [match, ...rest] = search(target, quote, [{ table: template }]).matches;
  expect(rest).toEqual([]);
  // The template's own answer plays no part, and an absent optional property is not missing.
  expect(match).toMatchObject({ fit: "exact", values: { client: "Ada", price: 2 }, missing: [] });
  expect(match?.inputs.find(({ path }) => path === "contact")?.state).toBe("missing");
  const longer = open(
    '<quote id="q" client="Ada"><row id="a" price="2" unit="hour" /><row id="b" price="2" unit="hour" /></quote>',
    quote,
  );
  expect(search(longer, quote, [{ table: template }]).mismatches[0]?.message).toContain(
    "unexpected <row>",
  );
  expect(search(target, quote, [{ table: template }], { within: "a" }).matches).toEqual([]);
});

test("T05 Fit, missing inputs and the caller's requirements are independent", () => {
  const table = doc(due, '<p id="a">Due in 30 days</p>');
  const definition = {
    region: "r",
    requires: [
      { path: "days", type: "integer", contract: { maximum: 15 } },
      { path: "voice", type: "string" },
    ],
  } as const;
  const [pending] = search(table, contract, [definition]).matches;
  expect(pending).toMatchObject({ fit: "exact", missing: [], values: { days: 30 } });
  expect(pending?.applicability).toMatchObject({
    state: "unsatisfied",
    pending: ["voice"],
    failed: [{ path: "days" }],
  });
  const state = (maximum: number, facts: Record<string, string>) =>
    search(table, contract, [
      {
        ...definition,
        requires: [{ path: "days", contract: { maximum } }, { path: "voice" }],
        facts,
      },
    ]).matches[0]?.applicability.state;
  expect(state(30, {})).toBe("pending");
  expect(state(30, { voice: "ada-1" })).toBe("satisfied");
});

test("T05 Content variables capture nodes, and nested uses are compared as shown", () => {
  const table = doc(
    '<templateRegion id="r"><p id="i">Intro</p><templateVariable id="v" path="body" type="content" /><p id="e">End</p></templateRegion>',
    '<templateRegion id="outer"><templateUse id="n" region="small"><templateAnswer id="na" path="x" value="7" /></templateUse><p id="tail">Tail</p></templateRegion>',
    '<templateRegion id="small"><p id="s">Room <templateVariable id="sv" path="x" /></p></templateRegion>',
    '<p id="a1">Intro</p><p id="a2">One</p><deadline id="a3" days="1" /><p id="a4">End</p>',
    '<p id="b1">Room 7</p><p id="b2">Tail</p>',
  );
  const { matches } = search(table, contract, [{ region: "r" }, { region: "outer" }]);
  expect(matches.map(({ definition, rows }) => [definition.id, rows])).toEqual([
    ["r", ["a1", "a2", "a3", "a4"]],
    ["outer", ["b1", "b2"]],
  ]);
  expect(matches[0]?.inputs[0]).toMatchObject({
    state: "proposed",
    captures: [{ parts: [{ node: "a2" }, { node: "a3" }] }],
    content: [
      { tag: "p", content: ["One"] },
      { tag: "deadline", props: { days: 1, grace: 5 } },
    ],
  });
});

test("T05 A deep or long document is searched without recursion limits", () => {
  const many = Array.from({ length: 3000 }, (_, i) => `<p id="p${i}">Line ${i}</p>`).join("");
  const table = doc(
    '<templateRegion id="r"><p id="l">Line <templateVariable id="v" path="n" type="integer" /></p></templateRegion>',
    many,
  );
  const template = open(`<contract id="t">${many}</contract>`, contract);
  const found = search(table, contract, [{ region: "r" }], everywhere, { maxMatches: 5000 });
  expect(found.matches).toHaveLength(3000);
  expect(search(template, contract, [{ table: template }]).matches).toHaveLength(1);
});

test("T05 Unusable templates and places are refused", () => {
  const table = doc('<templateRegion id="r" />', '<p id="a">x</p>');
  expect(sites(() => search(table, contract, [{ region: "r" }]))).toEqual(["r"]);
  expect(sites(() => search(table, contract, [{ region: "a" }]))).toEqual(["a"]);
  expect(sites(() => search(table, contract, [], { within: "zz" }))).toEqual(["zz"]);
  expect(sites(() => search(table, contract, [], { at: { parent: "a", index: 4 } }))).toEqual([
    "a",
  ]);
});

test("T05 A region's own condition is judged apart from the fit", () => {
  const when = (limit: number) =>
    `<templateRegion id="r"><script type="application/json">{"when":{"atMost":[{"read":"days"},{"value":${limit}}]}}</script><p id="rp">Due in <templateVariable id="rv" path="days" type="integer" /> days</p></templateRegion>`;
  const known = '<p id="a">Due in 30 days</p>';
  const open =
    '<p id="a">Due in <templateVariable id="v" path="terms.days" type="integer" /> days</p>';
  for (const [limit, content, condition, state] of [
    [30, known, "met", "satisfied"],
    [29, known, "unmet", "unsatisfied"],
    [30, open, "pending", "pending"],
  ] as const) {
    const [match] = search(doc(when(limit), content), contract, [{ region: "r" }]).matches;
    expect(match).toMatchObject({ fit: "exact", applicability: { condition, state } });
    expect(match?.applicability.pending).toEqual(condition === "pending" ? ["days"] : []);
  }
});

test("T05 Content under an open or failed condition is not matched as if it were shown", () => {
  const table = (answer: string) =>
    doc(
      due,
      '<templateRegion id="w"><script type="application/json">{"when":{"equals":[{"read":"net","type":"boolean"},{"value":true}]}}</script><p id="a">Due in 30 days</p></templateRegion>',
      '<p id="b">Due in 9 days</p>',
      answer,
    );
  const found = (answer: string) =>
    search(table(answer), contract, [{ region: "r" }]).matches.map(({ rows }) => rows);
  expect(found("")).toEqual([["b"]]);
  expect(found('<templateAnswer id="x" path="net" value="false" />')).toEqual([["b"]]);
  expect(found('<templateAnswer id="x" path="net" value="true" />')).toEqual([["a"], ["b"]]);
  const cursor = search(table(""), contract, [{ region: "r" }], {
    at: { parent: ROOT_ID, index: 1 },
  });
  expect(cursor.mismatches[0]?.message).toContain("whose condition is still open");
  // A template that contains a choice needs the search over alternatives in #87.
  const nested = doc(
    '<templateRegion id="r"><p id="p">x</p><templateRegion id="w"><script type="application/json">{"when":{"equals":[{"read":"net"},{"value":"y"}]}}</script><p id="q">y</p></templateRegion></templateRegion>',
  );
  expect(sites(() => search(nested, contract, [{ region: "r" }]))).toEqual(["w"]);
});
