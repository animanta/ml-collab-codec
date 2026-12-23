import { projectTemplate, ROOT_ID } from "../../src/index.ts";
import type { JsonValue, Table, TemplateExpression, TemplateSchema } from "../../src/index.ts";
import { contract, draft, offer, open, run } from "./templates.ts";

export function answer(
  table: Table,
  schema: TemplateSchema,
  values: Readonly<Record<string, JsonValue | undefined>>,
  instance: readonly string[] = [],
): Table {
  return draft(
    table,
    schema,
    (author) => {
      for (const [path, value] of Object.entries(values)) author.setAnswer(instance, path, value);
    },
    `a${table.size}-`,
  );
}

export const read = (path: string): TemplateExpression => ({ read: path });
export const input = (table: Table, schema: TemplateSchema, path: string) =>
  projectTemplate(table, schema).scopes[0]?.inputs.find((item) => item.path === path);

/** Two amounts in prose, their total in prose and in a typed property. */
export function total(): Table {
  const base = open(
    '<contract id="c"><p id="p">2 and 3 make 5</p><deadline id="d" days="5" /></contract>',
    contract,
  );
  return draft(
    base,
    contract,
    (author) => {
      const line = run(base, "p");
      author.markText({ run: line, from: 13, to: 14 }, { path: "total" });
      author.markText({ run: line, from: 6, to: 7 }, { path: "b", type: "integer" });
      author.markText({ run: line, from: 0, to: 1 }, { path: "a", type: "integer" });
      author.markProperty("d", "days", { path: "total" });
      author.compute("total", { add: [read("a"), read("b")] });
    },
    "m",
  );
}

/** A row price from exact decimals, repeated by a linked use with its own amounts. */
export function priced(): { table: Table; use: string } {
  const base = open(
    '<offer id="o"><service id="s" name="25.00" units="2" price="12.50" currency="EUR" /></offer>',
    offer,
  );
  let use = "";
  const table = draft(
    base,
    offer,
    (author) => {
      for (const name of ["units", "price", "currency"])
        author.markProperty("s", name, { path: name });
      author.markProperty("s", "name", { path: "amount" });
      const region = author.nameRegion("s", "s");
      author.compute("amount", { multiply: [read("units"), read("price")] }, region);
      use = author.insertUse(ROOT_ID, 1, region);
      author.setAnswer([use], "units", 3).setAnswer([use], "price", "0.335");
      author.setAnswer([use], "currency", "USD");
    },
    "m",
  );
  return { table, use };
}
