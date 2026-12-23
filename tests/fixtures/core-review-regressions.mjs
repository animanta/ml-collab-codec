import assert from "node:assert/strict";
import {
  Authority,
  ChangeBuilder,
  Client,
  ROOT_ID,
  SequenceAllocator,
  SnapshotError,
  applyChanges,
  captureBootstrap,
  createAllocator,
  createSelector,
  decodeDocumentJson,
  defineDocumentSchema,
  diffToChanges,
  exportCheckpoint,
  importCheckpoint,
  joinClient,
  parseDocument,
  restoreAuthority,
  serializeDocument,
  splitContainer,
  toTable,
  validateTable,
} from "ml-collab-codec";

const string = { type: "string" };
const component = (props = {}, content = { mode: "none" }) => ({
  identity: "stable",
  content,
  props: { type: "object", properties: props },
});
const profile = (components) =>
  defineDocumentSchema({ id: "regression", version: "1", rootTag: "root", components });
function ok(result) {
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  return result.value;
}
const document = (schema, props = {}, content = []) => ({
  schemaId: schema.id,
  schemaVersion: schema.version,
  root: { id: "root", tag: "root", props, content },
});
const table = (schema, props, content) =>
  toTable(ok(decodeDocumentJson(document(schema, props, content), schema)), createAllocator());
const node = (id, tag, props = {}, content = []) => ({ id, tag, props, content });
const element = { mode: "element" };
const mixed = { mode: "mixed" };
const connect = (authority) =>
  new Client({
    ...authority.scope(),
    actor: "alice",
    allocator: SequenceAllocator.ephemeral("replica-a"),
    table: authority.getTable(),
    revision: authority.getRevision(),
  });
