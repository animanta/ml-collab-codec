import { expect, test } from "bun:test";
import {
  CollectionAuthor,
  ROOT_ID,
  createAllocator,
  editsOnlyAnswers,
  previewTemplateImpact,
  projectTemplate,
} from "../../src/index.ts";
import type { Table, TemplateExpression } from "../../src/index.ts";
import { ensureFreshBuild, root } from "../support/built.ts";
import { arrange, plan, services } from "../support/collections.ts";
import { draft, inputs, offer, open, reopened, room, shown, sites } from "../support/templates.ts";

const show = (table: Table): string => shown(projectTemplate(table, plan), plan);
const items = (table: Table, path = "services", instance: readonly string[] = []) =>
  projectTemplate(table, plan)
    .scopes.find((scope) => scope.instance.join("/") === instance.join("/"))
    ?.inputs.find((input) => input.path === path)?.items;

/** What each region shows for each item, in shown order. */
function rows(table: Table): { prices: unknown[]; deliveries: unknown[] } {
  const [prices, schedule] = projectTemplate(table, plan).root.content ?? [];
  const list = (node: typeof prices): unknown[] =>
    typeof node === "string" || node === undefined
      ? []
      : (node.content ?? []).map((row) =>
          typeof row === "string"
            ? row
            : [row.id, ...Object.values(row.props), ...(row.content ?? [])],
        );
  return { prices: list(prices), deliveries: list(schedule) };
}

test("T04 One collection feeds two layouts, each in its own order", () => {
  const { table, a, b } = services();
  for (const copy of [table, ...reopened(table, plan)]) {
    expect(rows(copy)).toEqual({
      prices: [
        [`${a}/r`, "A", "Service", 2],
        [`${b}/r`, "B", "Service", 3],
      ],
      deliveries: [
        [`${b}/d`, "B", "June", "Service"],
        [`${a}/d`, "A", "May", "Service"],
      ],
    });
    expect(projectTemplate(copy, plan).complete).toBe(true);
    expect(items(copy)).toEqual([a, b]);
  }
  // Every item lists the fields of both layouts once, with the merged contracts.
  expect(inputs(table, plan, [a])).toEqual({
    key: ["answered", "A"],
    name: ["answered", "Service"],
    amount: ["answered", 2],
    date: ["answered", "May"],
  });
});

test("T04 An edit made through either region reaches the same item in both", () => {
  const { table, a, b } = services();
  // The projected ID names the item, whichever region the person edited.
  const write = (current: Table, projected: string, path: string, value: string) =>
    draft(current, plan, (author) =>
      author.setAnswer(projected.split("/").slice(0, -1), path, value),
    );
  const priced = write(table, `${a}/r`, "name", "Design");
  expect(rows(priced).prices[0]).toEqual([`${a}/r`, "A", "Design", 2]);
  expect(rows(priced).deliveries[1]).toEqual([`${a}/d`, "A", "May", "Design"]);
  const both = write(priced, `${b}/d`, "name", "Review");
  expect(rows(both).prices[1]).toEqual([`${b}/r`, "B", "Review", 3]);
  expect(rows(both).deliveries[0]).toEqual([`${b}/d`, "B", "June", "Review"]);
  const impact = previewTemplateImpact(table, priced, plan);
  expect(impact).toEqual([
    { instance: [a], change: "changed" },
    { instance: [b], change: "unchanged" },
  ]);
});

