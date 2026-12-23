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
import { contract, open, room } from "../support/templates.ts";
import { single, variable } from "../support/variants.ts";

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
