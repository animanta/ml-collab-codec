import { expect, test } from "bun:test";
import {
  ChangeBuilder,
  ROOT_ID,
  TemplateAuthor,
  applyChanges,
  computeValue,
  createAllocator,
  planTemplateRename,
  projectTemplate,
} from "../../src/index.ts";
import type { JsonValue, Table, TemplateExpression } from "../../src/index.ts";
import { createTemplateAdmission } from "../../src/template/admission.ts";
import { arrange, plan, services as twoServices } from "../support/collections.ts";
import { answer, input } from "../support/computed.ts";
import { draft, ids, inputs, open, reopened, shown, sites } from "../support/templates.ts";

const lines = (table: Table): string[] =>
  [...shown(projectTemplate(table, plan), plan).matchAll(/>([^<>]+)</g)].flatMap(([, line]) =>
    line?.trim() ? [line] : [],
  );
const computed = (id: string, path: string, expression: TemplateExpression): string =>
  `<templateComputed id="${id}" path="${path}"><script type="application/json">${JSON.stringify({ expression })}</script></templateComputed>`;
const values = (id: string, fields: Readonly<Record<string, JsonValue>>): string =>
  `<templateItem id="${id}">${Object.entries(fields)
    .map(([path, value]) =>
      typeof value === "string"
        ? `<templateAnswer id="${id}-${path}" path="${path}">${value}</templateAnswer>`
        : `<templateAnswer id="${id}-${path}" path="${path}" value="${JSON.stringify(value)}" />`,
    )
    .join("")}</templateItem>`;
const document = (...parts: readonly string[]): Table =>
  open(`<plan id="doc">${parts.join("")}</plan>`, plan);
const amount: TemplateExpression = { read: "amount", type: "integer" };
const total: TemplateExpression = { sum: "services", of: amount };
const rows =
  '<templateRepeat id="m" over="services"><p id="p"><templateVariable id="v" path="amount" /></p></templateRepeat>';
const shownTotal = '<p id="t">Total <templateVariable id="tv" path="total" /></p>';
const services = (...items: readonly string[]): string =>
  `<templateCollection id="s" path="services">${items.join("")}</templateCollection>`;
const priced = document(
  rows,
  shownTotal,
  computed("k", "total", total),
  services(values("a", { amount: 2 }), values("b", { amount: 3 })),
);

test("T04 The total of a collection follows its items", () => {
  for (const copy of [priced, ...reopened(priced, plan)]) {
    expect(lines(copy)).toEqual(["2", "3", "Total 5"]);
    expect(projectTemplate(copy, plan).complete).toBe(true);
  }
  expect(lines(answer(priced, plan, { amount: 40 }, ["b"])).at(-1)).toBe("Total 42");
  const more = arrange(priced, plan, (author) =>
    author.insertItem([], "services", 1, { amount: 6 }),
  );
  expect(lines(more).at(-1)).toBe("Total 11");
  expect(lines(arrange(priced, plan, (author) => author.removeItem("a"))).at(-1)).toBe("Total 3");
  const reading = input(priced, plan, "total")?.computed;
  expect(reading?.reads).toEqual([
    { instance: [], path: "services" },
    { instance: ["a"], path: "amount" },
    { instance: ["b"], path: "amount" },
  ]);
});

test("T04 An empty collection totals zero, and an unknown one or an unknown amount waits", () => {
  const none = document(rows, shownTotal, computed("k", "total", total));
  expect(projectTemplate(none, plan).complete).toBe(false);
  expect(input(none, plan, "total")?.computed?.waitingFor).toEqual([
    { instance: [], path: "services" },
  ]);
  const empty = arrange(none, plan, (author) => author.supplyEmpty([], "services"));
  expect(lines(empty)).toEqual(["Total 0"]);
  expect(projectTemplate(empty, plan).complete).toBe(true);
  const open = answer(priced, plan, { amount: undefined }, ["b"]);
  expect(input(open, plan, "total")?.state).toBe("pending");
  expect(input(open, plan, "total")?.computed?.waitingFor).toEqual([
    { instance: ["b"], path: "amount" },
  ]);
});

test("T04 A total works the same on whole rows, together with a differently ordered place", () => {
  const { table, a, b } = arranged();
  const amounts = (copy: Table): (JsonValue | undefined)[] =>
    projectTemplate(copy, plan).root.content?.flatMap((node) =>
      typeof node === "string" || node.tag !== "prices"
        ? []
        : (node.content ?? []).map((row) =>
            typeof row === "string" ? row : row.props?.["amount"],
          ),
    ) ?? [];
  for (const copy of [table, ...reopened(table, plan)]) expect(amounts(copy)).toEqual([2, 3, 5]);
  expect(amounts(answer(table, plan, { amount: 10 }, [a]))).toEqual([10, 3, 13]);
  expect(amounts(arrange(table, plan, (author) => author.moveItem(b, 0)))).toEqual([3, 2, 5]);
});

