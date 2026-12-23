import { expect, test } from "bun:test";
import {
  ChangeBuilder,
  CollectionAuthor,
  ROOT_ID,
  TemplateAuthor,
  applyChanges,
  createAllocator,
  matchTemplates,
  planTemplateRename,
  projectTemplate,
  readOwner,
  schemaValidator,
} from "../../src/index.ts";
import type { Table } from "../../src/index.ts";
import { createTemplateAdmission } from "../../src/template/admission.ts";
import { arrange, plan, services } from "../support/collections.ts";
import {
  draft,
  ids,
  inputs,
  open,
  reopened,
  room,
  run,
  shown,
  sites,
} from "../support/templates.ts";

const show = (table: Table): string => shown(projectTemplate(table, plan), plan);

/** Shown text of one paragraph per entry, which keeps expectations short. */
const lines = (table: Table): string[] =>
  [...show(table).matchAll(/>([^<>]+)</g)].map(([, line]) => line ?? "");

const itemOf = (table: Table, path: string, position = 0, instance: readonly string[] = []) =>
  projectTemplate(table, plan)
    .scopes.find((scope) => scope.instance.join("/") === instance.join("/"))
    ?.inputs.find((input) => input.path === path)?.items?.[position] ?? "";

test("T04 A path used inside and outside the selection has to be shared or copied", () => {
  const base = draft(
    open('<plan id="doc"><p id="h">Rate EUR</p><p id="p">Ada pays EUR</p></plan>', plan),
    plan,
    (author, builder) => {
      author.markText({ run: run(builder.current(), "h"), from: 5, to: 8 }, { path: "currency" });
      author.markText({ run: run(builder.current(), "p"), from: 9, to: 12 }, { path: "currency" });
      author.markText({ run: run(builder.current(), "p"), from: 0, to: 3 }, { path: "name" });
    },
  );
  const [heading = "", inside = ""] = ids(base, "templateVariable");
  const repeat = (options?: Parameters<CollectionAuthor["repeat"]>[3]) =>
    arrange(base, plan, (author) => {
      author.repeat("p", "p", "people", options);
      author.insertItem([], "people", 1, { name: "Bo" });
    });
  expect(sites(() => repeat())).toEqual([heading, inside].sort());
  expect(sites(() => repeat({ shared: ["other"] }))).toEqual(["c0"]);

  const shared = repeat({ shared: ["currency"] });
  const ada = itemOf(shared, "people");
  const later = draft(shared, plan, (author) => author.setAnswer([], "currency", "USD"), "b");
  for (const copy of [later, ...reopened(later, plan)])
    expect(lines(copy)).toEqual(["Rate USD", "Ada pays USD", "Bo pays USD"]);
  expect(Object.keys(inputs(shared, plan, [ada]))).toEqual(["name"]);

  const copied = repeat({ fields: ["currency"] });
  const changed = draft(copied, plan, (author) => author.setAnswer([], "currency", "USD"), "b");
  expect(lines(changed)).toEqual(["Rate USD", "Ada pays EUR", "Bo pays "]);
  expect(projectTemplate(changed, plan).complete).toBe(false);
});

test("T04 Marking inside repeated content keeps what every item shows", () => {
  const base = open('<plan id="doc"><p id="p">Ada pays 30</p></plan>', plan);
  let [first, second] = ["", ""];
  const table = draft(base, plan, (author, builder) => {
    const collections = new CollectionAuthor(builder, plan, createAllocator("c"));
    collections.repeat("p", "p", "people");
    first = itemOf(builder.current(), "people");
    second = collections.insertItem([], "people", 1);
    author.markText({ run: run(base, "p"), from: 9, to: 11 }, { path: "due", type: "integer" });
    author.markText({ run: run(base, "p"), from: 0, to: 3 }, { path: "name" });
  });
  expect(lines(table)).toEqual(["Ada pays 30", "Ada pays 30"]);
  expect(inputs(table, plan, [second])).toEqual({
    due: ["answered", 30],
    name: ["answered", "Ada"],
  });
  const apart = draft(table, plan, (author) => author.setAnswer([second], "due", 7), "b");
  expect(lines(apart)).toEqual(["Ada pays 30", "Ada pays 7"]);
  // Marking the same path again needs the text to agree with every item.
  const tail = [...apart.values()].find(({ props }) => props["value"] === " pays ")?.id ?? "";
  const more = draft(apart, plan, (_author, builder) => builder.textInsert(tail, 6, "30 of "), "d");
  expect(() =>
    draft(
      more,
      plan,
      (author) => author.markText({ run: tail, from: 6, to: 8 }, { path: "due" }),
      "f",
    ),
  ).toThrow("differs from the current value");
  expect(first).not.toBe(second);
});

