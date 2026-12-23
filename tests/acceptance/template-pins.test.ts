import { expect, test } from "bun:test";
import {
  ChangeBuilder,
  captureActionGuards,
  contentReads,
  PinAuthor,
  ROOT_ID,
  createAllocator,
  editsOnlyAnswers,
  linkMatch,
  listPins,
  matchTemplates,
  planTemplateRename,
  previewTemplateImpact,
  projectTemplate,
  readStructure,
  resolveStructures,
  schemaValidator,
  templateValidator,
} from "../../src/index.ts";
import type { StructureLookup, StructureRead, Table } from "../../src/index.ts";
import { ensureFreshBuild, root } from "../support/built.ts";
import { failure, library, reuse } from "../support/pins.ts";
import {
  contract,
  draft as stage,
  ids,
  inputs,
  open,
  reopened,
  room,
  save,
  shown,
  sites,
} from "../support/templates.ts";

const show = (table: Table): string => shown(projectTemplate(table, contract), contract);

let steps = 0;
/** Stage an edit with IDs of its own, so that one test can stage several in a row. */
const draft: typeof stage = (table, schema, edit, prefix = `x${++steps}-`) =>
  stage(table, schema, edit, prefix);

/** The type of `terms.days` comes from a paragraph outside, and the answer is 30. */
const terms = open(
  `<contract id="c">
    <templateRegion id="r" name="payment"><p id="p">Due in <templateVariable id="v" path="terms.days" /> days, <templateVariable id="g" path="tone"><script type="application/json">{"contract":{"default":"please"}}</script></templateVariable></p></templateRegion>
    <deadline id="d" /><templateBinding id="b" element="d" property="days" path="terms.days" />
    <templateAnswer id="a" path="terms.days" value="30" />
  </contract>`,
  contract,
);
const blank = open('<contract id="n"><p id="q">Annex</p></contract>', contract);

async function twoUses() {
  const source = library(terms, contract);
  const pin = source.pin("r");
  const { table } = await reuse(blank, contract, source.as(true), [pin], (author) => {
    author.insertUse(ROOT_ID, 1, pin);
    author.insertUse(ROOT_ID, 2, pin);
  });
  const [first = "", second = ""] = ids(table, "templateUse");
  return { source, pin, table, first, second };
}

const statuses = (table: Table, reads?: Parameters<typeof listPins>[1]): string[] =>
  listPins(table, reads).map(({ status }) => status);

const as =
  (read: StructureRead): StructureLookup =>
  () =>
    Promise.resolve(read);

test("T02 Two uses of a pinned region keep their own answers while its source changes", async () => {
  const { source, pin, table, first, second } = await twoUses();
  expect(schemaValidator(contract.stored)(table, [], blank)).toBeNull();
  const [stored] = listPins(table);
  expect(stored).toMatchObject({ reference: pin, uses: [first, second], status: "unread" });
  // The source's answer stays there. Its type and its default come along.
  expect(save(table, contract)).not.toContain("30");
  for (const use of [first, second])
    expect(inputs(table, contract, [use])).toEqual({
      "terms.days": "unanswered",
      tone: ["default", "please"],
    });
  const filled = draft(table, contract, (author) =>
    author
      .setAnswer([first], "terms.days", 45)
      .setAnswer([second], "terms.days", 60)
      .setAnswer([second], "tone", "at once"),
  );
  expect(show(filled)).toContain("Due in 45 days, please");
  expect(show(filled)).toContain("Due in 60 days, at once");

  const editor = source.join("editor");
  editor.edit((author, builder) => {
    const [run = ""] = builder.read("p")?.children ?? [];
    builder.textReplace(run, 0, 3, "Payable");
    author.setAnswer([], "terms.days", 31);
  });
  expect(editor.submit().outcome).toBe("applied");
  for (const copy of reopened(filled, contract)) {
    // Opening needs no lookup, and the source did not reach this document.
    expect(show(copy)).toBe(show(filled));
    expect(statuses(copy)).toEqual(["unread"]);
    expect(statuses(copy, await resolveStructures(copy, source.as(true)))).toEqual(["verified"]);
  }

  // Preview the newer revision for one use only.
  const next = source.pin("r");
  expect(next.revision).toBe(pin.revision + 1);
  const { table: advanced, reads } = await reuse(
    filled,
    contract,
    source.as(true),
    [next],
    (author) => author.selectRevision(first, next),
  );
  expect(show(advanced)).toContain("Payable in 45 days, please");
  expect(show(advanced)).toContain("Due in 60 days, at once");
  expect(previewTemplateImpact(filled, advanced, contract)).toEqual([
    { instance: [first], change: "changed" },
    { instance: [second], change: "unchanged" },
  ]);
  expect(statuses(advanced, reads)).toEqual(["verified", "verified"]);
  // The last use of the old revision takes its stored region with it.
  const both = await reuse(advanced, contract, source.as(true), [next], (author) =>
    author.selectRevision(second, next),
  );
  expect(listPins(both.table).map(({ uses }) => uses)).toEqual([[first, second]]);
  expect(show(both.table)).toContain("Payable in 60 days, at once");
});

