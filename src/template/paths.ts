import { getAtPath } from "../core/json-path.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { fail } from "./format.ts";

/** Exact case-sensitive segments. Dots are separators and there are no escapes. */
export function segments(path: string): string[] {
  const parts = path.split(".");
  if (
    parts.length > 24 ||
    parts.some(
      (part) =>
        !/^[A-Za-z_][A-Za-z_0-9-]{0,63}$/.test(part) ||
        ["constructor", "prototype", "__proto__"].includes(part),
    )
  )
    fail(path, "invalid canonical path");
  return parts;
}

export function readPath(values: JsonObject, path: string): JsonValue | undefined {
  return getAtPath(values, segments(path));
}
