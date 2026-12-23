import { expect, test } from "bun:test";
import {
  ROOT_ID,
  captureActionGuards,
  contentReads,
  createAllocator,
  linkMatch,
} from "../../src/index.ts";
import type { StructureLookup } from "../../src/index.ts";
import { failure, library, reuse } from "../support/pins.ts";
import { apply, doc, propose } from "../support/repairs.ts";
import { contract, open, room } from "../support/templates.ts";
import { only, single, variable } from "../support/variants.ts";

const source = open(
  `<contract id="c"><templateRegion id="r"><p id="p">Due in ${variable("v", "days", "integer")} days</p></templateRegion><p id="a">Due in 30 days</p></contract>`,
  contract,
);

test("T06 A paragraph added to the template meanwhile refuses a guarded conversion", () => {
  const { join } = room(source, contract);
  const [author, editor] = [join("author"), join("editor")];
  const match = single(source, contract);
  const reads = contentReads(source, contract, [...match.rows, "r"]);
  author.client.transact(
    (builder) => void linkMatch(builder, contract, createAllocator("k"), match),
    { policy: "test.link/1", guards: captureActionGuards(source, reads) },
  );
  editor.client.transact((builder) =>
    builder.insertNode("r", 1, { id: "late", tag: "p", children: ["No discount"] }),
  );
  expect(editor.submit().outcome).toBe("applied");
  // Accepting it would show a paragraph that the author has never seen in this place.
  expect(author.submit().outcome).toBe("rejected");
});

test("T02 A pinned region whose content differs from its digest is not stored", async () => {
  const { pin, as } = library(source, contract);
  const altered: StructureLookup = async (reference) => {
    const read = JSON.stringify(await as(true)(reference));
    return JSON.parse(read.replace("Due in", "Due at")) as Awaited<ReturnType<StructureLookup>>;
  };
  const target = open('<contract id="d" />', contract);
  const use = (lookup: StructureLookup) =>
    reuse(target, contract, lookup, [pin("r")], (author) => author.insertUse(ROOT_ID, 0, pin("r")));
  expect(await failure(use(altered))).toContain("the structure differs from its digest");
  expect((await use(as(true))).table.size).toBeGreaterThan(target.size);
});

test("T06 A repair that would rewrite an answer shown elsewhere is refused", () => {
  const table = doc(
    `<p id="h"><templateRegion id="r">Payment is due within ${variable("t", "days", "integer")} days</templateRegion></p>`,
    `<p id="a">Terms: ${variable("v", "terms")}</p>`,
    '<templateAnswer id="x" path="terms">Payment is expected within 30 days</templateAnswer>',
  );
  const repair = propose(table).repairs.find(({ start }) => start.parent === "x");
  if (repair === undefined) throw new Error("expected a repair inside the answer");
  expect(() => apply(table, repair)).toThrow("terms: this would change its answer");
});

test("T06 Equally small repairs of a sentence that reads two ways are all offered", () => {
  const reads = (value: string): unknown => ({ equals: [{ read: "one" }, { value }] });
  // Each reading asks for a part that the content lacks: one of its own, or the same one.
  const cases: [string, string[]][] = [
    [
      only("w1", reads("Audit"), '<p id="q1">Fees apply</p>') +
        only("w2", reads("Audit and Design"), '<p id="q2">Taxes apply</p>'),
      ["Fees apply", "Taxes apply"],
    ],
    [
      only("w1", { not: reads("Survey") }, '<p id="q1">Fees apply</p>'),
      ["Fees apply", "Fees apply"],
    ],
  ];
  for (const [parts, added] of cases) {
    const table = doc(
      `<templateRegion id="r"><p id="r1">We offer ${variable("a", "one")} and ${variable("b", "two")}</p>${parts}<p id="r3">Prices are final here</p></templateRegion>`,
      '<p id="x1">We offer Audit and Design and Review</p><p id="x2">Prices are final here</p>',
    );
    const { repairs } = propose(table);
    expect(repairs.map(({ values }) => values)).toEqual([
      { one: "Audit", two: "Design and Review" },
      { one: "Audit and Design", two: "Review" },
    ]);
    expect(repairs.map(({ steps }) => steps.map(({ adds }) => adds))).toEqual(
      added.map((text) => [[{ tag: "p", props: {}, content: [text] }]]),
    );
    for (const repair of repairs)
      expect(apply(table, repair).result.matches).toMatchObject([
        { fit: "exact", values: repair.values },
      ]);
  }
});