test("T02 A missing, deleted, unreachable or private source leaves saved uses intact", async () => {
  const { source, pin, table, first } = await twoUses();
  const editor = source.join("editor");
  editor.edit((_author, builder) => builder.deleteNode("r"));
  expect(editor.submit().outcome).toBe("applied");
  const gone = source.pin("r");
  const future = source.pin("r", 99);
  const lookup = source.as(true);
  const visitor = source.as(false);
  for (const [reference, read, reason] of [
    [gone, lookup, "missing"],
    [future, lookup, "missing"],
    [source.pin("p"), lookup, "missing"],
    [{ ...pin, field: "terms.days" }, lookup, "missing"],
    [{ ...gone, document: "other" }, lookup, "missing"],
    [gone, visitor, "denied"],
    [gone, as({ status: "unreachable" }), "unreachable"],
  ] as const)
    expect(
      await failure(
        reuse(table, contract, read, [reference], (author) => {
          author.insertUse(ROOT_ID, 0, reference);
        }),
      ),
    ).toContain(reason);
  for (const next of [gone, future])
    expect(
      await failure(
        reuse(table, contract, lookup, [next], (author) => author.selectRevision(first, next)),
      ),
    ).toContain("missing");
  // Without a lookup result nothing is guessed.
  const author = new PinAuthor(
    new ChangeBuilder(table, { replica: "r", seq: 1 }),
    contract,
    createAllocator("z"),
    new Map(),
  );
  expect(() => author.insertUse(ROOT_ID, 0, pin)).toThrow("unread");

  // The old revision can still be recovered. A denied reader keeps the document they can read.
  const [copy = table] = reopened(table, contract);
  expect(statuses(copy, await resolveStructures(copy, lookup))).toEqual(["verified"]);
  for (const status of ["denied", "missing", "unreachable"] as const) {
    expect(statuses(copy, await resolveStructures(copy, as({ status })))).toEqual([status]);
    expect(show(copy)).toBe(show(table));
  }
  const other = readStructure(terms, contract, pin);
  if (other.status !== "read") throw new Error("expected a structure");
  const altered = await resolveStructures(copy, as({ ...other, digest: "0" }));
  expect(statuses(copy, altered)).toEqual(["altered"]);
  expect(
    await failure(
      reuse(blank, contract, as({ ...other, digest: "0" }), [pin], (pins) => {
        pins.insertUse(ROOT_ID, 0, pin);
      }),
    ),
  ).toContain("digest");
});

test("T02 Only selecting a revision changes pinned content, and fillers cannot do that", async () => {
  const { source, table, first } = await twoUses();
  const [pin] = listPins(table);
  if (pin === undefined) throw new Error("expected a pin");
  const [paragraph = ""] = table.get(pin.region)?.children ?? [];
  const [run = ""] = table.get(paragraph)?.children ?? [];
  const refuse = (edit: (builder: ChangeBuilder) => unknown): string => {
    const builder = new ChangeBuilder(table, { replica: "r", seq: 1 });
    edit(builder);
    return templateValidator(contract)(builder.current(), builder.changes, table) ?? "admitted";
  };
  const answer = { id: "z", tag: "templateAnswer", props: { path: "terms.days", value: "3" } };
  expect(refuse((builder) => builder.textInsert(run, 0, "x"))).toContain("digest");
  expect(refuse((builder) => builder.set(pin.id, "digest", "0"))).toContain("digest");
  expect(refuse((builder) => builder.set(pin.region, "isolated", undefined))).toContain("isolated");
  expect(refuse((builder) => builder.insertNode(pin.region, 0, answer))).toContain("no answers");
  expect(refuse((builder) => builder.deleteNode(pin.id))).toContain("missing region");
  expect(refuse((builder) => builder.moveNode(pin.region, ROOT_ID, 0))).not.toBe("admitted");
  expect(refuse((builder) => builder.insertNode(first, 0, answer))).toBe("admitted");
  expect(
    sites(() => planTemplateRename(table, contract, "terms.days", "period", {}, pin.region)),
  ).toEqual([pin.region]);

  const { authority, join } = room(table, contract, (actor, changes, current) =>
    actor === "editor" ? true : editsOnlyAnswers(changes, current),
  );
  const filler = join("filler");
  filler.edit((author) => author.setAnswer([first], "terms.days", 8));
  expect(filler.submit().outcome).toBe("applied");
  filler.client.transact((builder) => builder.insertNode(pin.region, 0, answer));
  expect(filler.submit().reason).toBe("not authorized");
  const edit = source.join("author");
  edit.edit((_author, builder) => builder.insertNode("p", 0, "Now "));
  edit.submit();
  const next = source.pin("r");
  const reads = await resolveStructures(authority.getTable(), source.as(true), [next]);
  const advance = (actor: ReturnType<typeof join>, name: string) => {
    actor.client.transact((builder) =>
      new PinAuthor(builder, contract, createAllocator(name), reads).selectRevision(first, next),
    );
    return actor.submit().outcome;
  };
  expect(advance(filler, "f")).toBe("rejected");
  const editor = join("editor");
  expect(advance(editor, "e")).toBe("applied");
  expect(show(authority.getTable())).toContain("Now Due in 8 days");

  // Undo returns to the earlier revision and keeps an answer given meanwhile.
  filler.edit((author) => author.setAnswer([first], "terms.days", 9));
  expect(filler.submit().outcome).toBe("applied");
  expect(editor.client.undo().status).toBe("requested");
  expect(editor.submit().outcome).toBe("applied");
  expect(show(authority.getTable())).toContain(">Due in 9 days");
  expect(editor.client.redo().status).toBe("requested");
  expect(editor.submit().outcome).toBe("applied");
  expect(show(authority.getTable())).toContain("Now Due in 9 days");
});

