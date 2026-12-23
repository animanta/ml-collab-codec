import { expect, test } from "bun:test";
import {
  ChangeBuilder,
  applyChanges,
  planTemplateRename,
  TemplateAuthor,
  createAllocator,
  editsOnlyAnswers,
  projectTemplate,
  readOwner,
  resolveOwners,
  ROOT_ID,
  tableAtRevision,
} from "../../src/index.ts";
import type { OwnerReads, PinnedReference, Table } from "../../src/index.ts";
import { ensureFreshBuild, root } from "../support/built.ts";
import { directory, share } from "../support/owners.ts";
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

const letter = (path: string) =>
  open(
    `<contract id="c"><p id="p">Dear <templateVariable id="v" path="${path}" /></p></contract>`,
    contract,
  );

/** A letter whose linked use keeps its own name beside the shared one. */
const letterWithAlias = open(
  '<contract id="c"><templateRegion id="g"><p id="p">Dear <templateVariable id="v" path="name" /></p></templateRegion><templateUse id="u" region="g"><templateAnswer id="x" path="name">Countess</templateAnswer></templateUse></contract>',
  contract,
);

const invoice = open(
  '<quote id="q"><row id="r" price="3" unit="day" /><templateBinding id="b" element="q" property="client" path="payer.name" /></quote>',
  quote,
);

const link = (table: Table): string => ids(table, "templateOwner")[0] ?? "";

async function linkedLetter(
  owner = directory(),
  source = letter("name"),
  path = "name",
  field = "person.name",
) {
  const pin = owner.pin(field);
  const { table } = await share(
    source,
    contract,
    owner.as(true),
    (author) => author.link([], path, pin),
    [pin],
  );
  return { owner, table };
}

test("T01 Two templates share one exact owner from saved data and advance separately", async () => {
  const owner = directory();
  const pin = owner.pin("person.name");
  const first = await share(
    letterWithAlias,
    contract,
    owner.as(true),
    (author) => author.link([], "name", pin),
    [pin],
  );
  // The second template calls the same field by its own local path.
  const second = await share(
    invoice,
    quote,
    owner.as(true),
    (author) => author.link([], "payer.name", pin),
    [pin],
  );
  const third = open('<contract id="c"><p id="p">Dear Ada Lovelace</p></contract>', contract);

  const editor = owner.join("editor");
  editor.edit((author) => author.setAnswer([], "person.name", "Ada King"));
  expect(editor.submit().outcome).toBe("applied");

  for (const table of reopened(first.table, contract)) {
    const reads = await resolveOwners(table, owner.as(true));
    expect(inputs(table, contract, [], reads)).toEqual({ name: ["answered", "Ada Lovelace"] });
    expect(inputs(table, contract, ["u"], reads)).toEqual({ name: ["answered", "Countess"] });
    const input = projectTemplate(table, contract, reads).scopes[0]?.inputs[0];
    expect(input?.owners).toEqual([
      { path: "name", link: link(table), reference: pin, status: "read", instance: [] },
    ]);
  }
  for (const table of reopened(second.table, quote)) {
    const reads = await resolveOwners(table, owner.as(true));
    expect(inputs(table, quote, [], reads)).toEqual({ "payer.name": ["answered", "Ada Lovelace"] });
  }

  // Preview the newer revision on a detached draft, then keep it for this document only.
  const next = owner.pin("person.name");
  expect(next.revision).toBe(pin.revision + 1);
  const before = save(first.table, contract);
  const advanced = await share(
    first.table,
    contract,
    owner.as(true),
    (author) => author.selectRevision(link(first.table), next),
    [next],
  );
  const text = shown(projectTemplate(advanced.table, contract, advanced.reads), contract);
  expect(text).toContain("Dear Ada King");
  expect(text).toContain("Dear Countess");
  expect(save(first.table, contract)).toBe(before);
  const reads = await resolveOwners(second.table, owner.as(true));
  expect(inputs(second.table, quote, [], reads)).toEqual({
    "payer.name": ["answered", "Ada Lovelace"],
  });
  expect(shown(projectTemplate(third, contract), contract)).toBe(save(third, contract));
});

