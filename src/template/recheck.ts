import type { ActionRead } from "../core/action-guards.ts";
import { canonicalJson } from "../core/change-codec.ts";
import { TEXT_TAG } from "../core/table.ts";
import type { Table } from "../core/table.ts";
import { TAGS, reject } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import type { ItemPlace, MatchedInput, TemplateMatch } from "./match-types.ts";
import { search } from "./match.ts";
import type { OwnerReads } from "./owners.ts";
import { prop } from "./rows.ts";

/**
 * Everything a conversion relies on, for the guards of `client.transact`. Pass the rows of a
 * match and its region, or a linked use, so that a concurrent edit to them refuses the request.
 */
export function contentReads(
  table: Table,
  schema: TemplateSchema,
  ids: readonly string[],
): readonly ActionRead[] {
  const reads: ActionRead[] = [];
  const seen = new Set<string>();
  const visit = (id: string): void => {
    const row = table.get(id);
    if (row === undefined || seen.has(id)) return;
    seen.add(id);
    // Properties that are absent now matter too: adding one changes what the element says.
    const declared = Object.keys(schema.stored.components[row.tag]?.properties ?? {});
    for (const property of new Set([...declared, ...Object.keys(row.props)]))
      reads.push({ node: id, property });
    if (row.tag !== TEXT_TAG) reads.push({ node: id });
    row.children.forEach(visit);
    if (row.tag === TAGS.use) visit(prop(row, "region"));
  };
  ids.forEach(visit);
  return reads;
}

/** Positions change when something is added in front. The rows and parts of a match do not. */
function placed({ start: _start, end: _end, ...place }: ItemPlace) {
  return place;
}

export function settled({ items, unpaired, ...input }: MatchedInput): unknown {
  return {
    ...input,
    items: items?.map((item) => ({
      ...item,
      inputs: item.inputs.map(settled),
      places: item.places.map(placed),
    })),
    unpaired: unpaired?.map((shown) => ({ ...shown, place: placed(shown.place) })),
  };
}

const evidence = ({ definition, inputs, identities, end, ...match }: TemplateMatch): string =>
  canonicalJson([
    definition.region,
    match.rows,
    match.instance,
    inputs.map(settled),
    identities,
    end.offset,
  ]);

/** Find the same match in the current table, wherever unrelated edits have moved it. */
export function recheck(
  table: Table,
  schema: TemplateSchema,
  match: TemplateMatch,
  owners: OwnerReads | undefined,
): TemplateMatch {
  const { definition, start, rows } = match;
  const row = table.get(rows[0] ?? "");
  const parent = row?.parentId ?? undefined;
  if (row === undefined || parent === undefined)
    return reject(rows[0] ?? start.parent, "the matched content no longer exists");
  const index = table.get(parent)?.children.indexOf(row.id) ?? -1;
  const at = { ...start, parent, index };
  const limits = { maxMatches: Infinity, maxSteps: 1_000_000, ...(owners && { owners }) };
  const wanted = evidence(match);
  let found: TemplateMatch | undefined;
  search(table, schema, [definition], { at }, limits, (candidate) => {
    if (evidence(candidate) === wanted) found = candidate;
    return found !== undefined;
  });
  return (
    found ?? reject(row.id, "the content or the template has changed since this match was found")
  );
}
