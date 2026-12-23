import {
  ROOT_ID,
  copyMatch,
  createAllocator,
  linkMatch,
  matchTemplates,
  projectTemplate,
} from "../../src/index.ts";
import type {
  MatchOptions,
  MatchPlace,
  MatchedCondition,
  MatchedInput,
  MatchedItem,
  Table,
  TemplateDefinition,
  TemplateMatch,
  TemplateSchema,
} from "../../src/index.ts";
import { draft, shown } from "./templates.ts";

const json = (value: unknown): string =>
  `<script type="application/json">${JSON.stringify(value)}</script>`;

/** Source of template elements, with the properties that only JSON can hold. */
export const variable = (id: string, path: string, type?: string): string =>
  `<templateVariable id="${id}" path="${path}"${type === undefined ? "" : ` type="${type}"`} />`;
export const binding = (id: string, element: string, property: string, path: string): string =>
  `<templateBinding id="${id}" element="${element}" property="${property}" path="${path}" />`;
export const only = (id: string, when: unknown, content: string): string =>
  `<templateRegion id="${id}">${json({ when })}${content}</templateRegion>`;
export const derive = (id: string, path: string, expression: unknown): string =>
  `<templateComputed id="${id}" path="${path}">${json({ expression })}</templateComputed>`;
export const repeat = (
  id: string,
  over: string,
  content: string,
  order?: { readonly orderBy?: string; readonly descending?: boolean },
): string =>
  `<templateRepeat id="${id}" over="${over}">${order === undefined ? "" : json(order)}${content}</templateRepeat>`;
export const choice = (
  id: string,
  path: string,
  select: "one" | "many",
  options: Readonly<Record<string, string>>,
): string =>
  `<templateChoice id="${id}" path="${path}" select="${select}">${Object.entries(options)
    .map(
      ([key, content]) =>
        `<templateRegion id="${id}-${key}" option="${key}">${content}</templateRegion>`,
    )
    .join("")}</templateChoice>`;

/** Match the region `r`, everywhere unless a place is given. */
export function find(
  table: Table,
  schema: TemplateSchema,
  definition: Partial<TemplateDefinition> = {},
  place: MatchPlace = { within: ROOT_ID },
  options: MatchOptions = {},
) {
  return matchTemplates(table, schema, [{ id: "r", region: "r", ...definition }], place, options);
}

export function single(...found: Parameters<typeof find>): TemplateMatch {
  const { matches, exhausted } = find(...found);
  const [match] = matches;
  if (match === undefined || matches.length > 1 || exhausted !== undefined)
    throw new Error(`${matches.length} matches`);
  return match;
}

export function input(
  { inputs }: Pick<TemplateMatch, "inputs">,
  path: string,
): MatchedInput & { readonly items: readonly MatchedItem[] } {
  const found = inputs.find((candidate) => candidate.path === path);
  if (found === undefined) throw new Error(`no input ${path}`);
  return { ...found, items: found.items ?? [] };
}

/** State and value of every input, by path. */
export const read = ({ inputs }: Pick<TemplateMatch, "inputs">): Record<string, unknown> =>
  Object.fromEntries(
    inputs.map(({ path, state, value }) => [path, value === undefined ? state : [state, value]]),
  );

export const conditions = (list: readonly MatchedCondition[]) =>
  list.map(({ template, shown: visible, state }) => [template, visible, state]);

/** Why each place of an item belongs to it. */
export const evidence = ({ places }: MatchedItem): string[][] =>
  places.map(({ evidence: list }) =>
    list.map(({ kind, path }) => (path === undefined ? kind : `${kind} ${path}`)),
  );

export function accept(
  table: Table,
  schema: TemplateSchema,
  match: TemplateMatch,
  convert: typeof linkMatch = linkMatch,
): Table {
  const next = draft(table, schema, (_author, builder) => {
    convert(builder, schema, createAllocator("k"), match);
  });
  const text = (at: Table): string =>
    shown(projectTemplate(at, schema), schema).replace(/ id="[^"]*"/gu, "");
  if (text(next) !== text(table)) throw new Error("the visible document changed");
  return next;
}

export const acceptCopy = (table: Table, schema: TemplateSchema, match: TemplateMatch): Table =>
  accept(table, schema, match, copyMatch);
