import { expect, test } from "bun:test";
import { ensureFreshBuild, root } from "../support/built.ts";
import {
  captureActionGuards,
  contentReads,
  copyMatch,
  createAllocator,
  expandUse,
  linkMatch,
  matchTemplates,
  projectTemplate,
  resolveOwners,
  ROOT_ID,
} from "../../src/index.ts";
import type { ChangeBuilder, Table, TemplateMatch, TemplateSchema } from "../../src/index.ts";
import {
  contract,
  draft,
  ids,
  inputs,
  open,
  quote,
  reopened,
  room,
  run,
  save,
  shown,
  sites,
} from "../support/templates.ts";

const doc = (...parts: string[]): Table =>
  open(`<contract id="c">${parts.join("")}</contract>`, contract);

function only(table: Table, schema: TemplateSchema = contract, region = "r"): TemplateMatch {
  const { matches } = matchTemplates(table, schema, [{ id: region, region }], { within: ROOT_ID });
  const [match] = matches;
  if (match === undefined || matches.length > 1) throw new Error(`${matches.length} matches`);
  return match;
}

/** Link a match over a detached builder. */
const convert = (table: Table, match: TemplateMatch, schema: TemplateSchema = contract): Table =>
  draft(table, schema, (_author, builder) => {
    linkMatch(builder, schema, createAllocator("k"), match);
  });
const expand = (table: Table, use: string, schema: TemplateSchema = contract): Table =>
  draft(table, schema, (_author, builder) => {
    expandUse(builder, schema, createAllocator("e"), use);
  });
const view = (table: Table, schema: TemplateSchema = contract): string =>
  shown(projectTemplate(table, schema), schema);

const due =
  '<templateRegion id="r"><p id="rp">Due in <templateVariable id="rv" path="days" type="integer" /> days</p></templateRegion>';
const phrase =
  '<p id="host">Terms: <templateRegion id="r">Due in <templateVariable id="rv" path="days" type="integer" /> days</templateRegion>.</p>';

test("T05 Accepting a match turns the proposed value into an answer and changes nothing visible", () => {
  const table = doc(due, '<p id="a">Due in 30 days</p><p id="b">Due in 30 days, net</p>');
  const match = only(table);
  let renamed: ReadonlyMap<string, string> = new Map();
  const linked = draft(table, contract, (_author, builder) => {
    const result = linkMatch(builder, contract, createAllocator("k"), match);
    renamed = result.identities;
    expect(result.id).toBe("k0");
  });
  expect([...renamed]).toEqual([["a", "k0/rp"]]);
  expect(view(linked)).toBe(view(table).replace('id="a"', 'id="k0/rp"'));
  for (const copy of [linked, ...reopened(linked, contract)]) {
    expect(inputs(copy, contract, ["k0"])).toEqual({ days: ["answered", 30] });
    // The shared definition gains neither an answer nor a default.
    expect(inputs(copy, contract)).toEqual({ days: "unanswered" });
  }
  // A wording change in the region now reaches the linked use and leaves the lookalike alone.
  const edited = draft(linked, contract, (_author, builder) =>
    builder.textReplace(run(linked, "rp"), 0, 3, "Payable"),
  );
  expect(view(edited)).toContain('<p id="k0/rp">Payable in 30 days</p><p id="b">Due in 30 days');
});