test("T01 A record of a linked use is an owner with its region as provenance", async () => {
  const { authority } = room(letterWithAlias, contract);
  const reference: PinnedReference = { ...authority.scope(), ...at(0), node: "u", field: "name" };
  const lookup = (wanted: PinnedReference) => {
    const table = tableAtRevision(authority, wanted);
    if (table === undefined) throw new Error("expected the revision");
    return Promise.resolve(readOwner(table, contract, wanted));
  };
  const { table, reads } = await share(
    letter("name"),
    contract,
    lookup,
    (author) => author.link([], "name", reference),
    [reference],
  );
  const [source] = projectTemplate(table, contract, reads).scopes[0]?.inputs[0]?.owners ?? [];
  expect(source).toMatchObject({ status: "read", instance: ["u"], region: "g" });
});

function at(revision: number) {
  return { document: "doc", epoch: "epoch", revision };
}

test("T02 A reader without access sees an unavailable input and none of the owner's data", async () => {
  const { owner, table } = await linkedLetter();
  expect(save(table, contract)).not.toContain("Ada");
  for (const [status, lookup] of [
    ["denied", owner.as(false)],
    ["missing", () => Promise.resolve({ status: "missing" } as const)],
    ["unreachable", () => Promise.resolve({ status: "unreachable" } as const)],
  ] as const) {
    const reads = await resolveOwners(table, lookup);
    const projection = projectTemplate(table, contract, reads);
    const input = projection.scopes[0]?.inputs[0];
    expect(input).toMatchObject({ state: "unavailable", owners: [{ status }] });
    expect(input).not.toHaveProperty("value");
    expect(projection.complete).toBe(false);
    expect(JSON.stringify(projection)).not.toContain("Ada");
  }
  // Without a lookup the document still opens, and says that nobody asked.
  expect(projectTemplate(table, contract).scopes[0]?.inputs[0]).toMatchObject({
    state: "unavailable",
    owners: [{ status: "unread" }],
  });
  // A failing lookup is a host error, not an unavailable value.
  const failure = await resolveOwners(table, () => Promise.reject(new Error("host bug"))).catch(
    (error: unknown) => String(error),
  );
  expect(failure).toContain("host bug");
  // Linking needs access as well.
  const pin = owner.pin("person.name");
  const refused = await share(
    letter("name"),
    contract,
    owner.as(false),
    (author) => author.link([], "name", pin),
    [pin],
  ).catch((error: unknown) => String(error));
  expect(refused).toContain("not available (denied)");
  expect(refused).not.toContain("Ada");
});

test("T02 An unavailable value is neither unanswered nor replaced by a default", async () => {
  const owner = directory();
  const rate = owner.pin("person.rate");
  const base = open(
    '<contract id="c"><templateRegion id="g"><p id="p"><templateVariable id="v" path="rate" type="integer"><script type="application/json">{"contract":{"default":5}}</script></templateVariable></p></templateRegion><templateUse id="u" region="g"><templateConnection id="k" path="rate" to="rate" /></templateUse></contract>',
    contract,
  );
  const { table, reads } = await share(
    base,
    contract,
    owner.as(true),
    (author) => author.link([], "rate", rate),
    [rate],
  );
  expect(inputs(table, contract, ["u"], reads)).toEqual({ rate: ["answered", 30] });
  const denied = await resolveOwners(table, owner.as(false));
  expect(inputs(table, contract, [], denied)).toEqual({ rate: "unavailable" });
  expect(inputs(table, contract, ["u"], denied)).toEqual({ rate: "unavailable" });
  const inner = projectTemplate(table, contract, denied).scopes[1]?.inputs[0];
  expect(inner?.owners).toMatchObject([{ status: "denied", reference: rate }]);

  // The owner has no contact yet. That is an unanswered input, with a known owner.
  const contact = owner.pin("person.contact");
  const card = open(
    '<quote id="q" client="x"><row id="r" price="1" unit="day" /><templateBinding id="b" element="r" property="contact" path="to" /></quote>',
    quote,
  );
  const shared = await share(
    card,
    quote,
    owner.as(true),
    (author) => author.link([], "to", contact),
    [contact],
  );
  expect(projectTemplate(shared.table, quote, shared.reads).scopes[0]?.inputs[0]).toMatchObject({
    state: "unanswered",
    owners: [{ status: "read" }],
  });
});

