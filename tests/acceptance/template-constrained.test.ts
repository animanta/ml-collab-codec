import { expect, test } from "bun:test";
import {
  captureActionGuards,
  contentReads,
  createAllocator,
  linkMatch,
  repairMatch,
} from "../../src/index.ts";
import type { Table, TemplateRepair } from "../../src/index.ts";
import { ensureFreshBuild, root } from "../support/built.ts";
import { plan } from "../support/collections.ts";
import { apply, everywhere, only as onlyRepair, propose, view } from "../support/repairs.ts";
import { contract, inputs, open, room, save, sites } from "../support/templates.ts";
import {
  accept,
  binding,
  choice,
  conditions,
  derive,
  evidence,
  input,
  only,
  read,
  repeat,
  single,
  variable,
} from "../support/variants.ts";

const doc = (template: string, ...content: string[]): Table =>
  open(
    `<contract id="c"><templateRegion id="r">${template}</templateRegion>${content.join("")}</contract>`,
    contract,
  );
const paragraphs = (...texts: string[]): string =>
  texts.map((text, index) => `<p id="p${index}">${text}</p>`).join("");
const changes = ({ steps }: TemplateRepair) => steps.map(({ kind, message }) => [kind, message]);
const large = { greater: [{ read: "amount", type: "integer" }, { value: 10_000 }] };

test("T06 A part that a known amount requires is proposed, and one it excludes is removed", () => {
  const template = `<p id="p">Pay ${variable("v", "amount", "integer")} euros</p>${only("w", large, '<p id="q">Approval by the board needed</p>')}<p id="e">Thank you</p>`;
  const lacking = doc(template, paragraphs("Pay 20000 euros", "Thank you"));
  // The exact search reports the contradiction. The repair says how to resolve it.
  expect(single(lacking, contract).fit).toBe("conflict");
  const added = onlyRepair(lacking);
  expect(added.steps).toMatchObject([
    {
      kind: "missing",
      template: "w",
      adds: [{ tag: "p", content: ["Approval by the board needed"] }],
      needs: [],
    },
  ]);
  expect([added.values, added.conflicts, conditions(added.conditions)]).toEqual([
    { amount: 20_000 },
    [],
    [["w", true, "met"]],
  ]);
  const { table, result } = apply(lacking, added);
  expect(view(table)).toContain(
    '<p id="p0">Pay 20000 euros</p><p id="n0">Approval by the board needed</p><p id="p1">Thank you</p>',
  );
  const [match] = result.matches;
  if (match === undefined) throw new Error("expected a match");
  expect(inputs(accept(table, contract, match), contract, ["k0"])).toEqual({
    amount: ["answered", 20_000],
  });

  const surplus = doc(
    template,
    paragraphs("Pay 20 euros", "Approval by the board needed", "Thank you"),
  );
  const removed = onlyRepair(surplus);
  expect(removed.steps).toMatchObject([{ kind: "extra", parts: [{ node: "p1" }] }]);
  // The amount is what the document says. It is never changed to suit the condition.
  expect(removed.values).toEqual({ amount: 20 });
  expect(apply(surplus, removed).result.matches).toMatchObject([{ fit: "exact" }]);
});

test("T06 A repaired part keeps its limit on an unknown amount and invents none", () => {
  const template = `<p id="p">Payment terms</p>${only("w", large, '<p id="q">Approval by the board needed</p>')}<p id="e">Thank you</p>`;
  const table = doc(
    template,
    paragraphs("Payment terms", "Approval by the owner needed", "Thank you"),
  );
  const repair = onlyRepair(table);
  expect(changes(repair)).toEqual([["wording", 'replace "owner" with "board"']]);
  const pending = {
    values: {},
    missing: ["amount"],
    conditions: [{ template: "w", shown: true, state: "pending", waitingFor: ["amount"] }],
  };
  expect(repair).toMatchObject(pending);
  expect(apply(table, repair).result.matches).toMatchObject([{ fit: "exact", ...pending }]);
});

