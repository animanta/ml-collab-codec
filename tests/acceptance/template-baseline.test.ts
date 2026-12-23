import { expect, test } from "bun:test";
import {
  ChangeBuilder,
  ROOT_ID,
  TemplateAuthor,
  applyChanges,
  createAllocator,
  defineTemplateSchema,
  planTemplateRename,
  projectTemplate,
  submitSemanticPlan,
} from "../../src/index.ts";
import type { JsonSchema, Table } from "../../src/index.ts";
import { createTemplateAdmission } from "../../src/template/admission.ts";
import { ensureFreshBuild, root } from "../support/built.ts";
import {
  contract,
  draft,
  ids,
  inputs,
  open,
  reopened,
  room,
  run,
  shown,
} from "../support/templates.ts";

const text = { type: "string" } as const;
const show = (table: Table): string => shown(projectTemplate(table, contract), contract);

test("C21 A partly filled document keeps its answers and open inputs after reopening", () => {
  const source =
    '<contract id="c"><p id="p"><templateVariable id="n" path="participant.name" /> of ' +
    '<templateVariable id="t" path="participant.address.city" />, <templateVariable id="m" path="participant.email" /></p>' +
    '<templateAnswer id="a" path="participant.name">Ada</templateAnswer></contract>';
  const { authority, join } = room(open(source, contract), contract);
  const alice = join("alice");
  alice.edit((author) => author.setAnswer([], "participant.address.city", "Paris"));
  expect(alice.submit().outcome).toBe("applied");
  const table = authority.getTable();
  for (const copy of [table, ...reopened(table, contract)]) {
    expect(inputs(copy, contract)).toEqual({
      "participant.name": ["answered", "Ada"],
      "participant.address.city": ["answered", "Paris"],
      "participant.email": "unanswered",
    });
    expect(projectTemplate(copy, contract).complete).toBe(false);
  }
});

/** A report whose layout and units its author can fix before handing it on. */
const report =
  '<contract id="c"><templateRegion id="r" name="report"><p id="h"><templateVariable id="t" path="title" type="string"><script type="application/json">{"contract":{"minLength":1}}</script></templateVariable> in ' +
  '<templateVariable id="u" path="unit"><script type="application/json">{"contract":{"type":"string","enum":["m","km"],"default":"m"}}</script></templateVariable></p>' +
  '<templateChoice id="k" path="layout" select="one"><templateRegion id="s" option="summary"><p id="s1">Summary</p></templateRegion><templateRegion id="d" option="detailed"><p id="d1">Appendix</p></templateRegion></templateChoice>' +
  "</templateRegion></contract>";

test("C21 A report with fixed decisions is reused with independent answers", () => {
  const base = open(report, contract);
  const fixed = draft(base, contract, (_author, builder) =>
    builder.insertNode("h", 0, {
      id: "f",
      tag: "templateVariable",
      props: { path: "layout", contract: { const: "detailed" } },
    }),
  );
  let [north, south] = ["", ""];
  const filled = draft(fixed, contract, (author) => {
    north = author.insertUse(ROOT_ID, 1, "r");
    south = author.insertUse(ROOT_ID, 2, "r");
    author.setAnswer([north], "title", "North").setAnswer([south], "title", "South");
    author.setAnswer([south], "unit", "km");
  });
  for (const copy of reopened(filled, contract)) {
    expect(show(copy)).toContain("North in m");
    expect(show(copy)).toContain("South in km");
    expect(show(copy).match(/Appendix/g)).toHaveLength(3);
    expect(show(copy)).not.toContain("Summary");
    expect(inputs(copy, contract)).toMatchObject({ title: "unanswered", unit: ["default", "m"] });
  }
  for (const [path, value] of [
    ["unit", "ft"],
    ["layout", "summary"],
    ["title", ""],
  ] as const) {
    const wrong = draft(filled, contract, (author) => author.setAnswer([north], path, value), "z");
    expect(() => projectTemplate(wrong, contract)).toThrow(`${path}: `);
  }
});