test("T02 Creating a use is one undo step, also after its only old revision was dropped", async () => {
  const source = library(terms, contract);
  const pin = source.pin("r");
  const { authority, join } = room(blank, contract);
  const editor = join("editor");
  const reads = await resolveStructures(blank, source.as(true), [pin]);
  let use = "";
  editor.client.transact((builder) => {
    use = new PinAuthor(builder, contract, createAllocator("e"), reads).insertUse(ROOT_ID, 0, pin);
  });
  expect(editor.submit().outcome).toBe("applied");
  const before = save(authority.getTable(), contract);
  const other = source.join("author");
  other.edit((_author, builder) => builder.insertNode("p", 0, "Now "));
  other.submit();
  const next = source.pin("r");
  const later = await resolveStructures(authority.getTable(), source.as(true), [next]);
  editor.client.transact((builder) =>
    new PinAuthor(builder, contract, createAllocator("n"), later).selectRevision(use, next),
  );
  expect(editor.submit().outcome).toBe("applied");
  expect(listPins(authority.getTable())).toHaveLength(1);
  editor.client.undo();
  expect(editor.submit().outcome).toBe("applied");
  expect(save(authority.getTable(), contract)).toBe(before);
  editor.client.undo();
  expect(editor.submit().outcome).toBe("applied");
  expect(save(authority.getTable(), contract)).toBe(save(blank, contract));
});

test("T02 Answers that a revision no longer fits are refused or kept as unused", async () => {
  const { source, table, first } = await twoUses();
  const filled = draft(table, contract, (author) =>
    author.setAnswer([first], "terms.days", 45).setAnswer([first], "tone", "now"),
  );
  const editor = source.join("editor");
  editor.edit((_author, builder) => {
    builder.set("v", "contract", { maximum: 40 });
    builder.deleteNode("g");
  });
  expect(editor.submit().outcome).toBe("applied");
  const next = source.pin("r");
  const advance = (from: Table) =>
    reuse(from, contract, source.as(true), [next], (author) => author.selectRevision(first, next));
  expect(await failure(advance(filled))).toContain("terms.days");
  const { table: done } = await advance(
    draft(filled, contract, (author) => author.setAnswer([first], "terms.days", 40)),
  );
  const scope = projectTemplate(done, contract).scopes.find(
    ({ instance }) => instance[0] === first,
  );
  expect(scope?.unused.map((id) => done.get(id)?.props["path"])).toEqual(["tone"]);
});

