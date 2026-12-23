import { expect, test } from "bun:test";
import { ensureFreshBuild, root } from "../support/built.ts";
import {
  editsOnlyAnswers,
  previewTemplateImpact,
  projectTemplate,
  resolveOwners,
  ROOT_ID,
  evaluateCondition,
} from "../../src/index.ts";
import type { Table, TemplateExpression } from "../../src/index.ts";
import {
  contract,
  draft,
  ids,
  inputs,
  offer,
  open,
  quote,
  reopened,
  room,
  run,
  save,
  shown,
  sites,
} from "../support/templates.ts";

/** A choice made once for the document, a threshold, a negated exact price and a currency. */
const rule: TemplateExpression = {
  all: [
    { equals: [{ read: "installation", from: "document" }, { value: "yes" }] },
    { atLeast: [{ read: "units" }, { value: 10 }] },
    { not: { equals: [{ read: "price" }, { value: "10.5" }] } },
    { equals: [{ read: "currency" }, { value: "EUR" }] },
  ],
};

const own = '<service id="s" units="12" price="12.50" currency="EUR" />';

interface Services {
  readonly table: Table;
  readonly first: string;
  readonly second: string;
  readonly region: string;
}

/** Each linked use is one service with its own answers. All of them follow one choice. */
function services(): Services {
  const base = open(`<offer id="o" installation="yes">${own}</offer>`, offer);
  const made = draft(
    base,
    offer,
    (author) => {
      author.markProperty("o", "installation", { path: "installation" });
      for (const name of ["units", "price", "currency"])
        author.markProperty("s", name, { path: name });
      const region = author.nameRegion("s", "s", "service");
      author.setCondition(region, rule);
      author.insertUse(ROOT_ID, 1, region);
      author.insertUse(ROOT_ID, 2, region);
    },
    "m",
  );
  const [first = "", second = ""] = ids(made, "templateUse");
  const [region = ""] = ids(made, "templateRegion");
  const table = answer(made, [first], { units: 10, price: "10.05", currency: "EUR" });
  return {
    table: answer(table, [second], { units: 30, price: "7", currency: "EUR" }),
    first,
    second,
    region,
  };
}

function answer(
  table: Table,
  instance: readonly string[],
  values: Record<string, string | number | undefined>,
): Table {
  return draft(
    table,
    offer,
    (author) => {
      for (const [path, value] of Object.entries(values)) author.setAnswer(instance, path, value);
    },
    `a${table.size}-`,
  );
}

/** State of every condition by the linked use that evaluates it. */
function states(table: Table, schema = offer): Record<string, string> {
  return Object.fromEntries(
    projectTemplate(table, schema).scopes.flatMap(({ instance, conditions }) =>
      conditions.map(({ state }) => [instance.join("/") || "document", state]),
    ),
  );
}

test("T04 One choice and exact item rules show, hide or suspend each repeated service", () => {
  const { table, first, second } = services();
  expect(states(table)).toEqual({ document: "met", [first]: "met", [second]: "met" });
  expect(projectTemplate(table, offer).complete).toBe(true);
  const cases: [Record<string, string | number | undefined>, string][] = [
    [{ units: 9 }, "unmet"],
    [{ units: 10 }, "met"],
    [{ units: undefined }, "pending"],
    [{ price: "10.50" }, "unmet"],
    [{ price: "10.500" }, "unmet"],
    [{ price: "10.51" }, "met"],
    [{ price: undefined }, "pending"],
    [{ currency: "USD" }, "unmet"],
    // A known failure settles the rule. The missing amount no longer matters.
    [{ currency: "USD", units: undefined }, "unmet"],
  ];
  for (const [values, expected] of cases) {
    const next = answer(table, [first], values);
    for (const copy of [next, ...reopened(next, offer)]) {
      expect(states(copy)).toEqual({ document: "met", [first]: expected, [second]: "met" });
      const projection = projectTemplate(copy, offer);
      expect(projection.complete).toBe(expected !== "pending");
      const tags = projection.root.content?.map((item) =>
        typeof item === "string" ? item : `${item.tag} ${item.id ?? ""}`,
      );
      expect(tags).toEqual([
        "service s",
        ...(expected === "met" ? [`service ${first}/s`] : []),
        ...(expected === "pending"
          ? [`templateRegion ${first}/${ids(table, "templateRegion")[0] ?? ""}`]
          : []),
        `service ${second}/s`,
      ]);
    }
  }
});

