import type { ChangeBuilder } from "../core/builder.ts";
import { canonicalJson } from "../core/change-codec.ts";
import type { TableNode } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { isJsonObject } from "../core/types.ts";
import { expressionProperty, mapReads } from "./expression.ts";
import { TAGS, reject, within } from "./format.ts";
import { contractAt } from "./interface.ts";
import type { Interface } from "./interface.ts";
import { scopeOwner } from "./isolation.ts";
import { pathOf, prop } from "./rows.ts";
import type { Contribution } from "./contribution.ts";

/** Used paths that are not members of another used path. */
export function outermost(uses: readonly Contribution[]): string[] {
  const paths = [...new Set(uses.map(({ path }) => path))];
  return paths.filter((path) => !paths.some((other) => other !== path && within(path, other)));
}

export function objectOf(value: JsonValue | undefined): JsonObject {
  return isJsonObject(value) ? value : {};
}

/** The contract of a path, with the required members that inference keeps apart. */
function factsAt(model: Interface, path: string): JsonObject | undefined {
  const restore = (contract: JsonObject, at: string): JsonObject => {
    const members = new Set(
      [...model.required.values()].flat().flatMap((member) => {
        const name = member.slice(at.length + 1);
        return member.startsWith(`${at}.`) && !name.includes(".") ? [name] : [];
      }),
    );
    const { properties } = contract;
    return {
      ...contract,
      ...(members.size === 0 ? {} : { required: [...members].sort() }),
      ...(isJsonObject(properties)
        ? {
            properties: Object.fromEntries(
              Object.entries(properties).map(([name, member]) => [
                name,
                restore(objectOf(member), `${at}.${name}`),
              ]),
            ),
          }
        : {}),
    };
  };
  const contract = contractAt(model, path);
  return contract === undefined ? undefined : restore(contract, path);
}

/** Uses on both sides typed a shared path together. Each side keeps the whole contract. */
export function keepContracts(
  builder: ChangeBuilder,
  before: Interface,
  after: Interface,
  /** The scope that has to hold the contract. Fields of items stay in their repetition. */
  owner?: string,
): void {
  const read = (id: string): TableNode | undefined => builder.read(id);
  for (const [path, { model }] of after.collections) {
    const shared = before.collections.get(path);
    if (shared !== undefined) keepContracts(builder, shared.model, model);
  }
  for (const path of outermost([...after.paths.values()].flat())) {
    const facts = factsAt(before, path);
    if (facts === undefined || canonicalJson(facts) === canonicalJson(factsAt(after, path) ?? {}))
      continue;
    const uses = after.paths.get(path) ?? [];
    // The expression gives a computed value its type.
    if (uses.some(({ computed }) => computed === true)) continue;
    const site = uses.find(({ at }) => {
      const row = read(at);
      if (row === undefined || (row.props["path"] !== path && readsWith(row, path) === undefined))
        return false;
      if (row.tag === TAGS.choice) return false;
      if (owner === undefined) return row.tag !== TAGS.repeat;
      return scopeOwner(read, row.tag === TAGS.binding ? prop(row, "element") : at) === owner;
    });
    if (site === undefined)
      reject(
        [...new Set(uses.map(({ at }) => at))],
        `${path}: only linked uses carry this input here, so its contract would be lost. Mark a variable first`,
        path,
      );
    const row = read(site.at);
    const reading = row === undefined ? undefined : readsWith(row, path, facts);
    if (reading === undefined) builder.set(site.at, "contract", facts);
    else builder.set(site.at, reading.property, reading.expression);
  }
}

/** The expression of a row with `contract` on its reads of `path`, if it has any. */
function readsWith({ tag, props }: TableNode, path: string, contract: JsonObject = {}) {
  const property = expressionProperty(tag);
  const stored = property === undefined ? undefined : props[property];
  if (property === undefined || stored === undefined) return undefined;
  const expression = mapReads(stored, (item) =>
    item.read === path ? { ...item, contract } : item,
  );
  return expression === stored ? undefined : { property, expression };
}

/** Drop the members of an object answer that only the region used. The region has them now. */
export function pruneMembers(builder: ChangeBuilder, home: string, model: Interface): void {
  const prune = (
    id: string,
    at: readonly string[],
    value: JsonValue,
    contract: JsonObject,
  ): void => {
    if (!isJsonObject(value)) return;
    const properties = objectOf(contract["properties"]);
    for (const [name, member] of Object.entries(value)) {
      const known = properties[name];
      if (isJsonObject(known)) prune(id, [...at, name], member, known);
      else if (contract["additionalProperties"] === false)
        builder.set(id, [...at, name], undefined);
    }
  };
  for (const id of builder.read(home)?.children ?? []) {
    const row = builder.read(id);
    if (row?.tag !== TAGS.answer) continue;
    const contract = contractAt(model, pathOf(row));
    const data = row.props["data"];
    if (contract !== undefined && data !== undefined) prune(id, ["data"], data, contract);
  }
}
