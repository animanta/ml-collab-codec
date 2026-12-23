import { expect, test } from "bun:test";
import { ensureFreshBuild, root } from "../support/built.ts";

function run(script: string, marker: string, ...scenario: string[]): void {
  ensureFreshBuild();
  const result = Bun.spawnSync(["node", script, ...scenario], { cwd: root });
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain(marker);
}

const stage = (scenario: string): void =>
  run("tests/fixtures/screenplay-stages.mjs", "SCREENPLAY_OK", scenario);

test(
  "T07 A speech tool gets ordered dialogue without any edit to the document",
  () => stage("directInput"),
  60_000,
);

test(
  "T07 A tool that needs stored elements gets them only after an undoable conversion",
  () => stage("persistentInput"),
  60_000,
);

test(
  "T07 An unexpected direction is reported with its position and never dropped",
  () => stage("unexpectedDirection"),
  60_000,
);

test(
  "T07 A missing voice blocks audio even though the dialogue fits exactly",
  () => stage("missingVoice"),
  60_000,
);

test(
  "T07 An unknown duration waits, 15000 ms selects joint generation and 15001 ms the fallback",
  () => stage("durationLimit"),
  60_000,
);

test("T07 A query starts no work and writes nothing", () => stage("queryStartsNothing"), 60_000);

test(
  "T07 A measurement of changed dialogue is refused and the scene is evaluated again",
  () => stage("staleMeasurement"),
  60_000,
);

test(
  "T07 The authority refuses a result when the host has not seen an edit yet",
  () => stage("unseenEdit"),
  60_000,
);

test(
  "T07 Edits of another scene or a direction leave running work usable",
  () => stage("unrelatedEdit"),
  60_000,
);

test(
  "T07 A repeated or unknown callback changes nothing",
  () => stage("duplicateCallback"),
  60_000,
);

test(
  "T07 A failed job is no answer about the limit and changes the route only by policy",
  () => stage("failure"),
  60_000,
);

test(
  "T07 Work ends on no progress, a repeated state or the job limit",
  () => stage("termination"),
  60_000,
);

test(
  "T07 Undo restores the document and keeps other edits, but starts no paid work again",
  () => stage("undo"),
  60_000,
);

test(
  "T07 The documented screenplay example runs both routes with the built package",
  () => run("examples/template-screenplay.mjs", "TEMPLATE_SCREENPLAY_OK"),
  60_000,
);
