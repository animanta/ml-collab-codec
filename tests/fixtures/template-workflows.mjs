/**
 * Both ways of working with templates and both reasons for it, on two host formats, through the
 * built package. Run one scenario by name, or all of them without an argument:
 *
 *   bun run build && node tests/fixtures/template-workflows.mjs
 */
import assert from "node:assert/strict";
import {
  Authority,
  OwnerAuthor,
  PinAuthor,
  ROOT_ID,
  captureActionGuards,
  contentReads,
  copyMatch,
  editsOnlyAnswers,
  linkMatch,
  listPins,
  previewTemplateImpact,
  projectTemplate,
  proposeRepairs,
  readOwner,
  readStructure,
  repairMatch,
  resolveOwners,
  resolveStructures,
  tableAtRevision,
  templateValidator,
} from "ml-collab-codec";
import { join, submit } from "../../examples/lib/composition.mjs";
import {
  author,
  document,
  everywhere,
  hosts,
  inputOf,
  offer,
  reopen,
  save,
  search,
  show,
  single,
  stage,
  stored,
  tools,
} from "./workflow-hosts.mjs";

const DESIGN = { name: "Design", amount: 200, month: "2027-05" };
const REVIEW = { name: "Review", amount: 300, month: "2027-04" };
const AUDIT = { name: "Audit", amount: 700, month: "2027-01" };

const template = (host, ...others) =>
  author(host, document(host, offer(host, "t", { items: [DESIGN] }), ...others), "t");

/** People at one authority. Everybody hears of each accepted edit. */
function room(host, table, { authorize, id = "doc" } = {}) {
  const authority = Authority.create(id, "epoch", table, {
    schema: host.schema.stored,
    validators: [templateValidator(host.schema)],
    ...(authorize && { authorize }),
  });
  const people = new Map();
  let edits = 0;
  const person = (name) => {
    if (!people.has(name)) people.set(name, join(authority, name));
    return people.get(name);
  };
  const send = (name) => {
    const client = person(name);
    const peers = [...people.values()].filter((peer) => peer !== client);
    return submit(authority, client, peers).outcome;
  };
  const edit = (name, change, action) => {
    person(name).transact(
      (builder) => change(tools(host.schema, builder, `${name}${++edits}-`)),
      action,
    );
    return () => send(name);
  };
  return { authority, person, send, edit, table: () => authority.getTable() };
}

const guarded = ({ schema }, table, rows) => ({
  policy: "workflow/1",
  guards: captureActionGuards(table, contentReads(table, schema, rows)),
});

/** The inputs of every scope by path. Saving does not keep the order in which they were marked. */
const interfaces = ({ schema }, table) =>
  projectTemplate(table, schema).scopes.map(({ instance, inputs }) => [
    instance,
    Object.fromEntries(inputs.map((input) => [input.path, input])),
  ]);

const each = (check) => Object.values(hosts).map(check);
/** Run on both formats and require the same answer. */
const alike = (check) => {
  const [first, ...others] = each(check);
  for (const other of others) assert.deepEqual(other, first);
  return first;
};