const payment = (pay: string): string =>
  `<p id="p">${pay}</p>${choice("h", "method", "one", {
    card: '<p id="q">Use the terminal</p>',
    bank: `<p id="s">Transfer it to our account within ${variable("d", "days", "integer")} days</p>`,
  })}<p id="t">Thanks</p>`;

test("T06 Alternatives that fit equally well are all proposed, whatever their length", () => {
  const table = doc(payment("Pay"), paragraphs("Pay", "Thanks"));
  const { repairs, exhausted } = propose(table);
  expect(exhausted).toBeUndefined();
  const method = (name: string) => repairs.find(({ values }) => values["method"] === name);
  const [bank, card] = [method("bank"), method("card")];
  expect(repairs).toHaveLength(2);
  expect(bank?.difference).toBe(card?.difference ?? 0);
  // Only the chosen alternative asks for its input.
  expect(repairs.map(({ steps, values }) => [values["method"], steps[0]?.needs]).sort()).toEqual([
    ["bank", ["days"]],
    ["card", []],
  ]);
  if (bank === undefined) throw new Error("expected a repair");
  expect(() => apply(table, bank)).toThrow("days: supply a value");
  expect(apply(table, bank, { values: { days: 7 } }).result.matches).toMatchObject([
    { fit: "exact", values: { method: "bank", days: 7 } },
  ]);
});

test("T06 Content close to one alternative is repaired within it", () => {
  const table = doc(
    payment("Pay"),
    paragraphs("Pay", "Transfer it to the account within 5 days", "Thanks"),
  );
  const repair = onlyRepair(table);
  expect(changes(repair)).toEqual([["wording", 'replace "the" with "our"']]);
  expect(read(repair)).toEqual({ days: ["proposed", 5], method: ["proposed", "bank"] });
});

test("T06 A stated selection decides between branches, and its value stays", () => {
  const table = doc(
    payment(`Pay by ${variable("m", "method")}`),
    paragraphs("Pay by bank", "Use the terminal", "Thanks"),
  );
  const repair = onlyRepair(table);
  expect(changes(repair).map(([kind]) => kind)).toEqual(["extra", "missing"]);
  expect(repair).toMatchObject({ values: { method: "bank" }, conflicts: [] });
  expect(repair.steps[1]?.needs).toEqual(["days"]);
});

const listing = `<p id="h">Services</p>${repeat("m", "services", `<p id="p">${variable("v", "name")}: ${variable("w", "amount", "integer")}</p>`)}<p id="f">Total due</p>`;

test("T06 Rows are repaired one by one, and a step names the item it belongs to", () => {
  const table = doc(
    listing,
    paragraphs("Services", "Design: 2", "See below", "Review: 3", "Total owed"),
  );
  const repair = onlyRepair(table);
  expect(repair.steps).toMatchObject([
    { kind: "extra", parts: [{ node: "p2" }] },
    { kind: "wording", removes: ["owed"], adds: ["due"] },
  ]);
  expect(repair.values).toEqual({
    services: [
      { name: "Design", amount: 2 },
      { name: "Review", amount: 3 },
    ],
  });
  const unreadable = doc(listing, paragraphs("Services", "Design: 2", "Review: soon", "Total due"));
  // Without the row the list would fit as well. Both repairs are offered.
  const { repairs } = propose(unreadable);
  expect(repairs.map(({ steps }) => steps.map(({ kind }) => kind)).sort()).toEqual([
    ["extra"],
    ["value"],
  ]);
  const value = repairs.find(({ steps }) => steps[0]?.kind === "value");
  if (value === undefined) throw new Error("expected a repair");
  expect(value.steps).toMatchObject([{ item: [1], needs: ["services.amount"] }]);
  expect(() => apply(unreadable, value, { values: { amount: 4 } })).toThrow("services.amount");
  expect(apply(unreadable, value, { items: { "1": { amount: 4 } } }).result.matches).toMatchObject([
    { fit: "exact", values: { services: [{ amount: 2 }, { name: "Review", amount: 4 }] } },
  ]);
});

