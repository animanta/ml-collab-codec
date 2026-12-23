import { expect, test } from "bun:test";
import { ROOT_ID, TemplateError } from "../../src/index.ts";
import type { MatchedInput, TemplateMatch, TemplateScope } from "../../src/index.ts";
import { rng, seedBudget } from "../support/random.ts";
import { contract, open } from "../support/templates.ts";
import { fill, variedTemplate } from "../support/variant-gen.ts";
import { acceptCopy, find } from "../support/variants.ts";

/** Whether recovered values agree with the answers that the content was made from. */
function agrees(
  scopes: ReadonlyMap<string, TemplateScope>,
  inputs: readonly MatchedInput[],
  instance: readonly string[],
): boolean {
  const scope = scopes.get(instance.join("/"));
  return inputs.every(({ path, value, items, state }) => {
    const own = scope?.inputs.find((input) => input.path === path);
    if (own === undefined) return true;
    if (items === undefined)
      return value === undefined || JSON.stringify(value) === JSON.stringify(own.value);
    // An item that shows nothing leaves no trace. Without a place in stored order, equal sort
    // keys can come back in either order.
    const left = new Set(
      (own.items ?? []).filter(
        (item) => scopes.get([...instance, item].join("/"))?.content?.length,
      ),
    );
    return (
      left.size === items.length &&
      (state === "ambiguous" ||
        items.every((item) => {
          const same = [...left].find((id) => agrees(scopes, item.inputs, [...instance, id]));
          return same !== undefined && left.delete(same);
        }))
    );
  });
}

/** Reasons that keep a match from being accepted although it fits. */
const undecided = /is shown depends on|computes this from values|nothing tells these items apart/u;

function converts(content: ReturnType<typeof open>, match: TemplateMatch): boolean {
  try {
    acceptCopy(content, contract, match);
    return true;
  } catch (error) {
    if (!(error instanceof TemplateError)) throw error;
    // A field that decides an order can be unknown. Everything else has to convert.
    if (!undecided.test(error.message) && match.missing.length === 0) throw error;
    return false;
  }
}

test("T05 Content made from varied templates is recognized, and every accepted match shows the same", () => {
  let recognized = 0;
  let converted = 0;
  for (const seed of seedBudget(60, "VARIANTS")) {
    const random = rng(seed);
    const template = variedTemplate(random);
    const table = open(
      `<contract id="c"><templateRegion id="r">${template}</templateRegion></contract>`,
      contract,
    );
    const filled = attempt(() => fill(table, random));
    if (filled === undefined) continue;
    const { content, rows, use, scopes } = filled;
    const { matches, exhausted } = find(
      content,
      contract,
      { table },
      { at: { parent: ROOT_ID, index: 0 } },
      { maxMatches: 400 },
    );
    const known = new Map(scopes.map((scope) => [scope.instance.join("/"), scope]));
    const original = matches.some(
      (match) =>
        match.rows.length === rows && match.fit === "exact" && agrees(known, match.inputs, [use]),
    );
    if (!original && exhausted === undefined) throw new Error(`seed ${seed}: ${template}`);
    if (original) recognized += 1;
    for (const match of matches.filter(({ fit }) => fit === "exact").slice(0, 3))
      if (converts(content, match)) converted += 1;
  }
  expect(recognized).toBeGreaterThan(45);
  expect(converted).toBeGreaterThan(15);
}, 60_000);

/** A random template can contradict itself, for example with two computed values for one path. */
function attempt<T>(make: () => T): T | undefined {
  try {
    return make();
  } catch (error) {
    if (error instanceof TemplateError) return undefined;
    throw error;
  }
}
