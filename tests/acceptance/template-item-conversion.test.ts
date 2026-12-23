import { expect, test } from "bun:test";
import {
  CollectionAuthor,
  ROOT_ID,
  captureActionGuards,
  contentReads,
  createAllocator,
  linkMatch,
  projectTemplate,
} from "../../src/index.ts";
import type { Table } from "../../src/index.ts";
import { ensureFreshBuild, root } from "../support/built.ts";
import { plan } from "../support/collections.ts";
import {
  contract,
  draft,
  ids,
  open,
  reopened,
  room,
  run,
  shown,
  sites,
} from "../support/templates.ts";
import {
  accept,
  acceptCopy,
  binding,
  find,
  input,
  read,
  repeat,
  single,
  variable,
} from "../support/variants.ts";

const region = (content: string): string => `<templateRegion id="r">${content}</templateRegion>`;
const doc = (...content: string[]): Table =>
  open(`<contract id="c">${content.join("")}</contract>`, contract);
const lines = region(
  repeat("m", "lines", `<p id="p">${variable("v", "voice")} — ${variable("w", "text")}</p>`),
);
const talk =
  '<p id="a">ALICE — Wait.</p><p id="b">BOB — Why?</p><p id="d">He sits down.</p><p id="e">ALICE — Listen.</p>';

/** Answers of every item of a collection, in stored order. */
const items = (table: Table, instance: readonly string[], path: string) => {
  const { scopes } = projectTemplate(table, contract);
  const at = (address: readonly string[]) =>
    scopes.find((scope) => scope.instance.join("/") === address.join("/"));
  const found = at(instance)?.inputs.find((candidate) => candidate.path === path)?.items ?? [];
  return found.map((item) =>
    Object.fromEntries(
      at([...instance, item])?.inputs.map(({ path: name, value }) => [name, value]) ?? [],
    ),
  );
};

test("T05 Accepting repeated lines stores one ordered collection and shows the same document", () => {
  const table = doc(lines, talk);
  const [first] = find(table, contract).matches;
  if (first === undefined) throw new Error("expected a match");
  const linked = accept(table, contract, first);
  expect(ids(linked, "templateCollection")).toHaveLength(1);
  const spoken = [
    { voice: "ALICE", text: "Wait." },
    { voice: "BOB", text: "Why?" },
  ];
  expect(items(linked, ["k0"], "lines")).toEqual(spoken);
  for (const again of reopened(linked, contract))
    expect(items(again, ["k0"], "lines")).toEqual(spoken);
  // The later run is untouched and can be accepted as well.
  const rest = single(linked, contract, {}, { within: ROOT_ID, from: 2 });
  expect(rest.values).toEqual({ lines: [{ voice: "ALICE", text: "Listen." }] });
});

test("T05 Lines of one document are stored as items of a copy of a template from another", () => {
  const library = doc(lines);
  const script = doc(talk);
  const [first] = find(script, contract, { table: library }).matches;
  if (first === undefined) throw new Error("expected a match");
  const copied = acceptCopy(script, contract, first);
  expect(items(copied, ["k0"], "lines")).toEqual([
    { voice: "ALICE", text: "Wait." },
    { voice: "BOB", text: "Why?" },
  ]);
  // Items are ordinary ones, so an author can go on with them.
  const longer = draft(copied, contract, (_author, builder) => {
    new CollectionAuthor(builder, contract, createAllocator("q")).insertItem(["k0"], "lines", 2, {
      voice: "BOB",
      text: "Sorry.",
    });
  });
  expect(shown(projectTemplate(longer, contract), contract)).toContain("BOB — Sorry.");
});

test("T05 Words of several items that share one text run become separate answers", () => {
  const table = doc(
    region(`<p id="p">For ${repeat("m", "names", `${variable("v", "name")}, `)}and others</p>`),
    '<p id="a">For Ada, Bo, and others</p>',
  );
  const match = find(table, contract).matches.find(
    (candidate) => input(candidate, "names").items.length === 2,
  );
  if (match === undefined) throw new Error("expected a match");
  expect(items(accept(table, contract, match), ["k0"], "names")).toEqual([
    { name: "Ada" },
    { name: "Bo" },
  ]);
});

