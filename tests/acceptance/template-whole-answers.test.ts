import { expect, test } from "bun:test";
import { CollectionAuthor, createAllocator } from "../../src/index.ts";
import type { ChangeBuilder, JsonValue, Table, TemplateSchema } from "../../src/index.ts";
import {
  contract,
  draft,
  ids,
  inputs,
  offer,
  open,
  reopened,
  room,
  run,
  save,
} from "../support/templates.ts";

const amount = { type: "string", "x-decimal": true } as const;
const date = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" } as const;

/** A paragraph whose whole text is the variable `value`. */
function marked(text: string, facts: Record<string, JsonValue>): Table {
  return draft(
    open(`<contract id="c"><p id="p">${text}</p></contract>`, contract),
    contract,
    (author, builder) =>
      author.markText(
        { run: run(builder.current(), "p"), from: 0, to: text.length },
        { path: "value", contract: facts },
      ),
  );
}

interface Race {
  readonly schema?: TemplateSchema;
  readonly path?: string;
  readonly instance?: readonly string[];
}

/** An integer reads as a number, however it was supplied. */
const spelled = (value: JsonValue | undefined): string =>
  JSON.stringify(value ?? null).replaceAll('"', "");

/** Two people fill one input at once, in both authoring and both submission orders. */
function race(
  table: Table,
  [first, second]: readonly [JsonValue, JsonValue],
  { schema = contract, path = "value", instance = [] }: Race = {},
): void {
  const before = inputs(table, schema, instance)[path];
  for (const authored of [0, 1])
    for (const submitted of [0, 1]) {
      const { authority, join } = room(table, schema);
      const people = [
        { ...join("alice"), value: first },
        { ...join("bob"), value: second },
      ];
      const fill = ({ edit, value }: (typeof people)[number]) =>
        edit((author) => author.setAnswer(instance, path, value));
      const steps = authored === 0 ? people.map(fill) : [...people].reverse().map(fill).reverse();
      const [winner, loser] = submitted === 0 ? people : [...people].reverse();
      const step = steps[submitted];
      if (winner === undefined || loser === undefined || step?.status !== "applied")
        throw new Error("expected two edits");
      expect(winner.submit().outcome).toBe("applied");
      // The other person keeps the refused value for review. Nothing is sent.
      expect(loser.client.getStatus().retained.map(({ status }) => status)).toEqual(["conflict"]);
      expect(loser.client.nextRequest()).toBeUndefined();
      for (const copy of [authority.getTable(), ...reopened(authority.getTable(), schema)])
        expect(spelled(inputs(copy, schema, instance)[path]?.[1])).toBe(spelled(winner.value));
      expect(winner.client.undo(step.group).status).toBe("requested");
      expect(winner.submit().outcome).toBe("applied");
      expect(inputs(authority.getTable(), schema, instance)[path]).toEqual(before);
    }
}

test("T01 T04 Two amounts entered at once never combine into a third", () => {
  race(marked("30.00", amount), ["45.00", "60.00"]);
  race(marked("10.50", amount), ["11.50", "10.60"]);
  const row = '<offer id="o"><service id="s" units="1" price="30.00" currency="EUR" /></offer>';
  const bound = draft(open(row, offer), offer, (author) =>
    author.markProperty("s", "price", { path: "value" }),
  );
  race(bound, ["45", "60.00"], { schema: offer });
});

test("T01 Entering the same amount twice keeps it, with its scale", () => {
  const { authority, join } = room(marked("30.00", amount), contract);
  const [alice, bob] = [join("alice"), join("bob")];
  for (const { edit } of [alice, bob]) edit((author) => author.setAnswer([], "value", "45.10"));
  expect(alice.submit().outcome).toBe("applied");
  expect(bob.submit().outcome).toBe("alreadySatisfied");
  expect(inputs(authority.getTable(), contract)).toEqual({ value: ["answered", "45.10"] });
});

test("T01 Integers supplied as text are replaced whole in both authoring orders", () => {
  const source = '<contract id="c"><p id="p">30</p><deadline id="d" days="30" /></contract>';
  for (const textFirst of [true, false]) {
    const table = draft(open(source, contract), contract, (author, builder) => {
      const text = () =>
        author.markText({ run: run(builder.current(), "p"), from: 0, to: 2 }, { path: "value" });
      if (textFirst) text();
      author.markProperty("d", "days", { path: "value" });
      if (!textFirst) text();
    });
    race(table, ["45", "60"]);
    race(table, [45, "60"]);
  }
});

test("T01 Dates, codes and listed values are replaced whole", () => {
  race(marked("2027-05-01", date), ["2027-06-01", "2027-05-15"]);
  race(marked("AB-1", { type: "string", pattern: "^[A-Z]+-[0-9]+$" }), ["CAB-1", "AB-12"]);
  race(marked("in", { type: "string", enum: ["in", "inner", "main", "mainner"] }), [
    "inner",
    "main",
  ]);
});

test("T04 An amount of a collection item is replaced whole, also when only that item uses it", () => {
  const source = '<contract id="c"><p id="p">30.00</p><p id="q">Note</p></contract>';
  const table = draft(open(source, contract), contract, (author, builder: ChangeBuilder) => {
    const text = (id: string, to: number, path: string, facts = {}) =>
      author.markText({ run: run(builder.current(), id), from: 0, to }, { path, contract: facts });
    text("p", 5, "value", amount);
    new CollectionAuthor(builder, contract, createAllocator("i")).repeat("p", "q", "rows");
  });
  const [item = ""] = ids(table, "templateItem");
  race(table, ["45.00", "60.00"], { instance: [item] });

  // The item's own content holds a variable that no other item has.
  const own = open(
    save(table, contract)
      .replace("Note", '<templateVariable id="nv" path="note" type="content" />')
      .replace(
        "</templateItem>",
        `<templateAnswer id="na" path="note"><templateVariable id="ov" path="own"><script type="application/json">{"contract":${JSON.stringify(amount)}}</script></templateVariable></templateAnswer><templateAnswer id="oa" path="own">30.00</templateAnswer></templateItem>`,
      ),
    contract,
  );
  race(own, ["45.00", "60.00"], { instance: [item], path: "own" });
});

test("T01 Independent edits to prose still merge", () => {
  for (const facts of [{}, { type: "string", minLength: 1, maxLength: 80 }] as const) {
    const { authority, join } = room(marked("Audit in May by Ada", facts), contract);
    const [alice, bob] = [join("alice"), join("bob")];
    alice.edit((author) => author.setAnswer([], "value", "Review in May by Ada"));
    bob.edit((author) => author.setAnswer([], "value", "Audit in May by Grace"));
    expect(alice.submit().outcome).toBe("applied");
    expect(bob.submit().outcome).toBe("applied");
    expect(inputs(authority.getTable(), contract)).toEqual({
      value: ["answered", "Review in May by Grace"],
    });
  }
});
