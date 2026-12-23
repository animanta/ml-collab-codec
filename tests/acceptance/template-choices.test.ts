import { expect, test } from "bun:test";
import {
  applyChanges,
  editsOnlyAnswers,
  planTemplateRename,
  previewTemplateImpact,
  projectTemplate,
  ROOT_ID,
} from "../../src/index.ts";
import type { JsonValue, Table, TemplateSchema } from "../../src/index.ts";
import {
  contract,
  draft,
  ids,
  inputs,
  offer,
  open,
  reopened,
  room,
  run,
  shown,
  sites,
} from "../support/templates.ts";

type Answers = Readonly<Record<string, JsonValue | undefined>>;

function answer(
  table: Table,
  schema: TemplateSchema,
  values: Answers,
  instance: readonly string[] = [],
): Table {
  return draft(
    table,
    schema,
    (author) => {
      for (const [path, value] of Object.entries(values)) author.setAnswer(instance, path, value);
    },
    `a${table.size}-`,
  );
}

/** One payment method, with an answer of its own in one alternative. */
function payment(): Table {
  const base = open(
    '<contract id="c"><p id="card">By card</p><p id="bank">By transfer to Ada</p><p id="z">End</p></contract>',
    contract,
  );
  return draft(
    base,
    contract,
    (author) => {
      author.markText({ run: run(base, "bank"), from: 15, to: 18 }, { path: "payee" });
      author.createChoice(
        [
          { region: author.nameRegion("card", "card"), option: "card" },
          { region: author.nameRegion("bank", "bank"), option: "transfer" },
        ],
        { path: "method", select: "one" },
      );
    },
    "m",
  );
}

const rows = ["design", "review", "support"];

/** Optional services as whole rows. */
function services(limits: { minimum?: number; maximum?: number } = {}): Table {
  const items = rows
    .map((name) => `<service id="${name}" units="1" price="2.00" currency="EUR" />`)
    .join("");
  return draft(
    open(`<offer id="o">${items}</offer>`, offer),
    offer,
    (author) => {
      const alternatives = rows.map((option) => ({
        region: author.nameRegion(option, option),
        option,
      }));
      author.createChoice(alternatives, { path: "extras", select: "many", ...limits });
    },
    "m",
  );
}

const visible = (table: Table): string[] =>
  (projectTemplate(table, offer).root.content ?? []).flatMap((item) =>
    typeof item === "string" || item.tag !== "service" ? [] : [item.id ?? ""],
  );

test("T04 One alternative is shown, and its answers survive while another is selected", () => {
  const table = payment();
  const open = projectTemplate(table, contract);
  expect(open.complete).toBe(false);
  expect(open.scopes[0]?.inputs.find(({ path }) => path === "method")).toMatchObject({
    state: "unanswered",
    contract: { type: "string", enum: ["card", "transfer"] },
  });
  expect(open.scopes[0]?.conditions.map(({ state }) => state)).toEqual(["pending", "pending"]);
  const bank = answer(table, contract, { method: "transfer" });
  const card = answer(bank, contract, { method: "card" });
  const back = answer(card, contract, { method: "transfer" });
  const text = (body: string) => `<contract id="c">${body}<p id="z">End</p></contract>`;
  const compact = (current: Table) =>
    shown(projectTemplate(current, contract), contract).replace(/\n\s*/gu, "");
  for (const copy of [card, ...reopened(card, contract)]) {
    const projection = projectTemplate(copy, contract);
    expect(projection.complete).toBe(true);
    expect(compact(copy)).toBe(text('<p id="card">By card</p>'));
    expect(projection.scopes[0]?.inputs.find(({ path }) => path === "payee")).toMatchObject({
      state: "answered",
      value: "Ada",
      dormant: true,
    });
  }
  for (const copy of [back, ...reopened(back, contract)])
    expect(compact(copy)).toBe(text('<p id="bank">By transfer to Ada</p>'));
  const payee = (current: Table) =>
    ids(current, "templateAnswer").filter((id) => current.get(id)?.props["path"] === "payee");
  expect(payee(back)).toEqual(payee(table));
});

test("T04 An answer outside the alternatives is refused, and so is deleting the selected one", () => {
  const table = answer(payment(), contract, { method: "card" });
  expect(() => projectTemplate(answer(table, contract, { method: "cash" }), contract)).toThrow(
    "method",
  );
  const { join } = room(table, contract);
  const [alice, bob] = [join("alice"), join("bob")];
  alice.edit((author) => author.setAnswer([], "method", "cash"));
  expect(alice.submit().outcome).toBe("rejected");
  const [region = ""] = ids(table, "templateRegion");
  bob.client.transact((builder) => builder.deleteNode(region));
  expect(bob.submit()).toMatchObject({ outcome: "rejected" });
});