test("T02 Isolated regions carry their own pins when sealed, copied or detached", async () => {
  const { source, pin, table, first, second } = await twoUses();
  const named = draft(table, contract, (author) => author.nameRegion(first, first, "annex"));
  const region = named.get(first)?.parentId ?? "";
  const sealed = draft(named, contract, (author) => author.isolateRegion(region), "s");
  // The two uses shared one stored region. The sealed one now has a copy with IDs of its own.
  const words = (from: Table): string => show(from).replace(/ id="[^"]*"/g, "");
  expect(words(sealed)).toBe(words(named));
  expect(listPins(sealed).map(({ uses }) => uses.length)).toEqual([1, 1]);
  const alone = draft(sealed, contract, (_author, builder) => {
    const [mine] = listPins(sealed).filter(({ uses }) => uses.includes(second));
    builder.deleteNode(second);
    builder.deleteNode(mine?.id ?? "");
  });
  for (const from of [sealed, alone]) {
    const copied = draft(blank, contract, (author) => author.copyRegion(from, region, ROOT_ID, 0));
    expect(listPins(copied)).toMatchObject([{ reference: pin, status: "unread" }]);
    expect(show(copied)).toContain("Due in ");
  }
  // A new use inside the sealed region gets its region beside it.
  const inside = await reuse(blank, contract, source.as(true), [pin], (author, builder) => {
    builder.insertNode(ROOT_ID, 0, { id: "iso", tag: "templateRegion", props: { isolated: true } });
    author.insertUse("iso", 0, pin);
  });
  expect(inside.table.get(listPins(inside.table)[0]?.id ?? "")?.parentId).toBe("iso");

  // An independent copy of the pinned region can be edited. The pin stays as it was.
  const [stored] = listPins(table);
  const free = draft(table, contract, (author, builder) => {
    const id = author.copyRegion(table, stored?.region ?? "", ROOT_ID, 0);
    builder.insertNode(builder.read(id)?.children[0] ?? "", 0, "Note: ");
  });
  expect(show(free)).toContain("Note: Due in ");
  expect(listPins(free)).toEqual(listPins(table));
});

test("T02 A pinned input can share a variable, and matching text can become a use", async () => {
  const { table, first, second } = await twoUses();
  const linked = draft(table, contract, (author, builder) => {
    author.connect(first, "terms.days", "period");
    author.setAnswer([], "period", 21);
    builder.insertNode(ROOT_ID, 0, {
      id: "plain",
      tag: "p",
      props: {},
      children: ["Due in 14 days, please"],
    });
  });
  expect(show(linked)).toContain("Due in 21 days");
  const [pin] = listPins(linked);
  const { matches } = matchTemplates(
    linked,
    contract,
    [{ id: "terms", region: pin?.region ?? "" }],
    { within: ROOT_ID },
  );
  // The stored region itself is not content of this document.
  expect(matches.map(({ start }) => start)).toEqual([{ parent: ROOT_ID, index: 0 }]);
  const [match] = matches;
  if (match === undefined) throw new Error("expected a match");
  const builder = new ChangeBuilder(linked, { replica: "r", seq: 1 });
  const { id } = linkMatch(builder, contract, createAllocator("match"), match);
  const converted = builder.current();
  expect(listPins(converted)[0]?.uses).toEqual([first, second, id]);
  expect(inputs(converted, contract, [id])).toMatchObject({ "terms.days": ["answered", 14] });
});

test("T02 Existing content converts into a use of a region from another document", async () => {
  const source = library(terms, contract);
  const pin = source.pin("r");
  const target = open(
    '<contract id="n"><p id="q">Due in 14 days, please</p><p id="z">End</p></contract>',
    contract,
  );
  const { authority, join } = room(target, contract);
  const editor = join("editor");
  const reads = await resolveStructures(target, source.as(true), [pin]);
  editor.client.transact(
    (builder) => {
      const newId = createAllocator("e");
      const region = new PinAuthor(builder, contract, newId, reads).addRegion(ROOT_ID, pin);
      const { matches } = matchTemplates(builder.current(), contract, [{ id: "terms", region }], {
        within: ROOT_ID,
      });
      const [match] = matches;
      if (match === undefined) throw new Error("expected a match");
      expect(match.values).toMatchObject({ terms: { days: 14 } });
      linkMatch(builder, contract, newId, match);
    },
    {
      policy: "example.link/1",
      guards: captureActionGuards(target, contentReads(target, contract, ["q"])),
    },
  );
  expect(editor.submit().outcome).toBe("applied");
  const table = authority.getTable();
  expect(listPins(table)).toMatchObject([{ reference: pin, uses: ids(table, "templateUse") }]);
  expect(show(table)).toContain("Due in 14 days, please");
  // One undo step removes the use and its region again.
  editor.client.undo();
  expect(editor.submit().outcome).toBe("applied");
  expect(save(authority.getTable(), contract)).toBe(save(target, contract));
});

test("T02 The built package reuses a pinned region between independent authorities", () => {
  ensureFreshBuild();
  const result = Bun.spawnSync(["node", "examples/pinned-regions.mjs"], { cwd: root });
  expect(result.stderr.toString()).toBe("");
  expect(result.stdout.toString()).toContain("PINNED_REGIONS_OK");
}, 60_000);
