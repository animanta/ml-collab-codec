import { expect, test } from "bun:test";
import {
  editsOnlyAnswers,
  previewTemplateImpact,
  projectTemplate,
  ROOT_ID,
} from "../../src/index.ts";
import type { Table } from "../../src/index.ts";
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

/** A paragraph and a childless element share `days`. Two linked uses repeat them. */
function linked(): Table {
  const base = open(
    '<contract id="c"><p id="p">Due in 30 days</p><deadline id="d" days="30" /><p id="copy">Due in 30 days</p></contract>',
    contract,
  );
  return draft(
    base,
    contract,
    (author) => {
      // The property is bound before the region exists, so naming has to carry it along.
      author.markProperty("d", "days", { path: "days" });
      author.markText({ run: run(base, "p"), from: 7, to: 9 }, { path: "days" });
      const region = author.nameRegion("p", "d", "payment");
      author.insertUse(ROOT_ID, 1, region);
      author.insertUse(ROOT_ID, 2, region);
    },
    "m",
  );
}

const uses = (table: Table): string[] => ids(table, "templateUse").sort();

function filled(): { table: Table; first: string; second: string } {
  const table = linked();
  const [first = "", second = ""] = uses(table);
  return {
    first,
    second,
    table: draft(
      table,
      contract,
      (author) => author.setAnswer([first], "days", 45).setAnswer([second], "days", 60),
      "f",
    ),
  };
}

test("T01 Reusing the structure starts without the current answer", () => {
  const table = linked();
  const [first = ""] = uses(table);
  expect(inputs(table, contract)).toEqual({ days: ["answered", 30] });
  expect(inputs(table, contract, [first])).toEqual({ days: "unanswered" });
  expect(projectTemplate(table, contract).complete).toBe(false);
  for (const copy of reopened(table, contract))
    expect(inputs(copy, contract, [first])).toEqual({ days: "unanswered" });
});

test("T03 Linked uses keep their answers and identities when the source region changes", () => {
  const { table, first, second } = filled();
  const text = shown(projectTemplate(table, contract), contract);
  expect(text).toContain(
    `<p id="${first}/p">Due in 45 days</p><deadline id="${first}/d" days="45" />`,
  );
  expect(text).toContain(
    `<p id="${second}/p">Due in 60 days</p><deadline id="${second}/d" days="60" />`,
  );

  const edited = draft(table, contract, (_author, builder) => {
    const lead = run(table, "p");
    builder.textReplace(lead, 0, 3, "Payable");
  });
  expect(previewTemplateImpact(table, edited, contract)).toEqual(
    [first, second].map((id) => ({ instance: [id], change: "changed" })),
  );
  expect(previewTemplateImpact(table, table, contract).map(({ change }) => change)).toEqual([
    "unchanged",
    "unchanged",
  ]);
  for (const copy of [edited, ...reopened(edited, contract)]) {
    const after = shown(projectTemplate(copy, contract), contract);
    expect(after).toBe(
      text.replaceAll("Due in", "Payable in").replace('id="copy">Payable', 'id="copy">Due'),
    );
    expect(uses(copy)).toEqual([first, second]);
  }
});

test("T03 A person who may only fill cannot change shared content", () => {
  const { table, first } = filled();
  const { authority, join } = room(
    table,
    contract,
    (actor, changes, current) => actor === "editor" || editsOnlyAnswers(changes, current),
  );
  const [editor, guest] = [join("editor"), join("guest")];
  guest.edit((author) => author.setAnswer([first], "days", 50).setAnswer([], "days", 31));
  expect(guest.submit().outcome).toBe("applied");
  const denied: Parameters<typeof guest.edit>[0][] = [
    (_author, builder) => builder.textInsert(run(table, "p"), 0, "x"),
    (author) => author.connect(first, "days", "other"),
    (_author, builder) => builder.deleteNode(first),
    (_author, builder) => builder.set("copy", "x", 1),
    (_author, builder) => builder.moveNode("copy", ROOT_ID, 0),
    (_author, builder) => {
      const answer = [...table.values()].find((row) => row.tag === "templateAnswer");
      builder.set(answer?.id ?? "", "path", "other");
    },
  ];
  for (const [index, edit] of denied.entries()) {
    // The connection would be refused locally because the input already has an answer.
    if (index === 1) {
      expect(() => guest.edit(edit)).toThrow("more than one answer or connection");
      continue;
    }
    guest.edit(edit);
    expect(guest.submit()).toMatchObject({ outcome: "rejected", reason: "not authorized" });
  }

  // Undoing a source edit keeps an answer that somebody supplied afterwards.
  const before = shown(projectTemplate(authority.getTable(), contract), contract);
  const step = editor.edit((_author, builder) =>
    builder.textReplace(run(table, "p"), 0, 3, "Payable"),
  );
  expect(editor.submit().outcome).toBe("applied");
  guest.edit((author) => author.setAnswer([first], "days", 90));
  expect(guest.submit().outcome).toBe("applied");
  if (step.status !== "applied") throw new Error("expected an applied step");
  expect(editor.client.undo(step.group).status).toBe("requested");
  expect(editor.submit().outcome).toBe("applied");
  expect(shown(projectTemplate(authority.getTable(), contract), contract)).toBe(
    before.replaceAll("50", "90"),
  );
});

test("T03 Admission checks every linked use against an edited source", () => {
  const { table, first, second } = filled();
  const { join } = room(table, contract);
  const editor = join("editor");
  const variable = [...table.values()].find((row) => row.tag === "templateVariable");
  editor.client.transact((builder) => builder.set(variable?.id ?? "", "contract", { maximum: 50 }));
  const receipt = editor.submit();
  expect(receipt.outcome).toBe("rejected");
  expect(receipt.reason).toContain("days");
  const [region = ""] = ids(table, "templateRegion");
  editor.client.transact((builder) => builder.deleteNode(region));
  expect(editor.submit().reason).toContain("missing region");
  editor.client.transact((builder) =>
    [first, second, region].forEach((id) => builder.deleteNode(id)),
  );
  expect(editor.submit().outcome).toBe("applied");
});