test("T04 The authored digits of a decimal survive every round trip", () => {
  const { table, first } = services();
  const next = answer(table, [first], { price: "1200.500" });
  for (const copy of [next, ...reopened(next, offer)])
    expect(shown(projectTemplate(copy, offer), offer)).toContain('price="1200.500"');
});

test("T04 A condition reports each input at the scope that holds the answer", () => {
  const { table, first, second } = services();
  const open = answer(answer(table, [], { installation: undefined }), [first], {
    units: undefined,
  });
  const scopes = projectTemplate(open, offer).scopes;
  const waiting = (id: string) =>
    scopes.find(({ instance }) => instance[0] === id)?.conditions[0]?.waitingFor;
  expect(waiting(first)).toEqual([
    { instance: [], path: "installation" },
    { instance: [first], path: "units" },
  ]);
  expect(waiting(second)).toEqual([{ instance: [], path: "installation" }]);
  // The document's inputs hold the shared choice once, however many services read it.
  expect(scopes[0]?.inputs.map(({ path }) => path).sort()).toEqual([
    "currency",
    "installation",
    "price",
    "units",
  ]);
  expect(inputs(open, offer, [second])).not.toHaveProperty("installation");
});

test("T04 A change affects only the services that depend on its owner", () => {
  const { table, first, second } = services();
  const affected = (next: Table) =>
    previewTemplateImpact(table, next, offer)
      .filter(({ change }) => change === "changed")
      .map(({ instance }) => instance.join("/"));
  expect(affected(answer(table, [first], { units: 9 }))).toEqual([first]);
  expect(affected(answer(table, [second], { units: undefined }))).toEqual([second]);
  // The document's own amount has the same name as the amount of each service.
  expect(affected(answer(table, [], { units: 1 }))).toEqual([]);
  expect(affected(answer(table, [], { installation: "no" }))).toEqual([first, second]);
});

test("T04 Answers of a service that is left out stay stored and return with it", () => {
  const { table, first, second } = services();
  const rows = (current: Table) =>
    [...current.values()]
      .filter(({ tag, parentId }) => tag === "templateAnswer" && parentId === first)
      .map(({ id }) => id)
      .sort();
  const off = answer(table, [], { installation: "no" });
  for (const copy of [off, ...reopened(off, offer)]) {
    expect(shown(projectTemplate(copy, offer), offer)).toBe('<offer id="o" installation="no" />');
    const projection = projectTemplate(copy, offer);
    expect(projection.complete).toBe(true);
    expect(inputs(copy, offer, [first])).toEqual(inputs(table, offer, [first]));
    expect(rows(copy)).toEqual(rows(table));
    // A dormant answer can change, and it still has to be valid.
    const later = answer(copy, [first], { price: "99.90" });
    const back = answer(later, [], { installation: "yes" });
    expect(shown(projectTemplate(back, offer), offer)).toBe(
      shown(projectTemplate(table, offer), offer).replace('price="10.05"', 'price="99.90"'),
    );
    expect(rows(back)).toEqual(rows(table));
    const wrong = answer(copy, [first], { price: "ninety" });
    expect(() => projectTemplate(wrong, offer)).toThrow("expected an exact decimal");
  }
  expect(states(off)).toEqual({ document: "unmet", [first]: "unmet", [second]: "unmet" });
});

test("T04 A linked use can take a condition input from its enclosing scope", () => {
  const { table, first, second } = services();
  // Both services now follow the document's own number of units through a connection.
  const joined = draft(answer(table, [second], { units: undefined }), offer, (author) => {
    author.connect(second, "units", "units");
  });
  const low = answer(joined, [], { units: 3 });
  expect(states(low)).toEqual({ document: "unmet", [first]: "met", [second]: "unmet" });
  const scope = projectTemplate(low, offer).scopes.find(({ instance }) => instance[0] === second);
  expect(scope?.conditions[0]?.reads).toContainEqual({ instance: [], path: "units" });
});