/** The two services with a total row below the repeated ones. */
function arranged(): { table: Table; a: string; b: string } {
  const { table, a, b } = twoServices();
  const total = draft(
    table,
    plan,
    (author, builder) => {
      builder.insertNode("t", 1, { id: "sum", tag: "price", props: { label: "Total", amount: 5 } });
      author.markProperty("sum", "amount", { path: "total" });
      author.compute("total", { sum: "services", of: { read: "amount" } });
    },
    "s",
  );
  return { table: total, a, b };
}

test("T04 A total needs no repetition, and its items then hold only what it reads", () => {
  const alone = document(
    shownTotal,
    computed("k", "total", total),
    services(values("a", { amount: 2 })),
  );
  expect(lines(alone)).toEqual(["Total 2"]);
  expect(projectTemplate(alone, plan).complete).toBe(true);
  expect(input(alone, plan, "services")?.dormant).toBe(false);
  const wrong = answer(alone, plan, { amount: "x" }, ["a"]);
  expect(() => projectTemplate(wrong, plan)).toThrow("amount");
});

const line: TemplateExpression = {
  multiply: [
    { read: "units", type: "integer" },
    { read: "rate", contract: { type: "string", "x-decimal": true } },
  ],
};
const costs = (inner: string, sum: TemplateExpression, ...rest: readonly string[]): Table =>
  document(
    `<templateRepeat id="m" over="lines"><p id="p"><templateVariable id="v" path="cost" /></p>${computed("c", "cost", line)}${inner}</templateRepeat>`,
    shownTotal,
    computed("k", "total", sum),
    ...rest,
    `<templateCollection id="s" path="lines">${values("a", { units: 3, rate: "0.10" })}${values("b", { units: 1, rate: "0.205" })}</templateCollection>`,
  );

test("T04 Amounts that the items compute are added exactly and rounded once", () => {
  const cost: TemplateExpression = { sum: "lines", of: { read: "cost" } };
  expect(lines(costs("", cost))).toEqual(["0.30", "0.205", "Total 0.505"]);
  expect(lines(costs("", { sum: "lines", of: line })).at(-1)).toBe("Total 0.505");
  const taxed: TemplateExpression = {
    round: { multiply: [cost, { value: "1.19" }] },
    scale: 2,
    mode: "halfUp",
  };
  expect(lines(costs("", taxed)).at(-1)).toBe("Total 0.60");
  const missing = answer(costs("", cost), plan, { rate: undefined }, ["b"]);
  expect(input(missing, plan, "total")?.computed?.waitingFor).toEqual([
    { instance: ["b"], path: "rate" },
  ]);
});

test("T04 An item can use the total of all items, unless the total needs that result", () => {
  const cost: TemplateExpression = { sum: "lines", of: { read: "cost" } };
  const rest = (of: string): string =>
    computed("r", "rest", {
      subtract: [{ read: of, from: "document" }, { read: "cost" }],
    }) + '<p id="q">Rest <templateVariable id="w" path="rest" /></p>';
  expect(lines(costs(rest("total"), cost))).toEqual([
    "0.30",
    "Rest 0.205",
    "0.205",
    "Rest 0.300",
    "Total 0.505",
  ]);
  const cyclic = (): unknown =>
    projectTemplate(costs(rest("total"), { sum: "lines", of: { read: "rest" } }), plan);
  expect(cyclic).toThrow(/rest reads total|total reads rest/);
  expect(sites(cyclic).sort()).toEqual(["k", "r"]);
  const own = computed("r", "rest", { sum: "lines", from: "document", of: { read: "rest" } });
  expect(sites(() => projectTemplate(costs(own, cost), plan))).toEqual(["r"]);
  // The cycle is a mistake of the template, so it is refused before any item exists.
  const early = document(
    `<templateRepeat id="m" over="lines"><p id="p">x</p>${computed("r", "rest", { read: "total", from: "document" })}</templateRepeat>`,
    computed("k", "total", { sum: "lines", of: { read: "rest" } }),
  );
  expect(sites(() => projectTemplate(early, plan)).sort()).toEqual(["k", "r"]);
});