test("T05 T06 Converting an unanswered phrase keeps its connection, so filling updates both uses", () => {
  const table = doc(
    phrase,
    '<p id="a">Note: Due in <templateVariable id="v" path="terms.days" type="integer" /> days, please.</p>',
    '<p id="b">Within <templateVariable id="w" path="terms.days" /></p>',
  );
  const { authority, join } = room(table, contract);
  const [alice, bob] = [join("alice"), join("bob")];
  const step = alice.edit((_author, builder) => {
    linkMatch(builder, contract, createAllocator("k"), only(builder.current()));
  });
  expect(alice.submit().outcome).toBe("applied");
  const converted = authority.getTable();
  expect(inputs(converted, contract)["terms.days"]).toBe("unanswered");
  expect(ids(converted, "templateAnswer")).toEqual([]);
  expect(projectTemplate(converted, contract).scopes[1]?.inputs[0]?.connectedTo).toBe("terms.days");

  bob.edit((author) => author.setAnswer([], "terms.days", 45));
  expect(bob.submit().outcome).toBe("applied");
  const filled = view(authority.getTable());
  expect(filled).toContain('<p id="a">Note: Due in 45 days, please.</p>');
  expect(filled).toContain('<p id="b">Within 45</p>');

  // Undoing the conversion restores the phrase and keeps the later answer.
  if (step.status !== "applied") throw new Error("expected an applied step");
  expect(alice.client.undo(step.group).status).toBe("requested");
  expect(alice.submit().outcome).toBe("applied");
  expect(ids(authority.getTable(), "templateUse")).toEqual([]);
  expect(inputs(authority.getTable(), contract)["terms.days"]).toEqual(["answered", 45]);
  expect(view(authority.getTable())).toBe(filled);
});

const greeting =
  '<templateRegion id="r"><p id="rp">Dear <templateVariable id="rv" path="name" />,</p></templateRegion>';

test("T06 Guards refuse a stale conversion, and without them an edited value moves along", () => {
  for (const guarded of [true, false]) {
    const table = doc(greeting, '<p id="a">Dear Ada Lovelace,</p>');
    const { authority, join } = room(table, contract);
    const [alice, bob] = [join("alice"), join("bob")];
    const match = only(table);
    const reads = contentReads(table, contract, [...match.rows, "r"]);
    alice.client.transact(
      (builder) => {
        linkMatch(builder, contract, createAllocator("k"), match);
      },
      guarded ? { policy: "example.link/1", guards: captureActionGuards(table, reads) } : undefined,
    );
    bob.client.transact((builder) => builder.textInsert(run(table, "a"), 8, " B."));
    expect(bob.submit().outcome).toBe("applied");
    const receipt = alice.submit();
    expect(receipt.outcome).toBe(guarded ? "rejected" : "applied");
    expect(view(authority.getTable())).toContain("Dear Ada B. Lovelace,");
    expect(ids(authority.getTable(), "templateUse")).toHaveLength(guarded ? 0 : 1);
    if (!guarded)
      expect(inputs(authority.getTable(), contract, ["k0"])).toEqual({
        name: ["answered", "Ada B. Lovelace"],
      });
  }
});

test("T06 A match is found again after unrelated edits and refused after relevant ones", () => {
  const table = doc(due, '<p id="a">Due in 30 days</p>');
  const match = only(table);
  const shifted = draft(table, contract, (_author, builder) => {
    builder.insertNode(ROOT_ID, 0, { id: "new", tag: "p", children: ["First"] });
  });
  expect(view(convert(shifted, match))).toContain('<p id="k0/rp">Due in 30 days</p>');
  const edits: ((builder: ChangeBuilder) => unknown)[] = [
    (builder) => builder.textReplace(run(table, "a"), 7, 9, "31"),
    (builder) => builder.textReplace(run(table, "rp"), 0, 3, "Payable"),
    (builder) => builder.deleteNode("a"),
  ];
  for (const edit of edits) {
    const changed = draft(table, contract, (_author, builder) => void edit(builder));
    expect(sites(() => convert(changed, match))).toHaveLength(1);
  }
});