test("T04 Inputs used only in regions that are left out are dormant, not missing", () => {
  const base = open(
    '<contract id="c"><p id="p">Pay now</p><p id="q">Pay in 30 days with 5 days of grace</p></contract>',
    contract,
  );
  const later: TemplateExpression = {
    all: [
      { read: "deferred", type: "boolean" },
      { read: "approved", type: "boolean" },
    ],
  };
  const table = draft(base, contract, (author) => {
    const line = run(base, "q");
    author.markText({ run: line, from: 20, to: 21 }, { path: "grace", type: "integer" });
    author.markText({ run: line, from: 7, to: 9 }, { path: "days", type: "integer" });
    author.setCondition(author.nameRegion("q", "q"), later);
    author.setAnswer([], "grace", undefined);
  });
  const dormant = (current: Table) =>
    projectTemplate(current, contract).scopes[0]?.inputs.flatMap((input) =>
      input.dormant ? [input.path] : [],
    );
  expect(states(table, contract)).toEqual({ document: "pending" });
  expect(dormant(table)).toEqual([]);
  expect(projectTemplate(table, contract).complete).toBe(false);
  const off = draft(table, contract, (author) => author.setAnswer([], "deferred", false), "b");
  expect(inputs(off, contract)).toMatchObject({ days: ["answered", 30], grace: "unanswered" });
  // The unanswered approval has no effect once the other condition fails.
  expect(dormant(off)?.sort()).toEqual(["approved", "days", "grace"]);
  expect(projectTemplate(off, contract).complete).toBe(true);
  expect(shown(projectTemplate(off, contract), contract)).toBe(
    '<contract id="c"><p id="p">Pay now</p></contract>',
  );
  const on = draft(
    table,
    contract,
    (author) => author.setAnswer([], "deferred", true).setAnswer([], "approved", true),
    "b",
  );
  expect(states(on, contract)).toEqual({ document: "met" });
  expect(projectTemplate(on, contract).complete).toBe(false);
});

test("T04 A nested region is dormant while the region around it is left out", () => {
  const source = (outer: boolean) =>
    `<contract id="c"><templateRegion id="r"><script type="application/json">{"when":{"equals":[{"value":${outer}},{"value":true}]}}</script><p id="p">Outer</p><templateRegion id="n"><script type="application/json">{"when":{"read":"extra","type":"boolean"}}</script><p id="q">Inner</p></templateRegion></templateRegion></contract>`;
  const hidden = projectTemplate(open(source(false), contract), contract);
  expect(hidden.complete).toBe(true);
  expect(hidden.scopes[0]?.conditions).toMatchObject([
    { region: "r", state: "unmet", dormant: false },
    { region: "n", state: "pending", dormant: true },
  ]);
  expect(hidden.root.content).toEqual([]);
  const visible = projectTemplate(open(source(true), contract), contract);
  expect(visible.complete).toBe(false);
  expect(visible.root.content?.at(-1)).toMatchObject({
    id: "n",
    tag: "templateRegion",
    content: [],
  });
});

test("T04 A condition that does not fit its inputs is refused at both sites before any answer", () => {
  const { table, region } = services();
  const bare = answer(table, [], { units: undefined, price: undefined });
  const set =
    (condition: unknown, current = bare) =>
    () =>
      draft(current, offer, (author) =>
        author.setCondition(region, condition as TemplateExpression),
      );
  const units = projectTemplate(bare, offer).scopes[0]?.inputs.find(({ path }) => path === "units");
  const binding = units?.sites.filter((site) => site !== region) ?? [];
  expect(binding).toHaveLength(1);
  expect(sites(set({ equals: [{ read: "units" }, { value: "ten" }] }))).toEqual(
    [region, ...binding].sort(),
  );
  const refused: [unknown, string][] = [
    [{ less: [{ read: "currency" }, { value: "USD" }] }, "needs integers or decimals"],
    [{ less: [{ read: "price" }, { value: "ten" }] }, "not an exact decimal"],
    [{ less: [{ read: "price" }, { value: 10.5 }] }, "Write a fraction as text"],
    [{ less: [{ read: "units" }, { value: 2 ** 53 }] }, "not an exact integer"],
    [{ equals: [{ read: "undeclared" }, { value: 1 }] }, "cannot compare undeclared (text)"],
    [{ read: "units" }, "not a condition"],
    [{ not: { read: "units" } }, "needs conditions"],
    [{ value: 1, read2: 2 }, "one operator"],
    [{ divide: [{ value: 1 }, { value: 2 }] }, 'unknown operator "divide"'],
    [{ toString: [{ value: 1 }, { value: 2 }] }, "unknown operator"],
    [{ all: [] }, "at least one operand"],
    [{ equals: [{ value: 1 }] }, "two operands"],
    [{ read: "units", from: "parent" }, 'only "document"'],
    [{ read: "not a path" }, "invalid canonical path"],
  ];
  for (const [condition, message] of refused) expect(set(condition)).toThrow(message);
  let deep: unknown = { value: true };
  for (let level = 0; level < 40; level++) deep = { not: deep };
  expect(set(deep)).toThrow("nested too deeply");
});

