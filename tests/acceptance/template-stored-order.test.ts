import { expect, test } from "bun:test";
import { projectTemplate } from "../../src/index.ts";
import type { Table } from "../../src/index.ts";
import { plan } from "../support/collections.ts";
import { apply, propose } from "../support/repairs.ts";
import { contract, open, shown } from "../support/templates.ts";
import { accept, binding, input, only, repeat, single, variable } from "../support/variants.ts";

/** Each place has a heading, first in the template and then in ordinary content. */
function doc(template: readonly string[], ...places: string[][]): Table {
  const pattern = template.map((content, at) => `<p id="h${at}">Part ${at}</p>${content}`);
  const texts = places.flatMap((rows, at) => [`Part ${at}`, ...rows]);
  const content = texts.map((text, at) => `<p id="x${at}">${text}</p>`);
  return open(
    `<contract id="c"><templateRegion id="r">${pattern.join("")}</templateRegion>${content.join("")}</contract>`,
    contract,
  );
}
const names = (table: Table): unknown =>
  input(single(table, contract), "services").items.map(({ values }) => values["name"]);

const shownTexts = (table: Table): string[] =>
  [...shown(projectTemplate(table, contract), contract).matchAll(/<p [^>]*>([^<]*)</gu)].map(
    ([, text = ""]) => text,
  );

const paid = only(
  "w",
  { greater: [{ read: "price", type: "integer" }, { value: 0 }] },
  `<p id="p">${variable("a", "name")} costs ${variable("b", "price", "integer")}</p>`,
);
const priced = repeat(
  "m",
  "services",
  `<p id="p">${variable("a", "name")} costs ${variable("b", "price", "integer")}</p>`,
);
const months = repeat(
  "n",
  "services",
  `<p id="q">In ${variable("d", "month")} comes ${variable("e", "name")}</p>`,
  { orderBy: "month" },
);

test("T05 A place that leaves items out still shows the order in which they are stored", () => {
  const template = [repeat("m", "services", paid), months];
  const schedule = ["In 1 comes Review", "In 2 comes Design", "In 3 comes Audit"];
  // Both orders of the price list agree with a schedule by month, which has an order of its own.
  for (const list of [
    ["Design", "Review"],
    ["Review", "Design"],
  ]) {
    const table = doc(
      template,
      list.map((name) => `${name} costs 5`),
      schedule,
    );
    expect(single(table, contract).fit).toBe("exact");
    expect(names(table)).toEqual([...list, "Audit"]);
  }
});

test("T05 Items that one place ranks alike take their stored order from it", () => {
  const ranked = (id: string, field: string): string =>
    repeat(
      id,
      "services",
      `<p id="p${id}">${variable(`a${id}`, "name")} has ${field} ${variable(`b${id}`, field, "integer")}</p>`,
      { orderBy: field },
    );
  const template = [ranked("m", "rank"), ranked("n", "size")];
  const table = doc(
    template,
    ["Design has rank 1", "Review has rank 2"],
    ["Review has size 7", "Design has size 7"],
  );
  expect(names(table)).toEqual(["Review", "Design"]);
  // Stored in the other order, the second place would show Design first.
  accept(table, contract, single(table, contract));
  const torn = doc(
    template,
    ["Design has rank 1", "Review has rank 1"],
    ["Review has size 7", "Design has size 7"],
  );
  expect(single(torn, contract)).toMatchObject({
    fit: "conflict",
    conflicts: [{ message: "n shows the items in another order than the template gives them" }],
  });
});

test("T06 A row is added to a list whose order differs from the place that names it", () => {
  const table = doc(
    [priced, months],
    ["Audit costs 3", "Design costs 5"],
    ["In 1 comes Design", "In 2 comes Audit", "In 3 comes Review"],
  );
  const { repairs } = propose(table);
  expect(repairs).toMatchObject([{ steps: [{ kind: "missing", needs: ["services.price"] }] }]);
  const [repair] = repairs;
  if (repair === undefined) throw new Error("expected a repair");
  const { table: after, result } = apply(table, repair, { items: { "1": { price: 8 } } });
  expect(result.matches).toMatchObject([{ fit: "exact" }]);
  expect(names(after)).toEqual(["Audit", "Design", "Review"]);
});

const NAMES = ["Audit", "Design", "Review", "Survey"];

const ending = ["These are the months", "Every month is final", "Nothing else follows"];
const endings = ending.map((text, at) => `<p id="z${at}">${text}</p>`).join("");

