import { copyRegion } from "./copy.ts";
import type { ChangeBuilder } from "../core/builder.ts";
import { canonicalJson } from "../core/change-codec.ts";
import type { Table } from "../core/table.ts";
import { Conversion } from "./conversion.ts";
import { TAGS, reject } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import type {
  MatchConflict,
  MatchedCondition,
  MatchedInput,
  TemplateMatch,
} from "./match-types.ts";
import type { OwnerReads } from "./owners.ts";
import { assertPreserved } from "./preserve.ts";
import { recheck } from "./recheck.ts";

export interface ConvertedMatch {
  /** The new linked use or isolated region. */
  readonly id: string;
  /** New identities of the elements that are shown now, by their earlier ones. */
  readonly identities: ReadonlyMap<string, string>;
}

function sitesOf({ captures }: MatchConflict): string[] {
  return captures.map(({ variable, property, parts: [part] = [], template }) => {
    if (variable !== undefined) return variable.site;
    if (property !== undefined) return property.node;
    return part === undefined ? template : "node" in part ? part.node : part.run;
  });
}

/** Content can be converted only when the template would show exactly the same. */
function refuseOpen(
  inputs: readonly MatchedInput[],
  conditions: readonly MatchedCondition[],
  prefix = "",
): void {
  for (const { path, items = [], unpaired, state, captures } of inputs) {
    const at = prefix + path;
    if (unpaired !== undefined)
      reject(
        unpaired.flatMap(({ place }) => place.rows),
        `${at}: nothing tells these items apart. List the collection under inOrder to pair them by position`,
        at,
      );
    if (state === "pending" && captures.length > 0)
      reject(
        captures.map(({ template }) => template),
        `${at}: the template computes this from values that the content does not say`,
        at,
      );
    for (const item of items) refuseOpen(item.inputs, item.conditions, `${at}.`);
  }
  const open = conditions.find(({ state }) => state === "pending");
  if (open !== undefined)
    reject(
      open.template,
      `whether this part is shown depends on ${open.waitingFor.join(", ")}, which the content does not say`,
    );
}

/** The match as it stands in the current document, provided it can be converted at all. */
function current(
  before: Table,
  schema: TemplateSchema,
  match: TemplateMatch,
  owners: OwnerReads | undefined,
): TemplateMatch {
  const found = recheck(before, schema, match, owners);
  const { condition = "met" } = found.applicability;
  if (condition !== "met")
    reject(
      found.definition.region ?? match.definition.id,
      `the region would not be shown here: its condition is ${condition}`,
    );
  refuseOpen(found.inputs, found.conditions);
  const [conflict] = found.conflicts;
  if (conflict !== undefined)
    reject(sitesOf(conflict), `${conflict.path}: ${conflict.message}`, conflict.path);
  for (const { variables, path } of found.inputs)
    for (const variable of variables)
      if (canonicalJson(variable.instance) !== canonicalJson(found.instance))
        reject(
          variable.site,
          `${path}: the variable belongs to another linked use or isolated region`,
          path,
        );
  return found;
}

/**
 * Replace matched content with a linked use of the region, which is a separate decision from
 * finding the match. Recovered values become answers and corresponding variables become
 * connections. The match is checked again first. A conversion that would change visible
 * content, an existing answer, a constraint or a reference is refused with the elements
 * involved, and the builder must then be discarded.
 */
export function linkMatch(
  builder: ChangeBuilder,
  schema: TemplateSchema,
  newId: () => string,
  match: TemplateMatch,
  owners?: OwnerReads,
): ConvertedMatch {
  const { id: name, region, table } = match.definition;
  const before = builder.current();
  if (region === undefined || table !== undefined)
    return reject(region ?? name, "a linked use needs a region of the same document");
  const found = current(before, schema, match, owners);
  const insert = (parent: string, index: number): string =>
    builder.insertNode(parent, index, { id: newId(), tag: TAGS.use, props: { region } });
  const id = new Conversion(builder, schema, newId, found, insert).run();
  return { id, identities: assertPreserved(before, builder.current(), schema, id, owners) };
}

/**
 * Replace matched content with an independent, isolated copy of the region, which may belong to
 * another document. The same rules apply as for `linkMatch`. A copy owns its answers, so content
 * that corresponds to an existing variable is refused, naming both ends of the connection.
 */
export function copyMatch(
  builder: ChangeBuilder,
  schema: TemplateSchema,
  newId: () => string,
  match: TemplateMatch,
  owners?: OwnerReads,
): ConvertedMatch {
  const { id: name, region, table } = match.definition;
  const before = builder.current();
  if (region === undefined) return reject(name, "a copy needs a named region");
  const found = current(before, schema, match, owners);
  for (const { path, variables, captures } of found.inputs)
    if (variables.length > 0)
      reject(
        [...variables.map(({ site }) => site), ...captures.map(({ template }) => template)],
        `${path}: an isolated copy cannot stay connected to this variable`,
        path,
      );
  const localize = found.inputs.map(({ path }) => path);
  const spec = copyRegion(table ?? before, schema, newId, region, localize, owners);
  // The content supplies the answers. What the template currently says is not carried over.
  const children = (spec.children ?? []).filter(
    (child) =>
      typeof child === "string" || (child.tag !== TAGS.answer && child.tag !== TAGS.collection),
  );
  const insert = (parent: string, index: number): string =>
    builder.insertNode(parent, index, { ...spec, children });
  const id = new Conversion(builder, schema, newId, found, insert).run();
  return { id, identities: assertPreserved(before, builder.current(), schema, id, owners) };
}
