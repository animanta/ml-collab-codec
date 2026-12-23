import { getAtPath } from "../core/json-path.ts";
import type { TableNode } from "../core/table.ts";
import type { JsonObject } from "../core/types.ts";
import { isJsonObject } from "../core/types.ts";
import { within } from "./format.ts";
import { pathOf } from "./rows.ts";

/** One use of a path, with the contract facts it contributes. */
export interface Contribution {
  readonly path: string;
  readonly facts: JsonObject;
  readonly content: boolean;
  /** Row that contributes, prefixed by the linked uses it was reached through. */
  readonly at: string;
  /** The host schema may omit this property, so an answer is not needed. */
  readonly optional: boolean;
  /** Records the type of a value owned by another document. It is not a use of the path. */
  readonly link?: true;
  /** Derives the value. It is not a use of the path either. */
  readonly computed?: true;
}

/** Express an inner contribution at the outer path its connection names. */
export function reroot(item: Contribution, connection: TableNode, use: string): Contribution[] {
  const from = pathOf(connection);
  const to = pathOf(connection, "to");
  const at = `${use}/${item.at}`;
  if (within(item.path, from)) return [{ ...item, at, path: to + item.path.slice(from.length) }];
  if (!within(from, item.path)) return [];
  const member = from
    .slice(item.path.length + 1)
    .split(".")
    .flatMap((name) => ["properties", name]);
  const facts = getAtPath(item.facts, member);
  return isJsonObject(facts) ? [{ ...item, at, path: to, facts }] : [];
}

export function hasType(facts: JsonObject): boolean {
  return ["type", "enum", "const", "oneOf", "anyOf", "properties", "$ref"].some(
    (key) => facts[key] !== undefined,
  );
}
