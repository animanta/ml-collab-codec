import { ROOT_ID } from "../core/table.ts";
import type { JsonObject } from "../core/types.ts";
import { isJsonObject } from "../core/types.ts";
import { effectiveValues, sameValue } from "./answers.ts";
import type { Contribution } from "./contribution.ts";
import { TemplateError, within } from "./format.ts";
import { problem } from "./interface.ts";
import type { Interface } from "./interface.ts";
import type { Taken } from "./match-properties.ts";
import type { MatchCapture, MatchedInput } from "./match-types.ts";
import { readPath } from "./paths.ts";
import type { PatternScope } from "./pattern.ts";
import type { Resolver } from "./resolve.ts";
import { usesIn } from "./source-uses.ts";

/** A disagreement about an input of one scope. */
export interface Found {
  readonly path: string;
  readonly message: string;
  readonly captures: readonly MatchCapture[];
}

/** The template and an existing variable have to accept a common type and constraints. */
export function incompatible(
  resolver: Resolver,
  definitions: JsonObject,
  { contributions }: PatternScope,
  path: string,
  taken: readonly Taken[],
): string | undefined {
  const wanted = contributions.filter((item) => within(item.path, path));
  for (const { link } of taken) {
    if (link === undefined) continue;
    const moved = wanted.map((item): Contribution => ({
      ...item,
      path: link.path + item.path.slice(path.length),
    }));
    const existing = usesIn(resolver, link.instance.at(-1) ?? ROOT_ID).filter(
      (item) => within(item.path, link.path) || within(link.path, item.path),
    );
    const reason = problem([...existing, ...moved], definitions);
    if (reason !== undefined) return `${link.path} declares something else: ${reason}`;
  }
  return undefined;
}

/** A captured object has to agree with separately captured members. */
export function compareMembers(inputs: readonly MatchedInput[], conflicts: Found[]): void {
  for (const whole of inputs)
    for (const member of inputs) {
      if (whole === member || !within(member.path, whole.path)) continue;
      if (whole.value === undefined || member.value === undefined) continue;
      const rest = member.path.slice(whole.path.length + 1);
      const inner = isJsonObject(whole.value) ? readPath(whole.value, rest) : undefined;
      if (inner !== undefined && sameValue(inner, member.value)) continue;
      const captures = [...whole.captures, ...member.captures];
      const message = `differs from the value inside ${whole.path}`;
      conflicts.push({ path: member.path, message, captures });
    }
}

/** All values of one scope have to satisfy its contract together. */
export function checkTogether(
  model: Interface,
  inputs: readonly MatchedInput[],
  conflicts: Found[],
): void {
  if (conflicts.length > 0) return;
  const supplied = new Map(
    inputs.flatMap(({ path, value }) =>
      value === undefined || model.collections.has(path)
        ? []
        : [[path, { value, at: path }] as const],
    ),
  );
  try {
    effectiveValues(model, supplied);
  } catch (error) {
    if (!(error instanceof TemplateError)) throw error;
    const [first] = error.diagnostics;
    const path = inputs.find((input) => input.path === first?.at)?.path ?? first?.path ?? "";
    const captures = inputs.flatMap((input) => (input.path === path ? input.captures : []));
    conflicts.push({ path, message: error.message, captures });
  }
}
