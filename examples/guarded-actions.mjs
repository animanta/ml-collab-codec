import assert from "node:assert/strict";
import {
  Authority,
  ROOT_ID,
  canonicalJson,
  createAllocator,
  defineDocumentSchema,
  defineTemplateSchema,
  parseDocument,
  planSemanticAction,
  projectTemplate,
  submitSemanticPlan,
  templateValidator,
  toTable,
} from "ml-collab-codec";
import { component, join, object, submit, value } from "./lib/composition.mjs";

const string = { type: "string" };
const integer = { type: "integer" };

// Moving one entry pushes the entries after it. The host states both rules.
const scheduleSchema = defineDocumentSchema({
  id: "schedule",
  version: "1",
  rootTag: "schedule",
  components: {
    schedule: component(object(), ["entry"]),
    entry: component(
      object({ start: integer, duration: { ...integer, minimum: 1 }, label: string }),
    ),
  },
});
function scheduleTable() {
  return toTable(
    value(
      parseDocument(
        '<schedule id="schedule"><entry id="a" start="0" duration="4" label="A"/><entry id="b" start="4" duration="3" label="B"/><entry id="c" start="7" duration="2" label="C"/></schedule>',
        scheduleSchema,
      ),
    ),
    createAllocator(),
  );
}
function nonOverlap(candidate) {
  let end = 0;
  for (const id of candidate.get(ROOT_ID).children) {
    const { start, duration } = candidate.get(id).props;
    if (start < end) return "overlap in stored order";
    end = start + duration;
  }
  return null;
}
function shift(base, checks = {}) {
  const order = base.get(ROOT_ID).children;
  const reads = [
    { node: ROOT_ID },
    ...order.flatMap((node) => [
      { node, property: "start" },
      { node, property: "duration" },
    ]),
  ];
  return planSemanticAction(
    base,
    "schedule.push/1",
    reads,
    { rule: "move", apply: (b) => b.set("b", "start", 6) },
    [
      {
        rule: "push-following/1",
        apply: (b) => {
          let end = 6 + base.get("b").props.duration;
          for (const id of order.slice(order.indexOf("b") + 1)) {
            const { start, duration } = base.get(id).props;
            const next = Math.max(end, start);
            b.set(id, "start", next);
            end = next + duration;
          }
        },
      },
    ],
    { validators: [nonOverlap], ...checks },
  );
}
function schedule() {
  const base = scheduleTable();
  const protect = (actor, effects) =>
    actor !== "guest" || effects.every((effect) => effect.node !== "c");
  const authority = Authority.create("schedule", "epoch", base, {
    schema: scheduleSchema,
    validators: [nonOverlap],
    authorize: protect,
  });
  const alice = join(authority, "alice");
  const bob = join(authority, "bob");
  const guest = join(authority, "guest");
  assert.throws(() => shift(base, { maxEffects: 1 }), /effect budget/);
  assert.throws(() => shift(base, { authorize: protect, actor: "guest" }), /not authorized/);
  guest.transact((b) => b.set("b", "start", 6));
  assert.equal(submit(authority, guest).reason, "overlap in stored order");
  submitSemanticPlan(guest, shift(base));
  assert.equal(submit(authority, guest).reason, "not authorized");
  assert.equal(authority.getRevision(), 0);
  const plan = shift(base);
  assert.deepEqual(
    plan.effects.map(({ requested, change }) => [requested, change.node, change.after]),
    [
      [true, "b", 6],
      [false, "c", 9],
    ],
  );
  const edit = submitSemanticPlan(alice, plan);
  const envelope = alice.nextRequest();
  const retry = canonicalJson(envelope);
  bob.transact((b) => b.set("a", "label", "Remote A"));
  assert.equal(submit(authority, bob, [alice, guest]).outcome, "applied");
  assert.equal(canonicalJson(alice.resend()), retry);
  const admitted = authority.submit(envelope, { actor: "alice" });
  assert.equal(admitted.receipt.outcome, "applied");
  assert.equal(admitted.transition.changes.length, 2);
  assert.deepEqual(admitted.transition.meta.rules, ["move", "push-following/1"]);
  assert.equal(admitted.transition.meta.guards, undefined);
  assert.equal(authority.submit(envelope, { actor: "alice" }).duplicate, true);
  for (const client of [alice, bob]) client.receive(admitted.transition);
  alice.receive(admitted.receipt);
  assert.equal(alice.undo(edit.group).status, "requested");
  assert.equal(submit(authority, alice, [bob]).outcome, "applied");
  assert.equal(authority.getTable().get("a").props.label, "Remote A");
  assert.equal(alice.redo(edit.group).status, "requested");
  assert.equal(submit(authority, alice, [bob]).outcome, "applied");
  assert.equal(alice.undo(edit.group).status, "requested");
  assert.equal(submit(authority, alice, [bob]).outcome, "applied");

  submitSemanticPlan(alice, shift(alice.getSnapshot().table));
  const stale = alice.nextRequest();
  bob.transact((b) => b.set("c", "duration", 3));
  assert.equal(submit(authority, bob, [alice]).outcome, "applied");
  const declined = authority.submit(stale, { actor: "alice" });
  assert.equal(declined.receipt.reason, "conflict: stale action reads");
  alice.receive(declined.receipt);
  assert.equal(authority.getTable().get("b").props.start, 4);
  assert.equal(authority.getTable().get("c").props.duration, 3);
}