test("T04 A number that may hold a fraction is refused by its contract, not by its value", () => {
  const base = open(`<offer id="o">${own.replace(" />", ' rate="2" />')}</offer>`, offer);
  const conditional = (type?: "integer") => () =>
    draft(base, offer, (author) => {
      author.markProperty("s", "rate", { path: "rate" });
      const read = { read: "rate", ...(type === undefined ? {} : { type }) };
      author.setCondition(author.nameRegion("s", "s"), { atMost: [read, { value: 2 }] });
    });
  // The stored value is 2, yet a later 2.5 would have no exact comparison.
  expect(conditional()).toThrow("may hold a fraction");
  expect(states(conditional("integer")())).toEqual({ document: "met" });
  const rows = open(
    '<quote id="q" client="Ada"><row id="r" price="12.5" unit="hour" /></quote>',
    quote,
  );
  expect(() =>
    draft(rows, quote, (author) => {
      author.markProperty("r", "price", { path: "price" });
      author.setCondition(author.nameRegion("r", "r"), {
        equals: [{ read: "price" }, { value: "12.5" }],
      });
    }),
  ).toThrow("may hold a fraction");
});

test("T04 A key declared in an undecided region leaves references to it open", () => {
  const rows = open(
    '<quote id="q" client="Ada"><row id="a" key="k" price="2" unit="hour" /><row id="b" after="k" price="3" unit="day" /></quote>',
    quote,
  );
  const table = draft(rows, quote, (author) => {
    author.setCondition(author.nameRegion("a", "a"), { read: "extra", type: "boolean" });
    author.insertUse(ROOT_ID, 1, author.nameRegion("new0", "b"));
    author.setAnswer([], "extra", true);
  });
  const [use = ""] = ids(table, "templateUse");
  // The repeated reference keeps its own name. It never falls back to the original row.
  expect(JSON.stringify(projectTemplate(table, quote).root)).toContain(`"after":"${use}/k"`);
  const off = draft(table, quote, (author) => author.setAnswer([use], "extra", false), "f");
  expect(() => projectTemplate(off, quote)).toThrow(
    `reference "${use}/k" has no matching definition`,
  );
  // Admission notices it too, although the edit only fills an answer.
  const guest = room(table, quote).join("guest");
  guest.edit((author) => author.setAnswer([use], "extra", false));
  expect(guest.submit().reason).toContain("has no matching definition");
});

test("T04 Only an editor changes a condition, and undoing it keeps a later answer", () => {
  const { table, first, region } = services();
  const { authority, join } = room(
    table,
    offer,
    (actor, changes, current) => actor === "editor" || editsOnlyAnswers(changes, current),
  );
  const [editor, guest] = [join("editor"), join("guest")];
  guest.edit((author) => author.setCondition(region, undefined));
  expect(guest.submit()).toMatchObject({ outcome: "rejected", reason: "not authorized" });
  const step = editor.edit((author) =>
    author.setCondition(region, { less: [{ read: "units" }, { value: 5 }] }),
  );
  expect(editor.submit().outcome).toBe("applied");
  expect(states(authority.getTable())[first]).toBe("unmet");
  guest.edit((author) => author.setAnswer([first], "units", 11));
  expect(guest.submit().outcome).toBe("applied");
  if (step.status !== "applied") throw new Error("expected an applied step");
  expect(editor.client.undo(step.group).status).toBe("requested");
  expect(editor.submit().outcome).toBe("applied");
  expect(states(authority.getTable())[first]).toBe("met");
  expect(inputs(authority.getTable(), offer, [first])).toMatchObject({ units: ["answered", 11] });
});