test("T05 An empty list is stored as an empty collection, not as an open question", () => {
  const table = doc(
    region(
      `<p id="p">Open points</p>${repeat("m", "points", `<p id="q">${variable("v", "text")}.</p>`)}<p id="s">End</p>`,
    ),
    '<p id="a">Open points</p><p id="b">End</p>',
  );
  const linked = accept(table, contract, single(table, contract));
  const [collection = ""] = ids(linked, "templateCollection");
  expect(linked.get(collection)?.children).toEqual([]);
  expect(items(linked, ["k0"], "points")).toEqual([]);
});

test("T05 Nested collections and content with its elements move into the items", () => {
  const table = doc(
    region(
      repeat(
        "m",
        "scenes",
        `<p id="p"><em>${variable("v", "title")}</em></p>${repeat("n", "lines", `<p id="q">${variable("w", "voice")}: ${variable("x", "text", "content")}</p>`)}`,
      ),
    ),
    '<p id="a"><em>One</em></p><p id="b">AL: Hi <em>you</em></p><p id="d">BO: Ho</p><p id="e"><em>Two</em></p>',
  );
  const linked = accept(table, contract, single(table, contract));
  const [scenes = ""] = ids(linked, "templateUse").flatMap(
    (use) => linked.get(use)?.children ?? [],
  );
  const [one = "", two = ""] = linked.get(scenes)?.children ?? [];
  expect(items(linked, ["k0"], "scenes").map(({ title }) => title)).toEqual(["One", "Two"]);
  expect(items(linked, ["k0", one], "lines").map(({ voice }) => voice)).toEqual(["AL", "BO"]);
  expect(items(linked, ["k0", two], "lines")).toEqual([]);
});

const shared = (own: string, field: string, note = ""): Table =>
  open(
    `<plan id="doc">${region(repeat("m", "rows", `<p id="p">${variable("v", "title")}!${note}</p>`))}${repeat("n", "offers", `<p id="q">${own}!</p>`)}<p id="s">Unrelated</p>
      <templateCollection id="k" path="offers"><templateItem id="i"><templateAnswer id="x" path="${field}">A</templateAnswer></templateItem><templateItem id="j"><templateAnswer id="y" path="${field}">B</templateAnswer></templateItem></templateCollection></plan>`,
    plan,
  );

test("T05 Content that a collection already shows is connected to it, with the same items", () => {
  const table = shared(variable("o", "title"), "title");
  const match = single(table, plan);
  const rows = input(match, "rows");
  expect(rows).toMatchObject({
    state: "current",
    variables: [{ instance: [], path: "offers", site: "n" }],
    items: [{ item: "i" }, { item: "j" }],
  });
  const linked = accept(table, plan, match);
  expect(ids(linked, "templateCollection")).toEqual(["k"]);
  expect(ids(linked, "templateConnection")).toHaveLength(1);
  // The template and the document now share the items.
  const added = draft(linked, plan, (_author, builder) => {
    new CollectionAuthor(builder, plan, createAllocator("q")).insertItem([], "offers", 0, {
      title: "New",
    });
  });
  expect(JSON.stringify(projectTemplate(added, plan).root)).toContain('"New!"');
  expect(sites(() => acceptCopy(table, plan, match))).toEqual(["m", "n"]);
});

test("T05 A collection with other fields or stricter rules is not connected", () => {
  const renamed = shared(variable("o", "name"), "name");
  const fields = single(renamed, plan);
  expect(read(fields)).toMatchObject({ rows: ["proposed", [{ title: "A" }, { title: "B" }]] });
  expect(sites(() => accept(renamed, plan, fields))).toEqual(["n"]);
  const strict =
    '<templateVariable id="o" path="title"><script type="application/json">{"contract":{"maxLength":3}}</script></templateVariable>';
  const table = shared(strict, "title");
  expect(sites(() => accept(table, plan, single(table, plan)))).toEqual(["o"]);
});

