import { expect, test } from "bun:test";
import {
  ChangeBuilder,
  PinAuthor,
  ROOT_ID,
  createAllocator,
  defineTemplateSchema,
  listPins,
  parseDocument,
  projectTemplate,
  readStructure,
  resolveStructures,
  toTable,
} from "../../src/index.ts";
import type {
  PinnedReference,
  StructureLookup,
  StructureRead,
  StructureReads,
  TemplatePin,
} from "../../src/index.ts";

test("Public reuse types carry a pinned region without answers", async () => {
  const schema = defineTemplateSchema({
    id: "note",
    version: "1",
    rootTag: "note",
    components: {
      note: { identity: "stable", props: { type: "object" }, content: { mode: "mixed" } },
    },
  });
  const parsed = parseDocument(
    '<note id="n"><templateRegion id="r">Dear <templateVariable id="v" path="name" /></templateRegion><templateAnswer id="a" path="name">Ada</templateAnswer></note>',
    schema.stored,
  );
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
  const table = toTable(parsed.value, createAllocator());
  const reference: PinnedReference = { document: "d", epoch: "e", revision: 0, node: "r" };
  const lookup: StructureLookup = (wanted) => {
    const read: StructureRead = readStructure(table, schema, wanted);
    return Promise.resolve(read);
  };
  const reads: StructureReads = await resolveStructures(table, lookup, [reference]);
  const builder = new ChangeBuilder(table, { replica: "r", seq: 1 });
  const use = new PinAuthor(builder, schema, createAllocator("p"), reads).insertUse(
    ROOT_ID,
    0,
    reference,
  );
  const [pin]: readonly TemplatePin[] = listPins(builder.current(), reads);
  expect(pin).toMatchObject({ reference, uses: [use], status: "verified" });
  const scope = projectTemplate(builder.current(), schema).scopes[1];
  expect(scope).toMatchObject({ region: pin?.region, inputs: [{ state: "unanswered" }] });
});
