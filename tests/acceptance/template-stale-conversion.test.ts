import { expect, test } from "bun:test";
import {
  captureActionGuards,
  contentReads,
  copyMatch,
  createAllocator,
  expandUse,
  linkMatch,
  matchTemplates,
  projectTemplate,
  proposeRepairs,
  repairMatch,
  ROOT_ID,
} from "../../src/index.ts";
import type { ChangeBuilder, Table, TemplateMatch } from "../../src/index.ts";
import { contract, draft, ids, open, room, run, shown, sites } from "../support/templates.ts";

const doc = (...parts: string[]): Table =>
  open(`<contract id="c">${parts.join("")}</contract>`, contract);
const view = (table: Table): string => shown(projectTemplate(table, contract), contract);
const due = '<p id="rp">Due in <templateVariable id="rv" path="days" type="integer" /> days</p>';
const region = (content: string): string => `<templateRegion id="r">${content}</templateRegion>`;
const definitions = [{ id: "r", region: "r" }];

function only(table: Table, within = ROOT_ID): TemplateMatch {
  const { matches } = matchTemplates(table, contract, definitions, { within });
  const [match] = matches;
  if (match === undefined || matches.length > 1) throw new Error(`${matches.length} matches`);
  return match;
}

type Edit = (builder: ChangeBuilder) => unknown;
const added = { id: "new", tag: "p", children: ["Important"] };

/** The guarded edit of the first person reaches the authority after the other's. */
function behind(
  table: Table,
  rows: readonly string[],
  alice: Edit,
  bob: Edit,
  names: readonly [string, string] = ["alice", "bob"],
) {
  const { authority, join } = room(table, contract);
  const [first, second] = [join(names[0]), join(names[1])];
  first.client.transact((builder) => void alice(builder), {
    policy: "test.convert/1",
    guards: captureActionGuards(table, contentReads(table, contract, rows)),
  });
  second.client.transact((builder) => void bob(builder));
  expect(second.submit().outcome).toBe("applied");
  const current = authority.getTable();
  // A direct conflict is already refused by that person's own client.
  const refused =
    first.client.getStatus().retained.length > 0 || first.submit().outcome !== "applied";
  if (refused) expect(authority.getTable()).toBe(current);
  return { refused, table: authority.getTable() };
}

const accept = { link: linkMatch, copy: copyMatch };