// Adding an item to a collection and featuring it is one action with a planned ID.
const gallery = defineTemplateSchema({
  id: "gallery",
  version: "1",
  rootTag: "gallery",
  components: {
    gallery: {
      ...component(object({ featured: string, title: string }), ["card"]),
      identity: "none",
    },
    card: component(object({ name: string })),
  },
});
const cards =
  '<gallery featured="old" title="Cards"><templateRepeat id="r" over="cards"><card id="c" />' +
  '<templateBinding id="b" element="c" property="name" path="name" /></templateRepeat>' +
  '<templateCollection id="cards" path="cards"><templateItem id="old" /></templateCollection></gallery>';
const makePlan = (table, target = "new", checks = {}) =>
  planSemanticAction(
    table,
    "feature-item/1",
    [],
    {
      rule: "insert",
      apply: (builder) => builder.insertNode("cards", 1, { tag: "templateItem", id: "new" }),
    },
    [{ rule: "feature", apply: (builder) => builder.set(ROOT_ID, "featured", target) }],
    checks,
  );
function featured() {
  const base = toTable(value(parseDocument(cards, gallery.stored)), createAllocator());
  const validators = [
    templateValidator(gallery),
    (candidate) =>
      candidate.get(candidate.get(ROOT_ID).props.featured)?.parentId === "cards"
        ? null
        : "featured item must belong to the collection",
  ];
  assert.throws(() => makePlan(base, "missing", { validators }), /featured item/);

  for (const mode of ["apply", "parent-race", "read-race", "invalid"]) {
    const authority = Authority.create("cards", "epoch", base, {
      schema: gallery.stored,
      validators,
    });
    const alice = join(authority, "alice");
    const bob = join(authority, "bob");
    const plan = makePlan(base, mode === "invalid" ? "missing" : "new");
    assert.deepEqual(
      plan.effects.map(({ rule, requested, change }) => [rule, requested, change.kind]),
      [
        ["insert", true, "nodeInsert"],
        ["feature", false, "set"],
      ],
    );
    assert.equal(plan.effects[0].change.subtree.id, "new");
    const action = submitSemanticPlan(alice, plan);
    const request = alice.nextRequest();
    assert.equal(request.changes[0].subtree.id, "new");
    assert.equal(request.changes[0].origin.replica, alice.replica);
    assert.equal(request.changes[1].after, plan.effects[1].change.after);
    if (mode !== "invalid") {
      bob.transact((builder) => {
        if (mode === "parent-race")
          builder.insertNode("cards", 0, { tag: "templateItem", id: "bob" });
        else if (mode === "read-race") {
          builder.insertNode("cards", 0, { tag: "templateItem", id: "bob" });
          builder.set(ROOT_ID, "featured", "bob");
        } else builder.set(ROOT_ID, "title", "Bob's edit");
      });
      assert.equal(submit(authority, bob, [alice]).outcome, "applied");
    }
    const decision = authority.submit(request, { actor: "alice" });
    if (mode !== "apply") {
      assert.equal(decision.receipt.outcome, "rejected");
      assert(!authority.getTable().has("new"));
      assert.equal(
        authority.getTable().get(ROOT_ID).props.featured,
        mode === "read-race" ? "bob" : "old",
      );
      continue;
    }
    assert.equal(decision.receipt.outcome, "applied");
    assert.deepEqual(decision.transition.meta.rules, ["insert", "feature"]);
    alice.receive([decision.transition, decision.receipt]);
    assert.deepEqual(projectTemplate(authority.getTable(), gallery).scopes[0].inputs[0].items, [
      "old",
      "new",
    ]);
    assert.equal(alice.undo(action.group).status, "requested");
    assert.equal(submit(authority, alice).outcome, "applied");
    assert.deepEqual(authority.getTable().get(ROOT_ID).props, {
      featured: "old",
      title: "Bob's edit",
    });
    assert(!authority.getTable().has("new"));
  }
}

schedule();
featured();
console.log("GUARDED_ACTIONS_OK");