test("T06 A damaged line between good ones is found, although nothing fixed surrounds the lines", () => {
  const lines = repeat(
    "m",
    "lines",
    `<p id="p">${variable("v", "voice")} — ${variable("w", "text")}</p>`,
  );
  const table = doc(lines, paragraphs("ALICE — Wait.", "BOB - Why?", "ALICE — Listen."));
  const repair = onlyRepair(table);
  expect(changes(repair)).toEqual([["wording", 'replace "-" with "—"']]);
  const { table: after } = apply(table, repair);
  expect(input(single(after, contract), "lines").items).toHaveLength(3);
});

/** A price table and a schedule of the same services. */
const offer = (prices: string, schedule: string, month = ""): Table =>
  open(
    `<plan id="doc"><templateRegion id="r"><prices id="t">${repeat("m", "services", `<price id="p" />${binding("b", "p", "label", "name")}${binding("a", "p", "amount", "amount")}`)}</prices><schedule id="s">${repeat("n", "services", `<delivery id="d">${variable("v", "name")} in ${variable("w", "month")}</delivery>`, month === "" ? undefined : { orderBy: month })}</schedule></templateRegion><prices id="t2">${prices}</prices><schedule id="s2">${schedule}</schedule></plan>`,
    plan,
  );
const priced = (...names: string[]): string =>
  names.map((name, at) => `<price id="x${at}" label="${name}" amount="${at}" />`).join("");
const delivered = (...texts: string[]): string =>
  texts.map((text, at) => `<delivery id="y${at}">${text}</delivery>`).join("");

test("T06 Rows without keys keep their pairs in another order while one of them is repaired", () => {
  const table = offer(
    priced("Review", "Design"),
    delivered("Design on April", "Review in May"),
    "month",
  );
  const repair = onlyRepair(table, {}, plan);
  expect(repair.steps).toMatchObject([
    { kind: "wording", item: [1], removes: ["on"], adds: ["in"] },
  ]);
  expect(input(repair, "services").items.map(evidence)).toEqual([
    [[], ["value name"]],
    [[], ["value name"]],
  ]);
});

test("T06 A row that one place lacks is added where it belongs, with what the other place says", () => {
  const table = offer(
    priced("Design", "Review", "Test"),
    delivered("Design in May", "Test in June"),
  );
  const before = save(table, plan);
  expect(single(table, plan).conflicts).toMatchObject([
    { message: "one place shows 3 items and another 2" },
  ]);
  const repair = onlyRepair(table, {}, plan);
  // The month is not written anywhere, so it is asked for.
  expect(repair.steps).toMatchObject([
    {
      kind: "missing",
      template: "n",
      at: { parent: "s2", index: 1 },
      item: [1],
      needs: ["services.month"],
      message: "add the row of services that another place shows",
    },
  ]);
  expect(save(table, plan)).toBe(before);
  const { table: after, result } = apply(
    table,
    repair,
    { items: { "1": { month: "July" } } },
    plan,
  );
  expect(view(after, plan)).toContain('<delivery id="n0">Review in July</delivery>');
  expect(after.get("s2")?.children).toEqual(["y0", "n0", "y1"]);
  expect(result).toMatchObject({ matches: [{ fit: "exact" }], repairs: [] });
});