test("T04 Two people who select different alternatives at once cannot both succeed", () => {
  const table = answer(payment(), contract, { method: "card" });
  const { authority, join } = room(answer(table, contract, { method: undefined }), contract);
  const [alice, bob] = [join("alice"), join("bob")];
  alice.edit((author) => author.setAnswer([], "method", "card"));
  bob.edit((author) => author.setAnswer([], "method", "transfer"));
  expect(alice.submit().outcome).toBe("applied");
  expect(bob.submit()).toMatchObject({ outcome: "rejected" });
  expect(inputs(authority.getTable(), contract)).toMatchObject({ method: ["answered", "card"] });
});

test("T04 Whole rows are selected independently and keep document order", () => {
  const table = services();
  expect(projectTemplate(table, offer).complete).toBe(false);
  const some = answer(table, offer, { "extras.support": true, "extras.design": true });
  // The remaining clause is still undecided. That is not a refusal.
  expect(projectTemplate(some, offer).complete).toBe(false);
  const all = answer(some, offer, { "extras.review": false });
  for (const copy of [all, ...reopened(all, offer)]) {
    expect(projectTemplate(copy, offer).complete).toBe(true);
    expect(visible(copy)).toEqual(["design", "support"]);
  }
  const whole = answer(table, offer, { extras: { design: false, review: true, support: false } });
  expect(visible(whole)).toEqual(["review"]);
  expect(projectTemplate(whole, offer).complete).toBe(true);
});

test("T04 Two people select different optional rows at the same time", () => {
  const { authority, join } = room(services(), offer);
  const [alice, bob] = [join("alice"), join("bob")];
  alice.edit((author) => author.setAnswer([], "extras.design", true));
  bob.edit((author) => author.setAnswer([], "extras.support", true));
  expect([alice.submit().outcome, bob.submit().outcome]).toEqual(["applied", "applied"]);
  expect(visible(authority.getTable())).toEqual(["design", "support"]);
});

test("T04 A maximum settles the undecided alternatives and refuses one more", () => {
  const table = services({ maximum: 1 });
  const one = answer(table, offer, { "extras.review": true });
  for (const copy of [one, ...reopened(one, offer)]) {
    expect(visible(copy)).toEqual(["review"]);
    expect(projectTemplate(copy, offer).complete).toBe(true);
    expect(inputs(copy, offer)).toMatchObject({ "extras.design": ["default", false] });
  }
  const [choice = ""] = ids(table, "templateChoice");
  const two = answer(one, offer, { "extras.design": true });
  const at = sites(() => projectTemplate(two, offer));
  expect(at).toHaveLength(3);
  expect(at).toContain(choice);
  // The maximum also holds between two people who each made a valid selection.
  const { join } = room(table, offer);
  const [alice, bob] = [join("alice"), join("bob")];
  alice.edit((author) => author.setAnswer([], "extras.design", true));
  bob.edit((author) => author.setAnswer([], "extras.review", true));
  expect(alice.submit().outcome).toBe("applied");
  expect(bob.submit().reason).toContain("2 alternatives are selected, at most 1");
  // An object answer that leaves members out is settled in the same way.
  const data = answer(table, offer, { extras: { support: true } });
  expect(visible(data)).toEqual(["support"]);
  expect(projectTemplate(data, offer).complete).toBe(true);
});

test("T04 A minimum is refused only once it cannot be met", () => {
  const table = services({ minimum: 2 });
  const one = answer(table, offer, { "extras.review": false });
  expect(projectTemplate(one, offer).complete).toBe(false);
  expect(() => projectTemplate(answer(one, offer, { "extras.design": false }), offer)).toThrow(
    "at least 2 alternatives must be selected",
  );
  expect(() => services({ minimum: 4 })).toThrow("cannot be selected");
  expect(() => services({ minimum: 2, maximum: 1 })).toThrow("cannot be selected");
});

test("T04 A condition of an alternative applies on top of the selection", () => {
  const table = draft(services(), offer, (author) => {
    author.setCondition(ids(services(), "templateRegion")[0] ?? "", {
      read: "signed",
      type: "boolean",
    });
  });
  const off = answer(table, offer, {
    extras: { design: true, review: false, support: false },
    signed: false,
  });
  expect(visible(off)).toEqual([]);
  expect(visible(answer(off, offer, { signed: true }))).toEqual(["design"]);
});