test("T04 Admission refuses a condition and an answer that stop fitting each other", () => {
  const { table, first, region } = services();
  const { join } = room(table, offer);
  const [alice, bob] = [join("alice"), join("bob")];
  // Direct changes bypass the author's own check.
  alice.client.transact((builder) =>
    builder.set(region, "when", { less: [{ read: "currency" }, { value: 1 }] }),
  );
  expect(alice.submit().reason).toContain("cannot compare currency (text) with 1 (integer)");
  bob.edit((author) => author.setAnswer([first], "price", "1e3"));
  expect(bob.submit().reason).toContain("expected an exact decimal");
});

test("T04 Stored conditions are readable source", () => {
  const { table } = services();
  const source = save(table, offer);
  expect(source).toContain('{"atLeast":[{"read":"units"},{"value":10}]}');
  expect(save(open(source, offer), offer)).toBe(source);
});

test("T07 A measured duration waits while unknown, passes at 15000 ms and fails at 15001 ms", () => {
  const joint: TemplateExpression = { atMost: [{ read: "duration" }, { value: 15000 }] };
  const measured = (value?: number, type = "integer") =>
    evaluateCondition(joint, () => ({
      contract: { type },
      ...(value === undefined ? {} : { value }),
    }));
  expect(measured()).toEqual({ state: "pending", waitingFor: [{ read: "duration" }] });
  expect(measured(15000)).toEqual({ state: "met", waitingFor: [] });
  expect(measured(15001)).toEqual({ state: "unmet", waitingFor: [] });
  // A failed measurement or a fraction is an error. It never counts as an unmet limit.
  for (const wrong of [Number.NaN, 15000.5, 2 ** 53])
    expect(() => measured(wrong)).toThrow("duration");
  expect(() => measured(undefined, "number")).toThrow("may hold a fraction");

  // The same rule stored in a document behaves the same, also after reopening.
  const base = open('<contract id="c"><p id="p">Joint video and audio</p></contract>', contract);
  const table = draft(base, contract, (author) =>
    author.setCondition(author.nameRegion("p", "p"), {
      atMost: [{ read: "duration", type: "integer" }, { value: 15000 }],
    }),
  );
  for (const [value, state] of [
    [undefined, "pending"],
    [15000, "met"],
    [15001, "unmet"],
  ] as const) {
    const next = draft(table, contract, (author) => author.setAnswer([], "duration", value), "d");
    for (const copy of [next, ...reopened(next, contract)])
      expect(states(copy, contract)).toEqual({ document: state });
  }
});

test("T04 A condition waits for a shared value that cannot be read", async () => {
  const source =
    '<contract id="c"><templateRegion id="r"><script type="application/json">{"when":{"read":"approved","type":"boolean"}}</script><p id="p">Text</p></templateRegion><templateOwner id="o" path="approved" type="boolean" document="doc" epoch="e" revision="0" field="ok" /></contract>';
  const table = open(source, contract);
  const denied = await resolveOwners(table, () => Promise.resolve({ status: "denied" }));
  for (const reads of [undefined, denied]) {
    const { complete, scopes } = projectTemplate(table, contract, reads);
    expect(complete).toBe(false);
    expect(scopes[0]?.conditions[0]).toMatchObject({
      state: "pending",
      waitingFor: [{ instance: [], path: "approved" }],
    });
    expect(scopes[0]?.inputs[0]?.state).toBe("unavailable");
  }
  const reads = await resolveOwners(table, () =>
    Promise.resolve({ status: "read", value: false, type: "boolean", instance: [] }),
  );
  expect(projectTemplate(table, contract, reads)).toMatchObject({
    complete: true,
    root: { content: [] },
  });
});

test("T04 The built package evaluates conditions in a reopened document", () => {
  ensureFreshBuild();
  const result = Bun.spawnSync(["node", "examples/template-conditions.mjs"], { cwd: root });
  expect(result.stderr.toString()).toBe("");
  expect(result.stdout.toString()).toContain("TEMPLATE_CONDITIONS_OK");
}, 60_000);
