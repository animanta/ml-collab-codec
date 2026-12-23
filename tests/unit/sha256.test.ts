import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { sha256 } from "../../src/core/sha256.ts";

test("sha256 agrees with the platform for every padding length and UTF-8 width", () => {
  const sample = "aé漢😀".repeat(40);
  for (let length = 0; length <= 150; length++) {
    const text = [...sample].slice(0, length).join("");
    expect(sha256(text)).toBe(createHash("sha256").update(text).digest("hex"));
  }
  expect(sha256("\ud800")).toBe(createHash("sha256").update("\ud800").digest("hex"));
});