test("C22 The order of uses does not change the interface, and conflicts name both uses", () => {
  const uses = [
    '<templateVariable id="a" path="party.name" />',
    '<templateVariable id="b" path="party.name" type="string"><script type="application/json">{"contract":{"minLength":2}}</script></templateVariable>',
    '<templateVariable id="d" path="party.age" type="integer" />',
  ];
  const build = (order: readonly string[]): Table =>
    open(`<contract id="c"><p id="p">${order.join(", ")}</p></contract>`, contract);
  const facts = (table: Table) =>
    projectTemplate(table, contract)
      .scopes[0]?.inputs.map(({ path, contract: found }) => [path, found] as const)
      .sort(([a], [b]) => (a < b ? -1 : 1));
  expect(facts(build(uses))).toEqual(facts(build([...uses].reverse())));
  const extra = '<templateVariable id="e" path="party.name" type="integer" />';
  for (const order of [
    [...uses, extra],
    [extra, ...uses],
  ])
    expect(() => projectTemplate(build(order), contract)).toThrow(/b: .*\n?.*e: |e: .*\n?.*b: /);
  const scalar = '<templateVariable id="e" path="party" type="integer" />';
  expect(() => projectTemplate(build([...uses, scalar]), contract)).toThrow("e: ");
});

test("C22 A rename composes with an edit of a sibling member, not with one of the same", () => {
  const source =
    '<contract id="c"><p id="p"><templateVariable id="v" path="who.name" /> <templateVariable id="w" path="who.note" /></p>' +
    '<templateAnswer id="a" path="who"><script type="application/json">{"data":{"name":"Ada","note":"old"}}</script></templateAnswer></contract>';
  const table = open(source, contract);
  for (const [member, outcome] of [
    ["note", "applied"],
    ["name", "conflict"],
    [undefined, "conflict"],
  ] as const) {
    const { authority, join } = room(table, contract);
    const [alice, bob] = [join("alice"), join("bob")];
    const step = submitSemanticPlan(
      alice.client,
      planTemplateRename(table, contract, "who.name", "alias"),
    );
    bob.edit((_author, builder) =>
      member === undefined ? builder.deleteNode("a") : builder.set("a", ["data", member], "new"),
    );
    expect(bob.submit().outcome).toBe("applied");
    if (outcome === "conflict") {
      expect(alice.client.getStatus().retained.map(({ status }) => status)).toEqual(["conflict"]);
      continue;
    }
    expect(alice.submit().outcome).toBe("applied");
    expect(authority.getTable().get("a")?.props["data"]).toEqual({ alias: "Ada", note: "new" });
    if (step.status !== "applied") throw new Error("expected an applied step");
    alice.client.undo(step.group);
    expect(alice.submit().outcome).toBe("applied");
    expect(authority.getTable().get("a")?.props["data"]).toEqual({ name: "Ada", note: "new" });
  }
});

/** A host whose elements hold keys in the branches of a compound property. */
function linked(entry: JsonSchema) {
  const props = { type: "object", properties: { entry }, additionalProperties: false } as const;
  return defineTemplateSchema({
    id: "linked",
    version: "1",
    rootTag: "board",
    components: {
      board: { identity: "stable", props: { type: "object" }, content: { mode: "element" } },
      item: { identity: "stable", props, content: { mode: "none" } },
    },
  });
}

const branch = (kind: string, role?: "definition" | "reference"): JsonSchema => ({
  type: "object",
  properties: {
    kind: { ...text, const: kind },
    key: { ...text, ...(role === undefined ? {} : { "x-reference": role }) },
  },
  required: ["kind", "key"],
  additionalProperties: false,
});