test("T04 Reordering items that look alike moves them by identity", () => {
  const { table, a, b } = services();
  const alike = draft(table, plan, (author) => {
    for (const item of [a, b])
      author.setAnswer([item], "key", undefined).setAnswer([item], "amount", 1);
    author.setAnswer([b], "date", "May");
  });
  const { authority, join } = room(alike, plan);
  const [alice, bob] = [join("alice"), join("bob")];
  alice.client.transact((builder) => {
    new CollectionAuthor(builder, plan, createAllocator("x")).moveItem(b, 0);
  });
  // Bob still sees the old order and edits the second of two equal rows.
  bob.edit((author) => author.setAnswer([b], "amount", 9));
  expect(alice.submit().outcome).toBe("applied");
  expect(bob.submit().outcome).toBe("applied");
  for (const copy of [authority.getTable(), ...reopened(authority.getTable(), plan)]) {
    expect(items(copy)).toEqual([b, a]);
    expect(rows(copy).prices).toEqual([
      [`${b}/r`, "Service", 9],
      [`${a}/r`, "Service", 1],
    ]);
  }
});

test("T04 An empty collection is complete, and one never supplied is not", () => {
  const { table, a, b, prices, deliveries } = services();
  const empty = arrange(table, plan, (author) => author.removeItem(a).removeItem(b), "e");
  for (const copy of [empty, ...reopened(empty, plan)]) {
    expect(show(copy)).toBe('<plan id="doc"><prices id="t" /><schedule id="s" /></plan>');
    expect(projectTemplate(copy, plan).complete).toBe(true);
    expect(items(copy)).toEqual([]);
  }
  // The fields stay known without any item.
  const again = arrange(
    empty,
    plan,
    (author) => {
      author.insertItem([], "services", 0, { name: "New" });
    },
    "g",
  );
  expect(projectTemplate(again, plan).complete).toBe(false);
  const [collection] = [...empty.values()].filter(({ tag }) => tag === "templateCollection");
  const bare = draft(empty, plan, (_author, builder) => builder.deleteNode(collection?.id ?? ""));
  const projection = projectTemplate(bare, plan);
  expect(projection.complete).toBe(false);
  expect(inputs(bare, plan)).toEqual({ services: "unanswered" });
  expect(JSON.stringify(projection.root)).toContain(`"id":"${prices}","tag":"templateRepeat"`);
  const supplied = arrange(bare, plan, (author) => author.supplyEmpty([], "services"), "f");
  expect(projectTemplate(supplied, plan).complete).toBe(true);
  expect(
    sites(() => arrange(supplied, plan, (author) => author.supplyEmpty([], "services"))),
  ).toEqual([ROOT_ID]);
  expect([prices, deliveries].every((id) => bare.has(id))).toBe(true);
});

test("T04 Collections that are copied, and linked uses with their own, stay independent", () => {
  const { table, a, b, prices } = services();
  let own = "";
  let joined = "";
  const made = draft(
    table,
    plan,
    (author, builder) => {
      author.setAnswer([a], "key", undefined).setAnswer([b], "key", undefined);
      const region = author.nameRegion(prices, prices);
      own = author.insertUse("t", 1, region);
      joined = author.insertUse("t", 2, region);
      author.connect(joined, "services", "services");
      new CollectionAuthor(builder, plan, createAllocator("k")).copyCollection(
        { instance: [], path: "services" },
        { instance: [own], path: "services" },
      );
    },
    "z",
  );
  const [first = "", second = ""] = items(made, "services", [own]) ?? [];
  expect([a, b]).not.toContain(first);
  const edited = draft(made, plan, (author) => {
    author.setAnswer([own, first], "name", "Copy").setAnswer([joined, b], "name", "Shared");
  });
  for (const copy of [edited, ...reopened(edited, plan)])
    expect(rows(copy).prices).toEqual([
      [`${a}/r`, "Service", 2],
      [`${b}/r`, "Shared", 3],
      [`${own}/${first}/r`, "Copy", 2],
      [`${own}/${second}/r`, "Service", 3],
      [`${joined}/${a}/r`, "Service", 2],
      [`${joined}/${b}/r`, "Shared", 3],
    ]);
  // A shared item is one scope, however many places show it.
  const instances = projectTemplate(edited, plan).scopes.map(({ instance }) => instance.join("/"));
  expect(instances).toEqual(["", a, b, own, `${own}/${first}`, `${own}/${second}`, joined]);
});

