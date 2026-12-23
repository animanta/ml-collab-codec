import { readsChanged } from "../core/action-guards.ts";
import { canonicalJson } from "../core/change-codec.ts";
import type { Table } from "../core/table.ts";
import { spanReads } from "./content-reads.ts";
import { reject } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import type { ItemPlace, MatchedInput, TemplateMatch } from "./match-types.ts";
import { search } from "./match.ts";
import type { OwnerReads } from "./owners.ts";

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

/**
 * Whether the matched content or the region differs from what the search saw. `contentReads`
 * guards the request at the authority in the same way. A template of another document cannot change meanwhile.
 */
export function outdated(
  table: Table,
  { source, rows, definition }: Pick<TemplateMatch, "source" | "rows" | "definition">,
): boolean {
  const { region, table: other } = definition;
  const ids = region === undefined || other !== undefined ? rows : [...rows, region];
  return readsChanged(source, table, spanReads(source, ids));
}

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
  const changed = "the content or the template has changed since this match was found";
  if (outdated(table, match)) return reject(row.id, changed);
  const wanted = evidence(match);
  let found: TemplateMatch | undefined;
  search(table, schema, [definition], { at }, limits, (candidate) => {
    if (evidence(candidate) === wanted) found = candidate;
    return found !== undefined;
  });
  return found ?? reject(row.id, changed);
}
