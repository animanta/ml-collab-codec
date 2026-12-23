import { expect, test } from "bun:test";
import { matchTemplates, projectTemplate, ROOT_ID } from "../../src/index.ts";
import type { ComponentNode, ContentItem, JsonValue, Table } from "../../src/index.ts";
import { contract, draft, open, shown } from "../support/templates.ts";

/** Small deterministic generator, so that a failure can be repeated from its seed. */
function random(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
    return (state >>> 8) % limit;
  };
}

test("T05 Filled templates are recognized, and every exact match reprojects to the same content", () => {
  const words = ["a", "b ", " a", "a b", "1", "12", ", ", "é", "a·1", "·"];
  let divisions = 0;
  for (let seed = 1; seed <= 250; seed += 1) {
    const next = random(seed);
    const pick = (): string => words[next(words.length)] ?? "";
    const values = new Map<string, string | number>();
    const part = (index: number, depth: number): string => {
      const kind = next(depth > 1 ? 2 : 4);
      if (kind === 0) return pick();
      if (kind === 3) return `<em>${part(index * 10 + 1, depth + 1)}${pick()}</em>`;
      const integer = next(2) === 0;
      const path = `${integer ? "n" : "s"}${next(2)}`;
      if (!values.has(path)) values.set(path, integer ? next(20) : pick());
      return `<templateVariable id="v${index}" path="${path}"${integer ? ' type="integer"' : ""} />`;
    };
    const body = Array.from({ length: 1 + next(4) }, (_, index) => part(index + 1, 0))
      .join("")
      // Without fixed text between them, two variables divide only at a word's edge.
      .replaceAll("/><templateV", "/>·<templateV");
    const base = open(
      `<contract id="c"><templateRegion id="r"><p id="rp">${body}</p></templateRegion></contract>`,
      contract,
    );
    const fill = (table: Table, given: Iterable<[string, JsonValue]>): string => {
      const filled = draft(table, contract, (author) => {
        const use = author.insertUse(ROOT_ID, 0, "r");
        for (const [path, value] of given) author.setAnswer([use], path, value);
      });
      const [first] = projectTemplate(filled, contract).root.content ?? [];
      return JSON.stringify(typeof first === "object" ? first.content : first);
    };
    const content = fill(base, values);
    const target = open(
      `<contract id="t">${shown(
        {
          ...projectTemplate(base, contract),
          root: { id: "c", tag: "contract", props: {}, content: [paragraph(content)] },
        },
        contract,
      ).replace(/^<contract[^>]*>|<\/contract>$/g, "")}</contract>`,
      contract,
    );
    const { matches, exhausted } = matchTemplates(
      target,
      contract,
      [{ id: "r", region: "r", table: base }],
      { within: ROOT_ID },
    );
    expect(exhausted).toBeUndefined();
    const exact = matches.filter(({ fit }) => fit === "exact");
    const recovered = exact.map((match) => canonical(match.values));
    if (recovered.includes(canonical(Object.fromEntries(values))) !== true)
      throw new Error(`seed ${seed}: ${body} ${content} ${recovered.join(" ")}`);
    for (const match of exact) expect(fill(base, Object.entries(match.values))).toBe(content);
    divisions += exact.length;
  }
  expect(divisions).toBeGreaterThan(250);
}, 30_000);

const canonical = (value: Record<string, JsonValue>): string =>
  JSON.stringify(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
const paragraph = (content: string): ComponentNode => ({
  id: "x",
  tag: "p",
  props: {},
  content: JSON.parse(content) as ContentItem[],
});