test("T03 A linked input shares an outer variable before and after it is answered", () => {
  const base = linked();
  const [first = "", second = ""] = uses(base);
  const connected = draft(
    base,
    contract,
    (author) => {
      author.markText({ run: run(base, "copy"), from: 7, to: 9 }, { path: "terms.days" });
      author.setAnswer([], "terms.days", undefined);
      author.connect(first, "days", "terms.days");
    },
    "x",
  );
  // The outer prose had no type. The connected region supplies one.
  expect(inputs(connected, contract)).toEqual({
    days: ["answered", 30],
    "terms.days": "unanswered",
  });
  expect(inputs(connected, contract, [first])).toEqual({ days: "unanswered" });
  for (const table of [connected, ...reopened(connected, contract)]) {
    const answered = draft(table, contract, (author) => author.setAnswer([first], "days", 7), "y");
    expect(inputs(answered, contract)).toEqual({
      days: ["answered", 30],
      "terms.days": ["answered", 7],
    });
    expect(inputs(answered, contract, [first])).toEqual({ days: ["answered", 7] });
    expect(inputs(answered, contract, [second])).toEqual({ days: "unanswered" });
    expect(shown(projectTemplate(answered, contract), contract)).toContain(
      '<p id="copy">Due in 7 days</p>',
    );
  }
});

test("T03 Undoing a connection keeps the answer that another person gave through it", () => {
  const base = linked();
  const [first = ""] = uses(base);
  const outer = draft(base, contract, (author) => {
    author.markText({ run: run(base, "copy"), from: 7, to: 9 }, { path: "terms.days" });
    author.setAnswer([], "terms.days", undefined);
  });
  const { authority, join } = room(outer, contract);
  const [alice, bob] = [join("alice"), join("bob")];
  const step = alice.edit((author) => author.connect(first, "days", "terms.days"));
  expect(alice.submit().outcome).toBe("applied");
  bob.edit((author) => author.setAnswer([first], "days", 12));
  expect(bob.submit().outcome).toBe("applied");
  if (step.status !== "applied") throw new Error("expected an applied step");
  expect(alice.client.undo(step.group).status).toBe("requested");
  expect(alice.submit().outcome).toBe("applied");
  // The outer prose is untyped again, so the same answer reads as text.
  expect(inputs(authority.getTable(), contract)).toEqual({
    days: ["answered", 30],
    "terms.days": ["answered", "12"],
  });
  expect(inputs(authority.getTable(), contract, [first])).toEqual({ days: "unanswered" });
});

test("T03 Regions repeat rows and content slots, rename internal keys and refuse recursion", () => {
  const rows = open(
    '<quote id="q" client="Ada"><row id="a" key="k" price="2" unit="hour" /><row id="b" after="k" price="3" unit="day" /></quote>',
    quote,
  );
  const repeated = draft(rows, quote, (author) => {
    author.markProperty("a", "price", { path: "price" });
    const region = author.nameRegion("a", "b");
    const use = author.insertUse(ROOT_ID, 1, region);
    author.setAnswer([use], "price", 9);
  });
  const [use = ""] = uses(repeated);
  expect(shown(projectTemplate(repeated, quote), quote)).toBe(
    `<quote id="q" client="Ada"><row id="a" key="k" price="2" unit="hour" /><row id="b" after="k" price="3" unit="day" /><row id="${use}/a" key="${use}/k" price="9" unit="hour" /><row id="${use}/b" after="${use}/k" price="3" unit="day" /></quote>`,
  );
  const [region = ""] = ids(repeated, "templateRegion");
  expect(
    sites(() => draft(repeated, quote, (author) => author.insertUse(region, 0, region), "r")),
  ).toEqual(["r0"]);

  const prose = open(
    '<contract id="c"><p id="intro">Intro</p><p id="body">Body</p></contract>',
    contract,
  );
  const slot = draft(prose, contract, (author) => {
    author.markContent("body", "body", "clause");
    author.insertUse(ROOT_ID, 1, author.nameRegion("intro", "new0"));
  });
  expect(inputs(slot, contract)).toEqual({ clause: "answered" });
  expect(shown(projectTemplate(slot, contract), contract)).toContain('<p id="body">Body</p>');
  const [slotUse = ""] = uses(slot);
  expect(inputs(slot, contract, [slotUse])).toEqual({ clause: "unanswered" });
  const wrong = draft(slot, contract, (_author, builder) => {
    builder.insertNode(slotUse, 0, {
      id: "bad",
      tag: "templateAnswer",
      props: { path: "clause" },
      children: ["loose text"],
    });
  });
  // The host accepts only elements here, and the projection has to satisfy it.
  expect(() => projectTemplate(wrong, contract)).toThrow("does not accept text");
});

test("T03 Removing the last use reports the answer until it is cleared", () => {
  const base = open('<contract id="c"><p id="p">Due in 30 days</p></contract>', contract);
  const marked = draft(base, contract, (author) =>
    author.markText({ run: run(base, "p"), from: 7, to: 9 }, { path: "days", type: "integer" }),
  );
  const bare = draft(marked, contract, (_author, builder) => builder.deleteNode("p"));
  const unused = projectTemplate(bare, contract).scopes[0]?.unused ?? [];
  expect(unused).toHaveLength(1);
  const cleared = draft(bare, contract, (author) => author.setAnswer([], "days", undefined));
  expect(save(cleared, contract)).toBe('<contract id="c" />');
});