test("T05 A new item cannot stay connected to a variable of the document", () => {
  const table = doc(
    lines,
    `<p id="a">${variable("o", "hero")} — Wait.</p><templateAnswer id="x" path="hero">ALICE</templateAnswer>`,
  );
  const match = single(table, contract);
  const [line] = input(match, "lines").items;
  expect(line && read(line)).toEqual({
    voice: ["current", "ALICE"],
    text: ["proposed", "Wait."],
  });
  expect(sites(() => accept(table, contract, match))).toEqual(["o"]);
});

test("T05 Rows in doubt are not converted before their order is trusted", () => {
  const table = open(
    `<plan id="doc">${region(`<prices id="t">${repeat("m", "rows", `<price id="p" amount="0" />${binding("b", "p", "label", "name")}`)}</prices><schedule id="s">${repeat("n", "rows", `<delivery id="d">${variable("v", "month")}</delivery>`)}</schedule>`)}<prices id="t2"><price id="x0" label="A" amount="0" /><price id="x1" label="B" amount="0" /></prices><schedule id="s2"><delivery id="y0">April</delivery><delivery id="y1">May</delivery></schedule></plan>`,
    plan,
  );
  const doubtful = single(table, plan);
  expect(doubtful.fit).toBe("exact");
  expect(sites(() => accept(table, plan, doubtful))).toEqual(["y0", "y1"]);
  const linked = accept(table, plan, single(table, plan, { inOrder: ["rows"] }));
  expect(ids(linked, "templateItem")).toHaveLength(2);
});

test("T05 Accepting repeated lines is one undoable step that guards the lines it read", () => {
  const convert = (interfere: boolean) => {
    const table = doc(lines, talk);
    const { authority, join } = room(table, contract);
    const [ada, bo] = [join("ada"), join("bo")];
    const [match] = find(table, contract).matches;
    if (match === undefined) throw new Error("expected a match");
    const reads = contentReads(table, contract, [...match.rows, "r"]);
    const step = ada.client.transact(
      (builder) => {
        linkMatch(builder, contract, createAllocator("k"), match);
      },
      { policy: "example.link/1", guards: captureActionGuards(table, reads) },
    );
    if (interfere) {
      bo.client.transact((builder) => builder.textInsert(run(table, "b"), 0, "Old "));
      bo.submit();
    }
    const { outcome } = ada.submit();
    return { table, authority, ada, step, outcome };
  };
  const { table, authority, ada, step, outcome } = convert(false);
  expect(outcome).toBe("applied");
  expect(ids(authority.getTable(), "templateItem")).toHaveLength(2);
  if (step.status !== "applied") throw new Error("expected an applied step");
  ada.client.undo(step.group);
  ada.submit();
  expect(ids(authority.getTable(), "templateItem")).toEqual([]);
  const view = (at: Table) => shown(projectTemplate(at, contract), contract);
  expect(view(authority.getTable())).toBe(view(table));
  // A line that somebody edits meanwhile refuses the request instead of storing the old words.
  const late = convert(true);
  expect(late.outcome).toBe("rejected");
  expect(ids(late.authority.getTable(), "templateItem")).toEqual([]);
});

test("T05 A match of repeated lines is found again after unrelated edits and not after its own", () => {
  const table = doc(lines, talk);
  const [match] = find(table, contract).matches;
  if (match === undefined) throw new Error("expected a match");
  const moved = draft(table, contract, (_author, builder) => {
    builder.insertNode(ROOT_ID, 0, { id: "z", tag: "p", children: ["Before"] });
  });
  expect(items(accept(moved, contract, match), ["k0"], "lines")).toHaveLength(2);
  const longer = draft(table, contract, (_author, builder) => {
    builder.insertNode(ROOT_ID, 3, { id: "z", tag: "p", children: ["BOB — Now?"] });
  });
  expect(sites(() => accept(longer, contract, match))).toEqual(["a"]);
});

test("T05 The built package pairs the rows of a handwritten offer and accepts them", () => {
  ensureFreshBuild();
  const result = Bun.spawnSync(["node", "examples/template-rows.mjs"], { cwd: root });
  expect(result.stderr.toString()).toBe("");
  expect(result.stdout.toString()).toContain("TEMPLATE_ROWS_OK");
}, 60_000);
