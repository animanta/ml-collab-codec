import { expect, test } from "bun:test";
import type { Table } from "../../src/index.ts";
import { plan } from "../support/collections.ts";
import { apply, propose } from "../support/repairs.ts";
import { contract, open } from "../support/templates.ts";
import { accept, input, only, repeat, single, variable } from "../support/variants.ts";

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

const paid = only(
  "w",
  { greater: [{ read: "price", type: "integer" }, { value: 0 }] },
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
  const price = `<p id="p">${variable("a", "name")} costs ${variable("b", "price", "integer")}</p>`;
  const table = doc(
    [repeat("m", "services", price), months],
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
