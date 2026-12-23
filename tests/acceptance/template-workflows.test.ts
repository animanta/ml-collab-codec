import { expect, test } from "bun:test";
import { ensureFreshBuild, root } from "../support/built.ts";

/** Each scenario runs on a prose format and on a format of childless rows, in the built package. */
function workflow(scenario: string): void {
  ensureFreshBuild();
  const script = "tests/fixtures/template-workflows.mjs";
  const result = Bun.spawnSync(["node", script, scenario], { cwd: root });
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain("WORKFLOWS_OK");
}

test("T01 Marking the same offer in two host formats infers one interface that survives reopening", () => {
  workflow("markup");
}, 60_000);

test("T05 T07 Recognizing a plain offer gives the inputs that marking it by hand gives", () => {
  workflow("recognition");
}, 60_000);

test("T05 Ambiguous rows, a wrong total and an unfinished search are told apart in both formats", () => {
  workflow("doubt");
}, 60_000);

test("T04 An accepted offer takes new inputs through every view, total, condition and choice", () => {
  workflow("reuse");
}, 60_000);

test("T03 Linked offers follow a source edit and keep a clerk's answer when it is undone", () => {
  workflow("linkedUses");
}, 60_000);

test("T07 A tool gets the same arguments directly and from an undoable conversion", () => {
  workflow("toolInput");
}, 60_000);

test("T06 A delivery and an approval are repaired one after the other and converted under guards", () => {
  workflow("repairs");
}, 60_000);

test("T05 A partly marked offer keeps its unanswered variable when it is linked", () => {
  workflow("partlyMarked");
}, 60_000);

test("T02 Offers use a pinned region and a shared value of a library that controls access", () => {
  workflow("otherDocuments");
}, 60_000);
