import { expect, test } from "bun:test";
import {
  ChangeBuilder,
  ROOT_ID,
  TemplateError,
  editsOnlyAnswers,
  previewTemplateImpact,
  projectTemplate,
} from "../../src/index.ts";
import type { Table, TemplateAuthor, TemplateDiagnostic, TemplateSchema } from "../../src/index.ts";
import {
  contract,
  draft as stage,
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

const show = (table: Table, schema: TemplateSchema = contract): string =>
  shown(projectTemplate(table, schema), schema);

function problems(edit: () => unknown): readonly TemplateDiagnostic[] {
  try {
    edit();
  } catch (error) {
    if (error instanceof TemplateError) return error.diagnostics;
    throw error;
  }
  throw new Error("expected a template error");
}

let steps = 0;
/** Stage an edit with IDs of its own, so that one test can stage several in a row. */
const draft: typeof stage = (table, schema, edit, prefix = `x${++steps}-`) =>
  stage(table, schema, edit, prefix);

/** The region needs `terms.days`, which the paragraph outside also shows. */
function phrase(): { table: Table; region: string } {
  const base = open(
    '<contract id="c"><p id="p">Due in 30 days</p><deadline id="d" days="30" /><p id="out">Remember 30</p></contract>',
    contract,
  );
  const table = draft(
    base,
    contract,
    (author) => {
      author.markProperty("d", "days", { path: "terms.days" });
      author.markText({ run: run(base, "p"), from: 7, to: 9 }, { path: "terms.days" });
      author.markText({ run: run(base, "out"), from: 9, to: 11 }, { path: "terms.days" });
      author.nameRegion("p", "d", "payment");
    },
    "m",
  );
  return { table, region: ids(table, "templateRegion")[0] ?? "" };
}

function sealed(): { table: Table; region: string } {
  const { table, region } = phrase();
  const localize = ["terms.days"];
  return {
    region,
    table: draft(table, contract, (author) => author.isolateRegion(region, { localize }), "s"),
  };
}

/** Rows that refer to each other, one through an answer, with one input left open. */
function rows(): { table: Table; region: string } {
  const base = open(
    '<quote id="q" client="Ada"><row id="a" key="k" price="2" unit="hour" /><row id="b" after="k" price="3" unit="day" /><row id="e" after="k" price="4" unit="day" /></quote>',
    quote,
  );
  const table = draft(
    base,
    quote,
    (author) => {
      author.markProperty("a", "price", { path: "terms.price" });
      author.markProperty("b", "price", { path: "terms.other" });
      author.markProperty("b", "after", { path: "terms.after" });
      author.markProperty("a", "contact", { path: "contact" });
      author.setAnswer([], "terms.other", undefined);
      author.isolateRegion(author.nameRegion("a", "e", "lines"));
    },
    "m",
  );
  return { table, region: ids(table, "templateRegion")[0] ?? "" };
}

test("T02 Isolating a region reports what it shares until the caller localizes or cancels", () => {
  const { table, region } = phrase();
  const before = save(table, contract);
  const found = problems(() => draft(table, contract, (author) => author.isolateRegion(region)));
  expect(new Set(found.map(({ path }) => path))).toEqual(new Set(["terms.days"]));
  // The variable and the binding inside, and the variable outside.
  expect(found).toHaveLength(3);
  expect(save(table, contract)).toBe(before);
  expect(
    sites(() =>
      draft(table, contract, (author) => author.isolateRegion(region, { localize: ["term"] })),
    ),
  ).toEqual([region]);

  const result = sealed().table;
  expect(show(result)).toBe(show(table));
  for (const copy of [result, ...reopened(result, contract)]) {
    // Prose and the integer property typed the path together. Both sides keep the type.
    for (const instance of [[], [region]])
      expect(
        projectTemplate(copy, contract).scopes.find(
          (scope) => scope.instance.join() === instance.join(),
        )?.inputs,
      ).toMatchObject([{ path: "terms.days", value: 30, contract: { type: "integer" } }]);
    const edited = draft(copy, contract, (author) =>
      author.setAnswer([region], "terms.days", 45).setAnswer([], "terms.days", 60),
    );
    expect(show(edited)).toContain('Due in 45 days</p><deadline id="d" days="45" />');
    expect(show(edited)).toContain("Remember 60");
  }
});

test("T02 An unanswered or private input needs no answer to isolate", () => {
  const { table, region } = phrase();
  const open_ = draft(table, contract, (author) => author.setAnswer([], "terms.days", undefined));
  const localize = ["terms"];
  const shared = draft(open_, contract, (author) => author.isolateRegion(region, { localize }));
  expect(inputs(shared, contract)).toEqual({ "terms.days": "unanswered" });
  expect(inputs(shared, contract, [region])).toEqual({ "terms.days": "unanswered" });

  // Without the outside use, the answer moves along and keeps its identity.
  const alone = draft(table, contract, (_author, builder) => builder.deleteNode("out"));
  const [answer = ""] = ids(alone, "templateAnswer");
  const moved = draft(alone, contract, (author) => author.isolateRegion(region));
  expect(moved.get(answer)?.parentId).toBe(region);
  expect(inputs(moved, contract)).toEqual({});
});

test("T02 An object answer is divided by member without losing its contract", () => {
  const base = open(
    '<quote id="q" client="Ada"><row id="a" price="2" unit="hour" /><row id="b" price="3" unit="day" /></quote>',
    quote,
  );
  const marked = draft(base, quote, (author, builder) => {
    author.markProperty("a", "price", { path: "terms.price" });
    author.markProperty("b", "price", { path: "terms.other" });
    author.setAnswer([], "terms.price", undefined).setAnswer([], "terms.other", undefined);
    author.nameRegion("a", "a");
    builder.insertNode(ROOT_ID, 0, {
      id: "terms",
      tag: "templateAnswer",
      props: { path: "terms", data: { price: 2, other: 3 } },
    });
  });
  const [region = ""] = ids(marked, "templateRegion");
  const done = draft(marked, quote, (author) => author.isolateRegion(region), "i");
  expect(show(done, quote)).toBe(show(marked, quote));
  expect(done.get("terms")?.props["data"]).toEqual({ other: 3 });
  expect(inputs(done, quote, [region])).toEqual({ "terms.price": ["answered", 2] });
});

test("T02 Crossing bindings, linked uses and host references are refused in both directions", () => {
  const { table, region } = rows();
  const refuse = (edit: (builder: ChangeBuilder) => unknown): string[] =>
    sites(() => {
      const builder = new ChangeBuilder(table, { replica: "r", seq: 1 });
      edit(builder);
      projectTemplate(builder.current(), quote);
    });
  const row = (after?: string) => ({
    id: "z",
    tag: "row",
    props: { price: 1, unit: "day", ...(after === undefined ? { key: "z" } : { after }) },
  });
  expect(refuse((builder) => builder.insertNode(ROOT_ID, 0, row("k")))).toEqual(["a", "z"]);
  expect(
    refuse(
      (builder) => builder.insertNode(ROOT_ID, 0, row()).length && builder.set("e", "after", "z"),
    ),
  ).toEqual(["e", "z"]);
  expect(refuse((builder) => builder.moveNode("a", ROOT_ID, 0))).toContain("a");
  const [binding = ""] = ids(table, "templateBinding");
  expect(refuse((builder) => builder.moveNode(binding, ROOT_ID, 0))).toEqual(["a", binding].sort());

  // The same references are found before anything is isolated, all at once.
  const base = open(
    '<quote id="q" client="Ada"><row id="a" key="k" after="n" price="2" unit="hour" /><row id="b" key="n" after="k" price="3" unit="day" /></quote>',
    quote,
  );
  const named = draft(base, quote, (author) => author.nameRegion("a", "a"));
  const [plain = ""] = ids(named, "templateRegion");
  const both = problems(() => draft(named, quote, (author) => author.isolateRegion(plain)));
  expect(both.map(({ at }) => at)).toEqual(["a", "b", "b", "a"]);
  // A copy only needs what its source depends on. References to the source stay with it.
  const inward = draft(named, quote, (_author, builder) => builder.set("a", "after", undefined));
  expect(sites(() => draft(inward, quote, (author) => author.isolateRegion(plain)))).toHaveLength(
    2,
  );
  const copied = draft(inward, quote, (author) => author.copyRegion(inward, plain, ROOT_ID, 0));
  expect(ids(copied, "row")).toHaveLength(3);
  expect(copied.get("b")?.props["after"]).toBe("k");

  const inside = draft(table, quote, (_author, builder) =>
    builder.insertNode(ROOT_ID, 0, { id: "o", tag: "templateRegion", children: [row()] }),
  );
  expect(
    sites(() => draft(inside, quote, (author) => author.insertUse(region, 0, "o"), "u")),
  ).toEqual(["o", "u0"]);
});

test("T02 A linked use that supplies a nested region is part of what it shares", () => {
  const { table, region } = phrase();
  const alone = draft(table, contract, (author, builder) => {
    builder.deleteNode("out");
    author.insertUse(ROOT_ID, 1, author.nameRegion(region, region, "outer"));
  });
  const [use = ""] = ids(alone, "templateUse");
  const filled = draft(alone, contract, (author) => author.setAnswer([use], "terms.days", 9));
  expect(sites(() => draft(filled, contract, (author) => author.isolateRegion(region)))).toContain(
    use,
  );
  const localize = ["terms.days"];
  const done = draft(filled, contract, (author) => author.isolateRegion(region, { localize }));
  expect(previewTemplateImpact(filled, done, contract)).toContainEqual({
    instance: [use],
    change: "changed",
  });
  expect(projectTemplate(done, contract).scopes.map(({ instance }) => instance)).toEqual([
    [],
    [region],
    [use],
    [use, region],
  ]);
  expect(projectTemplate(done, contract).scopes[2]?.unused).toHaveLength(1);
  // The repeated region shows the source's answer, so only the source may change it.
  const shared = (author: TemplateAuthor) => author.setAnswer([use, region], "terms.days", 1);
  expect(sites(() => draft(done, contract, shared))).toEqual([region]);
});

test("T02 Two imports stay independent of each other, the source and surrounding names", () => {
  const { table: source, region } = rows();
  const original = save(source, quote);
  let target = open(
    '<quote id="q2" client="Bo"><row id="a" key="k" price="8" unit="day" /></quote>',
    quote,
  );
  target = draft(target, quote, (author) => {
    author.markProperty("a", "price", { path: "terms.price" });
    author.copyRegion(source, region, ROOT_ID, 1);
    author.copyRegion(source, region, ROOT_ID, 2);
  });
  expect(save(source, quote)).toBe(original);
  const [first = "", second = ""] = target.get(ROOT_ID)?.children.slice(1, 3) ?? [];
  expect(ids(target, "templateRegion").sort()).toEqual([first, second].sort());
  expect(new Set(target.keys()).size).toBe(target.size);
  const partial = {
    contact: "unanswered",
    "terms.price": ["answered", 2],
    "terms.other": "unanswered",
    "terms.after": ["answered", expect.any(String)],
  } as const;
  for (const id of [first, second]) expect(inputs(target, quote, [id])).toMatchObject(partial);

  const edited = draft(target, quote, (author) =>
    author
      .setAnswer([first], "terms.price", 5)
      .setAnswer([first], "terms.other", 6)
      .setAnswer([second], "contact", { name: "Cy", city: "Rome" }),
  );
  for (const copy of [edited, ...reopened(edited, quote)]) {
    expect(inputs(copy, quote)).toEqual({ "terms.price": ["answered", 8] });
    expect(inputs(copy, quote, [first])).toMatchObject({
      "terms.price": ["answered", 5],
      "terms.other": ["answered", 6],
      contact: "unanswered",
    });
    expect(inputs(copy, quote, [second])).toMatchObject({
      "terms.price": ["answered", 2],
      "terms.other": "unanswered",
      contact: ["answered", { name: "Cy", city: "Rome" }],
    });
    // Stored and answered references both follow the renamed key of their own copy.
    const keys = projectTemplate(copy, quote)
      .scopes.slice(1)
      .map(({ content }) =>
        (content ?? []).map((item) => (typeof item === "string" ? {} : item.props)),
      );
    for (const [a, b, e] of keys) {
      expect(a?.["key"]).toBeString();
      expect(b?.["after"]).toBe(a?.["key"]);
      expect(e?.["after"]).toBe(a?.["key"]);
    }
    expect(new Set(["k", ...keys.map(([a]) => a?.["key"])]).size).toBe(3);
  }
});

test("T02 A copy carries linked uses, connections and explicit defaults with it", () => {
  const { table, region } = rows();
  const nested = draft(
    table,
    quote,
    (author, builder) => {
      const [inner = ""] = [author.nameRegion("e", "e", "tail")];
      author.markProperty("e", "price", { path: "tail.price", contract: { default: 4 } });
      author.markProperty("e", "after", { path: "tail.after" });
      author
        .setAnswer([region], "tail.after", undefined)
        .setAnswer([region], "tail.price", undefined);
      const binding = [...builder.current().values()].find(
        ({ props }) => props["path"] === "tail.after",
      );
      builder.set(binding?.id ?? "", "contract", { default: "k" });
      const use = author.insertUse(region, 1, inner);
      author.connect(use, "tail.price", "terms.price");
      author.setAnswer([region, use], "tail.after", "k");
    },
    "n",
  );
  const target = open('<quote id="t" client="Bo" />', quote);
  const copy = draft(target, quote, (author) => author.copyRegion(nested, region, ROOT_ID, 0), "z");
  const [id = ""] = ids(copy, "templateRegion").filter(
    (row) => copy.get(row)?.parentId === ROOT_ID,
  );
  const [use = ""] = ids(copy, "templateUse");
  const content = projectTemplate(copy, quote).scopes.find(
    ({ instance }) => instance.join() === id,
  )?.content;
  const props = (content ?? []).map((item) => (typeof item === "string" ? {} : item.props));
  const key = props[0]?.["key"];
  expect(key).not.toBe("k");
  expect(props.map((item) => item["after"] ?? key)).toEqual(props.map(() => key));
  const refilled = draft(copy, quote, (author) => author.setAnswer([id, use], "tail.price", 7));
  expect(inputs(refilled, quote, [id])).toMatchObject({ "terms.price": ["answered", 7] });
  for (const name of source(nested)) expect(copy.has(name)).toBe(false);
});

const source = (table: Table): string[] =>
  [...table.values()].filter((row) => row.persisted && row.parentId !== null).map(({ id }) => id);

test("T02 A sealed region copies twice and serves linked uses with their own answers", () => {
  const { table, region } = sealed();
  const twice = draft(table, contract, (author, builder) => {
    author.copyRegion(builder.current(), region, ROOT_ID, 0);
    author.copyRegion(builder.current(), region, ROOT_ID, 1);
    author.insertUse(ROOT_ID, 2, region);
  });
  const [first = "", second = "", use = ""] = twice.get(ROOT_ID)?.children ?? [];
  expect(inputs(twice, contract, [use])).toEqual({ "terms.days": "unanswered" });
  const changed = draft(twice, contract, (author, builder) => {
    author.setAnswer([first], "terms.days", 45).setAnswer([use], "terms.days", 7);
    builder.textReplace(run(twice, "p"), 0, 3, "Payable");
  });
  expect(previewTemplateImpact(twice, changed, contract)).toEqual([
    { instance: [first], change: "changed" },
    { instance: [second], change: "unchanged" },
    { instance: [use], change: "changed" },
    { instance: [region], change: "changed" },
  ]);
  expect(inputs(changed, contract, [second])).toEqual({ "terms.days": ["answered", 30] });
  expect(inputs(changed, contract, [region])).toEqual({ "terms.days": ["answered", 30] });
  expect(show(changed)).toContain(`<p id="${use}/p">Payable in 7 days</p>`);
});

test("T02 Moving keeps identities, and an open region cannot change its scope silently", () => {
  const { table, region } = phrase();
  const host = draft(table, contract, (author, builder) => {
    builder.insertNode(ROOT_ID, 0, {
      id: "box",
      tag: "templateRegion",
      props: { isolated: true },
      children: [{ id: "in", tag: "p" }],
    });
    author.moveRegion(region, ROOT_ID, 3);
  });
  expect(inputs(host, contract)).toEqual({ "terms.days": ["answered", 30] });
  const move = (author: TemplateAuthor) => author.moveRegion(region, "box", 0);
  expect(sites(() => draft(host, contract, move))).toEqual(["box", region]);
  const localize = ["terms.days"];
  const moved = draft(host, contract, (author) => move(author.isolateRegion(region, { localize })));
  expect(moved.get(region)?.parentId).toBe("box");
  expect(inputs(moved, contract, ["box", region])).toEqual({ "terms.days": ["answered", 30] });
  const filled = draft(moved, contract, (author) =>
    author.setAnswer(["box", region], "terms.days", 8),
  );
  expect(show(filled)).toContain('<deadline id="d" days="8" />');
  expect(inputs(filled, contract)).toEqual({ "terms.days": ["answered", 30] });
});

test("T02 Removing a carrier or a source keeps the answers that remain in use", () => {
  const { table, region } = sealed();
  const twice = draft(table, contract, (author) => author.copyRegion(table, region, ROOT_ID, 0));
  const [copy = ""] = twice.get(ROOT_ID)?.children ?? [];
  // Removing the source leaves its copy and the outer answer alone. Undo brings it back whole.
  const { authority, join } = room(twice, contract);
  const alice = join("alice");
  const step = alice.edit((_author, builder) => builder.deleteNode(region));
  expect(previewTemplateImpact(twice, alice.client.getSnapshot().table, contract)).toEqual([
    { instance: [copy], change: "unchanged" },
    { instance: [region], change: "removed" },
  ]);
  expect(alice.submit().outcome).toBe("applied");
  if (step.status !== "applied") throw new Error("expected an applied step");
  alice.client.undo(step.group);
  expect(alice.submit().outcome).toBe("applied");
  expect(show(authority.getTable())).toBe(show(twice));

  // The bound element supplied the integer type. The prose keeps the answer.
  const { table: shared } = phrase();
  const bare = draft(shared, contract, (_author, builder) => builder.deleteNode("d"));
  expect(inputs(bare, contract)).toEqual({ "terms.days": ["answered", "30"] });
  expect(projectTemplate(bare, contract).detached).toHaveLength(1);
});

test("T02 Undo and stale edits respect the border and other people's answers", () => {
  const { table, region } = phrase();
  const localize = ["terms.days"];
  const { authority, join } = room(
    table,
    contract,
    (actor, changes, current) => actor !== "guest" || editsOnlyAnswers(changes, current),
  );
  const [alice, bob, guest] = [join("alice"), join("bob"), join("guest")];
  const step = alice.edit((author) => author.isolateRegion(region, { localize }));
  // Bob has not seen the isolation. His wording is kept and his reference is refused.
  bob.edit((_author, builder) => builder.textReplace(run(table, "p"), 0, 3, "Payable"));
  expect(alice.submit().outcome).toBe("applied");
  expect(bob.submit().outcome).toBe("applied");
  const [binding = ""] = ids(table, "templateBinding");
  bob.client.transact((builder) => builder.moveNode(binding, ROOT_ID, 0));
  expect(bob.submit().reason).toContain("crosses an isolated region");
  guest.edit((author) => author.setAnswer([], "terms.days", 60));
  expect(guest.submit().outcome).toBe("applied");
  if (step.status !== "applied") throw new Error("expected an applied step");
  alice.client.undo(step.group);
  expect(alice.submit().outcome).toBe("applied");
  expect(inputs(authority.getTable(), contract)).toEqual({ "terms.days": ["answered", 60] });
  expect(show(authority.getTable())).toContain("Payable in 60 days");

  // An answer given inside keeps the region isolated instead of disappearing.
  const again = alice.edit((author) => author.isolateRegion(region, { localize }));
  expect(alice.submit().outcome).toBe("applied");
  guest.edit((author) => author.setAnswer([region], "terms.days", 12));
  expect(guest.submit().outcome).toBe("applied");
  if (again.status !== "applied") throw new Error("expected an applied step");
  // Undoing would delete that answer, so nothing changes.
  const kept = save(authority.getTable(), contract);
  expect(alice.client.undo(again.group).status).toBe("conflict");
  expect(alice.client.nextRequest()).toBeUndefined();
  expect(save(authority.getTable(), contract)).toBe(kept);
  expect(inputs(authority.getTable(), contract, [region])).toEqual({
    "terms.days": ["answered", 12],
  });
});