test("T04 Marked nodes become separate content of every item", () => {
  const table = draft(
    open('<plan id="doc"><schedule id="s"><p id="p">Pack</p></schedule></plan>', plan),
    plan,
    (author, builder) => {
      const collections = new CollectionAuthor(builder, plan, createAllocator("c"));
      collections.repeat("s", "s", "days");
      collections.insertItem([], "days", 1);
      author.markContent("p", "p", "steps");
    },
  );
  expect(lines(table)).toEqual(["Pack", "Pack"]);
  const other = ids(table, "p").find((id) => id !== "p") ?? "";
  const edited = draft(
    table,
    plan,
    (_author, builder) => builder.textInsert(run(table, other), 4, " well"),
    "b",
  );
  expect(lines(edited)).toEqual(["Pack", "Pack well"]);
});

/** Orders with their own lines. Both the outer and the inner collection appear twice. */
const nested = open(
  '<plan id="doc"><templateRepeat id="o1" over="orders"><p id="p"><templateVariable id="v" path="buyer" /></p><templateRepeat id="l1" over="lines"><templateConnection id="k" path="who" to="buyer" /><templateConnection id="kk" path="unit" to="unit" /><p id="q"><templateVariable id="w" path="who" />: <templateVariable id="x" path="count" type="integer" /> <templateVariable id="y" path="unit" /></p></templateRepeat><templateConnection id="k2" path="unit" to="unit" /></templateRepeat>' +
    '<templateRepeat id="o2" over="orders"><templateRepeat id="l2" over="lines" descending="true"><p id="r"><templateVariable id="z" path="count" /></p></templateRepeat></templateRepeat>' +
    '<templateAnswer id="u" path="unit">pcs</templateAnswer>' +
    '<templateCollection id="c" path="orders"><templateItem id="a"><templateAnswer id="a1" path="buyer">Ada</templateAnswer><templateCollection id="al" path="lines"><templateItem id="a2"><templateAnswer id="a3" path="count" value="1" /></templateItem><templateItem id="a4"><templateAnswer id="a5" path="count" value="2" /></templateItem></templateCollection></templateItem>' +
    '<templateItem id="b"><templateAnswer id="b1" path="buyer">Bo</templateAnswer><templateCollection id="bl" path="lines" /></templateItem></templateCollection></plan>',
  plan,
);

test("T04 Items can hold collections and share values through every level", () => {
  expect(lines(nested)).toEqual(["Ada", "Ada: 1 pcs", "Ada: 2 pcs", "Bo", "2", "1"]);
  const instances = projectTemplate(nested, plan).scopes.map(({ instance, collection }) =>
    [collection, ...instance].join("/"),
  );
  expect(instances).toEqual(["", "orders/a", "lines/a/a2", "lines/a/a4", "orders/b"]);
  const next = draft(nested, plan, (author, builder) => {
    // A value shared outward is written where it is stored.
    author.setAnswer([], "unit", "kg").setAnswer(["a", "a2"], "count", 5);
    new CollectionAuthor(builder, plan, createAllocator("n")).insertItem(["b"], "lines", 0, {
      count: 8,
    });
  });
  for (const copy of [next, ...reopened(next, plan)])
    expect(lines(copy)).toEqual(["Ada", "Ada: 5 kg", "Ada: 2 kg", "Bo", "Bo: 8 kg", "2", "5", "8"]);
  // The type stated in one region holds for the other as well.
  expect(
    sites(() =>
      projectTemplate(
        draft(nested, plan, (author) => author.setAnswer(["a", "a2"], "count", "x")),
        plan,
      ),
    ),
  ).toEqual(["a3", "x"]);
});

/** A linked use and an isolated region inside repeated content. */
const letters = open(
  '<plan id="doc"><templateRegion id="g"><p id="p">Dear <templateVariable id="v" path="who" /></p></templateRegion><templateRepeat id="m" over="people"><templateUse id="u" region="g"><templateConnection id="k" path="who" to="name" /></templateUse><templateRegion id="i" isolated="true"><p id="q">Fixed <templateVariable id="w" path="name" /></p><templateAnswer id="ia" path="name">note</templateAnswer></templateRegion></templateRepeat><templateAnswer id="x" path="who">all</templateAnswer><templateCollection id="c" path="people"><templateItem id="a"><templateAnswer id="a1" path="name">Ada</templateAnswer></templateItem><templateItem id="b" /></templateCollection></plan>',
  plan,
);

