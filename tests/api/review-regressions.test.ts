import { expect, test } from "bun:test";
import { ensureFreshBuild, root } from "../support/built.ts";

const regressions = {
  openJson: "open JSON containers copy without false cycles",
  selector: "failed selectors never memoize an unsuccessful input",
  entities: "tagged source preserves unsupported inherited entity names",
  checkpoint: "checkpoints require an explicit receipt ledger",
  split: "container splits reject foreign runs before editing",
  references: "authority admission checks effective default references",
  ownProperties: "validation and diff ignore inherited JSON members",
  frozenRetry: "restored submissions retain independent frozen retry bytes",
  deferredUndo: "restored sessions resume one deferred undo after acceptance",
  dismissRetained: "reviewed retained edits can be dismissed independently",
};
for (const [name, title] of Object.entries(regressions)) {
  test(title, () => {
    ensureFreshBuild();
    const result = Bun.spawnSync(["node", "tests/fixtures/core-review-regressions.mjs", name], {
      cwd: root,
      stderr: "pipe",
    });
    expect(result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(0);
  });
}

test("closed provider routes report and reject loss of open-object members", () => {
  ensureFreshBuild();
  const result = Bun.spawnSync(["node", "tests/fixtures/provider-open-object.mjs"], {
    cwd: root,
    stderr: "pipe",
  });
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
});

test("provider routes preserve shared fields in closed discriminated objects", () => {
  ensureFreshBuild();
  const result = Bun.spawnSync(["node", "tests/fixtures/provider-shared-discriminator.mjs"], {
    cwd: root,
    stderr: "pipe",
  });
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
});
