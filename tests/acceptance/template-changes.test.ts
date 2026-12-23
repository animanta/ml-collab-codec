import { expect, test } from "bun:test";
import {
  PROVIDER_PROFILES,
  Client,
  ROOT_ID,
  RestrictedAuthority,
  SequenceAllocator,
  defineTemplateSchema,
  templateValidator,
  applyChanges,
  decodeProviderOutput,
  encodeProviderOutput,
  exportDocument,
  fromTable,
  ChangeBuilder,
  TemplateAuthor,
  createAllocator,
  planTemplateRename,
  schemaValidator,
  projectTemplate,
  submitSemanticPlan,
} from "../../src/index.ts";
import type { ProviderId, Table, TemplateExpression } from "../../src/index.ts";
import { createTemplateAdmission } from "../../src/template/admission.ts";
import {
  contract,
  derived,
  draft,
  ids,
  inputs,
  open,
  quote,
  reopened,
  room,
  run,
  shown,
  sites,
  withIsolatedCopy,
} from "../support/templates.ts";

/** `terms.days` in prose and a property, two linked uses, one of them connected outward. */
function agreement(): { table: Table; own: string; joined: string } {
  const base = open(
    '<contract id="c"><p id="p">Due in 30 days</p><deadline id="d" days="30" /><p id="q">Hold for 7 days, Ada</p><p id="note">Plain</p></contract>',
    contract,
  );
  let own = "";
  let joined = "";
  const table = draft(
    base,
    contract,
    (author) => {
      author.markProperty("d", "days", { path: "terms.days" });
      author.markText({ run: run(base, "p"), from: 7, to: 9 }, { path: "terms.days" });
      const region = author.nameRegion("p", "d");
      author.markText({ run: run(base, "q"), from: 17, to: 20 }, { path: "party.name" });
      author.markText({ run: run(base, "q"), from: 9, to: 10 }, { path: "hold", type: "integer" });
      own = author.insertUse(ROOT_ID, 1, region);
      joined = author.insertUse(ROOT_ID, 2, region);
      author.setAnswer([own], "terms.days", 45);
      author.connect(joined, "terms.days", "hold");
    },
    "m",
  );
  return { table, own, joined };
}

/** The region shows only under a condition on its own input and one of the document's. */
function conditional(when: TemplateExpression): { table: Table; own: string; joined: string } {
  const { table, ...uses } = agreement();
  const [region = ""] = ids(table, "templateRegion");
  return { ...uses, table: draft(table, contract, (author) => author.setCondition(region, when)) };
}

const limits: TemplateExpression = {
  all: [
    { atMost: [{ read: "terms.days" }, { value: 45 }] },
    { greater: [{ read: "hold", from: "document" }, { value: 1 }] },
  ],
};

const renamed = (table: Table, from: string, to: string): Table =>
  applyChanges(
    table,
    planTemplateRename(table, contract, from, to).effects.map(({ change }) => change),
  );

test("T01 A rename reaches every use, answer and linked use without changing the document", () => {
  const { table, own, joined } = agreement();
  const before = shown(projectTemplate(table, contract), contract);
  const days = renamed(table, "terms.days", "period");
  expect(shown(projectTemplate(days, contract), contract)).toBe(before);
  expect(inputs(days, contract)).toEqual({
    "terms.period": ["answered", 30],
    "party.name": ["answered", "Ada"],
    hold: ["answered", 7],
  });
  expect(inputs(days, contract, [own])).toEqual({ "terms.period": ["answered", 45] });
  expect(inputs(days, contract, [joined])).toEqual({ "terms.period": ["answered", 7] });
  // A containing segment moves its members. An outer rename moves only the connection's end.
  const group = renamed(renamed(days, "terms", "payment"), "hold", "wait");
  expect(shown(projectTemplate(group, contract), contract)).toBe(before);
  expect(inputs(group, contract, [joined])).toEqual({ "payment.period": ["answered", 7] });
  expect(projectTemplate(group, contract).scopes.flatMap(({ unused }) => unused)).toEqual([]);
});