test("T04 Each linked use makes its own selection", () => {
  let use = "";
  const table = draft(payment(), contract, (author) => {
    const [choice = ""] = ids(payment(), "templateChoice");
    use = author.insertUse(ROOT_ID, 1, author.nameRegion(choice, choice, "payment"));
    author.setAnswer([], "method", "card");
    author.setAnswer([use], "method", "transfer").setAnswer([use], "payee", "Bob");
  });
  const text = shown(projectTemplate(table, contract), contract);
  expect(text).toContain("By card");
  expect(text).toContain("By transfer to Bob");
  expect(text).not.toContain("Ada");
  const changed = answer(table, contract, { method: "transfer" });
  expect(previewTemplateImpact(table, changed, contract)).toEqual([
    { instance: [use], change: "unchanged" },
  ]);
  const region = ids(table, "templateRegion")[0] ?? "";
  expect(() =>
    draft(table, contract, (author) => author.insertUse(ROOT_ID, 0, region), "again"),
  ).toThrow("without its choice");
});

test("T04 A malformed choice is refused where it is wrong", () => {
  const source = (choice: string, regions: string) =>
    open(
      `<contract id="c"><templateChoice id="k" path="x" ${choice}>${regions}</templateChoice></contract>`,
      contract,
    );
  const at = (choice: string, regions: string) =>
    sites(() => projectTemplate(source(choice, regions), contract));
  const a = '<templateRegion id="a" option="one" />';
  expect(at('select="one"', "")).toEqual(["k"]);
  expect(at('select="one"', `${a}<templateRegion id="b" option="one" />`)).toEqual(["a", "b"]);
  expect(at('select="one"', '<templateRegion id="b" />')).toEqual(["b"]);
  expect(at('select="one" maximum="1"', a)).toEqual(["k"]);
  expect(at('select="many"', '<templateRegion id="b" option="a.b" />')).toEqual(["b"]);
  expect(at('select="one"', '<templateRegion id="b" option="x" isolated="true" />')).toEqual(["b"]);
  const loose = open('<contract id="c"><templateRegion id="b" option="x" /></contract>', contract);
  expect(sites(() => projectTemplate(loose, contract))).toEqual(["b"]);
});

test("T04 An alternative that another use of the path rules out is reported", () => {
  const base = open(
    '<offer id="o" installation="yes"><note id="a">With</note><note id="b">Maybe</note></offer>',
    offer,
  );
  const build = (second: string) =>
    draft(base, offer, (author) => {
      author.markProperty("o", "installation", { path: "installation" });
      author.createChoice(
        [
          { region: author.nameRegion("a", "a"), option: "yes" },
          { region: author.nameRegion("b", "b"), option: second },
        ],
        { path: "installation", select: "one" },
      );
    });
  expect(shown(projectTemplate(build("no"), offer), offer)).toContain("With");
  expect(() => build("maybe")).toThrow('does not allow "maybe"');
});

test("T04 Renaming reaches the choice, its options and their answers", () => {
  const rename = (table: Table, schema: TemplateSchema, from: string, to: string) =>
    applyChanges(
      table,
      planTemplateRename(table, schema, from, to).effects.map(({ change }) => change),
    );
  const picked = answer(services(), offer, {
    "extras.design": true,
    "extras.review": false,
    "extras.support": false,
  });
  const option = rename(picked, offer, "extras.design", "concept");
  expect(visible(option)).toEqual(["design"]);
  expect(inputs(option, offer)).toMatchObject({ "extras.concept": ["answered", true] });
  const group = rename(option, offer, "extras", "options");
  expect(visible(group)).toEqual(["design"]);
  expect(Object.keys(inputs(group, offer)).sort()).toEqual([
    "options.concept",
    "options.review",
    "options.support",
  ]);
  const method = rename(answer(payment(), contract, { method: "card" }), contract, "method", "by");
  expect(inputs(method, contract)).toMatchObject({ by: ["answered", "card"] });
});

test("T04 A person who may only fill can select but not change the choice", () => {
  const table = services();
  const [choice = ""] = ids(table, "templateChoice");
  const { authority, join } = room(table, offer, (_actor, changes, current) =>
    editsOnlyAnswers(changes, current),
  );
  const guest = join("guest");
  guest.client.transact((builder) => builder.set(choice, "maximum", 1));
  expect(guest.submit().reason).toBe("not authorized");
  const step = guest.edit((author) => author.setAnswer([], "extras.design", true));
  expect(guest.submit().outcome).toBe("applied");
  if (step.status !== "applied") throw new Error("expected an applied step");
  guest.client.undo(step.group);
  expect(guest.submit().outcome).toBe("applied");
  expect(inputs(authority.getTable(), offer)).toMatchObject({ "extras.design": "unanswered" });
});
