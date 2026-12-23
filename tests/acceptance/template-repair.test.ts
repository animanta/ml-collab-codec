import { expect, test } from "bun:test";
import {
  captureActionGuards,
  contentReads,
  createAllocator,
  linkMatch,
  matchTemplates,
  previewTemplateImpact,
  proposeRepairs,
  repairMatch,
  ROOT_ID,
} from "../../src/index.ts";
import {
  contract,
  draft,
  ids,
  inputs,
  reopened,
  room,
  run,
  save,
  sites,
} from "../support/templates.ts";
import { apply, doc, everywhere, only, propose, view } from "../support/repairs.ts";

const days = '<templateVariable id="rv" path="days" type="integer" />';
const due = `<templateRegion id="r"><p id="rp">Payment is due within ${days} days</p></templateRegion>`;
const letter = `<templateRegion id="r"><p id="r1">Payment is due within ${days} days</p><p id="r2">Late payment adds interest every month</p><p id="r3">Signed by <templateVariable id="rn" path="name" /></p></templateRegion>`;

test("T06 A wording repair is offered next to the recovered value, and discarding it changes nothing", () => {
  const table = doc(due, '<p id="a">Payment is expected within 30 days</p><p id="b">Other</p>');
  const before = save(table, contract);
  expect(
    matchTemplates(table, contract, [{ id: "r", region: "r" }], everywhere).matches,
  ).toHaveLength(0);
  const repair = only(table);
  // The visible change.
  expect(repair.steps).toEqual([
    {
      id: "1",
      kind: "wording",
      template: run(table, "rp"),
      at: { parent: "a", index: 0, offset: 11 },
      parts: [{ run: run(table, "a"), from: 11, to: 19 }],
      removes: ["expected"],
      adds: ["due"],
      needs: [],
      message: 'replace "expected" with "due"',
    },
  ]);
  // The semantic side is separate: 30 stays a proposal.
  expect(repair).toMatchObject({
    rows: ["a"],
    values: { days: 30 },
    missing: [],
    conflicts: [],
    inputs: [{ path: "days", state: "proposed", value: 30 }],
    identities: [{ template: "rp", source: "a" }],
  });
  expect(save(table, contract)).toBe(before);
});

test("T06 Accepting the repair alone creates no link, and a guarded conversion can follow", () => {
  const table = doc(due, '<p id="a">Payment is expected within 30 days</p>');
  const { table: repaired, result } = apply(table, only(table));
  expect(view(repaired)).toContain('<p id="a">Payment is due within 30 days</p>');
  for (const tag of ["templateUse", "templateAnswer", "templateConnection"])
    expect(ids(repaired, tag)).toEqual([]);
  expect(repaired.get("a")?.children).toEqual(table.get("a")?.children);
  expect(result.repairs).toEqual([]);
  const [match] = result.matches;
  if (match === undefined) throw new Error("expected a match");
  expect(match).toMatchObject({ fit: "exact", values: { days: 30 } });
  const linked = draft(repaired, contract, (_author, builder) => {
    linkMatch(builder, contract, createAllocator("k"), match);
  });
  expect(inputs(linked, contract, ["k0"])).toEqual({ days: ["answered", 30] });
  for (const copy of reopened(linked, contract))
    expect(view(copy)).toBe(view(repaired).replace('id="a"', 'id="k0/rp"'));
});

test("T06 A missing signature and an extra stage direction are reported at their places", () => {
  const table = doc(
    letter,
    '<p id="a">Payment is expected within 30 days</p><p id="s">(She pauses.)</p><p id="b">Late payment adds interest every month</p>',
  );
  const repair = only(table);
  expect(
    repair.steps.map(({ kind, template, at, parts, removes, adds, needs }) => ({
      kind,
      template,
      at,
      parts,
      removes,
      adds,
      needs,
    })),
  ).toEqual([
    {
      kind: "wording",
      template: run(table, "r1"),
      at: { parent: "a", index: 0, offset: 11 },
      parts: [{ run: run(table, "a"), from: 11, to: 19 }],
      removes: ["expected"],
      adds: ["due"],
      needs: [],
    },
    {
      kind: "extra",
      template: "r",
      at: { parent: ROOT_ID, index: 2 },
      parts: [{ node: "s" }],
      removes: [{ tag: "p", props: {}, content: ["(She pauses.)"] }],
      adds: [],
      needs: [],
    },
    {
      kind: "missing",
      template: "r3",
      at: { parent: ROOT_ID, index: 4 },
      parts: [],
      removes: [],
      adds: [
        {
          tag: "p",
          props: {},
          content: [
            "Signed by ",
            { tag: "templateVariable", props: { path: "name" }, content: [] },
          ],
        },
      ],
      needs: ["name"],
    },
  ]);
  expect(repair.missing).toEqual(["name"]);
  // No name is invented for the signature.
  expect(sites(() => apply(table, repair))).toEqual(["r3"]);
  const { table: after, result } = apply(table, repair, { values: { name: "Ada" } });
  expect(view(after)).toContain(
    '<p id="a">Payment is due within 30 days</p><p id="b">Late payment adds interest every month</p><p id="n0">Signed by Ada</p>',
  );
  expect(result.matches[0]?.values).toEqual({ days: 30, name: "Ada" });
});