test("T01 A rename reaches the reads of conditions in the scope that owns the path", () => {
  const { table, own, joined } = conditional(limits);
  const before = shown(projectTemplate(table, contract), contract);
  const both = renamed(renamed(table, "terms.days", "period"), "hold", "wait");
  expect(both.get(ids(both, "templateRegion")[0] ?? "")?.props["when"]).toEqual({
    all: [
      { atMost: [{ read: "terms.period" }, { value: 45 }] },
      { greater: [{ read: "wait", from: "document" }, { value: 1 }] },
    ],
  });
  expect(shown(projectTemplate(both, contract), contract)).toBe(before);
  expect(inputs(both, contract, [own])).toEqual({ "terms.period": ["answered", 45] });
  expect(inputs(both, contract, [joined])).toEqual({ "terms.period": ["answered", 7] });

  // The document's own path is renamed. The input of a use with the same name is not.
  const outward = conditional({
    less: [{ read: "limit", from: "document", type: "integer" }, { value: 9 }],
  });
  const local = draft(outward.table, contract, (author, builder) => {
    builder.insertNode(outward.own, 0, {
      id: "slot",
      tag: "templateAnswer",
      props: { path: "limit", value: "x" },
    });
    author.setAnswer([], "limit", 3);
  });
  const moved = renamed(local, "limit", "ceiling");
  expect(inputs(moved, contract)).toMatchObject({ ceiling: ["answered", 3] });
  expect(moved.get("slot")?.props["path"]).toBe("limit");
});

test("T01 A changed condition makes a rename of its path stale", () => {
  const { table } = conditional(limits);
  const { join } = room(table, contract);
  const [alice, bob] = [join("alice"), join("bob")];
  submitSemanticPlan(alice.client, planTemplateRename(table, contract, "hold", "wait"));
  bob.edit((author) => {
    author.setCondition(ids(table, "templateRegion")[0] ?? "", {
      less: [{ read: "hold", from: "document" }, { value: 100 }],
    });
  });
  expect(bob.submit().outcome).toBe("applied");
  expect(alice.client.getStatus().retained.map(({ status }) => status)).toEqual(["conflict"]);
});

test("T01 A rename refuses taken, unknown, unchanged and malformed paths", () => {
  const { table } = agreement();
  const plan = (from: string, to: string) => () => planTemplateRename(table, contract, from, to);
  expect(plan("hold", "party")).toThrow("already exists");
  expect(sites(plan("hold", "terms"))).toContain("m0");
  expect(plan("absent", "other")).toThrow("no variable");
  expect(plan("hold", "hold")).toThrow("does not change");
  expect(plan("hold", "a.b")).toThrow("one path segment");
  expect(plan("not valid", "x")).toThrow("invalid canonical path");
});

test("T01 A rename moves object members but not names the host defines", () => {
  const prose = open(
    '<contract id="c"><p id="p"><templateVariable id="v" path="who.name" /></p><templateAnswer id="a" path="who"><script type="application/json">{"data":{"name":"Ada"}}</script></templateAnswer></contract>',
    contract,
  );
  const moved = renamed(prose, "who.name", "label");
  expect(moved.get("a")?.props["data"]).toEqual({ label: "Ada" });
  expect(shown(projectTemplate(moved, contract), contract)).toContain("Ada");
  for (const copy of reopened(moved, contract))
    expect(inputs(copy, contract)).toEqual(inputs(moved, contract));

  const rows = open(
    '<quote id="q" client="Ada"><row id="r" price="3" unit="day"><script type="application/json">{"contact":{"name":"Ada","city":"Oslo"}}</script></row></quote>',
    quote,
  );
  let use = "";
  const bound = draft(rows, quote, (author) => {
    author.markProperty("r", "contact", { path: "contact" });
    use = author.insertUse(ROOT_ID, 1, author.nameRegion("r", "r"));
    author.connect(use, "contact", "person");
  });
  expect(() => planTemplateRename(bound, quote, "contact.city", "town")).toThrow(
    "the host names this member",
  );
  expect(() => planTemplateRename(bound, quote, "person.city", "town")).toThrow(
    "a connection shares the containing object",
  );
  const whole = applyChanges(
    bound,
    planTemplateRename(bound, quote, "person", "agent").effects.map(({ change }) => change),
  );
  expect(Object.keys(inputs(whole, quote))).toContain("agent");
});