test("T04 Contracts that disagree between two regions are refused at both uses", () => {
  const { table, deliveries } = services();
  const amount = [...table.values()].find(
    ({ tag, props }) => tag === "templateBinding" && props["path"] === "amount",
  );
  const extra = {
    id: "bad",
    tag: "templateBinding",
    props: { element: "d", property: "amount", path: "amount" },
  };
  const clash = draft(table, plan, (_author, builder) => builder.insertNode(deliveries, 0, extra));
  expect(sites(() => projectTemplate(clash, plan))).toEqual(["bad", amount?.id ?? ""].sort());
  // Refused without any item to show the problem, and admission agrees.
  const { join } = room(table, plan);
  const alice = join("alice");
  alice.client.transact((builder) => builder.insertNode(deliveries, 0, extra));
  expect(alice.submit().outcome).toBe("rejected");
  expect(
    sites(() =>
      projectTemplate(
        open(
          '<plan id="doc"><p id="p"><templateVariable id="v" path="services" /></p><p id="q"><templateRepeat id="m" over="services">x</templateRepeat></p></plan>',
          plan,
        ),
        plan,
      ),
    ),
  ).toEqual(["m", "v"]);
});

/** The rule of the conditions guide, now on real items. */
const rule: TemplateExpression = {
  all: [
    { equals: [{ read: "installation", from: "document" }, { value: "yes" }] },
    { atLeast: [{ read: "units" }, { value: 10 }] },
    { not: { equals: [{ read: "price" }, { value: "10.5" }] } },
    { equals: [{ read: "currency" }, { value: "EUR" }] },
  ],
};

function guarded() {
  let [first, second, region] = ["", "", ""];
  const table = draft(
    open(
      '<offer id="o" installation="yes"><service id="s" units="12" price="12.50" currency="EUR" /></offer>',
      offer,
    ),
    offer,
    (author, builder) => {
      author.markProperty("o", "installation", { path: "installation" });
      for (const name of ["units", "price", "currency"])
        author.markProperty("s", name, { path: name });
      region = author.nameRegion("s", "s");
      author.setCondition(region, rule);
      const collections = new CollectionAuthor(builder, offer, createAllocator("i"));
      collections.repeat(region, region, "services");
      first = projectTemplate(builder.current(), offer).scopes[1]?.instance[0] ?? "";
      second = collections.insertItem([], "services", 1, {
        units: 30,
        price: "7",
        currency: "EUR",
      });
    },
    "m",
  );
  return { table, first, second, region };
}

test("T04 A combined condition shows, hides or suspends each collection item", () => {
  const { table, first, second, region } = guarded();
  const states = (current: Table) =>
    projectTemplate(current, offer).scopes.flatMap(({ conditions }) =>
      conditions.map(({ state }): string => state),
    );
  const cases: [string, string | number | undefined, string][] = [
    ["units", 9, "unmet"],
    ["units", 10, "met"],
    ["units", undefined, "pending"],
    ["price", "10.50", "unmet"],
    ["price", "10.51", "met"],
    ["currency", "USD", "unmet"],
  ];
  for (const [path, value, state] of cases) {
    const next = draft(table, offer, (author) => author.setAnswer([first], path, value));
    for (const copy of [next, ...reopened(next, offer)]) {
      expect(states(copy)).toEqual([state, "met"]);
      const projection = projectTemplate(copy, offer);
      expect(projection.complete).toBe(state !== "pending");
      const ids = projection.root.content?.map((item) =>
        typeof item === "string" ? item : item.id,
      );
      expect(ids).toEqual([
        ...(state === "met" ? [`${first}/s`] : []),
        ...(state === "pending" ? [`${first}/${region}`] : []),
        `${second}/s`,
      ]);
    }
  }
  const undecided = draft(table, offer, (author) =>
    author.setAnswer([], "installation", undefined).setAnswer([first], "units", undefined),
  );
  expect(projectTemplate(undecided, offer).scopes[1]?.conditions[0]?.waitingFor).toEqual([
    { instance: [], path: "installation" },
    { instance: [first], path: "units" },
  ]);
});