function openJson() {
  for (const [contract, data] of [
    [{ type: "array" }, [1, 2]],
    [{}, [1]],
    [{}, { a: 1 }],
    [{ type: "array", items: { type: "integer" } }, [2]],
  ]) {
    const schema = profile({ root: component({ data: contract }) });
    const parsed = ok(decodeDocumentJson(document(schema, { data }), schema));
    assert.deepEqual(parsed.root.props.data, data);
    assert.notEqual(parsed.root.props.data, data);
  }
  const schema = profile({ root: component({ data: {} }) });
  const cyclic = {};
  cyclic.self = cyclic;
  const bad = decodeDocumentJson(document(schema, { data: cyclic }), schema);
  assert.equal(bad.ok, false);
  assert(
    bad.diagnostics.some(
      ({ code, path }) => code === "cycleDetected" && path === "$.props.data.self",
    ),
  );
}
function selector() {
  for (const initial of [0, 1]) {
    let input = initial;
    let calls = 0;
    const snapshot = {};
    const selected = createSelector(
      { getSnapshot: () => snapshot },
      () => [input],
      (x) => {
        calls++;
        if (x === 0) throw new Error("failed input");
        return x * 2;
      },
    );
    if (initial) assert.equal(selected.get(), 2);
    input = 0;
    assert.throws(() => selected.get(), /failed input/);
    assert.throws(() => selected.get(), /failed input/);
    input = 2;
    assert.equal(selected.get(), 4);
    assert.equal(selected.get(), 4);
    assert.equal(calls, initial + 3);
  }
}
function entities() {
  const schema = profile({ root: component({ note: string }, mixed) });
  const raw = "&amp; &nbsp; &#65; &unknown; &toString; &amp;toString;";
  const expected = "& \u00a0 A &unknown; &toString; &toString;";
  const decoded = ok(parseDocument(`<root id="root" note="${raw}">${raw}</root>`, schema));
  assert.equal(decoded.root.props.note, expected);
  assert.deepEqual(decoded.root.content, [expected]);
  assert.deepEqual(ok(parseDocument(serializeDocument(decoded, schema), schema)), decoded);
}
function checkpoint() {
  const schema = profile({ root: component({ total: { type: "integer", "x-additive": true } }) });
  const authority = Authority.create("room", "epoch", table(schema, { total: 0 }), { schema });
  const client = connect(authority);
  client.transact((b) => b.delta(ROOT_ID, "total", 5));
  const request = client.nextRequest();
  const principal = { actor: "alice" };
  assert.equal(authority.submit(request, principal).receipt.outcome, "applied");
  const bundle = exportCheckpoint(authority, schema, 1);
  const without = { ...bundle };
  delete without.ledger;
  for (const invalid of [without, { ...without, ledger: null }]) {
    for (const read of [
      () => importCheckpoint(invalid, schema),
      () => restoreAuthority(invalid, [], schema),
    ]) {
      assert.throws(
        read,
        (error) => error instanceof SnapshotError && /ledger/.test(error.message),
      );
    }
  }
  const restored = restoreAuthority(bundle, [], schema);
  const replay = restored.submit(request, principal);
  assert.equal(replay.duplicate, true);
  assert.equal(restored.getTable().get(ROOT_ID).props.total, 5);
}
function split() {
  const schema = profile({
    root: component({}, element),
    p: component({}, mixed),
    em: component({}, mixed),
  });
  const base = table(schema, {}, [
    node("p1", "p", {}, ["ABCD", node("em", "em", {}, ["inner"])]),
    node("p2", "p", {}, ["WXYZ"]),
  ]);
  const own = base.get("p1").children[0];
  const invalid = ["missing", base.get("p2").children[0], base.get("em").children[0]];
  const builder = new ChangeBuilder(base, { replica: "replica-a", seq: 1 });
  for (const run of invalid) {
    assert.throws(
      () => splitContainer(builder, "p1", run, 2, { tag: "p", id: "tail" }),
      /direct child/,
    );
    assert.deepEqual(builder.changes, []);
    assert.deepEqual([...builder.current()], [...base]);
  }
  const authority = Authority.create("room", "epoch", base, { schema });
  const client = connect(authority);
  client.transact((b) => splitContainer(b, "p1", own, 2, { tag: "p", id: "tail" }));
  assert.equal(
    authority.submit(client.nextRequest(), { actor: "alice" }).receipt.outcome,
    "applied",
  );
  assert.deepEqual(authority.getTable().get(ROOT_ID).children, ["p1", "tail", "p2"]);
  assert.equal(authority.getTable().get("em").parentId, "tail");
}
function references() {
  const schema = profile({
    root: component({}, element),
    entry: component({ key: { ...string, "x-reference": "definition" } }),
    link: component({ ref: { ...string, "x-reference": "reference", default: "old" } }),
  });
  for (const change of [undefined, null]) {
    const base = table(schema, {}, [
      node("def", "entry", { key: "old" }),
      node("link", "link", { ref: "old" }),
    ]);
    const authority = Authority.create("room", "epoch", base, { schema });
    const client = connect(authority);
    client.transact((b) => {
      b.set("link", "ref", change);
      b.deleteNode("def");
    });
    assert(
      validateTable(client.getSnapshot().table, schema).some(
        ({ code }) => code === "danglingReference",
      ),
    );
    const rejected = authority.submit(client.nextRequest(), { actor: "alice" });
    assert.equal(rejected.receipt.outcome, "rejected");
    assert.match(rejected.receipt.reason, /no matching definition/);
    assert.equal(authority.getRevision(), 0);
    client.receive(rejected.receipt);
    client.transact((b) => b.set("link", "ref", change));
    assert.equal(
      authority.submit(client.nextRequest(), { actor: "alice" }).receipt.outcome,
      "applied",
    );
    assert.deepEqual(validateTable(authority.getTable(), schema), []);
  }
}
function ownProperties() {
  const schema = profile({ root: component({ metadata: { type: "object" } }) });
  for (const name of ["toString", "valueOf", "hasOwnProperty"]) {
    const base = table(schema, { metadata: { [name]: "label" } });
    const desired = ok(decodeDocumentJson(document(schema, { metadata: {} }), schema));
    const changes = diffToChanges(base, desired.root, { replica: "replica-a", seq: 1 });
    assert.equal(changes.length, 1);
    assert.equal(
      Object.hasOwn(applyChanges(base, changes).get(ROOT_ID).props.metadata, name),
      false,
    );
    const typed = profile({
      root: component({ metadata: { type: "object", properties: { [name]: string } } }),
    });
    assert.deepEqual(
      ok(decodeDocumentJson(document(typed, { metadata: {} }), typed)).root.props.metadata,
      {},
    );
    assert.equal(decodeDocumentJson(document(typed, { metadata: { [name]: 3 } }), typed).ok, false);
  }
  const bad = JSON.parse('{"metadata":{"constructor":"unsafe"}}');
  assert.equal(decodeDocumentJson(document(schema, bad), schema).ok, false);
}