test("T05 Unsafe conversions name what they would break and are not applied", () => {
  const variable = (id: string, path: string, facts = "") =>
    `<templateVariable id="${id}" path="${path}">${facts}</templateVariable>`;
  const facts = (json: string) => `<script type="application/json">{"contract":${json}}</script>`;
  const cases: [string, string[]][] = [
    // The template fixes words that the document supplies through its own variable.
    [
      `<p id="a">${variable("v", "verb")} in 30 days</p><templateAnswer id="x" path="verb">Due</templateAnswer>`,
      ["v"],
    ],
    // Part of the captured value belongs to a variable.
    [
      `<p id="a">Due in 3${variable("v", "digit")} days</p><templateAnswer id="x" path="digit">0</templateAnswer>`,
      ["v"],
    ],
    // A constraint is stated only here.
    [
      `<p id="a">Due in ${variable("v", "terms.days", facts('{"type":"integer","maximum":60}'))} days</p><p id="b">${variable("w", "terms.days")}</p>`,
      ["v"],
    ],
    // The value of the other use comes from a default authored here.
    [
      `<p id="a">Due in ${variable("v", "terms.days", facts('{"type":"integer","default":14}'))} days</p><p id="b">${variable("w", "terms.days")}</p>`,
      ["v"],
    ],
  ];
  for (const [content, expected] of cases) {
    const table = doc(due, content);
    const match = only(table);
    expect(match.fit).toBe("exact");
    const before = save(table, contract);
    const found = sites(() => convert(table, match));
    expect(found).toEqual(expected);
    expect(save(table, contract)).toBe(before);
  }
  const target = doc('<p id="a">Due in 30 days</p>');
  const foreign = matchTemplates(target, contract, [{ id: "f", region: "r", table: doc(due) }], {
    within: ROOT_ID,
  }).matches[0];
  if (foreign === undefined) throw new Error("expected a match");
  expect(foreign.values).toEqual({ days: 30 });
  expect(() => convert(target, foreign)).toThrow("same document");
});

test("T05 Conflicting captures and crossed regions cannot be converted", () => {
  const both =
    '<templateRegion id="r"><p id="rp">Due in <templateVariable id="rv" path="days" /> days</p><deadline id="rd" /><templateBinding id="rb" element="rd" property="days" path="days" /></templateRegion>';
  const table = doc(both, '<p id="a">Due in 30 days</p><deadline id="d" days="45" />');
  expect(sites(() => convert(table, only(table)))).toEqual(["d", run(table, "a")].sort());
  const across = doc(
    both,
    '<templateRegion id="s"><p id="x">Other</p><p id="a">Due in 30 days</p></templateRegion><deadline id="d" days="30" />',
  );
  expect(only(across).fit).toBe("exact");
  expect(sites(() => convert(across, only(across)))).toEqual(["s"]);
  // A match that fills a whole region leaves the region in place.
  const whole = doc(
    both,
    '<templateRegion id="s"><p id="a">Due in 30 days</p><deadline id="d" days="30" /></templateRegion>',
  );
  const linked = convert(whole, only(whole));
  expect(linked.get("s")?.children).toEqual(["k0"]);
  expect(inputs(linked, contract, ["k0"])).toEqual({ days: ["answered", 30] });
});

const rowsPattern =
  '<templateRegion id="r"><row id="p1" key="k" unit="hour" /><row id="p2" after="k" price="3" unit="day" /><templateBinding id="rb" element="p1" property="price" path="price" /></templateRegion>';

test("T05 Bound rows convert, and a reference from outside blocks the conversion", () => {
  const rows = (after: string) =>
    open(
      `<quote id="q" client="Ada">${rowsPattern}<row id="a1" key="m" unit="hour" /><row id="a2" after="m" price="3" unit="day" />${after}<templateBinding id="b" element="a1" property="price" path="rate" /></quote>`,
      quote,
    );
  const table = rows('<row id="z" price="9" unit="day" />');
  const linked = convert(table, only(table, quote), quote);
  expect(ids(linked, "templateBinding")).toEqual(["rb"]);
  expect(inputs(linked, quote)["rate"]).toBe("unanswered");
  const filled = draft(linked, quote, (author) => author.setAnswer([], "rate", 8));
  expect(view(filled, quote)).toContain('<row id="k0/p1" key="k0/k" price="8" unit="hour" />');
  const inbound = rows('<row id="z" after="m" price="9" unit="day" />');
  expect(() => convert(inbound, only(inbound, quote), quote)).toThrow('"m" has no matching');
});

const letter =
  '<templateRegion id="r"><p id="i">Intro</p><templateVariable id="rv" path="body" type="content" /><p id="e">End</p></templateRegion>';