test("T06 A row goes where the value supplied for it belongs", () => {
  const prices = NAMES.map((name) => `${name} costs 5`);
  const place = (name: string): number => NAMES.indexOf(name) + 1;
  for (const [field, type] of [
    ["month", "string"],
    ["size", "integer"],
  ] as const) {
    const schedule = repeat(
      "n",
      "services",
      `<p id="q">In ${variable("d", field, type)} comes ${variable("e", "name")}</p>`,
      { orderBy: field },
    );
    // Leave out every one and every two rows, so that new ones come first, between others and last.
    for (const first of NAMES)
      for (const second of NAMES.filter((name) => name >= first)) {
        const lacking = [...new Set([first, second])];
        const all = NAMES.map((name) => `In ${place(name)} comes ${name}`);
        const rows = all.filter((_, at) => !lacking.includes(NAMES[at] ?? ""));
        const table = doc([priced, schedule + endings], prices, [...rows, ...ending]);
        const [repair] = propose(table, { tolerance: 1 }).repairs;
        if (repair === undefined) throw new Error("expected a repair");
        expect(repair.steps).toHaveLength(lacking.length);
        const items = Object.fromEntries(
          repair.steps.map(({ id, item = [] }) => {
            const value = (item[0] ?? 0) + 1;
            return [id, { [field]: type === "string" ? String(value) : value }];
          }),
        );
        const { table: after, result } = apply(table, repair, { items });
        expect(result.matches).toMatchObject([{ fit: "exact" }]);
        expect(shownTexts(after).slice(-7)).toEqual([...all, ...ending]);
        accept(after, contract, single(after, contract));
      }
  }
});

test("T06 A new row keeps its place next to other repairs, equal values and a missing ending", () => {
  const visits = repeat(
    "n",
    "services",
    `<p id="q">In month ${variable("d", "month")} the visit is planned for ${variable("e", "name")}</p>`,
    { orderBy: "month" },
  );
  const row = (name: string): string => `In month 2 the visit is planned for ${name}`;
  const table = doc(
    [priced, visits + endings],
    ["Audit costs 5", "Design costs 5", "Review costs 5"],
    [row("Audit"), row("Review").replace("planned", "set"), ...ending.slice(1)],
  );
  const [repair] = propose(table).repairs;
  if (repair === undefined) throw new Error("expected a repair");
  expect(repair.steps.map(({ kind }) => kind)).toEqual(["wording", "missing", "missing"]);
  const { table: after, result } = apply(table, repair, { items: { "2": { month: "2" } } });
  expect(result.matches).toMatchObject([{ fit: "exact" }]);
  expect(shownTexts(after).slice(-6)).toEqual([
    ...["Audit", "Design", "Review"].map(row),
    ...ending,
  ]);
});

test("T06 New rows of properties follow exact decimals in descending order", () => {
  const row = (id: string, name: string, cost: string): string =>
    `<price id="${id}" label="${name}" amount="1" cost="${cost}" />`;
  const pattern = (repeatId: string, order?: { orderBy: string; descending: boolean }): string =>
    order === undefined
      ? repeat(repeatId, "services", `<delivery id="d">${variable("v", "name")}</delivery>`)
      : repeat(
          repeatId,
          "services",
          `<price id="p" amount="1" />${binding("b", "p", "label", "name")}${binding("c", "p", "cost", "cost")}`,
          order,
        );
  const table = open(
    `<plan id="doc"><templateRegion id="r"><schedule id="s">${pattern("m")}</schedule><prices id="t">${pattern("n", { orderBy: "cost", descending: true })}</prices></templateRegion><schedule id="s2">${["A", "B", "C"].map((name) => `<delivery id="y${name}">${name}</delivery>`).join("")}</schedule><prices id="t2">${row("x0", "A", "10.5")}${row("x1", "C", "9")}</prices></plan>`,
    plan,
  );
  const [repair] = propose(table, {}, plan).repairs;
  const costs = (cost?: string): unknown[] => {
    if (repair === undefined) throw new Error("expected a repair");
    const items = cost === undefined ? {} : { "1": { cost } };
    const { table: after, result } = apply(table, repair, { items }, plan);
    const [match] = result.matches;
    return [
      match?.fit,
      match?.missing,
      after.get("t2")?.children.map((id) => after.get(id)?.props["label"]),
    ];
  };
  expect(costs("10")).toEqual(["exact", [], ["A", "B", "C"]]);
  expect(costs("100.25")).toEqual(["exact", [], ["B", "A", "C"]]);
  expect(costs("8.99")).toEqual(["exact", [], ["A", "C", "B"]]);
  // The host lets a price stand without its cost. Such a row comes last and stays incomplete.
  expect(costs()).toEqual(["exact", ["services.cost"], ["A", "C", "B"]]);
});

test("T05 A thousand rows in two places are paired within the default limit", () => {
  const rows = Array.from({ length: 1000 }, (_, at) => at);
  const table = open(
    `<plan id="doc"><templateRegion id="r"><prices id="t">${repeat("m", "services", '<price id="p" /><templateBinding id="b" element="p" property="label" path="name" /><templateBinding id="a" element="p" property="amount" path="amount" />')}</prices><schedule id="s">${repeat("n", "services", `<delivery id="d">${variable("v", "name")}</delivery>`, { descending: true })}</schedule></templateRegion><prices id="t2">${rows.map((at) => `<price id="x${at}" label="Service ${at}" amount="${at}" />`).join("")}</prices><schedule id="s2">${rows.map((at) => `<delivery id="y${at}">Service ${999 - at}</delivery>`).join("")}</schedule></plan>`,
    plan,
  );
  const services = input(single(table, plan), "services");
  expect(services.state).toBe("proposed");
  expect(services.items).toHaveLength(1000);
  expect(services.items.every(({ places }) => places.length === 2)).toBe(true);
});