test("T02 A pin survives owner edits until the owner's history can no longer recover it", async () => {
  const { owner, table } = await linkedLetter();
  const editor = owner.join("editor");
  for (const name of ["Ada King", "A. King", "Augusta Ada King"]) {
    editor.edit((author) => author.setAnswer([], "person.name", name));
    expect(editor.submit().outcome).toBe("applied");
    const reads = await resolveOwners(table, owner.as(true));
    expect(inputs(table, contract, [], reads)).toEqual({ name: ["answered", "Ada Lovelace"] });
  }
  owner.authority.pruneTransitionsThrough(1);
  const pruned = await resolveOwners(table, owner.as(true));
  expect(projectTemplate(table, contract, pruned).scopes[0]?.inputs[0]).toMatchObject({
    state: "unavailable",
    owners: [{ status: "missing" }],
  });
  // Other histories, future revisions and unknown records are missing too, never a nearby value.
  const pin = owner.pin("person.name");
  for (const wrong of [
    { ...pin, epoch: "restarted" },
    { ...pin, document: "other" },
    { ...pin, revision: 99 },
    { ...pin, node: "nobody" },
    { ...pin, field: "person.nickname" },
  ])
    expect(await owner.as(true)(wrong)).toEqual({ status: "missing" });
});

test("T02 Type conflicts name both sites without reading the owner, and bad values never replace a pin", async () => {
  const { owner, table } = await linkedLetter(directory(), letter("rate"), "rate", "person.rate");
  // Untyped prose takes the recorded type of the owner.
  expect(projectTemplate(table, contract).scopes[0]?.inputs[0]?.contract).toEqual({
    type: "number",
  });
  const id = link(table);
  expect(
    sites(() =>
      projectTemplate(
        draft(table, contract, (_author, builder) => builder.set("v", "type", "boolean")),
        contract,
      ),
    ),
  ).toEqual([id, "v"].sort());

  const narrowed = draft(table, contract, (_author, builder) =>
    builder.set("v", "contract", { maximum: 40 }),
  );
  const editor = owner.join("editor");
  editor.edit((author) => author.setAnswer([], "person.rate", 50));
  expect(editor.submit().outcome).toBe("applied");
  const next = owner.pin("person.rate");
  const refused = await share(
    narrowed,
    contract,
    owner.as(true),
    (author) => author.selectRevision(id, next),
    [next],
  ).catch((error: unknown) => String(error));
  expect(refused).toContain("rate");

  // Someone without access can narrow the contract. Readers then see the mismatch, not a failure.
  const broken = draft(table, contract, (_author, builder) =>
    builder.set("v", "contract", { maximum: 10 }),
  );
  const reads = await resolveOwners(broken, owner.as(true));
  const input = projectTemplate(broken, contract, reads).scopes[0]?.inputs[0];
  expect(input).toMatchObject({ state: "unavailable", owners: [{ status: "mismatch" }] });
  expect(input?.owners?.[0]?.diagnostics?.map(({ at }) => at)).toContain(id);
});