test("T04 A linked use inside repeated content follows each item", () => {
  const named = draft(letters, plan, (author) => author.setAnswer(["b", "u"], "who", "Bo"));
  expect(named.get("b")?.children).toHaveLength(1);
  expect(lines(named)).toEqual(["Dear all", "Dear Ada", "Fixed note", "Dear Bo", "Fixed note"]);
  expect(show(named)).toContain('<p id="b/u/p">Dear Bo</p><p id="b/q">Fixed note</p>');
  // The isolated region is part of the pattern, so no single item can fill it.
  expect(() => draft(letters, plan, (author) => author.setAnswer(["a", "i"], "name", "x"))).toThrow(
    "shared region",
  );
});

test("T04 A repetition orders exact values and keeps ties in stored order", () => {
  const { table, a, b, prices } = services();
  const [cost, third] = ["cost", { key: "C", name: "Other", amount: 1 }];
  let c = "";
  const priced = draft(table, plan, (author, builder) => {
    author.markProperty("r", cost, { path: cost });
    const collections = new CollectionAuthor(builder, plan, createAllocator("k"));
    c = collections.insertItem([], "services", 2, third);
    author.setAnswer([a], cost, "10.50").setAnswer([b], cost, "9.75").setAnswer([c], cost, "10.5");
  });
  const order = (current: Table) =>
    [...show(current).matchAll(/<price id="([^/]+)\//g)].map(([, id]) => id);
  const by = (options: Parameters<CollectionAuthor["setOrder"]>[1], from = priced) =>
    arrange(from, plan, (author) => author.setOrder(prices, options), "o");
  expect(order(by({ by: cost }))).toEqual([b, a, c]);
  expect(order(by({ by: cost, descending: true }))).toEqual([a, c, b]);
  expect(order(by({ descending: true }))).toEqual([c, b, a]);
  expect(order(by({}))).toEqual([a, b, c]);
  // An item without the value comes last, and the order counts as unfinished.
  const partial = draft(priced, plan, (author) => author.setAnswer([b], cost, undefined), "w");
  expect(order(by({ by: cost }, partial))).toEqual([a, c, b]);
  expect(projectTemplate(partial, plan).complete).toBe(true);
  expect(projectTemplate(by({ by: cost }, partial), plan).complete).toBe(false);
});

test("T02 Isolating and copying a region takes its collection along", () => {
  const { table, a, prices, deliveries } = services();
  const seal = (localize?: string[]) =>
    draft(
      table,
      plan,
      (author, builder) => {
        author.setAnswer([a], "key", undefined);
        builder.deleteNode(
          [...table.values()].find(({ props }) => props["property"] === "key")?.id ?? "",
        );
        builder.deleteNode(
          [...table.values()].find(({ props }) => props["property"] === "of")?.id ?? "",
        );
        const region = author.nameRegion(prices, prices);
        author.isolateRegion(region, localize === undefined ? {} : { localize });
      },
      "z",
    );
  expect(sites(() => seal())).toEqual([prices, deliveries].sort());
  const sealed = seal(["services"]);
  expect(ids(sealed, "templateCollection")).toHaveLength(2);
  const [region = ""] = ids(sealed, "templateRegion");
  const own = itemOf(sealed, "services", 0, [region]);
  expect(own).not.toBe(a);
  const edited = draft(
    sealed,
    plan,
    (author) => author.setAnswer([region, own], "name", "Mine"),
    "y",
  );
  expect(show(edited)).toContain(`id="${own}/r" label="Mine"`);
  expect(show(edited)).not.toContain(">Mine<");
});

test("T02 A copied region renames the keys its items define", () => {
  const { table, a, b } = services();
  const whole = draft(
    table,
    plan,
    (author) => {
      const region = author.nameRegion("t", "s");
      author.copyRegion(author_table(table, region), region, ROOT_ID, 0);
    },
    "z",
  );
  expect(whole.size).toBeGreaterThan(table.size);
  const text = show(whole);
  const keys = [...text.matchAll(/ key="([^"]+)"/g)].map(([, key]) => key);
  expect(new Set(keys).size).toBe(4);
  expect(keys.slice(2)).toEqual(["A", "B"]);
  // References in the copy follow its own keys, in its own order.
  const references = [...text.matchAll(/ of="([^"]+)"/g)].map(([, key]) => key);
  expect(references).toEqual([keys[1], keys[0], "B", "A"]);
  expect([a, b].every((id) => text.split(`"${id}/r"`).length === 2)).toBe(true);

  function author_table(source: Table, region: string): Table {
    return draft(
      source,
      plan,
      (author) => {
        expect(author.nameRegion("t", "s")).toBe(region);
      },
      "z",
    );
  }
});

test("T04 Renaming a collection reaches its regions, connections and items stay as they are", () => {
  const { table, prices } = services();
  let use = "";
  const linked = draft(table, plan, (author) => {
    for (const item of [itemOf(table, "services"), itemOf(table, "services", 1)])
      author.setAnswer([item], "key", undefined);
    use = author.insertUse("t", 1, author.nameRegion(prices, prices));
    author.connect(use, "services", "services");
  });
  const rename = (from: string, to: string) =>
    applyChanges(
      linked,
      planTemplateRename(linked, plan, from, to).effects.map(({ change }) => change),
    );
  const renamed = rename("services", "offers");
  expect(show(renamed)).toBe(show(linked));
  expect(Object.keys(inputs(renamed, plan))).toEqual(["offers"]);
  expect(Object.keys(inputs(renamed, plan, [use]))).toEqual(["offers"]);
  expect(() => rename("name", "title")).toThrow("no variable");
});

test("T04 A collection without a region and a misplaced item are reported", () => {
  const { table, prices, deliveries } = services();
  const bare = draft(table, plan, (_author, builder) => {
    builder.deleteNode(prices).deleteNode(deliveries);
  });
  const [scope, ...others] = projectTemplate(bare, plan).scopes;
  expect(scope?.unused).toEqual(ids(table, "templateCollection"));
  expect(others).toEqual([]);
  const wrong = (inner: string) => () =>
    projectTemplate(open(`<plan id="doc"><p id="p">${inner}</p></plan>`, plan), plan);
  expect(sites(wrong('<templateItem id="i" />'))).toEqual(["i"]);
  expect(sites(wrong('<templateCollection id="c" path="x" />'))).toEqual(["c"]);
  expect(sites(wrong('<templateConnection id="k" path="x" to="y" />'))).toEqual(["k"]);
});

test("T01 Another document can read a value of one item", () => {
  const { table, a } = services();
  const reference = { document: "d", epoch: "e", revision: 0, node: a, field: "amount" };
  expect(readOwner(table, plan, reference)).toMatchObject({
    status: "read",
    value: 2,
    type: "integer",
  });
  expect(readOwner(table, plan, { ...reference, node: "none" })).toEqual({ status: "missing" });
});

test("T05 A match takes all items that a repetition shows, or none", () => {
  const { table, prices } = services();
  const regions: string[] = [];
  const named = draft(
    table,
    plan,
    (author, builder) => {
      builder.insertNode(ROOT_ID, 0, { id: "x", tag: "prices" });
      builder.insertNode("x", 0, { id: "y", tag: "price", props: { label: "?", amount: 0 } });
      author.markProperty("y", "key", { path: "id" });
      author.markProperty("y", "label", { path: "title" });
      author.markProperty("y", "amount", { path: "net" });
      const collections = new CollectionAuthor(builder, plan, createAllocator("n"));
      regions.push(author.nameRegion("y", "y"));
      const [one = ""] = regions;
      const several = collections.repeat(one, one, "rows");
      regions.push(author.nameRegion(several, several));
    },
    "z",
  );
  const [one = "", all = ""] = regions;
  const search = (region: string, within = "t") =>
    matchTemplates(named, plan, [{ id: "x", region }], { within });
  // No position exists between the two rows, so one row alone is not a place to match.
  expect(search(one).mismatches[0]?.message).toContain("inside linked content");
  expect(search(all).matches.map(({ rows }) => rows)).toEqual([[prices]]);
  expect(sites(() => search(all, "d"))).toEqual(["d"]);
});

test("T04 Admission agrees with a complete projection after random collection edits", () => {
  for (const source of [nested, letters]) agrees(source);
});

function agrees(source: Table): void {
  const start = draft(source, plan, (_author, builder) => {
    builder.insertNode(ROOT_ID, 0, { id: "plain", tag: "p", children: ["Text"] });
    builder.insertNode(ROOT_ID, 1, {
      id: "h",
      tag: "p",
      children: [{ id: "hv", tag: "templateVariable", props: { path: "title" } }],
    });
  });
  const admission = createTemplateAdmission(plan);
  expect(admission.validate(start, [], start)).toBeNull();
  let state = 7;
  const pick = (limit: number): number => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >>> 8) % limit;
  };
  let current = start;
  let [accepted, rejected] = [0, 0];
  for (let seq = 1; seq <= 1200; seq++) {
    if (seq % 30 === 0) current = start;
    const rows = [...current.values()];
    const [row, other] = [rows[pick(rows.length)], rows[pick(rows.length)]];
    if (row === undefined || other === undefined) continue;
    const path =
      ["unit", "buyer", "count", "who", "lines", "orders", "title", "name"][pick(8)] ?? "";
    const value = ["1", "x", "", "-2"][pick(4)] ?? "";
    const spec = [
      { id: `n${seq}`, tag: "templateAnswer", props: { path, value } },
      { id: `n${seq}`, tag: "templateItem" },
      { id: `n${seq}`, tag: "templateCollection", props: { path } },
      { id: `n${seq}`, tag: "templateVariable", props: { path } },
      { id: `n${seq}`, tag: "templateConnection", props: { path, to: "unit" } },
      { id: `n${seq}`, tag: "templateRepeat", props: { over: path } },
    ][pick(6)];
    const builder = new ChangeBuilder(current, { replica: "fuzz", seq });
    try {
      const action = pick(5);
      if (action === 0 && spec !== undefined) builder.insertNode(row.id, 0, spec);
      else if (action === 1) builder.deleteNode(row.id);
      else if (action === 2) builder.moveNode(row.id, other.id, 0);
      else if (row.tag === "templateAnswer") builder.set(row.id, "value", value);
      else if (row.tag === "#text") builder.textInsert(row.id, 0, "9");
      else builder.set(row.id, row.tag === "templateRepeat" ? "over" : "path", path);
    } catch {
      continue; // The change algebra itself refuses this edit.
    }
    const candidate = builder.current();
    if (builder.changes.length === 0) continue;
    if (schemaValidator(plan.stored)(candidate, builder.changes, current) !== null) continue;
    const reason = admission.validate(candidate, builder.changes, current);
    const complete = createTemplateAdmission(plan).validate(candidate, [], candidate);
    if (reason !== complete)
      throw new Error(`edit ${seq}: ${String(reason)} differs from ${String(complete)}`);
    if (reason !== null) rejected += 1;
    else {
      accepted += 1;
      current = candidate;
    }
  }
  expect(accepted).toBeGreaterThan(100);
  expect(rejected).toBeGreaterThan(30);
}

