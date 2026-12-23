import type { SchemaProfile } from "./schema.ts";
import { getComponentSchema } from "./schema.ts";
import { ROOT_ID } from "./table.ts";
import type { Table, TableNode } from "./table.ts";

/** Properties a node may omit because another node supplies them, by node ID. */
export type SuppliedProperties = ReadonlyMap<string, ReadonlySet<string>>;

interface Address {
  readonly node: string;
  readonly property: string;
  readonly tags: readonly string[];
}

/** The property an instance supplies, when its component declares `suppliesProperty`. */
export function suppliedAddress(
  profile: SchemaProfile,
  tag: string,
  props: unknown,
): Address | undefined {
  const supplies = getComponentSchema(profile, tag)?.suppliesProperty;
  if (supplies === undefined || typeof props !== "object" || props === null) return undefined;
  const values = props as Readonly<Record<string, unknown>>;
  const node = values[supplies.node];
  const property = values[supplies.property];
  return typeof node === "string" && typeof property === "string"
    ? { node, property, tags: supplies.tags }
    : undefined;
}

function collect(
  addresses: Iterable<Address | undefined>,
  tagOf: (id: string) => string | undefined,
): SuppliedProperties {
  const out = new Map<string, Set<string>>();
  for (const address of addresses) {
    if (address === undefined || !address.tags.includes(tagOf(address.node) ?? "")) continue;
    const known = out.get(address.node);
    if (known === undefined) out.set(address.node, new Set([address.property]));
    else known.add(address.property);
  }
  return out;
}

function supplies(profile: SchemaProfile): boolean {
  return Object.values(profile.components).some((c) => c.suppliesProperty !== undefined);
}

/** Tags of nodes with an ID that may leave a required property to another node. */
export function suppliedTags(profile: SchemaProfile): ReadonlySet<string> {
  const tags = Object.values(profile.components).flatMap((c) => c.suppliesProperty?.tags ?? []);
  return new Set(tags.filter((tag) => getComponentSchema(profile, tag)?.identity === "stable"));
}

/** Collect over unvalidated content. Shared or cyclic containers are visited once. */
export function suppliedByContent(
  items: readonly unknown[],
  profile: SchemaProfile,
): SuppliedProperties {
  if (!supplies(profile)) return new Map();
  const found: (Address | undefined)[] = [];
  const tags = new Map<string, string>();
  const seen = new Set<unknown>();
  const pending: unknown[] = [...items];
  while (pending.length > 0) {
    const item = pending.pop();
    if (typeof item !== "object" || item === null || seen.has(item)) continue;
    seen.add(item);
    const { id, tag, props, content } = item as Readonly<Record<string, unknown>>;
    if (typeof tag === "string") {
      found.push(suppliedAddress(profile, tag, props));
      if (typeof id === "string") tags.set(id, tag);
    }
    if (Array.isArray(content)) for (const child of content as unknown[]) pending.push(child);
  }
  return collect(found, (id) => tags.get(id));
}

export function suppliedByTable(table: Table, profile: SchemaProfile): SuppliedProperties {
  if (!supplies(profile)) return new Map();
  const root = table.get(ROOT_ID);
  return collect(
    [...table.values()].map((row) => suppliedAddress(profile, row.tag, row.props)),
    (id) => (id === root?.rootId ? root : table.get(id))?.tag,
  );
}

/** The ID other nodes use to address a row. */
export function publicId(row: TableNode): string | undefined {
  return row.id === ROOT_ID ? row.rootId : row.id;
}
