import { expect, test } from "bun:test";
import { ROOT_ID, createAllocator, linkMatch, proposeRepairs } from "../../src/index.ts";
import type { Table, TemplateRepair } from "../../src/index.ts";
import { ensureFreshBuild, root } from "../support/built.ts";
import { library, reuse } from "../support/pins.ts";
import { contract, draft, inputs, open, quote } from "../support/templates.ts";
import { apply, doc, only, propose, view } from "../support/repairs.ts";

const rows =
  '<templateRegion id="r"><row id="p1" key="k" unit="hour" /><row id="p2" after="k" price="3" unit="day" /><templateBinding id="rb" element="p1" property="price" path="price" /></templateRegion>';
const table = (content: string): Table =>
  open(`<quote id="q" client="Ada">${rows}${content}</quote>`, quote);

test("T06 Properties and missing rows are repaired with their references", () => {
  const wrong = table(
    '<row id="a1" key="m" price="8" unit="hour" /><row id="a2" after="m" price="4" unit="day" />',
  );
  const [repair] = propose(wrong, {}, quote).repairs;
  if (repair === undefined) throw new Error("expected a repair");
  expect(repair.steps).toMatchObject([
    { kind: "property", property: { node: "a2", name: "price", before: 4, after: 3 } },
  ]);
  expect(apply(wrong, repair, {}, quote).result.matches[0]?.values).toEqual({ price: 8 });

  const short = table('<row id="a1" key="m" price="8" unit="hour" />');
  const added = only(short, { tolerance: 0.6 }, quote);
  expect(added.steps).toMatchObject([{ kind: "missing", template: "p2" }]);
  const { table: after, result } = apply(short, added, {}, quote);
  expect(view(after, quote)).toContain('<row id="n0" after="m" price="3" unit="day" />');
  expect(result.matches[0]?.identities).toEqual([
    { template: "p1", source: "a1" },
    { template: "p2", source: "n0" },
  ]);
});

test("T06 Removing a row that others refer to is blocked", () => {
  const content =
    '<row id="a1" key="m" price="8" unit="hour" /><row id="x" key="o" price="1" unit="hour" /><row id="a2" after="m" price="3" unit="day" /><row id="z" after="o" price="5" unit="hour" />';
  const repairs = propose(table(content), { tolerance: 0.6 }, quote).repairs;
  const extra = repairs.flatMap(({ steps }) => steps).find(({ kind }) => kind === "extra");
  expect(extra).toMatchObject({ parts: [{ node: "x" }], blocker: { at: ["z"] } });
});

/** A small deterministic generator, so that a failure names its seed. */
function random(seed: number): (limit: number) => number {
  let state = seed * 2654435761;
  return (limit) => {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 1013904223) | 0;
    return ((state ^ (state >>> 13)) >>> 0) % limit;
  };
}

const sentences = [
  "Payment is due within {days} days",
  "Dear {name}, thank you for your order",
  "Late payment adds interest every month",
  "Signed by {name}",
];
const slots: Record<string, [string, string]> = {
  "{days}": ['<templateVariable id="rv#" path="days" type="integer" />', "30"],
  "{name}": ['<templateVariable id="rn#" path="name" />', "Ada"],
};