test("T04 The amount of an item can depend on the item and on the document", () => {
  const counted: TemplateExpression = {
    sum: "services",
    of: {
      if: [
        { atLeast: [amount, { read: "least", from: "document", type: "integer" }] },
        { value: 1 },
        { value: 0 },
      ],
    },
  };
  const table = document(
    '<p id="h">From <templateVariable id="l" path="least" /></p>',
    shownTotal,
    computed("k", "total", counted),
    '<templateAnswer id="x" path="least" value="3" />',
    services(values("a", { amount: 2 }), values("b", { amount: 3 }), values("c", { amount: 4 })),
  );
  expect(lines(table)).toEqual(["From 3", "Total 2"]);
  const admission = createTemplateAdmission(plan);
  expect(admission.validate(table, [], table)).toBeNull();
  const builder = new ChangeBuilder(table, { replica: "z", seq: 1 });
  new TemplateAuthor(builder, plan, createAllocator("z")).setAnswer([], "least", 2);
  expect(admission.validate(builder.current(), builder.changes, table)).toBeNull();
  expect(lines(builder.current())).toEqual(["From 2", "Total 3"]);
});

test("T04 A type that cannot be added is refused with both sites, even without items", () => {
  const text = document(
    '<templateRepeat id="m" over="services"><p id="p"><templateVariable id="v" path="name" type="string" /></p></templateRepeat>',
    computed("k", "total", { sum: "services", of: { read: "name" } }),
  );
  expect(sites(() => projectTemplate(text, plan))).toEqual(["k", "v"]);
  const clash = document(
    rows.replace('path="amount"', 'path="amount" type="string"'),
    computed("k", "total", total),
  );
  expect(sites(() => projectTemplate(clash, plan)).sort()).toEqual(["k", "v"]);
  const bound = document(
    '<p id="p"><templateVariable id="tv" path="total" type="string" /></p>',
    computed("k", "total", total),
  );
  expect(sites(() => projectTemplate(bound, plan)).sort()).toEqual(["k", "tv"]);
  for (const bad of [
    { sum: "services" },
    { sum: 3, of: amount },
    { sum: "a b", of: amount },
    { sum: "services", of: amount, scale: 2 },
    { sum: "services", from: "item", of: amount },
  ])
    expect(
      sites(() =>
        projectTemplate(
          document(computed("k", "total", bad as unknown as TemplateExpression)),
          plan,
        ),
      ),
    ).toEqual(["k"]);
  expect(() => computeValue(total, () => ({ contract: { type: "integer" } }))).toThrow(
    "needs the items of a document",
  );
});

test("T04 Totals of nested collections add up, and each group shows its own", () => {
  const group = (id: string, ...amounts: readonly number[]): string =>
    `<templateItem id="${id}"><templateCollection id="${id}s" path="services">${amounts
      .map((value, index) => values(`${id}${index}`, { amount: value }))
      .join("")}</templateCollection></templateItem>`;
  const table = document(
    `<templateRepeat id="g" over="groups"><p id="p">Group <templateVariable id="v" path="part" /></p>${computed("i", "part", total)}</templateRepeat>`,
    shownTotal,
    '<p id="u">Again <templateVariable id="uv" path="again" /></p>',
    computed("k", "total", { sum: "groups", of: { read: "part" } }),
    computed("j", "again", { sum: "groups", of: total }),
    `<templateCollection id="gs" path="groups">${group("a", 1, 2)}${group("b")}${group("c", 4)}</templateCollection>`,
  );
  expect(lines(table)).toEqual(["Group 3", "Group 0", "Group 4", "Total 7", "Again 7"]);
});

test("T04 A condition can test a total, for the document and for each item", () => {
  const over = (limit: number): string =>
    JSON.stringify({ when: { greater: [total, { value: limit }] } });
  const table = (limit: number): Table =>
    document(
      rows,
      `<templateRegion id="r"><script type="application/json">${over(limit)}</script><p id="x">Large order</p></templateRegion>`,
      services(values("a", { amount: 2 }), values("b", { amount: 3 })),
    );
  expect(lines(table(4))).toEqual(["2", "3", "Large order"]);
  expect(lines(table(5))).toEqual(["2", "3"]);
  const share: TemplateExpression = {
    equals: [{ sum: "services", from: "document", of: amount }, { read: "amount" }],
  };
  const only = document(
    `<templateRepeat id="m" over="services"><templateRegion id="r"><script type="application/json">${JSON.stringify({ when: share })}</script><p id="x">Only <templateVariable id="v" path="amount" /></p></templateRegion></templateRepeat>`,
    services(values("a", { amount: 0 }), values("b", { amount: 3 })),
  );
  expect(lines(only)).toEqual(["Only 3"]);
  const open = answer(table(4), plan, { amount: undefined }, ["a"]);
  const [scope] = projectTemplate(open, plan).scopes;
  expect(scope?.conditions[0]?.waitingFor).toEqual([{ instance: ["a"], path: "amount" }]);
});