test("T06 An accepted subset is checked again, and the rest can be accepted later", () => {
  const table = doc(
    letter,
    '<p id="a">Payment is expected within 30 days</p><p id="s">(Pause)</p><p id="b">Late payment adds interest every month</p>',
  );
  const { table: first, result } = apply(table, only(table), { accept: ["1"] });
  expect(view(first)).toContain("(Pause)");
  expect(result.matches).toEqual([]);
  expect(result.repairs.map(({ steps }) => steps.map(({ kind }) => kind))).toEqual([
    ["extra", "missing"],
  ]);
  const [rest] = result.repairs;
  if (rest === undefined) throw new Error("expected a repair");
  const second = apply(first, rest, { values: { name: "Bo" } });
  expect(second.result.matches[0]?.values).toEqual({ days: 30, name: "Bo" });
  // Accepting nothing is the same as discarding.
  expect(save(apply(table, only(table), { accept: [] }).table, contract)).toBe(
    save(table, contract),
  );
  expect(() => apply(table, only(table), { accept: ["9"] })).toThrow('no step "9"');
});

test("T06 Repairing the words around an existing variable keeps the variable and its other uses", () => {
  const table = doc(
    `<p id="h">Terms: <templateRegion id="r">Due in ${days} days</templateRegion>.</p>`,
    '<p id="a">Note: Pay in <templateVariable id="v" path="terms.days" type="integer" /> days, please.</p>',
    '<p id="b">Within <templateVariable id="w" path="terms.days" /></p>',
  );
  const repair = only(table);
  expect(repair.steps.map(({ message }) => message)).toEqual(['replace "Pay" with "Due"']);
  expect(repair).toMatchObject({
    values: {},
    missing: ["days"],
    inputs: [{ state: "unresolved", variables: [{ path: "terms.days", site: "v" }] }],
  });
  const { table: repaired, result } = apply(table, repair);
  expect(ids(repaired, "templateUse")).toEqual([]);
  expect(repaired.get("v")).toEqual(table.get("v"));
  const [match] = result.matches;
  if (match === undefined) throw new Error("expected a match");
  const linked = draft(repaired, contract, (_author, builder) => {
    linkMatch(builder, contract, createAllocator("k"), match);
  });
  const filled = view(draft(linked, contract, (author) => author.setAnswer([], "terms.days", 45)));
  expect(filled).toContain("Note: Due in 45 days, please.");
  expect(filled).toContain("Within 45");
});

test("T06 Undo takes back a repair and a conversion and keeps another author's later answer", () => {
  const table = doc(
    due,
    '<p id="a">Payment is expected within <templateVariable id="v" path="terms.days" type="integer" /> days</p>',
    '<p id="b">Within <templateVariable id="w" path="terms.days" /></p>',
  );
  const { authority, join } = room(table, contract);
  const [alice, bob] = [join("alice"), join("bob")];
  const step = alice.edit((_author, builder) => {
    const newId = createAllocator("k");
    const repaired = repairMatch(builder, contract, newId, only(builder.current()));
    const [match] = repaired.matches;
    if (match === undefined) throw new Error("expected a match");
    linkMatch(builder, contract, newId, match);
  });
  expect(alice.submit().outcome).toBe("applied");
  expect(ids(authority.getTable(), "templateUse")).toHaveLength(1);
  bob.edit((author) => author.setAnswer([], "terms.days", 45));
  expect(bob.submit().outcome).toBe("applied");
  expect(view(authority.getTable())).toContain("Payment is due within 45 days");
  if (step.status !== "applied") throw new Error("expected an applied step");
  expect(alice.client.undo(step.group).status).toBe("requested");
  expect(alice.submit().outcome).toBe("applied");
  const undone = authority.getTable();
  expect(ids(undone, "templateUse")).toEqual([]);
  expect(view(undone)).toContain('<p id="a">Payment is expected within 45 days</p>');
  expect(view(undone)).toContain('<p id="b">Within 45</p>');
});