test("T02 Owner edits stay at the owner and meet its own rights and revisions", async () => {
  const owner = directory((actor) => actor !== "guest");
  const { table } = await linkedLetter(owner);
  const before = save(table, contract);
  // Neither filling nor clearing here can shadow or detach the owner's answer.
  for (const value of ["Someone", undefined])
    expect(
      sites(() => draft(table, contract, (author) => author.setAnswer([], "name", value))),
    ).toEqual([link(table)]);

  const guest = owner.join("guest");
  guest.edit((author) => author.setAnswer([], "person.name", "Mallory"));
  expect(guest.submit()).toMatchObject({ outcome: "rejected", reason: "not authorized" });

  const [one, two] = [owner.join("one"), owner.join("two")];
  one.edit((author) => author.setAnswer([], "person.rate", 40));
  two.edit((author) => author.setAnswer([], "person.rate", 60));
  expect(one.submit().outcome).toBe("applied");
  expect(two.client.getStatus().retained.map(({ status }) => status)).toEqual(["conflict"]);
  expect(inputs(owner.authority.getTable(), quote)).toMatchObject({
    "person.rate": ["answered", 40],
  });
  expect(save(table, contract)).toBe(before);
});

test("T02 Selecting a revision is an authoring step that undo reverses", async () => {
  const { owner, table } = await linkedLetter();
  const editor = owner.join("editor");
  for (const name of ["Ada King", "A. King"]) {
    editor.edit((author) => author.setAnswer([], "person.name", name));
    editor.submit();
  }
  const { authority, join } = room(table, contract, (actor, changes, current) =>
    actor === "filler" ? editsOnlyAnswers(changes, current) : true,
  );
  const id = link(table);
  const [alice, bob, filler] = [join("alice"), join("bob"), join("filler")];
  const select = (revision: number) => (_author: unknown, builder: { set: Setter }) => {
    builder.set(id, "revision", revision);
  };
  filler.edit(select(1));
  expect(filler.submit()).toMatchObject({ outcome: "rejected", reason: "not authorized" });
  // The authority admits the pin without contacting the owner.
  const step = alice.edit(select(1));
  bob.edit(select(2));
  expect(alice.submit().outcome).toBe("applied");
  expect(bob.client.getStatus().retained.map(({ status }) => status)).toEqual(["conflict"]);
  const show = async () => {
    const current = authority.getTable();
    return inputs(current, contract, [], await resolveOwners(current, owner.as(true)));
  };
  expect(await show()).toEqual({ name: ["answered", "Ada King"] });
  if (step.status !== "applied") throw new Error("expected an applied step");
  expect(alice.client.undo(step.group).status).toBe("requested");
  expect(alice.submit().outcome).toBe("applied");
  expect(await show()).toEqual({ name: ["answered", "Ada Lovelace"] });
});

type Setter = (node: string, path: string, value: number) => unknown;

test("T02 Linking keeps an equal answer, refuses a different one, and release is explicit", async () => {
  const owner = directory();
  const pin = owner.pin("person.name");
  const attempt = (answer: string) =>
    share(
      draft(letter("name"), contract, (author) => author.setAnswer([], "name", answer)),
      contract,
      owner.as(true),
      (author) => author.link([], "name", pin),
      [pin],
    );
  const { table, reads } = await attempt("Ada Lovelace");
  expect(ids(table, "templateAnswer")).toEqual([]);
  expect(await attempt("Ada L.").catch((error: unknown) => String(error))).toContain("differs");

  const release = (answer?: string) =>
    share(table, contract, owner.as(true), (author) => author.release(link(table), answer));
  expect(inputs((await release()).table, contract)).toEqual({ name: "unanswered" });
  expect(inputs((await release("Ada L.")).table, contract)).toEqual({
    name: ["answered", "Ada L."],
  });

  // A third document links the owner itself, not a document that only shares its value.
  const relay = room(table, contract).authority;
  const second = { ...at(relay.getRevision()), field: "name" };
  expect(readOwner(relay.getTable(), contract, second)).toEqual({ status: "elsewhere" });
  // Another use of the shared value can be marked once the value is known.
  const builder = new ChangeBuilder(
    open(
      save(table, contract).replace("</contract>", '<p id="z">Ada Lovelace</p></contract>'),
      contract,
    ),
    { replica: "mark", seq: 1 },
  );
  const range = { run: run(builder.current(), "z"), from: 0, to: 12 };
  const mark = (owners?: OwnerReads) =>
    new TemplateAuthor(
      new ChangeBuilder(builder.current(), { replica: "mark", seq: 2 }),
      contract,
      createAllocator("mark"),
      owners,
    ).markText(range, { path: "name" });
  expect(mark(reads)).toBe("mark0");
  expect(() => mark()).toThrow("more than one answer");
});