test("T04 Renaming a collection keeps its total, and an equal name inside an item stays", () => {
  const table = document(
    '<p id="h"><templateVariable id="n" path="amount" type="integer" /></p>',
    rows,
    shownTotal,
    computed("k", "total", total),
    '<templateAnswer id="x" path="amount" value="9" />',
    services(values("a", { amount: 2 })),
  );
  const rename = (from: string, to: string): Table =>
    applyChanges(
      table,
      planTemplateRename(table, plan, from, to).effects.map(({ change }) => change),
    );
  const works = rename("services", "works");
  expect(lines(works)).toEqual(lines(table));
  expect(works.get("k")?.props["expression"]).toEqual({ sum: "works", of: { ...amount } });
  const outer = rename("amount", "count");
  expect(lines(outer)).toEqual(lines(table));
  expect(outer.get("k")?.props["expression"]).toEqual(table.get("k")?.props["expression"] ?? null);
});

test("T04 Each linked use totals its own collection or the one it shares", () => {
  const table = document(
    `<templateRegion id="r">${rows}${shownTotal}${computed("k", "total", total)}</templateRegion>`,
    '<templateUse id="own" region="r"><templateCollection id="o" path="services">' +
      `${values("c", { amount: 7 })}</templateCollection></templateUse>`,
    '<templateUse id="same" region="r"><templateConnection id="l" path="services" to="services" /></templateUse>',
    services(values("a", { amount: 2 }), values("b", { amount: 3 })),
  );
  expect(lines(table)).toEqual(["2", "3", "Total 5", "7", "Total 7", "2", "3", "Total 5"]);
  // A use sees the items of its enclosing scope, but its own region has to give the type.
  const untyped = (read: TemplateExpression): Table =>
    document(
      rows.replace("/></p>", 'type="integer" /></p>'),
      `<templateRegion id="r">${shownTotal}${computed("k", "total", { sum: "works", of: read })}</templateRegion>`,
      '<templateUse id="u" region="r"><templateConnection id="l" path="works" to="services" /></templateUse>',
      services(values("a", { amount: 2 }), values("b", { amount: 3 })),
    );
  expect(() => projectTemplate(untyped({ read: "amount" }), plan)).toThrow("not amount (text)");
  expect(lines(untyped(amount)).at(-1)).toBe("Total 5");
  expect(lines(untyped({ value: 1 })).at(-1)).toBe("Total 2");
  const missing = answer(table, plan, { amount: undefined }, ["a"]);
  const scope = projectTemplate(missing, plan).scopes.find(
    ({ instance }) => instance[0] === "same",
  );
  const waiting = scope?.inputs.find(({ path }) => path === "total")?.computed?.waitingFor;
  expect(waiting).toEqual([{ instance: ["a"], path: "amount" }]);
});

test("T04 An isolated region takes the collection it totals", () => {
  const table = document(
    `<templateRegion id="r">${rows}${shownTotal}${computed("k", "total", total)}</templateRegion>`,
    services(values("a", { amount: 2 }), values("b", { amount: 3 })),
  );
  const alone = draft(table, plan, (author) => author.isolateRegion("r"));
  expect(lines(alone)).toEqual(lines(table));
  expect(alone.get("s")?.parentId).toBe("r");
  expect(Object.keys(inputs(alone, plan))).toEqual([]);
});

test("T04 Computing a total replaces an equal answer and refuses a different one", () => {
  const build = (value: number): Table =>
    document(
      rows,
      '<p id="t"><templateVariable id="tv" path="total" type="integer" /></p>',
      `<templateAnswer id="x" path="total" value="${value}" />`,
      services(values("a", { amount: 2 }), values("b", { amount: 3 })),
    );
  const compute = (table: Table): Table =>
    draft(table, plan, (author) => author.compute("total", total));
  const derived = compute(build(5));
  expect(lines(derived)).toEqual(["2", "3", "5"]);
  expect(derived.has("x")).toBe(false);
  expect(ids(derived, "templateComputed").map((id) => derived.get(id)?.parentId)).toEqual([
    ROOT_ID,
  ]);
  expect(sites(() => compute(build(6)))).toContain("x");
});