test("T06 A keyed row is added with its reference, although the names are the same", () => {
  const table = open(
    `<plan id="doc"><templateRegion id="r"><prices id="t">${repeat("m", "services", `<price id="p" amount="0" label="Design" />${binding("b", "p", "key", "key")}`)}</prices><schedule id="s">${repeat("n", "services", `<delivery id="d">Starts in ${variable("w", "month")}</delivery>${binding("e", "d", "of", "key")}`)}</schedule></templateRegion><prices id="t2"><price id="x0" key="A" label="Design" amount="0" /><price id="x1" key="B" label="Design" amount="0" /></prices><schedule id="s2"><delivery id="y0" of="B">Starts in April</delivery></schedule></plan>`,
    plan,
  );
  const repair = onlyRepair(table, {}, plan);
  expect(repair.steps).toMatchObject([{ kind: "missing", item: [0] }]);
  const { table: after, result } = apply(table, repair, { items: { "1": { month: "May" } } }, plan);
  expect(after.get("n0")?.props["of"]).toBe("A");
  expect(after.get("s2")?.children).toEqual(["n0", "y0"]);
  const [match] = result.matches;
  if (match === undefined) throw new Error("expected a match");
  expect(input(match, "services").items.map(evidence)).toEqual([
    [[], ["key key"]],
    [[], ["key key"]],
  ]);
});

test("T05 Duplicate keys do not pair rows, and no repair claims to know which is which", () => {
  // Both schedules refer to one catalog entry, so the key stands twice in each of them.
  const shown = (id: string, words: string): string =>
    repeat(
      `m${id}`,
      "services",
      `<delivery id="d${id}">${words} ${variable(`w${id}`, words)}</delivery>${binding(`b${id}`, `d${id}`, "of", "key")}`,
    );
  const twins = (...ends: string[]): Table =>
    open(
      `<plan id="doc"><templateRegion id="r"><schedule id="s">${shown("1", "Starts")}</schedule><schedule id="t">${shown("2", "Ends")}</schedule></templateRegion><prices id="c"><price id="x" key="A" label="Design" amount="0" /></prices><schedule id="s2"><delivery id="y0" of="A">Starts April</delivery><delivery id="y1" of="A">Starts May</delivery></schedule><schedule id="t2">${ends.map((month, at) => `<delivery id="z${at}" of="A">Ends ${month}</delivery>`).join("")}</schedule></plan>`,
      plan,
    );
  const both = twins("June", "July");
  const services = input(single(both, plan), "services");
  expect(services.state).toBe("ambiguous");
  expect(services.unpaired?.map(({ candidates }) => candidates)).toEqual([
    [0, 1],
    [0, 1],
  ]);
  // One end is missing, but nothing says for which of the two.
  expect(propose(twins("June"), {}, plan).repairs).toEqual([]);
});

test("T06 Places that disagree about an item are a conflict and not a missing row", () => {
  const table = offer(priced("Design", "Review"), delivered("Design in May", "Repair in June"));
  expect(single(table, plan).conflicts).toMatchObject([
    { message: "the places do not show the same items" },
  ]);
  expect(propose(table, {}, plan).repairs).toEqual([]);
});

test("T06 Computed values are written into a repair but never overruled by one", () => {
  const sum = {
    add: [
      { read: "a", type: "integer" },
      { read: "b", type: "integer" },
    ],
  };
  const template = `<p id="p">${variable("v", "a", "integer")} and ${variable("w", "b", "integer")}</p><p id="q">Total ${variable("x", "t", "integer")} euros</p>${derive("k", "t", sum)}`;
  const absent = doc(template, paragraphs("2 and 3", "Total euros"));
  const repair = onlyRepair(absent);
  expect(repair.steps.flatMap(({ needs }) => needs)).toEqual([]);
  expect(view(apply(absent, repair).table)).toContain("Total 5 euros");
  const wrong = onlyRepair(doc(template, paragraphs("2 and 3", "Total 6 euro")));
  expect(changes(wrong)).toEqual([["wording", 'replace "euro" with "euros"']]);
  expect(wrong.conflicts).toMatchObject([{ path: "t", message: "the template computes 5 here" }]);
});

