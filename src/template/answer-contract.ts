import type { Table } from "../core/table.ts";
import { ROOT_ID } from "../core/table.ts";
import type { JsonObject } from "../core/types.ts";
import { isJsonObject } from "../core/types.ts";
import { TAGS, reject } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import { resolveReference } from "./host-contract.ts";
import { Interfaces } from "./infer.ts";
import { contractAt } from "./interface.ts";
import type { Interface } from "./interface.ts";
import { pathOf } from "./rows.ts";
import { ScopeReader } from "./scope.ts";

/** Facts that leave the wording of a text open. */
const PROSE_FACTS = new Set([
  "type",
  "minLength",
  "maxLength",
  "default",
  "title",
  "description",
  "examples",
  "deprecated",
  "readOnly",
  "writeOnly",
  "$comment",
]);

/** What the uses of a path require of an answer that `scope` holds, or undefined without a use. */
function answerContract(
  table: Table,
  { host }: TemplateSchema,
  scope: string,
  path: string,
): JsonObject | undefined {
  const reader = new ScopeReader(table, host);
  const interfaces = new Interfaces(reader, host);
  const model = (id: string): Interface | undefined => {
    const row = table.get(id) ?? reject(id, "unknown element");
    const collection = row.tag === TAGS.item ? table.get(row.parentId ?? "") : undefined;
    if (collection === undefined) return interfaces.model(id);
    const holder = collection.parentId ?? ROOT_ID;
    const shared = model(holder)?.collections.get(pathOf(collection));
    return shared && interfaces.item(shared, id, () => interfaces.model(reader.baseOf(holder)));
  };
  const found = model(scope);
  const contract = found && resolveReference(contractAt(found, path), host.definitions);
  return isJsonObject(contract) ? contract : undefined;
}

/**
 * Whether two people can sensibly edit different parts of the text at once. Mixing two amounts,
 * dates or codes gives a value that nobody entered, so such text is replaced as a whole.
 */
export function mergesAsProse(
  table: Table,
  schema: TemplateSchema,
  scope: string,
  path: string,
): boolean {
  const contract = answerContract(table, schema, scope, path);
  if (contract === undefined) return true;
  const { type = "string" } = contract;
  return type === "string" && Object.keys(contract).every((fact) => PROSE_FACTS.has(fact));
}