test("T05 T06 A conversion is refused after a change inside its span and only then", () => {
  const table = doc(
    region(`${due}<p id="rs">Sign</p>`),
    '<p id="a">Due in 30 days</p><p id="b">Sign</p><p id="z">Other</p>',
  );
  const match = only(table);
  const rows = [...match.rows, "r"];
  const inside: Record<string, Edit> = {
    insert: (builder) => builder.insertNode(ROOT_ID, 2, added),
    move: (builder) => builder.moveNode("z", ROOT_ID, 2),
    host: (builder) => builder.set("rp", "color", "blue"),
    content: (builder) => builder.set("b", "color", "blue"),
    words: (builder) => builder.textReplace(run(table, "rs"), 0, 4, "Seal"),
  };
  const outside: Record<string, Edit> = {
    front: (builder) => builder.insertNode(ROOT_ID, 0, added),
    betweenRegionAndMatch: (builder) => builder.insertNode(ROOT_ID, 1, added),
    behind: (builder) => builder.insertNode(ROOT_ID, 3, added),
    other: (builder) => builder.set("z", "color", "blue"),
  };
  for (const convert of Object.values(accept)) {
    const apply: Edit = (builder) => convert(builder, contract, createAllocator("k"), match);
    for (const edit of Object.values(inside)) {
      const result = behind(table, rows, apply, edit);
      expect(result.refused).toBe(true);
      // The same change is refused before anything is sent.
      const changed = draft(table, contract, (_author, builder) => void edit(builder));
      expect(
        sites(() => draft(changed, contract, (_author, builder) => void apply(builder))),
      ).toEqual(["a"]);
    }
    for (const edit of Object.values(outside)) {
      const result = behind(table, rows, apply, edit);
      expect(result.refused).toBe(false);
      const changed = draft(table, contract, (_author, builder) => void edit(builder));
      const converted = draft(changed, contract, (_author, builder) => void apply(builder));
      expect(view(converted)).toBe(view(result.table));
      const text = view(changed).replaceAll(/ id="[^"]*"/g, "");
      expect(view(converted).replaceAll(/ id="[^"]*"/g, "")).toBe(text);
    }
  }
  const { table: kept } = behind(
    table,
    rows,
    (builder) => linkMatch(builder, contract, createAllocator("k"), match),
    (builder) => builder.insertNode(ROOT_ID, 2, added),
  );
  expect(kept.get(ROOT_ID)?.children).toEqual(["r", "a", "new", "b", "z"]);
});

test("T06 Fixed words that change the same way on both sides need a new preview", () => {
  const table = doc(region(due), '<p id="a">Due in 30 days</p>');
  const match = only(table);
  const both: Edit[] = [
    (builder) => ["rp", "a"].forEach((id) => builder.textReplace(run(table, id), 0, 3, "Pay")),
    (builder) => ["rp", "a"].forEach((id) => builder.set(id, "color", "blue")),
  ];
  for (const edit of both) {
    const changed = draft(table, contract, (_author, builder) => void edit(builder));
    for (const convert of Object.values(accept))
      expect(
        sites(() =>
          draft(changed, contract, (_author, builder) => {
            convert(builder, contract, createAllocator("k"), match);
          }),
        ),
      ).toEqual(["a"]);
    const fresh = draft(changed, contract, (_author, builder) => {
      linkMatch(builder, contract, createAllocator("k"), only(changed));
    });
    expect(ids(fresh, "templateUse")).toHaveLength(1);
  }
});

test("T06 An element inserted into a matched phrase refuses the conversion", () => {
  const phrase = '<em>Due</em> in <templateVariable id="rv" path="days" type="integer" /> days';
  const table = doc(
    `<p id="h">[${region(phrase)}]</p>`,
    '<p id="a">Note: <em>Due</em> in 30 days <em>net</em></p>',
  );
  const match = only(table, "a");
  const link: Edit = (builder) => linkMatch(builder, contract, createAllocator("k"), match);
  const insert = (index: number) =>
    behind(table, [...match.rows, "r"], link, (builder) =>
      builder.insertNode("a", index, { tag: "em", children: ["!"] }),
    );
  expect(insert(2).refused).toBe(true);
  expect(insert(4).refused).toBe(false);
});

test("T06 A stored binding between matched rows does not hide an insertion", () => {
  const table = doc(
    region(`${due}<p id="rs">Sign</p>`),
    '<p id="a">Due in 30 days</p>',
    '<templateBinding id="tb" element="d" property="label" path="own" /><templateAnswer id="ta" path="own">x</templateAnswer>',
    '<p id="b">Sign</p><deadline id="d" days="1" />',
  );
  const match = only(table);
  const edit: Edit = (builder) => builder.set("a", "color", "blue");
  const reads = contentReads(table, contract, [...match.rows, "r"]);
  expect(reads.filter(({ next }) => next === true).map(({ node }) => node)).toEqual([
    "a",
    "tb",
    "ta",
  ]);
  expect(
    behind(table, [...match.rows, "r"], edit, (b) => b.insertNode(ROOT_ID, 3, added)).refused,
  ).toBe(true);
});

test("T06 Repairs and expansions are refused after the same changes", () => {
  const table = doc(
    region(`${due}<p id="rs">Sign</p><p id="re">End</p>`),
    '<p id="a">Due in 30 days</p><p id="b">Sgn</p><p id="e">End</p>',
    '<templateUse id="u" region="r"><templateAnswer id="x" path="days" value="3" /></templateUse>',
  );
  const { repairs } = proposeRepairs(table, contract, definitions, {
    at: { parent: ROOT_ID, index: 1 },
  });
  const [repair] = repairs;
  if (repair === undefined) throw new Error("expected a repair");
  const mend: Edit = (builder) => repairMatch(builder, contract, createAllocator("n"), repair);
  const insert: Edit = (builder) => builder.insertNode(ROOT_ID, 2, added);
  const color: Edit = (builder) => builder.set("rp", "color", "blue");
  for (const edit of [insert, color]) {
    expect(behind(table, [...repair.rows, "r"], mend, edit).refused).toBe(true);
    const changed = draft(table, contract, (_author, builder) => void edit(builder));
    expect(sites(() => draft(changed, contract, (_author, builder) => void mend(builder)))).toEqual(
      ["a"],
    );
  }
  const front: Edit = (builder) => builder.insertNode(ROOT_ID, 0, added);
  expect(behind(table, [...repair.rows, "r"], mend, front).refused).toBe(false);
  const expand: Edit = (builder) => expandUse(builder, contract, createAllocator("e"), "u");
  expect(behind(table, ["u"], expand, color).refused).toBe(true);
  expect(behind(table, ["u"], expand, front).refused).toBe(false);
});

test("T06 Content added right beside a match stays on its side, whoever adds it", () => {
  const paragraphs = {
    one: { template: due, content: '<p id="a">Due in 30 days</p>' },
    several: {
      template: `${due}<p id="rs">Sign</p>`,
      content: '<p id="a">Due in 30 days</p><p id="b">Sign</p>',
    },
  };
  for (const [size, { template, content }] of Object.entries(paragraphs))
    for (const names of [
      ["alice", "bob"],
      ["bob", "alice"],
    ] as const) {
      const table = doc(region(template), '<p id="y">First</p>', content, '<p id="z">Last</p>');
      const match = only(table);
      const rows = [...match.rows, "r"];
      const link: Edit = (builder) => linkMatch(builder, contract, createAllocator("k"), match);
      const beside = (index: number) =>
        behind(table, rows, link, (builder) => builder.insertNode(ROOT_ID, index, added), names);
      const front = beside(2);
      expect(front.table.get(ROOT_ID)?.children).toEqual(["r", "y", "new", "k0", "z"]);
      const back = beside(2 + match.rows.length);
      // One element leaves no place inside the match, so its place cannot be settled.
      expect(back.refused).toBe(size === "one");
      if (!back.refused)
        expect(back.table.get(ROOT_ID)?.children).toEqual(["r", "y", "k0", "new", "z"]);
      const linked = draft(table, contract, (_author, builder) => void link(builder));
      for (const index of [2, 3]) {
        const expand: Edit = (builder) => expandUse(builder, contract, createAllocator("e"), "k0");
        const insert: Edit = (builder) => builder.insertNode(ROOT_ID, index, added);
        expect(behind(linked, ["k0"], expand, insert, names).refused).toBe(true);
      }
    }
});