/** Keys of a copied region of items, given as `[kind, key]`. */
function copyKeys(entry: JsonSchema, items: readonly (readonly [string, string])[]) {
  const schema = linked(entry);
  const rows = items.map(
    ([kind, key], index) =>
      `<item id="i${index}"><script type="application/json">${JSON.stringify({ entry: { kind, key } })}</script></item>`,
  );
  const table = open(`<board id="b">${rows.join("")}</board>`, schema);
  const region = draft(table, schema, (author) => author.nameRegion("i0", `i${items.length - 1}`));
  const [source = ""] = ids(region, "templateRegion");
  let copy = "";
  const copied = draft(
    region,
    schema,
    (author) => (copy = author.copyRegion(region, source, ROOT_ID, 0)),
    "x",
  );
  return (copied.get(copy)?.children ?? []).map((id) => {
    const props = copied.get(id)?.props["entry"] as { key: string };
    return props.key;
  });
}

test("C23 Copying a region renames the keys that a selected schema branch declares", () => {
  const branches = [branch("def", "definition"), branch("link", "reference"), branch("note")];
  const keys = copyKeys({ oneOf: branches }, [
    ["def", "local"],
    ["link", "local"],
    ["note", "local"],
  ]);
  expect(keys[0]).not.toBe("local");
  expect(keys).toEqual([keys[0] ?? "", keys[0] ?? "", "local"]);
  // More than one branch can apply here, so no role is assumed.
  const open = { anyOf: [branch("same", "definition"), branch("same", "reference")] };
  expect(copyKeys(open, [["same", "local"]])).toEqual(["local"]);
});

test("C24 Planned consequences are atomic, guarded, authorized and undone together", () => {
  ensureFreshBuild();
  const result = Bun.spawnSync(["node", "examples/guarded-actions.mjs"], { cwd: root });
  expect(result.stderr.toString()).toBe("");
  expect(result.stdout.toString().trim()).toBe("GUARDED_ACTIONS_OK");
});

test("C25 Filling one of many linked uses evaluates that use alone and agrees with a full check", () => {
  const count = 160;
  const uses = Array.from(
    { length: count },
    (_, index) =>
      `<templateUse id="u${index}" region="r"><templateAnswer id="a${index}" path="days" value="${index}" /></templateUse>`,
  );
  const source =
    '<contract id="c"><p id="p">Note</p><templateRegion id="r"><deadline id="w" /><templateBinding id="b" element="w" property="days" path="days" /></templateRegion>' +
    `${uses.join("")}</contract>`;
  let current = open(source, contract);
  const admission = createTemplateAdmission(contract);
  expect(admission.validate(current, [], current)).toBeNull();
  const step = (seq: number, edit: (author: TemplateAuthor, builder: ChangeBuilder) => void) => {
    const builder = new ChangeBuilder(current, { replica: "steps", seq });
    edit(new TemplateAuthor(builder, contract, createAllocator(`s${seq}-`)), builder);
    const candidate = builder.current();
    const reason = admission.validate(candidate, builder.changes, current);
    expect(reason).toBe(createTemplateAdmission(contract).validate(candidate, [], candidate));
    if (reason === null) current = candidate;
    return reason;
  };
  expect(step(1, (_author, builder) => builder.textInsert(run(current, "p"), 0, "A "))).toBeNull();
  expect(admission.counts).toEqual({ full: 1, scopes: 0 });
  expect(step(2, (author) => author.setAnswer(["u7"], "days", 12))).toBeNull();
  // The use and the document scope that contains it.
  expect(admission.counts).toEqual({ full: 1, scopes: 2 });
  expect(step(3, (_author, builder) => builder.set("a9", "value", "-1"))).toContain("days");
  const renamed = applyChanges(
    current,
    planTemplateRename(current, contract, "days", "term").effects.map(({ change }) => change),
  );
  expect(shown(projectTemplate(renamed, contract), contract)).toBe(
    shown(projectTemplate(current, contract), contract),
  );
});
