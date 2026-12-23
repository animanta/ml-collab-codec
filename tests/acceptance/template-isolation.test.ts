import { expect, test } from "bun:test";
import {
  ChangeBuilder,
  ROOT_ID,
  TemplateAuthor,
  applyChanges,
  createAllocator,
  editsOnlyAnswers,
  planTemplateRename,
  projectTemplate,
  resolveOwners,
} from "../../src/index.ts";
import type { Table } from "../../src/index.ts";
import { createTemplateAdmission } from "../../src/template/admission.ts";
import { ensureFreshBuild, root } from "../support/built.ts";
import { directory, share } from "../support/owners.ts";
import {
  contract,
  draft,
  ids,
  inputs,
  open,
  quote,
  room,
  shown,
  sites,
} from "../support/templates.ts";

/** Two sealed regions and the document use the same path. */
const same = open(
  '<contract id="c"><templateRegion id="r" isolated="true"><p id="p">In <templateVariable id="v" path="days" /></p><templateAnswer id="x" path="days">1</templateAnswer></templateRegion><templateRegion id="s" isolated="true"><p id="q">In <templateVariable id="w" path="days" /></p></templateRegion><p id="o">In <templateVariable id="y" path="days" /></p><templateAnswer id="z" path="days">3</templateAnswer></contract>',
  contract,
);

test("T02 Filling an isolated region needs only its own scope and no authoring rights", () => {
  const admission = createTemplateAdmission(contract);
  expect(admission.validate(same, [], same)).toBeNull();
  const builder = new ChangeBuilder(same, { replica: "f", seq: 1 });
  new TemplateAuthor(builder, contract, createAllocator("f")).setAnswer(["r"], "days", "2");
  const next = builder.current();
  expect(editsOnlyAnswers(builder.changes, same)).toBe(true);
  expect(admission.validate(next, builder.changes, same)).toBeNull();
  expect(admission.counts.full).toBe(1);
  expect(inputs(next, contract)).toEqual({ days: ["answered", "3"] });
  expect(inputs(next, contract, ["r"])).toEqual({ days: ["answered", "2"] });
  expect(inputs(next, contract, ["s"])).toEqual({ days: "unanswered" });

  // Unsealing would hand the answer to the document. Direct edits cannot do that.
  const { authority, join } = room(same, contract);
  const bob = join("bob");
  bob.client.transact((edit) => edit.set("r", "isolated", undefined));
  expect(bob.submit().reason).toContain("isolated region");
  expect(authority.getTable().get("r")?.props["isolated"]).toBe(true);
});

test("T02 A rename stays inside the isolated region that owns the path", () => {
  const rename = (region?: string): Table =>
    applyChanges(
      same,
      planTemplateRename(same, contract, "days", "period", {}, region).effects.map(
        ({ change }) => change,
      ),
    );
  expect(inputs(rename("r"), contract)).toEqual({ days: ["answered", "3"] });
  expect(inputs(rename("r"), contract, ["r"])).toEqual({ period: ["answered", "1"] });
  expect(inputs(rename(), contract)).toEqual({ period: ["answered", "3"] });
  expect(inputs(rename(), contract, ["r"])).toEqual({ days: ["answered", "1"] });
  expect(sites(() => rename("p"))).toEqual(["p"]);
});

test("T02 Localizing copies plain content and refuses content with variables of its own", () => {
  const slots = (content: string): Table =>
    open(
      `<contract id="c"><templateRegion id="r"><templateVariable id="v" path="clause" type="content" /></templateRegion><templateVariable id="w" path="clause" type="content" /><templateAnswer id="x" path="clause"><p id="p">${content}</p></templateAnswer></contract>`,
      contract,
    );
  const seal = (table: Table) =>
    draft(table, contract, (author) => author.isolateRegion("r", { localize: ["clause"] }));
  const done = seal(slots("Body"));
  expect(ids(done, "p")).toHaveLength(2);
  const edited = draft(done, contract, (_author, builder) => builder.deleteNode("p"));
  expect(shown(projectTemplate(edited, contract), contract)).toContain("Body</p>");
  expect(sites(() => seal(slots('<templateVariable id="n" path="name" />')))).toEqual(["n"]);
});