test("T01 A concurrent new use makes a rename stale, and undo restores the old name", () => {
  const { table } = agreement();
  const { authority, join } = room(table, contract);
  const [alice, bob] = [join("alice"), join("bob")];
  const rename = () =>
    submitSemanticPlan(
      alice.client,
      planTemplateRename(alice.client.getSnapshot().table, contract, "terms.days", "period"),
    );
  rename();
  bob.edit((author) => {
    const id = bob.client.getSnapshot().table.get("note")?.children[0] ?? "";
    author.markText({ run: id, from: 0, to: 5 }, { path: "terms.kind" });
  });
  expect(bob.submit().outcome).toBe("applied");
  // A sibling member is independent of the rename.
  expect(alice.submit().outcome).toBe("applied");
  const step = submitSemanticPlan(
    alice.client,
    planTemplateRename(alice.client.getSnapshot().table, contract, "terms.period", "days"),
  );
  bob.client.transact((builder) =>
    builder.insertNode("note", 0, {
      id: "late",
      tag: "templateVariable",
      props: { path: "terms.period" },
    }),
  );
  expect(bob.submit().outcome).toBe("applied");
  expect(alice.submit()).toMatchObject({
    outcome: "rejected",
    reason: "conflict: stale action reads",
  });
  expect(step.status).toBe("applied");
  const again = submitSemanticPlan(
    alice.client,
    planTemplateRename(alice.client.getSnapshot().table, contract, "terms.period", "days"),
  );
  expect(alice.submit().outcome).toBe("applied");
  expect(inputs(authority.getTable(), contract)).toHaveProperty(["terms.days"]);
  if (again.status !== "applied") throw new Error("expected an applied step");
  alice.client.undo(again.group);
  expect(alice.submit().outcome).toBe("applied");
  expect(inputs(authority.getTable(), contract)).toHaveProperty(["terms.period"]);
});

test("T01 A rename is refused when it would split a use its author cannot see", () => {
  const props = { type: "object" } as const;
  const vault = defineTemplateSchema({
    id: "vault",
    version: "1",
    rootTag: "board",
    components: {
      board: { identity: "stable", props, content: { mode: "element" } },
      p: { identity: "stable", props, content: { mode: "mixed" } },
      vault: {
        identity: "stable",
        props: { type: "object", properties: { owner: { type: "string" } } },
        content: { mode: "element" },
        regionOwner: "owner",
      },
    },
  });
  const attempt = (hidden: string) => {
    const base = open(
      `<board id="b"><p id="p"><templateVariable id="v" path="name" /></p><vault id="x" owner="bob"><p id="s"><templateVariable id="w" path="${hidden}" /></p></vault></board>`,
      vault,
    );
    const authority = new RestrictedAuthority(vault.stored, "doc", "epoch", base, [
      templateValidator(vault),
    ]);
    const client = new Client({
      ...authority.authority.scope(),
      actor: "alice",
      allocator: SequenceAllocator.ephemeral("alice"),
      table: authority.view("alice"),
      revision: authority.authority.getRevision(),
    });
    expect(client.getSnapshot().table.has("w")).toBe(false);
    submitSemanticPlan(
      client,
      planTemplateRename(client.getSnapshot().table, vault, "name", "title"),
    );
    const request = client.nextRequest();
    if (request === undefined) throw new Error("expected a request");
    const { decision } = authority.submit(request, { actor: "alice" });
    return decision.kind === "decided" ? decision.receipt : decision.kind;
  };
  expect(attempt("other")).toMatchObject({ outcome: "applied" });
  expect(attempt("name")).toMatchObject({ outcome: "rejected", reason: "not authorized" });
  expect(attempt("title")).toMatchObject({ outcome: "rejected", reason: "not authorized" });
});