test("T05 Moved content keeps its variables connected, and a clashing name is refused", () => {
  const body = (path: string) =>
    doc(
      letter,
      `<p id="a1">Intro</p><p id="a2">Pay <templateVariable id="v" path="${path}" /></p><deadline id="a3" /><p id="a4">End</p>`,
      `<p id="b">Again: <templateVariable id="w" path="${path}" /></p><templateBinding id="bd" element="a3" property="days" path="days" />`,
    );
  const table = body("sum");
  const linked = convert(table, only(table));
  expect(linked.get("a2")?.parentId).toBe(ids(linked, "templateAnswer")[0] ?? "");
  const filled = draft(linked, contract, (author) =>
    author.setAnswer([], "sum", "12").setAnswer([], "days", 3),
  );
  const text = view(filled);
  expect(text).toContain("Pay 12</p>");
  expect(text).toContain("Again: 12</p>");
  expect(text).toContain('days="3"');
  const clash = body("body.sum");
  expect(sites(() => convert(clash, only(clash)))).toContain("v");
});

test("T05 A linked use expands back to ordinary content without touching anything else", () => {
  const table = doc(due, '<p id="a">Due in 30 days</p><p id="b">Last</p>');
  const linked = convert(table, only(table));
  const second = draft(linked, contract, (author) => author.insertUse(ROOT_ID, 3, "r"), "s");
  const plain = expand(second, "k0");
  expect(view(plain)).toBe(view(second));
  expect(plain.get("k0/rp")?.tag).toBe("p");
  expect(ids(plain, "templateUse")).toEqual(["s0"]);
  expect(save(plain, contract)).toContain(`${due}<p id="k0/rp">Due in 30 days</p>`);
  // An open input has no value to write and no variable to become.
  expect(sites(() => expand(second, "s0"))).toEqual(["s0/rv"]);
  // The expanded content fits the template again.
  expect(only(plain).values).toEqual({ days: 30 });
});

test("T05 Expansion keeps connections, properties, keys and nested content", () => {
  const table = open(
    `<quote id="q" client="Ada">${rowsPattern}<templateUse id="u" region="r"><templateConnection id="n" path="price" to="rate" /></templateUse><row id="z" price="1" unit="day" /><templateBinding id="b" element="z" property="unit" path="unit" /><templateAnswer id="x" path="unit" value="day" /></quote>`.replace(
      'price="1" unit="day" />',
      'price="1" />',
    ),
    quote,
  );
  const plain = expand(table, "u", quote);
  expect(inputs(plain, quote)["rate"]).toBe("unanswered");
  const filled = draft(plain, quote, (author) => author.setAnswer([], "rate", 5));
  expect(view(filled, quote)).toContain(
    '<row id="u/p1" key="u/k" price="5" unit="hour" /><row id="u/p2" after="u/k" price="3" unit="day" />',
  );
  const nested = doc(
    due,
    '<templateRegion id="o"><templateUse id="n" region="r"><templateConnection id="nc" path="days" to="d" /></templateUse><p id="t">Tail</p></templateRegion>',
    '<templateUse id="u" region="o"><templateConnection id="uc" path="d" to="terms.days" /></templateUse>',
  );
  const flat = expand(nested, "u");
  const answered = draft(flat, contract, (author) => author.setAnswer([], "terms.days", 9));
  expect(view(answered)).toContain('<p id="u/n/rp">Due in 9 days</p><p id="u/t">Tail</p>');
});

test("T05 Reprojecting recovered values reproduces the matched content", () => {
  const texts = ["Due in 1 days", "Due in 007 days", "Due in -4 days", "Due in 12 days"];
  for (const text of texts) {
    const table = doc(due, `<p id="a">${text}</p>`);
    const { matches } = matchTemplates(table, contract, [{ id: "r", region: "r" }], {
      within: ROOT_ID,
    });
    const [match] = matches;
    if (match === undefined) {
      expect(text).toBe("Due in 007 days");
      continue;
    }
    // An independent new use filled with the proposed values, without the conversion code.
    const filled = draft(table, contract, (author) => {
      const use = author.insertUse(ROOT_ID, 2, "r");
      author.setAnswer([use], "days", match.values["days"]);
    });
    expect(view(filled)).toContain(`<p id="new0/rp">${text}</p>`);
  }
});