test("T06 Guards refuse a stale repair, and a distant edit survives an unguarded one", () => {
  for (const guarded of [true, false]) {
    const table = doc(due, '<p id="a">Payment is expected within 30 days</p>');
    const { authority, join } = room(table, contract);
    const [alice, bob] = [join("alice"), join("bob")];
    const repair = only(table);
    const reads = contentReads(table, contract, [...repair.rows, "r"]);
    const step = alice.client.transact(
      (builder) => {
        repairMatch(builder, contract, createAllocator("k"), repair);
      },
      guarded
        ? { policy: "example.repair/1", guards: captureActionGuards(table, reads) }
        : undefined,
    );
    bob.client.transact((builder) => builder.textReplace(run(table, "a"), 27, 29, "45"));
    expect(bob.submit().outcome).toBe("applied");
    expect(alice.submit().outcome).toBe(guarded ? "rejected" : "applied");
    expect(view(authority.getTable())).toContain(
      guarded ? "Payment is expected within 45 days" : "Payment is due within 45 days",
    );
    if (guarded || step.status !== "applied") continue;
    expect(alice.client.undo(step.group).status).toBe("requested");
    expect(alice.submit().outcome).toBe("applied");
    expect(view(authority.getTable())).toContain("Payment is expected within 45 days");
  }
});

test("T06 A repair is found again after unrelated edits and refused after relevant ones", () => {
  const table = doc(due, '<p id="a">Payment is expected within 30 days</p>');
  const repair = only(table);
  const shifted = draft(table, contract, (_author, builder) => {
    builder.insertNode(ROOT_ID, 0, { id: "new", tag: "p", children: ["First"] });
  });
  expect(view(apply(shifted, repair).table)).toContain("Payment is due within 30 days");
  for (const [row, from, to, text] of [
    ["a", 27, 29, "31"],
    ["rp", 11, 14, "payable"],
  ] as const) {
    const changed = draft(table, contract, (_author, builder) =>
      builder.textReplace(run(table, row), from, to, text),
    );
    expect(() => apply(changed, repair)).toThrow("has changed since");
  }
  const gone = draft(table, contract, (_author, builder) => builder.deleteNode("a"));
  expect(() => apply(gone, repair)).toThrow("no longer exists");
});

test("T06 A step that would break a variable, a binding or a reference names the blocker", () => {
  const cases: [string, string[]][] = [
    // The word is an answer that may be shown elsewhere.
    [
      '<p id="a">Payment is <templateVariable id="v" path="verb" /> within 30 days</p><templateAnswer id="x" path="verb">expected</templateAnswer>',
      ["v"],
    ],
    // A use of a variable is not an extra word.
    ['<p id="a">Payment is <templateVariable id="v" path="verb" /> due within 30 days</p>', ["v"]],
    // The content belongs to another shared region.
    [
      '<p id="h"><templateRegion id="o">Payment is expected within 30 days</templateRegion></p><p id="a"><templateUse id="u" region="o" /></p>',
      ["u"],
    ],
  ];
  for (const [content, expected] of cases) {
    const table = doc(due, content);
    const repair = propose(table).repairs.find(({ identities }) =>
      identities.some(({ source }) => source === "a"),
    );
    if (repair === undefined) throw new Error("expected a repair");
    expect(repair.steps.flatMap(({ blocker }) => blocker?.at ?? [])).toEqual(expected);
    expect(sites(() => apply(table, repair))).toEqual(expected);
  }
  const pair = `<templateRegion id="r"><p id="r1">Payment is due within ${days} days</p><p id="r2">Late payment adds interest</p></templateRegion>`;
  const bound = doc(
    pair,
    '<p id="a">Payment is due within 30 days</p><deadline id="d" /><p id="b">Late payment adds interest</p><templateBinding id="bd" element="d" property="days" path="grace" />',
  );
  expect(only(bound).steps).toMatchObject([{ kind: "extra", blocker: { at: ["bd"] } }]);
});

test("T06 An unreadable or absent value is filled only with what the caller supplies", () => {
  for (const [text, removes] of [
    ["Payment is due within thirty days", ["thirty"]],
    ["Payment is due within  days", []],
  ] as const) {
    const source = doc(due, `<p id="a">${text}</p>`);
    const repair = only(source);
    expect(repair.steps).toMatchObject([{ kind: "value", removes: [...removes], needs: ["days"] }]);
    expect(sites(() => apply(source, repair))).toEqual(["rv"]);
    expect(() => apply(source, repair, { values: { days: "soon" } })).toThrow("days");
    const { table: after } = apply(source, repair, { values: { days: 30 } });
    expect(view(after)).toContain('<p id="a">Payment is due within 30 days</p>');
  }
});