test("T04 A fill needs the complete projection only when items share inputs of the scope", () => {
  const count = (table: Table, path: string): number => {
    const admission = createTemplateAdmission(plan);
    expect(admission.validate(table, [], table)).toBeNull();
    const builder = new ChangeBuilder(table, { replica: "q", seq: 1 });
    new TemplateAuthor(builder, plan, createAllocator("q")).setAnswer([], path, "Hello");
    expect(admission.validate(builder.current(), builder.changes, table)).toBeNull();
    return admission.counts.full;
  };
  const titled = draft(services().table, plan, (_author, builder) => {
    const title = { id: "hv", tag: "templateVariable", props: { path: "title" } };
    builder.insertNode(ROOT_ID, 0, { id: "h", tag: "p", children: [title] });
  });
  expect(count(titled, "title")).toBe(1);
  expect(count(nested, "unit")).toBe(2);
});

test("T04 Filling an item that someone else removed does not bring it back", () => {
  const { table, a, b } = services();
  const { authority, join } = room(table, plan);
  const [alice, bob] = [join("alice"), join("bob")];
  alice.client.transact((builder) => {
    new CollectionAuthor(builder, plan, createAllocator("x")).removeItem(a);
  });
  bob.edit((author) => author.setAnswer([a], "amount", 5).setAnswer([b], "amount", 6));
  expect(alice.submit().outcome).toBe("applied");
  // Bob's step stays with Bob for recovery. No part of it reaches the missing item.
  expect(bob.client.getStatus().retained.map(({ status }) => status)).toEqual(["conflict"]);
  expect(authority.getTable().has(a)).toBe(false);
  expect(inputs(authority.getTable(), plan, [b])).toMatchObject({ amount: ["answered", 3] });
});