function frozenRetry() {
  const schema = profile({ root: component({ title: string, note: string }) });
  const base = table(schema, { title: "old", note: "old" });
  const authority = Authority.create("room", "epoch", base, { schema });
  const original = connect(authority);
  original.transact((b) => b.set(ROOT_ID, "title", "new"));
  const sent = original.nextRequest();
  assert(sent);
  const bytes = JSON.stringify(sent);
  const session = original.exportSession();
  const options = (replica) => ({
    actor: "alice",
    allocator: SequenceAllocator.ephemeral(replica),
    restore: session,
  });
  const direct = new Client({
    ...authority.scope(),
    ...options("direct"),
    table: base,
    revision: 0,
  });
  const joined = joinClient({
    ...options("joined"),
    bootstrap: captureBootstrap(authority, schema),
    schema,
  });
  for (const client of [direct, joined]) {
    const retry = client.resend();
    assert.equal(JSON.stringify(retry), bytes);
    assert(
      Object.isFrozen(retry) && Object.isFrozen(retry.changes) && Object.isFrozen(retry.changes[0]),
    );
    assert.notEqual(retry, session.pending[0].submitted);
  }
  session.pending[0].submitted.changes[0].after = "caller data";
  assert.equal(session.pending[0].submitted.changes[0].after, "caller data");
  const bob = new Client({
    ...authority.scope(),
    actor: "bob",
    allocator: SequenceAllocator.ephemeral("bob"),
    table: base,
    revision: 0,
  });
  bob.transact((b) => b.set(ROOT_ID, "note", "remote"));
  const decision = authority.submit(bob.nextRequest(), { actor: "bob" });
  assert(decision.transition);
  for (const client of [direct, joined]) {
    client.receive(decision.transition);
    assert.equal(client.getSnapshot().table.get(ROOT_ID).props.note, "remote");
    assert.equal(JSON.stringify(client.resend()), bytes);
    assert.equal(JSON.stringify(client.resend()), bytes);
  }
}

function deferredUndo() {
  for (const restored of [false, true, "legacy"])
    for (const accepted of [false, true]) {
      const schema = profile({ root: component({ title: string }) });
      const base = table(schema, { title: "Draft" });
      const authority = Authority.create("room", "epoch", base, {
        schema,
        authorize: () => accepted,
      });
      const original = connect(authority);
      const edit = original.transact((b) => b.set(ROOT_ID, "title", "Edited"));
      const bytes = original.nextRequest();
      assert.equal(original.undo(edit.group).status, "deferred");
      const session = JSON.parse(JSON.stringify(original.exportSession()));
      if (restored === "legacy") delete session.deferredUndo;
      const client = restored
        ? new Client({
            ...authority.scope(),
            table: base,
            revision: 0,
            actor: "alice",
            allocator: SequenceAllocator.ephemeral("restored"),
            restore: session,
          })
        : original;
      assert.deepEqual(client.resend(), bytes);
      const decision = authority.submit(bytes, { actor: "alice" });
      const events = decision.transition
        ? [decision.transition, decision.receipt]
        : [decision.receipt];
      client.receive(events);
      client.receive(events);
      assert.equal(client.getStatus().unsent.length, accepted && restored !== "legacy" ? 1 : 0);
      if (accepted && restored !== "legacy") {
        const undo = client.nextRequest();
        assert.equal(undo.replica, restored ? "restored" : original.replica);
        assert.equal(authority.submit(undo, { actor: "alice" }).receipt.outcome, "applied");
        assert.equal(authority.getTable().get(ROOT_ID).props.title, "Draft");
      }
    }
}

function dismissRetained() {
  const schema = profile({ root: component({ title: string }) });
  const base = table(schema, { title: "Draft" });
  const authority = Authority.create("room", "epoch", base, { schema });
  const client = connect(authority);
  const edit = client.transact((b) => b.set(ROOT_ID, "title", "Edited"));
  client.resync(base, 0, "review");
  const snapshot = client.getSnapshot();
  const updates = [];
  client.subscribeStatus((status) => updates.push(status));
  assert.equal(client.dismissRetained({ ...edit.request, replica: "another" }), false);
  assert.equal(client.getStatus().retained.length, 1);
  assert.equal(client.dismissRetained(edit.request), true);
  assert.equal(client.dismissRetained(edit.request), false);
  assert.equal(updates.length, 1);
  assert.equal(client.getSnapshot(), snapshot);
  assert.equal(client.nextRequest(), undefined);
  const session = JSON.parse(JSON.stringify(client.exportSession()));
  assert.deepEqual(session.retained, []);
}
const cases = {
  openJson,
  selector,
  entities,
  checkpoint,
  split,
  references,
  ownProperties,
  frozenRetry,
  deferredUndo,
  dismissRetained,
};
cases[process.argv[2]]();
