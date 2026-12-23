import { readPath, segments } from "../composition/native.ts";
import { children } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import type { Expression } from "./expression.ts";
import { TAGS, reject } from "./format.ts";
import { pathOf, prop } from "./rows.ts";

export function alternatives(table: Table, choice: TableNode): readonly TableNode[] {
  return children(table, choice.id).filter(({ tag }) => tag === TAGS.region);
}

/** The boolean input that selects one alternative of a choice of several. */
export function optionPath(choice: TableNode, region: TableNode): string {
  return `${pathOf(choice)}.${prop(region, "option")}`;
}

/** Check the stored shape of a choice. Its answers are checked by `checkSelection`. */
export function checkChoice(table: Table, choice: TableNode): void {
  const { minimum, maximum, select } = choice.props;
  const regions = alternatives(table, choice);
  if (regions.length === 0) reject(choice.id, "a choice needs at least one alternative");
  const known = new Map<string, string>();
  for (const region of regions) {
    if (region.props["isolated"] === true)
      reject(region.id, "an alternative cannot be isolated. Isolate a region inside it");
    if (region.props["option"] === undefined)
      reject(region.id, 'an alternative needs an "option" that names it');
    const option = prop(region, "option");
    const earlier = known.get(option);
    if (earlier !== undefined)
      reject([earlier, region.id], `two alternatives of one choice are named "${option}"`);
    known.set(option, region.id);
    if (select === "many" && segments(option).length !== 1)
      reject(region.id, `"${option}" must be one path segment`, pathOf(choice));
  }
  if (select === "one") {
    if (minimum !== undefined || maximum !== undefined)
      reject(choice.id, 'only a choice of "many" has a minimum or maximum');
    return;
  }
  const [least, most] = limits(choice);
  if (least > most || least > regions.length)
    reject(choice.id, `at least ${least} of ${regions.length} alternatives cannot be selected`);
}

function limits({ props: { minimum, maximum } }: TableNode): [number, number] {
  return [
    typeof minimum === "number" ? minimum : 0,
    typeof maximum === "number" ? maximum : Infinity,
  ];
}

/** The rule that shows an alternative. Its own condition applies as well. */
export function selected(choice: TableNode, region: TableNode, when?: Expression): Expression {
  const one: Expression = {
    kind: "operation",
    operator: "equals",
    operands: [
      { kind: "read", read: { read: pathOf(choice) } },
      { kind: "value", value: prop(region, "option") },
    ],
  };
  const chosen: Expression =
    choice.props["select"] === "one"
      ? one
      : { kind: "read", read: { read: optionPath(choice, region), type: "boolean" } };
  return when === undefined
    ? chosen
    : { kind: "operation", operator: "all", operands: [chosen, when] };
}

/** The alternatives of a choice of one are the only answers its input accepts. */
export function choiceFacts(table: Table, choice: TableNode): JsonObject | undefined {
  if (choice.props["select"] !== "one") return undefined;
  const options = alternatives(table, choice).map((region) => prop(region, "option"));
  return { type: "string", enum: options.sort() };
}

/** Options that nobody has to decide, because the maximum is already selected. */
export function settledOptions(table: Table, choice: TableNode, values: JsonObject): string[] {
  if (choice.props["select"] === "one") return [];
  const paths = alternatives(table, choice).map((region) => optionPath(choice, region));
  const count = paths.filter((path) => readPath(values, path) === true).length;
  return count < limits(choice)[1]
    ? []
    : paths.filter((path) => readPath(values, path) === undefined);
}

/** Refuse a selection that can no longer meet the limits, whatever the open answers become. */
export function checkSelection(
  table: Table,
  choice: TableNode,
  values: JsonObject,
  sitesOf: (path: string) => readonly string[],
): void {
  if (choice.props["select"] === "one") return;
  const options = alternatives(table, choice).map((region) => {
    const path = optionPath(choice, region);
    return { path, value: readPath(values, path) };
  });
  const matching = (value: JsonValue) => options.filter((option) => option.value === value);
  const [least, most] = limits(choice);
  const chosen = matching(true);
  const refused = matching(false);
  const at = pathOf(choice);
  const sites = (items: typeof options): string[] => [
    choice.id,
    ...new Set(items.flatMap(({ path }) => sitesOf(path))),
  ];
  if (chosen.length > most)
    reject(sites(chosen), `${at}: ${chosen.length} alternatives are selected, at most ${most}`, at);
  if (options.length - refused.length < least)
    reject(sites(refused), `${at}: at least ${least} alternatives must be selected`, at);
}