test("T05 Linking and expanding any phrase inside a paragraph leaves the text as it was", () => {
  const name = (index: number, path: string, type = "") =>
    `<templateVariable id="v${index}" path="${path}"${type} />`;
  const phrases: [string, string[]][] = [
    [
      `${name(1, "a")} owes ${name(2, "n", ' type="integer"')}`,
      ["Ada owes 5", "so Ada owes 5, or 6"],
    ],
    [
      `from ${name(1, "a")} to ${name(2, "b")}.`,
      ["from x to y.", "Go from x to y. Then rest", "from x to y to z."],
    ],
    [`${name(1, "a")}, ${name(2, "b")}, ${name(3, "a")}`, ["x, y, x", "- x, y y, x -"]],
    [`<em>${name(1, "a")}</em> and ${name(2, "b")}`, ["<em>x</em> and y", "1 <em>x</em> and y z"]],
    [
      `is ${name(1, "a")}`,
      [
        'is <templateVariable id="o" path="out" />',
        'x is <templateVariable id="o" path="out" /> y',
      ],
    ],
  ];
  // An unanswered input is shown under its name inside the linked use.
  const text = (table: Table): string => view(table).replaceAll(/ (id|path)="[^"]*"/g, "");
  let conversions = 0;
  for (const [pattern, contents] of phrases)
    for (const content of contents) {
      const table = doc(
        `<p id="h">[<templateRegion id="r">${pattern}</templateRegion>]</p>`,
        `<p id="t">${content}</p>`,
      );
      const { matches } = matchTemplates(table, contract, [{ id: "r", region: "r" }], {
        within: "t",
      });
      expect(matches.length).toBeGreaterThan(0);
      for (const match of matches) {
        if (match.fit !== "exact") continue;
        const linked = convert(table, match);
        expect(text(linked)).toBe(text(table));
        expect(inputs(linked, contract, ["k0"])).toEqual(
          Object.fromEntries(
            match.inputs.map(({ path, value }) => [
              path,
              value === undefined ? "unanswered" : ["answered", value],
            ]),
          ),
        );
        for (const copy of reopened(linked, contract))
          expect(text(expand(copy, "k0"))).toBe(text(table));
        conversions += 1;
      }
    }
  expect(conversions).toBe(14);
});

test("T05 A value owned by another document stays with its owner", async () => {
  const owner = (path: string) =>
    `<templateOwner id="o" path="${path}" type="integer" document="d" epoch="e" revision="1" field="days" />`;
  const table = doc(
    due,
    '<p id="a">Due in <templateVariable id="v" path="terms.days" /> days</p>',
    owner("terms.days"),
  );
  const owners = await resolveOwners(table, () =>
    Promise.resolve({ status: "read", value: 45, instance: [] }),
  );
  const find = (options = {}) =>
    matchTemplates(table, contract, [{ id: "r", region: "r" }], { within: ROOT_ID }, options)
      .matches[0];
  expect(find()?.inputs[0]).toMatchObject({ state: "unresolved" });
  const match = find({ owners });
  expect(match?.inputs[0]).toMatchObject({ state: "current", value: 45 });
  if (match === undefined) throw new Error("expected a match");
  const linked = draft(table, contract, (_author, builder) => {
    linkMatch(builder, contract, createAllocator("k"), match, owners);
  });
  expect(ids(linked, "templateAnswer")).toEqual([]);
  expect(shown(projectTemplate(linked, contract, owners), contract)).toContain("Due in 45 days");
  const own = doc(due, `<templateUse id="u" region="r">${owner("days")}</templateUse>`);
  expect(sites(() => expand(own, "u"))).toEqual(["o"]);
});

test("T06 A conversion is refused while the region's condition is not met", () => {
  const table = (limit: number) =>
    doc(
      `<templateRegion id="r"><script type="application/json">{"when":{"atMost":[{"read":"days"},{"value":${limit}}]}}</script><p id="rp">Due in <templateVariable id="rv" path="days" type="integer" /> days</p></templateRegion>`,
      '<p id="a">Due in 30 days</p>',
    );
  expect(view(convert(table(30), only(table(30))))).toContain("Due in 30 days");
  expect(() => convert(table(29), only(table(29)))).toThrow("its condition is unmet");
});