test("T02 A shared member keeps its owner inside a partly local object", async () => {
  const owner = directory();
  const pin = owner.pin("person.name");
  const card = open(
    '<quote id="q" client="x"><row id="r" price="1" unit="day" /><templateBinding id="b" element="r" property="contact" path="to" /><templateAnswer id="a" path="to.city">Oslo</templateAnswer></quote>',
    quote,
  );
  const { table, reads } = await share(
    draft(card, quote, (_author, builder) => {
      builder.set(ROOT_ID, "client", undefined);
      builder.insertNode(ROOT_ID, 0, {
        id: "b2",
        tag: "templateBinding",
        props: { element: "q", property: "client", path: "to.name" },
      });
    }),
    quote,
    owner.as(true),
    (author) => author.link([], "to.name", pin),
    [pin],
  );
  expect(inputs(table, quote, [], reads)).toEqual({
    to: ["answered", { city: "Oslo", name: "Ada Lovelace" }],
    "to.name": ["answered", "Ada Lovelace"],
  });
  const denied = projectTemplate(table, quote, await resolveOwners(table, owner.as(false)));
  expect(denied.scopes[0]?.inputs.map(({ path, state }) => [path, state]).sort()).toEqual([
    ["to", "unavailable"],
    ["to.name", "unavailable"],
  ]);
  // The owner's answer to a lookup holds the one field and nothing else of its document.
  expect(await owner.as(true)(pin)).toEqual({
    status: "read",
    value: "Ada Lovelace",
    type: "string",
    instance: [],
  });
});

test("T02 A condition on a value the reader may not see stays pending", async () => {
  const { owner, table } = await linkedLetter(
    directory(),
    open(
      '<contract id="c"><templateRegion id="g"><script type="application/json">{"when":{"equals":[{"read":"name"},{"value":"Ada Lovelace"}]}}</script><p id="p">Hello</p></templateRegion></contract>',
      contract,
    ),
  );
  const state = async (mayRead: boolean) => {
    const reads = await resolveOwners(table, owner.as(mayRead));
    const { scopes, complete } = projectTemplate(table, contract, reads);
    return [scopes[0]?.conditions[0]?.state, complete];
  };
  expect(await state(true)).toEqual(["met", true]);
  // Neither the text nor its absence may tell the reader what the owner answered.
  expect(await state(false)).toEqual(["pending", false]);
});

test("T01 Renaming a shared input keeps its owner and refuses to rename the owner's members", async () => {
  const { owner, table } = await linkedLetter();
  const apply = (from: string, to: string) =>
    applyChanges(
      table,
      planTemplateRename(table, contract, from, to).effects.map(({ change }) => change),
    );
  const renamed = apply("name", "recipient");
  const reads = await resolveOwners(renamed, owner.as(true));
  expect(inputs(renamed, contract, [], reads)).toEqual({ recipient: ["answered", "Ada Lovelace"] });
  const whole = open(
    save(letter("who.name"), contract).replace(
      "</contract>",
      '<templateOwner id="o" path="who" type="object" document="doc" epoch="epoch" revision="0" field="person.contact" /></contract>',
    ),
    contract,
  );
  expect(sites(() => planTemplateRename(whole, contract, "who.name", "label"))).toEqual(["o"]);
});

test("T02 The built package shares a value between independent authorities", () => {
  ensureFreshBuild();
  const result = Bun.spawnSync(["node", "examples/shared-values.mjs"], { cwd: root });
  expect(result.stderr.toString()).toBe("");
  expect(result.stdout.toString()).toContain("SHARED_VALUES_OK");
}, 60_000);
