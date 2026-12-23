import { expect, test } from "bun:test";
import { ROOT_ID, TemplateError } from "../../src/index.ts";
import type {
  JsonObject,
  JsonValue,
  MatchedInput,
  RepairStep,
  Table,
  TemplateRepair,
} from "../../src/index.ts";
import { TEXT_TAG, textOf } from "../../src/core/table.ts";
import { rng, seedBudget } from "../support/random.ts";
import type { Rng } from "../support/random.ts";
import { apply, propose } from "../support/repairs.ts";
import { contract, draft, open } from "../support/templates.ts";
import { fill, variedTemplate } from "../support/variant-gen.ts";

/** Change a word, drop an element or add one, the way somebody edits by hand. */
function damage(table: Table, rng: Rng): Table {
  return draft(table, contract, (_author, builder) => {
    const rows = [...builder.current().values()];
    const top = builder.read(ROOT_ID)?.children ?? [];
    const runs = rows.filter((row) => row.tag === TEXT_TAG && textOf(row).trim() !== "");
    const kind = rng.int(4);
    if (kind === 0 && top.length > 1) builder.deleteNode(rng.pick(top));
    else if (kind === 1)
      builder.insertNode(ROOT_ID, rng.int(top.length + 1), {
        id: "extra",
        tag: "p",
        children: ["(pause)"],
      });
    else if (runs.length > 0) {
      const run = rng.pick(runs);
      builder.textInsert(run.id, rng.int([...textOf(run)].length + 1), rng.pick(["?", " so "]));
    }
  });
}

/** Any value that the contract of an input accepts. */
function sample(inputs: readonly MatchedInput[], path: string): JsonValue {
  const { contract: found = {} } = inputs.find((input) => input.path === path) ?? {};
  if (Array.isArray(found["enum"])) return found["enum"][0] as JsonValue;
  return found["type"] === "integer" ? 7 : found["type"] === "boolean" ? true : "a";
}

const nested = (values: JsonObject, path: string, value: JsonValue): JsonObject => {
  const [name = "", ...rest] = path.split(".");
  if (rest.length === 0) return { ...values, [name]: value };
  return { ...values, [name]: nested((values[name] ?? {}) as JsonObject, rest.join("."), value) };
};

/** Supply what a step needs, for the template or for the item that the step belongs to. */
function supplied(repair: TemplateRepair) {
  let values: JsonObject = {};
  const items: Record<string, JsonObject> = {};
  const inputsAt = ({ item = [] }: RepairStep, needed: string) => {
    let inputs: readonly MatchedInput[] | undefined = repair.inputs;
    let field = needed;
    for (const index of item) {
      const owner: MatchedInput | undefined = inputs?.find(
        ({ path, items: list }) => list !== undefined && field.startsWith(`${path}.`),
      );
      if (owner === undefined) break;
      field = field.slice(owner.path.length + 1);
      inputs = owner.items?.[index]?.inputs;
    }
    return { inputs: inputs ?? [], field, own: field !== needed };
  };
  for (const step of repair.steps)
    for (const needed of step.needs) {
      const { inputs, field, own } = inputsAt(step, needed);
      const value = sample(inputs, field);
      if (own) items[step.id] = nested(items[step.id] ?? {}, field, value);
      else values = nested(values, field, value);
    }
  return { values, items };
}

/** A supplied value can bring up a part with inputs of its own, or stand against another use. */
function attempt<T>(make: () => T): T | undefined {
  try {
    return make();
  } catch (error) {
    if (error instanceof TemplateError) return undefined;
    throw error;
  }
}

test("T06 Damaged content of varied templates is repaired to a fit or says what stands against it", () => {
  let repaired = 0;
  let exact = 0;
  for (const seed of seedBudget(40, "REPAIRS")) {
    const random = rng(seed);
    const source = `<contract id="c"><templateRegion id="r">${variedTemplate(random)}</templateRegion></contract>`;
    const table = open(source, contract);
    let content: Table | undefined;
    try {
      content = fill(table, random)?.content;
    } catch (error) {
      if (!(error instanceof TemplateError)) throw error;
    }
    if (content === undefined) continue;
    const target = damage(content, random);
    const definition = [{ id: "r", region: "r", table }];
    const place = { at: { parent: ROOT_ID, index: 0 } };
    const { repairs, exhausted, work } = propose(target, {}, contract, place, definition);
    expect(work.steps, `seed ${seed}`).toBeLessThanOrEqual(300_000);
    if (exhausted !== undefined) continue;
    for (const repair of repairs.slice(0, 3)) {
      if (repair.steps.some(({ blocker }) => blocker !== undefined)) continue;
      const attempted = attempt(() => apply(target, repair, supplied(repair)));
      if (attempted === undefined) continue;
      const { result } = attempted;
      const fits = result.matches.map(({ fit }) => fit);
      expect([...fits, ...result.repairs], `seed ${seed}: ${source}`).not.toEqual([]);
      // A repair that names conflicts does not promise to resolve them.
      if (repair.conflicts.length > 0) continue;
      repaired += 1;
      if (fits.includes("exact")) exact += 1;
    }
  }
  expect(repaired).toBeGreaterThan(12);
  // Rows of nested repetitions without anything fixed between them can be divided anew once a row
  // is added. Such a result is returned as a conflict with further repairs.
  expect(exact / repaired).toBeGreaterThan(0.9);
}, 60_000);