const scenarios = {
  /** First workflow: mark an ordinary document and read the interface that follows. */
  markup() {
    const found = alike((host) => {
      const plain = document(host, offer(host, "t", { items: [DESIGN] }));
      const { table } = author(host, plain, "t");
      assert.equal(show(host, table), show(host, plain));
      const { complete, scopes } = projectTemplate(table, host.schema);
      assert.equal(complete, true);
      for (const again of reopen(host, table))
        assert.deepEqual(interfaces(host, again), interfaces(host, table));
      const [{ inputs }] = scopes;
      const item = scopes.find(({ collection }) => collection !== undefined);
      const read = (list) =>
        Object.fromEntries(
          list.map(({ path, state, contract, value }) => [path, [state, contract?.type, value]]),
        );
      return { document: read(inputs), item: read(item.inputs) };
    });
    assert.deepEqual(found, {
      document: {
        services: ["answered", undefined, undefined],
        payment: ["answered", "string", "card"],
        iban: ["answered", "string", "DE1"],
        "terms.days": ["answered", "integer", 30],
        total: ["computed", "integer", 200],
      },
      item: {
        name: ["answered", "string", "Design"],
        amount: ["answered", "integer", 200],
        month: ["answered", "string", "2027-05"],
      },
    });
  },

  /** Second workflow: try the template on content that nobody marked. Both give the same inputs. */
  recognition() {
    const values = alike((host) => {
      const pattern = template(host);
      const plain = document(host, offer(host, "x", { items: [DESIGN, REVIEW], days: 45 }));
      const before = save(host, plain);
      const match = single(host, plain, pattern);
      assert.equal(match.fit, "exact");
      assert.equal(match.applicability.state, "satisfied");
      assert.equal(save(host, plain), before);
      // By hand: the marked document with the second service and the other term filled in.
      const manual = stage(host, pattern.table, ({ author, collections }) => {
        collections.insertItem([], "services", 1, REVIEW);
        author.setAnswer([], "terms.days", 45);
      });
      assert.equal(show(host, manual), show(host, plain));
      const accepted = stage(host, plain, ({ builder, newId }) =>
        copyMatch(builder, host.schema, newId, match),
      );
      assert.equal(show(host, accepted), show(host, plain));
      return match.values;
    });
    assert.deepEqual(values, {
      services: [DESIGN, REVIEW],
      total: 500,
      payment: "card",
      terms: { days: 45 },
    });
  },

  /** Doubt, contradiction and an unfinished search are three different answers. */
  doubt() {
    each((host) => {
      const pattern = template(host);
      const twins = [
        { ...DESIGN, name: "Service" },
        { ...REVIEW, name: "Service" },
      ];
      const same = document(host, offer(host, "x", { items: twins }));
      const match = single(host, same, pattern);
      const services = match.inputs.find(({ path }) => path === "services");
      assert.equal(services.state, "ambiguous");
      assert.deepEqual(
        services.unpaired.map(({ candidates }) => candidates),
        [
          [0, 1],
          [0, 1],
        ],
      );
      assert.throws(
        () =>
          stage(host, same, ({ builder, newId }) => copyMatch(builder, host.schema, newId, match)),
        /nothing tells these items apart/u,
      );
      const wrong = document(host, offer(host, "x", { items: [DESIGN, REVIEW], total: 499 }));
      const conflict = single(host, wrong, pattern);
      assert.equal(conflict.fit, "conflict");
      assert.deepEqual(
        conflict.conflicts.map(({ path }) => path),
        ["total"],
      );
      const stopped = search(host, wrong, pattern, { maxSteps: 20 });
      assert.deepEqual([stopped.matches, stopped.exhausted.limit], [[], "steps"]);
    });
  },

  /** First purpose: a reusable document. New inputs change every view of the same facts. */
  reuse() {
    each((host) => {
      const pattern = template(host);
      const plain = document(host, offer(host, "x", { items: [DESIGN, REVIEW] }));
      let use;
      const accepted = stage(host, plain, ({ builder, newId }) => {
        use = copyMatch(builder, host.schema, newId, single(host, plain, pattern)).id;
      });
      const [design] = inputOf(host, accepted, [use], "services").items;
      const filled = stage(host, accepted, ({ author, collections }) => {
        author.setAnswer([use, design], "name", "Final design");
        author.setAnswer([use], "payment", "transfer").setAnswer([use], "iban", "DE9");
        collections.insertItem([use], "services", 1, AUDIT);
      });
      const items = [{ ...DESIGN, name: "Final design" }, AUDIT, REVIEW];
      const large = { items, payment: "transfer", iban: "DE9" };
      const expected = document(host, offer(host, "x", large));
      assert.match(save(host, expected), /approv/u);
      for (const again of reopen(host, filled))
        assert.equal(show(host, again), show(host, expected));
      // The unused bank account stays stored, and a removed service takes the approval with it.
      const back = stage(host, filled, ({ author, collections }) => {
        author.setAnswer([use], "payment", "card");
        collections.removeItem(inputOf(host, filled, [use], "services").items[1]);
      });
      const { dormant, value } = inputOf(host, back, [use], "iban");
      assert.deepEqual([dormant, value], [true, "DE9"]);
      assert.equal(
        show(host, back),
        show(host, document(host, offer(host, "x", { items: [items[0], REVIEW] }))),
      );
      const empty = stage(host, back, ({ collections }) =>
        inputOf(host, back, [use], "services").items.forEach((id) => collections.removeItem(id)),
      );
      assert.equal(projectTemplate(empty, host.schema).complete, true);
      assert.equal(show(host, empty), show(host, document(host, offer(host, "x", { items: [] }))));
    });
  },

  /** Two linked uses and a copy in one document, filled by people with different rights. */
  linkedUses() {
    each((host) => {
      const { schema } = host;
      const plain = [
        offer(host, "x", { items: [DESIGN, REVIEW] }),
        offer(host, "y", { items: [AUDIT], days: 60 }),
      ];
      const { table: start, region } = template(host, ...plain);
      const { person, send, edit, table } = room(host, start, {
        authorize: (actor, changes, current) =>
          actor !== "clerk" || editsOnlyAnswers(changes, current),
      });
      person("clerk");
      const uses = ["x", "y"].map((prefix) => {
        const match = search(host, table(), { region }).matches.find(({ rows }) =>
          rows.includes(`${prefix}-total`),
        );
        let id;
        const accept = edit(
          "writer",
          ({ builder, newId }) => {
            id = linkMatch(builder, schema, newId, match).id;
          },
          guarded(host, table(), [...match.rows, region]),
        );
        assert.equal(accept(), "applied");
        return id;
      });
      assert.equal(show(host, table()), show(host, start));
      let copy;
      const localize = ["services", "terms.days", "payment", "iban"];
      const copied = edit("writer", ({ builder, author }) => {
        const end = builder.read(ROOT_ID).children.length;
        copy = author.copyRegion(builder.current(), region, ROOT_ID, end, { localize });
      });
      assert.equal(copied(), "applied");

      const reword = ({ builder }) => host.reword(builder, "t-total");
      const impact = previewTemplateImpact(table(), stage(host, table(), reword), schema);
      const changed = (id) => impact.find(({ instance }) => instance.join() === id).change;
      assert.deepEqual([...uses, copy].map(changed), ["changed", "changed", "unchanged"]);
      assert.equal(edit("clerk", reword)(), "rejected");
      const answers = () =>
        uses.map((use) =>
          ["services", "terms.days"].map((path) => inputOf(host, table(), [use], path)),
        );
      const before = answers();
      assert.equal(edit("writer", reword)(), "applied");
      assert.deepEqual(answers(), before);
      assert.equal(show(host, table()).match(host.reworded).length, 3);

      const [design] = inputOf(host, table(), [uses[0]], "services").items;
      const fill = ({ author }) => author.setAnswer([uses[0], design], "amount", 5000);
      assert.equal(edit("clerk", fill)(), "applied");
      assert.equal(person("writer").undo().status, "requested");
      assert.equal(send("writer"), "applied");
      assert.equal(show(host, table()).match(host.reworded), null);
      assert.equal(inputOf(host, table(), [uses[0]], "total").value, 5300);
      assert.equal(inputOf(host, table(), [uses[1]], "total").value, 700);
    });
  },

  /** Second purpose: arguments for a tool, taken directly or from stored elements. */
  toolInput() {
    const [direct, persistent] = alike((host) => {
      const pattern = template(host);
      const plain = document(host, offer(host, "x", { items: [DESIGN, REVIEW] }));
      const requires = [{ path: "customer", type: "string" }];
      const waiting = single(host, plain, { ...pattern, requires });
      assert.deepEqual([waiting.fit, waiting.applicability.state], ["exact", "pending"]);
      const ready = single(host, plain, { ...pattern, requires, facts: { customer: "C-7" } });
      assert.equal(ready.applicability.state, "satisfied");
      // This tool invoices plain values. Nothing has been written to obtain them.
      const direct = ready.values.services.map(({ name, amount }) => [name, amount]);
      // This tool books deliveries by a permanent ID, so the content has to be converted first.
      const { edit, person, send, table } = room(host, plain);
      let use;
      const convert = edit(
        "host",
        ({ builder, newId }) => {
          use = copyMatch(builder, host.schema, newId, ready).id;
        },
        guarded(host, plain, ready.rows),
      );
      assert.equal(convert(), "applied");
      const book = () => {
        const { items } = inputOf(host, table(), [use], "services");
        return items.map((id) => [
          id,
          ...["name", "amount"].map((path) => inputOf(host, table(), [use, id], path).value),
        ]);
      };
      const booked = book();
      const moved = edit("host", ({ collections }) => collections.moveItem(booked[1][0], 0));
      assert.equal(moved(), "applied");
      assert.deepEqual(book(), [...booked].reverse());
      person("host").undo();
      assert.equal(send("host"), "applied");
      person("host").undo();
      assert.equal(send("host"), "applied");
      assert.equal(stored(host, table()), stored(host, plain));
      return [direct, booked.map(([, ...values]) => values)];
    });
    assert.deepEqual(persistent, direct);
  },

  /** Several differences at once: accept some, check again, accept the rest and convert. */
  repairs() {
    each((host) => {
      const { schema } = host;
      const pattern = template(host);
      const items = [DESIGN, AUDIT, REVIEW];
      const damaged = { items, schedule: [AUDIT, REVIEW], approved: false };
      const start = document(host, offer(host, "x", damaged), host.parts.reminder("outside", 5));
      const definition = { id: "offer", ...pattern };
      const propose = (table) => proposeRepairs(table, schema, [definition], everywhere).repairs;
      const { edit, person, send, table } = room(host, start);
      const [repair, ...others] = propose(start);
      assert.deepEqual(others, []);
      assert.deepEqual(
        repair.steps.map(({ kind, needs }) => [kind, needs]),
        [
          ["missing", ["services.month"]],
          ["missing", []],
        ],
      );
      assert.equal(save(host, table()), save(host, start));
      const [delivery, approval] = repair.steps;
      const accept =
        (plan, choice, after = () => {}) =>
        (kit) =>
          after(kit, repairMatch(kit.builder, schema, kit.newId, plan, choice));

      // Somebody changes a price that the repair was computed from.
      const stale = edit(
        "writer",
        accept(repair, { accept: [approval.id] }),
        guarded(host, table(), repair.rows),
      );
      const price = ({ builder }) =>
        host === hosts.order
          ? builder.set("x-price0", "amount", 201)
          : builder.textReplace(builder.read("x-price0").children[0], 13, 16, "201");
      assert.equal(edit("colleague", price)(), "applied");
      assert.equal(stale(), "rejected");
      person("colleague").undo();
      assert.equal(send("colleague"), "applied");

      const [current] = propose(table());
      let rest;
      const first = edit(
        "writer",
        accept(current, { accept: [approval.id] }, (_kit, { matches, repairs }) => {
          assert.ok(matches.every(({ fit }) => fit === "conflict"));
          [rest] = repairs;
        }),
        guarded(host, table(), current.rows),
      );
      assert.equal(first(), "applied");
      assert.deepEqual(
        rest.steps.map(({ needs }) => needs),
        [delivery.needs],
      );
      const [step] = rest.steps;
      const complete = edit(
        "writer",
        accept(rest, { items: { [step.id]: { month: DESIGN.month } } }, (kit, { matches }) => {
          assert.equal(matches[0].fit, "exact");
          copyMatch(kit.builder, schema, kit.newId, matches[0]);
        }),
        guarded(host, table(), rest.rows),
      );
      assert.equal(complete(), "applied");
      const outside = host.parts.reminder("outside", 5);
      const whole = document(host, offer(host, "x", { items }), outside);
      assert.equal(show(host, table()), show(host, whole));

      const elsewhere = ({ builder }) => builder.deleteNode("outside");
      assert.equal(edit("colleague", elsewhere)(), "applied");
      person("writer").undo();
      assert.equal(send("writer"), "applied");
      const undone = document(host, offer(host, "x", { ...damaged, approved: true }));
      assert.equal(show(host, table()), show(host, undone));
    });
  },

  /** Content that somebody already marked in part keeps its open variable. */
  partlyMarked() {
    each((host) => {
      const { table, region } = template(
        host,
        offer(host, "x", { items: [REVIEW] }),
        host.parts.reminder("outside", 30),
      );
      const days = { path: "due", type: "integer" };
      const partial = stage(host, table, ({ builder, author }) => {
        for (const element of ["x-terms", "x-reminder", "outside"])
          host.mark(author, builder, element, "days", "30", days);
        author.setAnswer([], "due", undefined);
      });
      const match = single(host, partial, { region });
      const terms = match.inputs.find(({ path }) => path === "terms.days");
      assert.deepEqual([match.fit, terms.state, terms.value], ["exact", "unresolved", undefined]);
      assert.deepEqual([...new Set(terms.variables.map(({ path }) => path))], ["due"]);
      const linked = stage(host, partial, ({ builder, newId }) =>
        linkMatch(builder, host.schema, newId, match),
      );
      const filled = stage(host, linked, ({ author }) => author.setAnswer([], "due", 45));
      assert.equal(show(host, filled).match(/45/gu).length, 3);
      assert.equal(inputOf(host, filled, [], "terms.days").value, 30);
    });
  },

  /** A template and a value from other documents, each with its own access rights. */
  async otherDocuments() {
    for (const host of Object.values(hosts)) {
      const { schema } = host;
      const { table: source, region } = template(host);
      const library = room(host, source, { id: "library" });
      const serve = (allowed, read) => async (reference) => {
        if (!allowed) return { status: "denied" };
        const revision = tableAtRevision(library.authority, reference);
        const result = revision && read(revision, schema, reference);
        return JSON.parse(JSON.stringify(result ?? { status: "missing" }));
      };
      const pin = { document: "library", epoch: "epoch", revision: 0, node: region };
      const plain = document(
        host,
        offer(host, "x", { items: [DESIGN, REVIEW] }),
        offer(host, "y", { items: [AUDIT] }),
      );
      const structures = await resolveStructures(plain, serve(true, readStructure), [pin]);
      const uses = [];
      const linked = stage(host, plain, ({ builder, newId }) => {
        const pinned = new PinAuthor(builder, schema, newId, structures).addRegion(ROOT_ID, pin);
        for (const prefix of ["x", "y"]) {
          const match = search(host, builder.current(), { region: pinned }).matches.find(
            ({ rows }) => rows.includes(`${prefix}-total`),
          );
          uses.push(linkMatch(builder, schema, newId, match).id);
        }
      });
      assert.equal(show(host, linked), show(host, plain));
      const status = async (allowed) =>
        listPins(linked, await resolveStructures(linked, serve(allowed, readStructure))).map(
          (item) => item.status,
        );
      assert.deepEqual([await status(true), await status(false)], [["verified"], ["denied"]]);

      // The library changes its wording. Only the use that selects the new revision follows.
      const reword = library.edit("editor", ({ builder }) => host.reword(builder, "t-total"));
      assert.equal(reword(), "applied");
      const [reopened] = reopen(host, linked);
      assert.equal(show(host, reopened), show(host, plain));
      const next = { ...pin, revision: library.authority.getRevision() };
      const newer = await resolveStructures(reopened, serve(true, readStructure), [next]);
      const advanced = stage(host, reopened, ({ builder, newId }) =>
        new PinAuthor(builder, schema, newId, newer).selectRevision(uses[0], next),
      );
      assert.equal(show(host, advanced).match(host.reworded).length, 1);
      const totals = uses.map((use) => inputOf(host, advanced, [use], "total").value);
      assert.deepEqual(totals, [500, 700]);

      // The term of one use belongs to the library, which decides who may read it.
      const { document: owner, epoch, revision } = pin;
      const field = { document: owner, epoch, revision, field: "terms.days" };
      const reads = await resolveOwners(advanced, serve(true, readOwner), [field]);
      const shared = stage(host, advanced, ({ builder, newId }) =>
        new OwnerAuthor(builder, schema, newId, reads).link([uses[0]], "terms.days", field),
      );
      const seen = async (allowed) => {
        const owners = await resolveOwners(shared, serve(allowed, readOwner));
        const { state, value } = inputOf(host, shared, [uses[0]], "terms.days", owners);
        return [state, value, projectTemplate(shared, schema, owners).complete];
      };
      assert.deepEqual(await seen(true), ["answered", 30, true]);
      assert.deepEqual(await seen(false), ["unavailable", undefined, false]);
    }
  },
};

const [name] = process.argv.slice(2);
const chosen = name === undefined ? Object.keys(scenarios) : [name];
for (const scenario of chosen) {
  assert.ok(scenarios[scenario], `unknown scenario ${scenario}`);
  await scenarios[scenario]();
  console.log(`${scenario} ok`);
}
console.log("WORKFLOWS_OK");