test("T05 The built package matches and links a phrase under guards", () => {
  ensureFreshBuild();
  const result = Bun.spawnSync(["node", "examples/template-matching.mjs"], { cwd: root });
  expect(result.stderr.toString()).toBe("");
  expect(result.stdout.toString()).toContain("TEMPLATE_MATCHING_OK");
}, 60_000);

const copy = (table: Table, match: TemplateMatch): Table =>
  draft(table, contract, (_author, builder) => {
    copyMatch(builder, contract, createAllocator("k"), match);
  });

test("T05 A template of another document converts into an independent copy", () => {
  const template = doc(greeting, '<templateAnswer id="x" path="name">Someone</templateAnswer>');
  const target = doc('<p id="a">Dear Ada,</p>', '<p id="b">Dear Bo,</p>');
  const [match] = matchTemplates(
    target,
    contract,
    [{ id: "letter", region: "r", table: template }],
    { within: ROOT_ID },
  ).matches;
  if (match === undefined) throw new Error("expected a match");
  const copied = copy(target, match);
  const strip = (table: Table): string => view(table).replaceAll(/ id="[^"]*"/g, "");
  expect(strip(copied)).toBe(strip(target));
  const [region = ""] = ids(copied, "templateRegion");
  expect(inputs(copied, contract, [region])).toEqual({ name: ["answered", "Ada"] });
  const later = draft(copied, contract, (author) => author.setAnswer([region], "name", "Eve"));
  expect(view(later)).toContain("Dear Eve,");
  expect(view(later)).toContain("Dear Bo,");
});

test("T05 A copy refuses a connection that would cross its border", () => {
  const table = doc(
    due,
    '<p id="a">Due in <templateVariable id="v" path="terms.days" type="integer" /> days</p>',
  );
  expect(sites(() => copy(table, only(table)))).toEqual(["rv", "v"]);
  expect(ids(convert(table, only(table)), "templateConnection")).toHaveLength(1);
});

test("T05 Isolated regions keep their own answers through matching and conversion", () => {
  const inside = (body: string) =>
    `<templateRegion id="s" isolated="true">${body}<templateAnswer id="sa" path="terms.days" value="7" /></templateRegion>`;
  const phraseIn =
    '<p id="a">Due in <templateVariable id="v" path="terms.days" type="integer" /> days</p>';
  const outside = '<p id="b"><templateVariable id="w" path="terms.days" /></p>';
  const table = doc(due, inside(phraseIn), outside);
  const match = only(table);
  expect(match).toMatchObject({
    instance: ["s"],
    values: { days: 7 },
    inputs: [{ state: "current", variables: [{ instance: ["s"], path: "terms.days" }] }],
  });
  // The template lies outside the isolated region, so a linked use inside would cross its border.
  expect(sites(() => convert(table, match))).toContain("r");
  // Within one isolated region, both the template and the connection stay on the same side.
  const both = doc(inside(due + phraseIn), outside);
  const linked = convert(both, only(both));
  expect(inputs(linked, contract, ["s", "k0"])).toEqual({ days: ["answered", 7] });
  expect(inputs(linked, contract)).toEqual({ "terms.days": "unanswered" });
  // Values shown by an isolated region cannot be drawn into a connection from outside it.
  const pair =
    '<templateRegion id="r"><p id="i">Intro</p><p id="rp">Due in <templateVariable id="rv" path="days" type="integer" /> days</p></templateRegion>';
  const around = doc(pair, '<p id="x">Intro</p>', inside(phraseIn));
  expect(only(around).fit).toBe("exact");
  expect(() => convert(around, only(around))).toThrow();
  // An isolated region is itself a template, and its own answer is not part of it.
  const isolated = doc(
    due.replace('id="r"', 'id="r" isolated="true"'),
    '<p id="a">Due in 3 days</p>',
  );
  expect(inputs(convert(isolated, only(isolated)), contract, ["k0"])).toEqual({
    days: ["answered", 3],
  });
});