test("T01 Provider output can leave only an explicitly bound property empty", () => {
  const { table } = agreement();
  const empty = draft(table, contract, (author) => author.setAnswer([], "terms.days", undefined));
  const { stored } = contract;
  const model = fromTable(empty, stored.id, stored.version);
  const unbound = {
    ...model,
    root: {
      ...model.root,
      content: [{ id: "bare", tag: "deadline", props: {} }],
    },
  };
  for (const provider of Object.keys(PROVIDER_PROFILES) as ProviderId[])
    for (const route of ["nativeTree", "rowProjection"] as const) {
      const exported = exportDocument(stored, provider, route);
      const decoded = decodeProviderOutput(
        exported,
        encodeProviderOutput(exported, model, stored),
        stored,
      );
      if (!decoded.ok) throw new Error(JSON.stringify([provider, route, decoded.diagnostics]));
      expect(decoded.value).toEqual(model);
      expect(exported.localOnly).toContain(
        "deadline.props.days:required unless another node supplies it",
      );
      const refused = decodeProviderOutput(
        exported,
        encodeProviderOutput(exported, unbound, stored),
        stored,
      );
      expect(refused.ok).toBe(false);
      expect(refused.diagnostics.map(({ code }) => code)).toEqual(["missingRequired"]);
    }
});

test("T01 Filling and plain edits skip the complete projection", () => {
  const { table, own } = agreement();
  const admission = createTemplateAdmission(contract);
  expect(admission.validate(table, [], table)).toBeNull();
  let current = table;
  const step = (edit: (author: TemplateAuthor, builder: ChangeBuilder) => void, seq: number) => {
    const builder = new ChangeBuilder(current, { replica: "steps", seq });
    edit(new TemplateAuthor(builder, contract, createAllocator(`s${seq}-`)), builder);
    const candidate = builder.current();
    const reason = admission.validate(candidate, builder.changes, current);
    if (reason === null) current = candidate;
    return reason;
  };
  expect(admission.counts).toEqual({ full: 1, scopes: 0 });
  expect(
    step((_author, builder) => builder.textInsert(run(current, "note"), 0, "Very "), 1),
  ).toBeNull();
  expect(admission.counts).toEqual({ full: 1, scopes: 0 });
  // Only the filled use is evaluated, reached through the document scope.
  expect(step((author) => author.setAnswer([own], "terms.days", 50), 2)).toBeNull();
  expect(admission.counts).toEqual({ full: 1, scopes: 2 });
  // An outer answer also reaches the connected use, not the independent one.
  expect(step((author) => author.setAnswer([], "hold", 9), 3)).toBeNull();
  expect(admission.counts).toEqual({ full: 1, scopes: 4 });
  expect(step((author) => author.setAnswer([own], "terms.days", -1), 4)).toContain("terms.days");
  expect(
    step((_author, builder) => builder.textInsert(run(current, "p"), 0, "Now "), 5),
  ).toBeNull();
  expect(admission.counts.full).toBe(3);
});

test("T04 A fill skips the complete projection unless a condition reads the answer", () => {
  const { table, own } = conditional(limits);
  const admission = createTemplateAdmission(contract);
  expect(admission.validate(table, [], table)).toBeNull();
  const full = (instance: readonly string[], path: string, value: number | string) => {
    const before = admission.counts.full;
    const builder = new ChangeBuilder(table, { replica: "fill", seq: before });
    new TemplateAuthor(builder, contract, createAllocator("f")).setAnswer(instance, path, value);
    expect(admission.validate(builder.current(), builder.changes, table)).toBeNull();
    return admission.counts.full - before;
  };
  expect(full([], "party.name", "Bo")).toBe(0);
  expect(full([own], "terms.days", 60)).toBe(1);
  expect(full([], "hold", 1)).toBe(1);
});

/** Small deterministic generator, so a failure names its seed. */
function random(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >>> 8) % limit;
  };
}

