import { expect, test } from "bun:test";
import {
  ChangeBuilder,
  ROOT_ID,
  createAllocator,
  defineTemplateSchema,
  parseDocument,
  proposeRepairs,
  repairMatch,
  toTable,
} from "../../src/index.ts";
import type {
  MatchPlace,
  RepairChoice,
  RepairOptions,
  RepairStep,
  RepairedContent,
  TemplateDefinition,
  TemplateRepair,
  TemplateRepairs,
} from "../../src/index.ts";

test("Public repair types describe visible changes, a choice among them and the result", () => {
  const schema = defineTemplateSchema({
    id: "note",
    version: "1",
    rootTag: "note",
    components: {
      note: {
        identity: "stable",
        props: { type: "object" },
        content: { mode: "element", allowedTags: ["p"] },
      },
      p: { identity: "stable", props: { type: "object" }, content: { mode: "mixed" } },
    },
  });
  const parsed = parseDocument(
    '<note id="n"><templateRegion id="r"><p id="p">Dear <templateVariable id="v" path="name" />, welcome back</p></templateRegion><p id="q">Dear Ada, welcome home</p></note>',
    schema.stored,
  );
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
  const table = toTable(parsed.value, createAllocator());
  const options: RepairOptions = { tolerance: 0.4, maxRepairs: 3, maxSteps: 5000 };
  const place: MatchPlace = { within: ROOT_ID };
  const definition: TemplateDefinition = { id: "greeting", region: "r" };
  const found: TemplateRepairs = proposeRepairs(table, schema, [definition], place, options);
  const repair: TemplateRepair | undefined = found.repairs[0];
  const step: RepairStep | undefined = repair?.steps[0];
  if (repair === undefined || step === undefined) throw new Error("expected a repair");
  expect([step.removes, step.adds, repair.values]).toEqual([["home"], ["back"], { name: "Ada" }]);
  const choice: RepairChoice = { accept: [step.id] };
  const builder = new ChangeBuilder(table, { replica: "r", seq: 1 });
  const result: RepairedContent = repairMatch(
    builder,
    schema,
    createAllocator("n"),
    repair,
    choice,
  );
  expect(result.matches.map(({ fit }) => fit)).toEqual(["exact"]);
});
