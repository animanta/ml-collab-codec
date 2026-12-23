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
import { contract, draft, ids, inputs, open, room, shown, sites } from "../support/templates.ts";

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

test("T02 The built package isolates a region and imports it twice into another document", () => {
  ensureFreshBuild();
  const result = Bun.spawnSync(["node", "examples/template-regions.mjs"], { cwd: root });
  expect(result.stderr.toString()).toBe("");
  expect(result.stdout.toString()).toContain("TEMPLATE_REGIONS_OK");
}, 60_000);