function mutate(
  table: Table,
  builder: ChangeBuilder,
  pick: (limit: number) => number,
  seed: number,
) {
  const rows = [...table.values()];
  const row = rows[pick(rows.length)];
  const other = rows[pick(rows.length)];
  if (row === undefined || other === undefined) return;
  const value = ["1", "12", "x", "", "-3", "2.5", "true"][pick(7)] ?? "";
  const path = ["terms.days", "hold", "party.name", "party", "spare"][pick(5)] ?? "";
  const spec = [
    { id: `n${seed}`, tag: "templateAnswer", props: { path, value } },
    { id: `n${seed}`, tag: "templateAnswer", props: { path }, children: [value] },
    { id: `n${seed}`, tag: "templateVariable", props: { path } },
    { id: `n${seed}`, tag: "templateConnection", props: { path: "terms.days", to: path } },
    { id: ["d", "m0", `u/${seed}`, `n${seed}`][pick(4)] ?? "", tag: "p", children: [value] },
    {
      id: `n${seed}`,
      tag: "templateOwner",
      props: { path, document: "other", epoch: "e", revision: 1, field: "name" },
    },
    { id: `n${seed}`, tag: "deadline", props: pick(2) === 0 ? {} : { days: 3 } },
  ][pick(7)];
  if (pick(12) === 0) {
    const [region = row.id] = ids(table, "templateRegion");
    const from = pick(2) === 0 ? {} : { from: "document" };
    const when = { atMost: [{ read: path, ...from, type: "integer" }, { value: pick(40) }] };
    builder.set(region, "when", pick(4) === 0 ? undefined : when);
    return;
  }
  switch (pick(8)) {
    case 0:
      if (spec !== undefined) builder.insertNode(row.id, pick(row.children.length + 1), spec);
      break;
    case 1:
    case 2:
      if (row.tag === "#text") builder.textInsert(row.id, 0, value);
      else if (row.tag === "templateAnswer") builder.set(row.id, "value", value);
      break;
    case 3:
      if (row.parentId !== null) builder.deleteNode(row.id);
      break;
    case 4:
      if (row.parentId !== null) builder.moveNode(row.id, other.id, 0);
      break;
    case 5:
      if (row.tag !== "#text") builder.set(row.id, "path", path);
      break;
    case 6: {
      const answers = ids(table, "templateAnswer");
      const id = answers[pick(Math.max(answers.length, 1))];
      if (id !== undefined) builder.set(id, "value", value);
      break;
    }
    default:
      if (row.tag === "p") builder.setTag(row.id, "deadline");
      else if (row.tag === "deadline") builder.set(row.id, "days", pick(2) === 0 ? 4 : undefined);
  }
}

test("T01 Quick admission agrees with a complete projection after random edits", () => {
  const { table } = agreement();
  const isolated = withIsolatedCopy(table, ["terms.days"]);
  for (const start of [table, conditional(limits).table, isolated, derived(table)]) agrees(start);
});

function agrees(table: Table): void {
  const admission = createTemplateAdmission(contract);
  expect(admission.validate(table, [], table)).toBeNull();
  let current = table;
  let accepted = 0;
  let quick = 0;
  for (let seed = 1; seed <= 4000; seed++) {
    if (seed % 40 === 0) current = table;
    const builder = new ChangeBuilder(current, { replica: "fuzz", seq: seed });
    try {
      mutate(current, builder, random(seed * 7919), seed);
    } catch {
      continue; // The generator proposed an edit that the change algebra itself refuses.
    }
    if (builder.changes.length === 0) continue;
    const candidate = builder.current();
    // Admission runs after the stored schema has accepted the same candidate.
    if (schemaValidator(contract.stored)(candidate, builder.changes, current) !== null) continue;
    const full = admission.counts.full;
    const reason = admission.validate(candidate, builder.changes, current);
    const complete = createTemplateAdmission(contract).validate(candidate, [], candidate);
    if (reason !== complete)
      throw new Error(`seed ${seed}: ${String(reason)} differs from ${String(complete)}`);
    if (reason !== null) continue;
    accepted += 1;
    if (admission.counts.full === full) quick += 1;
    current = candidate;
  }
  expect(accepted).toBeGreaterThan(300);
  expect(quick).toBeGreaterThan(100);
}