test("T06 Any damaged text is repaired to an exact fit, one accepted step at a time", () => {
  const body = sentences.map((text, index) => {
    const marked = text.replace(
      /\{\w+\}/g,
      (slot) => slots[slot]?.[0].replace("#", `${index}`) ?? "",
    );
    return `<p id="r${index}">${marked}</p>`;
  });
  const region = `<templateRegion id="r">${body.join("")}</templateRegion>`;
  const extra = ["soon", "really", "maybe"];
  let repaired = 0;
  for (let seed = 1; seed <= 40; seed += 1) {
    const pick = random(seed);
    const lines = sentences.map((text) =>
      text.replace(/\{\w+\}/g, (slot) => slots[slot]?.[1] ?? "").split(" "),
    );
    for (let edits = 1 + pick(3); edits > 0; edits -= 1) {
      const words = lines[pick(lines.length)] ?? [];
      const at = pick(words.length);
      const word = extra[pick(extra.length)] ?? "";
      if (words[at] === "30" || words[at]?.startsWith("Ada")) continue;
      words.splice(at, pick(2), ...(pick(2) === 0 ? [word] : []));
    }
    if (pick(3) === 0) lines.splice(pick(lines.length + 1), 0, ["(She", "pauses.)"]);
    if (pick(4) === 0) lines.splice(2, 1);
    const target = doc(
      region,
      ...lines.map((words, index) => `<p id="t${index}">${words.join(" ")}</p>`),
      '<p id="end">Unrelated closing</p>',
    );
    const [first] = propose(target, { tolerance: 0.8 }).repairs;
    if (first === undefined) continue;
    // Accept one step after another. Each time the rest is checked again.
    let current = target;
    let repair: TemplateRepair | undefined = first;
    let left = Infinity;
    while (repair !== undefined) {
      expect(repair.steps.length, `seed ${seed}`).toBeLessThan(left);
      left = repair.steps.length;
      const [step] = repair.steps;
      const values = { days: 30, name: "Ada" };
      const next = apply(
        current,
        repair,
        { accept: [step?.id ?? ""], values },
        contract,
        `s${left}-`,
      );
      current = next.table;
      repair = next.result.repairs[0];
      if (repair === undefined)
        expect(next.result.matches.length, `seed ${seed}`).toBeGreaterThan(0);
    }
    const whole = apply(target, first, { values: { days: 30, name: "Ada" } });
    const strip = (table: Table): string => view(table).replaceAll(/ id="[^"]*"/g, "");
    expect(strip(whole.table), `seed ${seed}`).toBe(strip(current));
    const [match] = whole.result.matches;
    if (match === undefined) throw new Error(`seed ${seed}: no match`);
    if (match.fit === "exact") {
      const linked = draft(whole.table, contract, (_author, builder) => {
        linkMatch(builder, contract, createAllocator("k"), match);
      });
      expect(strip(linked), `seed ${seed}`).toBe(strip(whole.table));
    }
    expect(view(whole.table)).toContain('<p id="end">Unrelated closing</p>');
    repaired += 1;
  }
  expect(repaired).toBeGreaterThan(30);
}, 30_000);

test("T06 A pinned region serves as the template, and its own content is never repaired", async () => {
  const clause =
    '<templateRegion id="r"><p id="rp">Payment is due within <templateVariable id="rv" path="days" type="integer" /> days</p></templateRegion>';
  const source = library(doc(clause), contract);
  const target = doc('<p id="a">Payment is expected within 30 days</p>');
  let region = "";
  const { table: pinned } = await reuse(
    target,
    contract,
    source.as(true),
    [source.pin("r")],
    (author) => {
      region = author.addRegion(ROOT_ID, source.pin("r"));
    },
  );
  const { repairs } = proposeRepairs(pinned, contract, [{ id: "r", region }], { within: ROOT_ID });
  expect(repairs.map(({ rows: found }) => found)).toEqual([["a"]]);
  const [repair] = repairs;
  if (repair === undefined) throw new Error("expected a repair");
  const { table: repaired, result } = apply(pinned, repair);
  const linked = draft(repaired, contract, (_author, builder) => {
    const [match] = result.matches;
    if (match !== undefined) linkMatch(builder, contract, createAllocator("k"), match);
  });
  expect(inputs(linked, contract, ["k0"])).toEqual({ days: ["answered", 30] });
  // Another template would like to change the pinned words themselves.
  const other = doc(
    `<p id="h"><templateRegion id="o">Payment is payable within <templateVariable id="ov" path="days" type="integer" /> days</templateRegion></p>`,
  );
  const [parent = ""] = pinned.get(region)?.children ?? [];
  const [inside] = proposeRepairs(pinned, contract, [{ id: "o", region: "o", table: other }], {
    at: { parent, index: 0 },
  }).repairs;
  if (inside === undefined) throw new Error("expected a repair");
  expect(() => apply(pinned, inside)).toThrow("pin");
});

test("T06 The built package proposes, accepts and undoes repairs", () => {
  ensureFreshBuild();
  const result = Bun.spawnSync(["node", "examples/template-repair.mjs"], { cwd: root });
  expect(result.stderr.toString()).toBe("");
  expect(result.stdout.toString()).toContain("TEMPLATE_REPAIR_OK");
}, 60_000);