test("T06 A repeated input fills a missing part from its other use, connected when it is a variable", () => {
  const twice = `<templateRegion id="r"><p id="r1">Payment is due within ${days} days</p><deadline id="rd" /><templateBinding id="rb" element="rd" property="days" path="days" /></templateRegion>`;
  const plain = doc(twice, '<p id="a">Payment is due within 30 days</p>');
  const filled = apply(plain, only(plain));
  expect(view(filled.table)).toContain('<deadline id="n0" days="30" />');
  const marked = doc(
    twice,
    '<p id="a">Payment is due within <templateVariable id="v" path="terms" type="integer" /> days</p>',
  );
  const { table: after, result } = apply(marked, only(marked));
  expect(inputs(after, contract)["terms"]).toBe("unanswered");
  expect(result.matches[0]).toMatchObject({
    fit: "exact",
    inputs: [{ state: "unresolved", variables: [{ path: "terms" }] }],
  });
  const answered = draft(after, contract, (author) => author.setAnswer([], "terms", 9));
  expect(view(answered)).toContain('<deadline id="n0" days="9" />');
});

test("T06 Conflicting captures are shown together with the wording repair", () => {
  const twice = `<templateRegion id="r"><p id="r1">Payment is due within ${days} days</p><deadline id="rd" /><templateBinding id="rb" element="rd" property="days" path="days" /></templateRegion>`;
  const source = doc(
    twice,
    '<p id="a">Payment is expected within 30 days</p><deadline id="d" days="45" />',
  );
  const repair = only(source);
  expect(repair.steps.map(({ message }) => message)).toEqual(['replace "expected" with "due"']);
  expect(repair.values).toEqual({});
  expect(repair.conflicts).toMatchObject([
    {
      path: "days",
      captures: [
        { value: 30, parts: [{ run: run(source, "a") }] },
        { value: 45, property: { node: "d", name: "days" } },
      ],
    },
  ]);
  const { result } = apply(source, repair);
  expect(result.matches[0]?.fit).toBe("conflict");
});

test("T06 A repair inside a shared region shows which linked uses it changes", () => {
  const source = doc(
    due,
    '<templateRegion id="o"><p id="a">Payment is expected within 30 days</p></templateRegion><templateUse id="u" region="o" />',
  );
  const repair = propose(source).repairs.find(({ rows: [row] }) => row === "a");
  if (repair === undefined) throw new Error("expected a repair");
  const { table: after } = apply(source, repair);
  expect(previewTemplateImpact(source, after, contract)).toEqual([
    { instance: ["u"], change: "changed" },
  ]);
});

test("T06 A local variant of the template is checked against the original requirements", () => {
  const source = doc(due, '<p id="a">Payment is expected within 30 days</p>');
  const variant = draft(source, contract, (_author, builder) =>
    builder.textReplace(run(source, "rp"), 11, 14, "expected"),
  );
  const [match] = matchTemplates(
    source,
    contract,
    [
      {
        id: "variant",
        region: "r",
        table: variant,
        requires: [{ path: "days", contract: { type: "integer", maximum: 14 } }],
      },
    ],
    { within: ROOT_ID, from: 1 },
  ).matches;
  expect(match).toMatchObject({
    fit: "exact",
    applicability: { state: "unsatisfied", failed: [{ path: "days" }] },
  });
});

test("T06 Tolerance and work limits bound the search and are disclosed", () => {
  const source = doc(
    due,
    '<p id="a">Payment is expected within 30 days</p><p id="b">Payment was due within 31 days</p><p id="z">Hello</p>',
  );
  expect(propose(source).repairs.map(({ rows }) => rows)).toEqual([["a"], ["b"]]);
  const strict = propose(source, { tolerance: 0.1 });
  expect([strict.repairs, strict.exhausted]).toEqual([[], undefined]);
  expect(propose(source, { maxRepairs: 1 })).toMatchObject({
    repairs: [{ rows: ["a"] }],
    exhausted: { limit: "repairs", definition: "r", at: { parent: ROOT_ID, index: 2 } },
  });
  expect(propose(source, { maxSteps: 5 })).toMatchObject({
    repairs: [],
    exhausted: { limit: "steps", definition: "r" },
  });
  // An exact fit needs no repair, and its neighborhood is not reported either.
  expect(propose(doc(due, '<p id="a">Payment is due within 30 days</p>')).repairs).toEqual([]);
});

test("T06 A whole document is repaired as one template", () => {
  const template = doc(`<p id="t1">Payment is due within ${days} days</p><p id="t2">Thank you</p>`);
  const target = doc('<p id="a">Hello</p><p id="b">Payment is due within 7 days</p>');
  const { repairs } = proposeRepairs(
    target,
    contract,
    [{ id: "whole", table: template }],
    everywhere,
  );
  const [repair] = repairs;
  if (repair === undefined) throw new Error("expected a repair");
  expect(repair.steps.map(({ kind }) => kind)).toEqual(["extra", "missing"]);
  const { result, table: after } = apply(target, repair);
  expect(result.matches[0]).toMatchObject({ fit: "exact", values: { days: 7 } });
  expect(view(after)).toContain(
    '<p id="b">Payment is due within 7 days</p><p id="n0">Thank you</p>',
  );
});