test("T06 A missing table is added empty first, and its rows follow", () => {
  const table = open(
    offerSource().replace(/<schedule id="s2">.*<\/schedule>/u, '<p id="z">End</p>'),
    plan,
  );
  const [first] = propose(table, {}, plan).repairs;
  if (first === undefined) throw new Error("expected a repair");
  expect(first.steps).toMatchObject([{ kind: "missing", adds: [{ tag: "schedule" }] }]);
  const { table: empty, result } = apply(table, first, {}, plan);
  const [rows] = result.repairs;
  if (rows === undefined) throw new Error("expected the rows");
  expect(rows.steps.map(({ item, needs }) => [item, needs])).toEqual([
    [[0], ["services.month"]],
    [[1], ["services.month"]],
  ]);
  const items = { "1": { month: "May" }, "2": { month: "June" } };
  expect(apply(empty, rows, { items }, plan, "m").result.matches).toMatchObject([{ fit: "exact" }]);
});

function offerSource(): string {
  const table = offer(priced("Design", "Review"), delivered("Design in May"));
  return save(table, plan);
}

test("T06 A repair across branches is guarded, revalidated and undone without losing other work", () => {
  const template = `<p id="p">Pay ${variable("v", "amount", "integer")} euros</p>${only("w", large, '<p id="q">Approval by the board needed</p>')}<p id="e">Thank you</p>`;
  const start = doc(template, paragraphs("Pay 20000 euros", "Thank you", "Unrelated"));
  const { authority, join } = room(start, contract);
  const [author, other] = [join("author"), join("other")];
  const repair = onlyRepair(start);
  const reads = contentReads(start, contract, [...repair.rows, "r"]);
  author.client.transact(
    (builder) => {
      const { matches } = repairMatch(builder, contract, createAllocator("n"), repair);
      const [match] = matches;
      if (match !== undefined) linkMatch(builder, contract, createAllocator("k"), match);
    },
    { policy: "test.repair/1", guards: captureActionGuards(start, reads) },
  );
  expect(author.submit().outcome).toBe("applied");
  expect(inputs(authority.getTable(), contract, ["k0"])).toEqual({ amount: ["answered", 20_000] });
  const [run = ""] = authority.getTable().get("p2")?.children ?? [];
  other.client.transact((builder) => builder.textInsert(run, 0, "Still "));
  expect(other.submit().outcome).toBe("applied");
  author.client.undo();
  expect(author.submit().outcome).toBe("applied");
  const visible = view(authority.getTable());
  expect(visible).toContain('<p id="p0">Pay 20000 euros</p><p id="p1">Thank you</p>');
  expect(visible).toContain("Still Unrelated");
  // The amount has changed since, so the approval may no longer be required.
  const [amount = ""] = authority.getTable().get("p0")?.children ?? [];
  other.client.transact((builder) => builder.textDelete(amount, 5, 4));
  expect(other.submit().outcome).toBe("applied");
  expect(sites(() => apply(authority.getTable(), repair))).toEqual(["p0"]);
});

test("T06 The search across branches and rows reports its work and its limit", () => {
  const rows = Array.from({ length: 60 }, (_, at) => `Service ${at}`);
  const months = rows.map((name, at) => `${name} ${at === 30 ? "on" : "in"} ${100 + at}`);
  const table = offer(priced(...rows), delivered(...months.reverse()));
  const reversed = propose(table, {}, plan, everywhere);
  expect(reversed.exhausted).toBeUndefined();
  expect(reversed.work.candidates).toBeGreaterThan(0);
  const stopped = propose(table, { maxSteps: 500 }, plan);
  expect(stopped).toMatchObject({
    repairs: [],
    work: { steps: 500 },
    exhausted: { limit: "steps", definition: "r" },
  });
});

test("T06 The built package repairs a table and a schedule together", () => {
  ensureFreshBuild();
  const result = Bun.spawnSync(["node", "examples/template-rows.mjs"], { cwd: root });
  expect(result.stderr.toString()).toBe("");
  expect(result.stdout.toString()).toContain("TEMPLATE_ROWS_OK");
}, 60_000);