test("T04 A parent choice leaves item answers dormant and brings them back", () => {
  const { table, first, second } = guarded();
  const choose = (current: Table, value: string) =>
    draft(current, offer, (author) => author.setAnswer([], "installation", value));
  const off = choose(table, "no");
  const projection = projectTemplate(off, offer);
  expect(projection.root.content).toEqual([]);
  expect(projection.complete).toBe(true);
  expect(inputs(off, offer, [first])).toEqual(inputs(table, offer, [first]));
  expect(projection.scopes[1]?.content).toEqual([]);
  const later = draft(off, offer, (author) => author.setAnswer([second], "price", "8.25"));
  const back = projectTemplate(choose(later, "yes"), offer);
  expect(JSON.stringify(back.root)).toContain('"price":"8.25"');
  expect(back.root.content).toHaveLength(2);
  const changed = previewTemplateImpact(
    table,
    draft(table, offer, (author) => author.setAnswer([first], "units", 1)),
    offer,
  );
  expect(changed.map(({ change }) => change)).toEqual(["changed", "unchanged"]);
});

test("T04 A person who may only fill can manage items but not the repeated content", () => {
  const { table, a, b, prices } = services();
  const { authority, join } = room(
    table,
    plan,
    (actor, changes, current) => actor === "editor" || editsOnlyAnswers(changes, current),
  );
  const guest = join("guest");
  const act = (edit: (author: CollectionAuthor) => unknown) => {
    guest.client.transact((builder) => {
      edit(new CollectionAuthor(builder, plan, createAllocator(`g${builder.newHandle()}`)));
    });
    return guest.submit();
  };
  let added = "";
  expect(
    act((author) => {
      added = author.insertItem([], "services", 2, { key: "C", name: "Third", amount: 1 });
    }).outcome,
  ).toBe("applied");
  expect(act((author) => author.moveItem(b, 0)).outcome).toBe("applied");
  expect(act((author) => author.removeItem(a)).outcome).toBe("applied");
  expect(items(authority.getTable())).toEqual([b, added]);
  expect(act((author) => author.setOrder(prices, { descending: true }))).toMatchObject({
    outcome: "rejected",
    reason: "not authorized",
  });
  guest.client.transact((builder) => builder.deleteNode(prices));
  expect(guest.submit().reason).toBe("not authorized");
});

test("T04 Undoing an item removes only that person's change", () => {
  const { table, a } = services();
  const { authority, join } = room(table, plan);
  const [alice, bob] = [join("alice"), join("bob")];
  let added = "";
  const step = alice.client.transact((builder) => {
    added = new CollectionAuthor(builder, plan, createAllocator("w")).insertItem(
      [],
      "services",
      0,
      {
        key: "C",
        name: "Third",
        amount: 7,
      },
    );
  });
  expect(alice.submit().outcome).toBe("applied");
  bob.edit((author) => author.setAnswer([a], "name", "Design"));
  expect(bob.submit().outcome).toBe("applied");
  expect(items(authority.getTable())?.[0]).toBe(added);
  if (step.status !== "applied") throw new Error("expected an applied step");
  alice.client.undo(step.group);
  expect(alice.submit().outcome).toBe("applied");
  expect(items(authority.getTable())).not.toContain(added);
  expect(inputs(authority.getTable(), plan, [a])).toMatchObject({ name: ["answered", "Design"] });
});

test("T04 The built package projects one collection through two regions", () => {
  ensureFreshBuild();
  const child = Bun.spawnSync(["node", "examples/template-collections.mjs"], { cwd: root });
  expect(child.stderr.toString()).toBe("");
  expect(child.stdout.toString()).toContain("TEMPLATE_COLLECTIONS_OK");
}, 60_000);