test("T02 A region inside the answer of a linked use isolates, copies and repeats", () => {
  const table = open(
    '<contract id="c"><templateRegion id="t"><p id="p"><templateVariable id="v" path="days" type="integer" /></p><templateVariable id="s" path="body" type="content" /><templateVariable id="s2" path="body" type="content" /></templateRegion><templateUse id="u" region="t"><templateConnection id="k" path="days" to="limit" /><templateAnswer id="b" path="body"><templateRegion id="r"><p id="q">x <templateVariable id="w" path="days" /></p></templateRegion></templateAnswer></templateUse><deadline id="d" /><templateBinding id="bb" element="d" property="days" path="limit" /><templateAnswer id="x" path="limit" value="4" /></contract>',
    contract,
  );
  const show = (current: Table) => shown(projectTemplate(current, contract), contract);
  expect(sites(() => draft(table, contract, (author) => author.isolateRegion("r")))).toEqual([
    "k",
    "v",
    "w",
  ]);
  const localize = ["days"];
  const done = draft(table, contract, (author) => author.isolateRegion("r", { localize }));
  // The same content appears twice, and each showing keeps IDs of its own.
  expect(show(done)).toBe(show(table));
  expect(show(done)).toContain('<p id="u/s/q">x 4</p><p id="u/s2/q">x 4</p>');
  const copied = draft(table, contract, (author) =>
    author.copyRegion(table, "r", ROOT_ID, 0, { localize }),
  );
  expect(show(copied).match(/x 4/g)).toHaveLength(3);
});

test("T02 Isolation refuses to lose a contract that no element of the region can carry", () => {
  const table = open(
    '<contract id="c"><templateRegion id="t"><p id="p"><templateVariable id="v" path="days" type="integer" /></p></templateRegion><templateRegion id="r"><templateUse id="u" region="t"><templateConnection id="k" path="days" to="limit" /></templateUse></templateRegion><deadline id="d" /><templateBinding id="b" element="d" property="days" path="limit" /><templateAnswer id="x" path="limit" value="4" /></contract>',
    contract,
  );
  // The source of the linked use would stay outside, so that crossing is reported as well.
  const found = sites(() => draft(table, contract, (author) => author.isolateRegion("r")));
  expect(found).toEqual(["b", "t", "u", "u/v"]);
  const inside = draft(table, contract, (_author, builder) => builder.moveNode("t", "r", 0));
  const localize = ["limit"];
  expect(
    sites(() => draft(inside, contract, (author) => author.isolateRegion("r", { localize }))),
  ).toEqual(["u/v"]);
});

test("T02 A shared value cannot enter an isolated region except as a local copy", async () => {
  const owner = directory();
  const pin = owner.pin("person.name");
  const letter = open(
    '<contract id="c"><templateRegion id="r"><p id="p">Dear <templateVariable id="v" path="name" /></p></templateRegion></contract>',
    contract,
  );
  const { table } = await share(
    letter,
    contract,
    owner.as(true),
    (author) => author.link([], "name", pin),
    [pin],
  );
  const reads = await resolveOwners(table, owner.as(true));
  const [link = ""] = ids(table, "templateOwner");
  const seal = (localize: string[], known?: typeof reads) => {
    const builder = new ChangeBuilder(table, { replica: "s", seq: 1 });
    new TemplateAuthor(builder, contract, createAllocator("s"), known).isolateRegion("r", {
      localize,
    });
    return builder.current();
  };
  expect(sites(() => seal([], reads))).toContain(link);
  // Offline there is nothing to copy, and the region must not end up silently empty.
  expect(sites(() => seal(["name"]))).toEqual([link]);
  const local = seal(["name"], reads);
  expect(inputs(local, contract, ["r"])).toEqual({ name: ["answered", "Ada Lovelace"] });
  expect(projectTemplate(local, contract).scopes[0]?.unused).toEqual([link]);

  const nested = open(
    '<contract id="c"><templateRegion id="r" isolated="true"><templateRegion id="t"><p id="p"><templateVariable id="v" path="name" /></p></templateRegion><templateUse id="u" region="t"><templateOwner id="o" path="name" document="d" epoch="e" revision="1" field="name" /></templateUse></templateRegion></contract>',
    contract,
  );
  expect(sites(() => projectTemplate(nested, contract))).toEqual(["o"]);
});

