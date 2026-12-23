import { expect, test } from "bun:test";
import {
  ROOT_ID,
  createAllocator,
  matchTemplates,
  parseDocument,
  toTable,
} from "../../src/index.ts";
import type {
  ItemEvidence,
  ItemPlace,
  MatchedCondition,
  MatchedInput,
  MatchedItem,
  TemplateDefinition,
  TemplateMatches,
  UnpairedItem,
} from "../../src/index.ts";
import { contract } from "../support/templates.ts";

test("Public matching types describe items, their evidence, doubts and conditions", () => {
  const repeat = (id: string, content: string): string =>
    `<templateRepeat id="${id}" over="names"><p id="${id}p"><templateVariable id="${id}v" path="name" />${content}</p></templateRepeat>`;
  const parsed = parseDocument(
    `<contract id="c"><templateRegion id="r">${repeat("m", "")}<p id="h">Again</p>${repeat("n", ' (<templateVariable id="w" path="role" />)')}<templateRegion id="x"><script type="application/json">{"when":{"read":"late","type":"boolean"}}</script><p id="y">Late</p></templateRegion><p id="z">End</p></templateRegion><p id="a">Ada</p><p id="b">Ada</p><p id="d">Again</p><p id="e">Ada (host)</p><p id="f">Ada (guest)</p><p id="g">End</p></contract>`,
    contract.stored,
  );
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
  const table = toTable(parsed.value, createAllocator());
  const find = (definition: TemplateDefinition): MatchedInput | undefined => {
    const found: TemplateMatches = matchTemplates(table, contract, [definition], {
      within: ROOT_ID,
    });
    const conditions: readonly MatchedCondition[] = found.matches[0]?.conditions ?? [];
    expect(conditions).toEqual([{ template: "x", shown: false, state: "unmet", waitingFor: [] }]);
    return found.matches[0]?.inputs.find(({ path }) => path === "names");
  };
  const unpaired: readonly UnpairedItem[] = find({ id: "r", region: "r" })?.unpaired ?? [];
  expect(unpaired.map(({ candidates }) => candidates)).toEqual([
    [0, 1],
    [0, 1],
  ]);
  const items: readonly MatchedItem[] =
    find({ id: "r", region: "r", inOrder: ["names"] })?.items ?? [];
  const place: ItemPlace | undefined = items[1]?.places[1];
  const evidence: readonly ItemEvidence[] = place?.evidence ?? [];
  expect(evidence).toEqual([{ kind: "value", path: "name", value: "Ada" }, { kind: "position" }]);
  expect(items.map(({ values }) => values)).toEqual([
    { name: "Ada", role: "host" },
    { name: "Ada", role: "guest" },
  ]);
});