/** Conditions read a flag that the document also uses, and compare a key held in an answer. */
const conditional = open(
  `<quote id="q" client="Ada"><templateRegion id="r"><script type="application/json">{"when":{"equals":[{"read":"extra","from":"document"},{"value":true}]}}</script><row id="a" key="k" price="1" unit="day" /><row id="b" price="2" unit="day" /><templateRegion id="n"><script type="application/json">{"when":{"all":[{"equals":[{"read":"after"},{"value":"k"}]},{"equals":[{"read":"own","from":"document"},{"value":"yes"}]}]}}</script><row id="e" price="3" unit="day" /></templateRegion></templateRegion><templateRegion id="o"><script type="application/json">{"when":{"equals":[{"read":"extra","type":"boolean"},{"value":true}]}}</script><row id="z" price="4" unit="day" /></templateRegion><templateBinding id="y" element="b" property="after" path="after" /><templateAnswer id="x1" path="extra" value="true" /><templateAnswer id="x2" path="own">yes</templateAnswer><templateAnswer id="x3" path="after">k</templateAnswer></quote>`,
  quote,
);

test("T02 Isolation reports conditions that read across the border and keeps the others", () => {
  const seal = (localize: string[]) =>
    draft(conditional, quote, (author) => author.isolateRegion("r", { localize }));
  // `own` and `after` belong to the region alone, so only `extra` is shared.
  expect(sites(() => seal([]))).toEqual(["o", "r"]);
  const done = seal(["extra"]);
  const show = (table: Table) => shown(projectTemplate(table, quote), quote);
  expect(show(done)).toBe(show(conditional));
  expect(show(done)).toContain('id="e"');
  expect(inputs(done, quote)).toEqual({ extra: ["answered", true] });
  // The type of the flag came from the condition outside.
  const off = draft(done, quote, (author) => author.setAnswer([], "extra", false));
  expect(show(off)).not.toContain('id="z"');
  expect(show(off)).toContain('id="a"');
  const inner = draft(done, quote, (author) => author.setAnswer(["r"], "extra", false));
  expect(show(inner)).toContain('id="z"');
  expect(show(inner)).not.toContain('id="a"');

  // A linked use of the region answers every condition itself, also the nested one.
  const used = draft(
    done,
    quote,
    (author) => {
      const use = author.insertUse(ROOT_ID, 1, "r");
      author.setAnswer([use], "extra", true).setAnswer([use], "own", "no");
    },
    "u",
  );
  const [use = ""] = ids(used, "templateUse");
  expect(show(used)).toContain(`id="${use}/a"`);
  expect(show(used)).not.toContain(`id="${use}/e"`);
  const renamed = applyChanges(
    used,
    planTemplateRename(used, quote, "own", "mine", {}, "r").effects.map(({ change }) => change),
  );
  expect(show(renamed)).toBe(show(used));
  expect(inputs(renamed, quote, [use])).toMatchObject({ mine: ["answered", "no"] });
});

test("T02 A copied condition works alone and follows its renamed key", () => {
  const target = open('<quote id="t" client="Bo" />', quote);
  const copy = draft(target, quote, (author) =>
    author.copyRegion(conditional, "r", ROOT_ID, 0, { localize: ["extra"] }),
  );
  const [region] = projectTemplate(copy, quote).scopes.slice(1);
  expect(region?.content).toHaveLength(3);
  expect(region?.conditions.map(({ state }) => state)).toEqual(["met", "met"]);
  const key = copy.get(ids(copy, "row")[0] ?? "")?.props["key"];
  expect(key).not.toBe("k");
  expect(region?.inputs.find(({ path }) => path === "after")?.value).toBe(key);
  const off = draft(copy, quote, (author) =>
    author.setAnswer(region?.instance ?? [], "extra", undefined),
  );
  expect(projectTemplate(off, quote).complete).toBe(false);
});

test("T02 A condition that reads the document past a linked use blocks isolation", () => {
  const table = open(
    '<contract id="c"><templateRegion id="t"><templateVariable id="s" path="body" type="content" /></templateRegion><templateUse id="u" region="t"><templateAnswer id="b" path="body"><templateRegion id="r"><script type="application/json">{"when":{"equals":[{"read":"on","from":"document"},{"value":"yes"}]}}</script><p id="q">x</p></templateRegion></templateAnswer></templateUse><templateAnswer id="x" path="on">yes</templateAnswer></contract>',
    contract,
  );
  const localize = ["on"];
  expect(
    sites(() => draft(table, contract, (author) => author.isolateRegion("r", { localize }))),
  ).toEqual(["r"]);
});

test("T02 The built package isolates a region and imports it twice into another document", () => {
  ensureFreshBuild();
  const result = Bun.spawnSync(["node", "examples/template-regions.mjs"], { cwd: root });
  expect(result.stderr.toString()).toBe("");
  expect(result.stdout.toString()).toContain("TEMPLATE_REGIONS_OK");
}, 60_000);
