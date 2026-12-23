import assert from "node:assert/strict";
import {
  Authority,
  CollectionAuthor,
  fromTable,
  matchTemplates,
  proposeRepairs,
  serializeDocument,
  templateValidator,
} from "ml-collab-codec";
import { join, submit } from "../../examples/lib/composition.mjs";
import { ScreenplayHost, captionTool, readScript } from "../../examples/lib/screenplay-host.mjs";
import { open, schema } from "../../examples/lib/screenplay-templates.mjs";

const voices = { ALICE: "voice-a", BOB: "voice-b" };
const save = (table) =>
  serializeDocument(fromTable(table, schema.stored.id, schema.stored.version), schema.stored);

function studio({ policy, known = voices } = {}) {
  const table = open(`<screenplay id="play">
  <scene id="s1" title="Door"><script id="p1"><line id="l1">ALICE — Wait.</line><direction id="d1">(She turns.)</direction><line id="l2">BOB — Why?</line></script><takes id="k1" /></scene>
  <scene id="s2" title="Street"><script id="p2"><line id="l3">BOB — Taxi!</line></script><takes id="k2" /></scene>
</screenplay>`);
  const authority = Authority.create("play", "epoch", table, {
    schema: schema.stored,
    validators: [templateValidator(schema)],
  });
  const client = join(authority, "host");
  const alice = join(authority, "alice");
  const host = new ScreenplayHost({
    authority,
    client,
    peers: [alice],
    voices: { ...known },
    policy,
  });
  /** Alice changes words. With `held`, the host has not heard of it yet. */
  const type = (line, text, { held = false } = {}) => {
    const [run] = alice.getSnapshot().table.get(line).children;
    const { length } = alice.getSnapshot().table.get(run).props.value;
    alice.transact((builder) => builder.textReplace(run, 0, length, text));
    if (!held) {
      assert.equal(submit(authority, alice, [client]).outcome, "applied");
      return () => {};
    }
    const { transition, receipt } = authority.submit(alice.nextRequest(), { actor: "alice" });
    alice.receive(transition);
    alice.receive(receipt);
    return () => client.receive(transition);
  };
  return { authority, client, alice, host, type };
}

/** Deterministic results in place of paid tools. */
function service(duration, overrides = {}) {
  const calls = [];
  const answer = ({ tool, args }) => {
    calls.push(tool);
    if (overrides[tool] !== undefined) return overrides[tool](args, calls);
    return tool === "measure" ? { duration } : { source: `${tool}-${calls.length}` };
  };
  return { answer, calls };
}

const tags = (host, takes = "k1") =>
  host.table.get(takes).children.map((id) => host.table.get(id).tag);
const until = (host, scene, tool, { answer }) => {
  for (;;) {
    const { state, job } = host.advance(scene);
    assert.equal(state, "started");
    if (job.tool === tool) return job;
    assert.equal(host.deliver(job.id, answer(job)), "recorded");
  }
};

const scenarios = {
  directInput() {
    const { host } = studio();
    const before = save(host.table);
    const { matches, entries, gaps } = readScript(host.table, "s1");
    assert.deepEqual(gaps, []);
    // One match explains the whole script. The direction keeps its place between the lines.
    assert.equal(matches.length, 1);
    assert.equal(matches[0].inputs[0].state, "proposed");
    assert.deepEqual(entries, [
      { kind: "line", speaker: "ALICE", text: "Wait." },
      { kind: "direction", direction: "(She turns.)" },
      { kind: "line", speaker: "BOB", text: "Why?" },
    ]);
    const { job } = host.advance("s1");
    assert.deepEqual(job.args.dialogue, [
      { speaker: "ALICE", text: "Wait.", voice: "voice-a" },
      { speaker: "BOB", text: "Why?", voice: "voice-b" },
    ]);
    assert.equal(save(host.table), before);
  },

  persistentInput() {
    const { host, client, alice, authority } = studio();
    assert.throws(() => captionTool(host.table, "s1"), /l1 is not a stored script/);
    const { answer } = service(15000);
    assert.equal(host.run("s1", answer).route, "done-joint");
    const { entries } = readScript(host.table, "s1");
    const { refused, group } = host.convertScript("s1");
    assert.equal(refused, false);
    const stored = open(save(host.table));
    assert.equal([...stored.values()].filter(({ tag }) => tag === "templateCollection").length, 1);
    const captions = captionTool(stored, "s1");
    assert.deepEqual(
      captions.map(({ speaker, text }) => [speaker, text]),
      [
        ["ALICE", "Wait."],
        ["BOB", "Why?"],
      ],
    );
    // Reading the stored script gives the same values, so the takes still count.
    assert.deepEqual(readScript(stored, "s1").entries, entries);
    assert.equal(host.plan("s1").state, "complete");

    // Stored lines have permanent IDs. Moving one keeps its ID and makes the takes outdated.
    const [first, second] = captions;
    client.transact((builder) =>
      new CollectionAuthor(builder, schema, host.newId).moveItem(second.id, 0),
    );
    assert.equal(submit(authority, client, [alice]).outcome, "applied");
    assert.deepEqual(captionTool(host.table, "s1"), [second, first]);
    assert.equal(host.plan("s1").state, "outdated");
    for (const undone of [undefined, group]) {
      client.undo(undone);
      assert.equal(submit(authority, client, [alice]).outcome, "applied");
    }
    assert.throws(() => captionTool(host.table, "s1"), /not a stored/);
    assert.equal(host.plan("s1").state, "complete");
  },

  unexpectedDirection() {
    const { host } = studio();
    const before = save(host.table);
    const part = (id) =>
      `<line id="${id}"><templateVariable id="${id}-who" path="${id}.speaker" /> — <templateVariable id="${id}-said" path="${id}.text" /></line>`;
    // This template has no place for a direction between the two lines.
    const strict = open(
      `<screenplay id="t"><scene id="s" title="T"><templateRegion id="exchange"><script id="p">${part("first")}${part("second")}</script></templateRegion></scene></screenplay>`,
    );
    const { repairs } = proposeRepairs(
      host.table,
      schema,
      [{ id: "exchange", table: strict, region: "exchange" }],
      { at: { parent: "s1", index: 0 } },
      { tolerance: 2 },
    );
    const [step, ...rest] = repairs[0].steps;
    assert.deepEqual(rest, []);
    assert.equal(step.kind, "extra");
    assert.deepEqual([step.at.parent, step.at.index, step.parts], ["p1", 1, [{ node: "d1" }]]);
    assert.deepEqual(repairs[0].values.second, { speaker: "BOB", text: "Why?" });
    // Only reported. The two smaller matches keep the direction where it is.
    assert.equal(save(host.table), before);

    // A template of lines alone finds two smaller runs, with the direction between them.
    const lines = open(
      `<screenplay id="t"><scene id="s" title="T"><script id="p"><templateRegion id="only"><templateRepeat id="each" over="lines">${part("line")}</templateRepeat></templateRegion></script></scene></screenplay>`,
    );
    const definition = { id: "only", table: lines, region: "only" };
    const runs = matchTemplates(host.table, schema, [definition], { within: "p1" }).matches;
    assert.deepEqual(
      runs.map(({ start, end }) => [start.index, end.index]),
      [
        [0, 1],
        [2, 3],
      ],
    );
  },

  missingVoice() {
    const { host, type } = studio({ known: { ALICE: "voice-a" } });
    const { answer } = service(100);
    const before = save(host.table);
    assert.equal(readScript(host.table, "s1").matches[0].fit, "exact");
    assert.deepEqual(host.run("s1", answer), { state: "blocked", voices: ["BOB"] });
    assert.deepEqual([host.jobs, save(host.table)], [[], before]);
    host.voices.BOB = "voice-b";
    assert.equal(host.advance("s1").job.tool, "speech");
    assert.equal(save(host.table), before);
    // A new speaker needs a voice too, and a line that names nobody is shown instead of skipped.
    type("l2", "CAROL — Why?");
    assert.deepEqual(host.plan("s1").voices, ["CAROL"]);
    type("l2", "Why?");
    assert.deepEqual(host.plan("s1").gaps, ["l2"]);
  },

  durationLimit() {
    for (const [duration, route, calls] of [
      [15000, "done-joint", ["speech", "measure", "joint"]],
      [15001, "done-synced", ["speech", "measure", "silent", "lipsync"]],
    ]) {
      const { host } = studio();
      const fake = service(duration);
      const measure = until(host, "s1", "measure", fake);
      assert.deepEqual(host.plan("s1").pending, ["duration"]);
      // While the length is unknown, the host waits and does not fall back.
      assert.equal(host.advance("s1").state, "waiting");
      assert.equal(host.jobs.length, 2);
      assert.equal(host.deliver(measure.id, fake.answer(measure)), "recorded");
      assert.deepEqual(host.run("s1", fake.answer), { state: "complete", route });
      assert.deepEqual(fake.calls, calls);
      // A finished scene starts nothing, also after reopening the document.
      assert.equal(host.advance("s1").state, "complete");
      assert.equal(host.jobs.length, calls.length);
      assert.equal(open(save(host.table)).get("k1").children.length, calls.length - 1);
    }
  },

  queryStartsNothing() {
    const { host } = studio();
    const before = save(host.table);
    for (let index = 0; index < 3; index += 1) assert.equal(host.plan("s1").tool, "speech");
    assert.deepEqual([host.jobs, save(host.table)], [[], before]);
  },

  staleMeasurement() {
    const { host, type } = studio();
    const fake = service(9000);
    const measure = until(host, "s1", "measure", fake);
    type("l1", "ALICE — Wait here.");
    assert.equal(host.deliver(measure.id, { duration: 9000 }), "stale");
    // The old audio goes too, and the new words are recorded.
    assert.equal(host.advance("s1").state, "discarded");
    assert.deepEqual(tags(host), []);
    assert.equal(host.advance("s1").job.args.dialogue[0].text, "Wait here.");
    assert.equal(host.deliver(host.jobs.at(-1).id, { source: "again" }), "recorded");
    assert.equal(host.run("s1", fake.answer).route, "done-joint");
    // A changed voice makes takes outdated as well, although no document edit shows it.
    host.voices.BOB = "voice-c";
    assert.equal(host.plan("s1").state, "outdated");
  },

  unseenEdit() {
    const { host, type } = studio();
    const measure = until(host, "s1", "measure", service(9000));
    const arrive = type("l1", "ALICE — Wait here.", { held: true });
    // The host still sees the old words. The guards let the authority refuse the result.
    assert.equal(host.deliver(measure.id, { duration: 9000 }), "refused");
    arrive();
    assert.equal(host.table.get(host.table.get("k1").children[0]).props.duration, undefined);
    assert.equal(host.deliver(measure.id, { duration: 9000 }), "stale");
  },

  unrelatedEdit() {
    const { host, type } = studio();
    const fake = service(9000);
    const measure = until(host, "s1", "measure", fake);
    type("l3", "BOB — Cab!");
    type("d1", "(She stops.)");
    const arrive = type("l3", "BOB — Stop!", { held: true });
    assert.equal(host.deliver(measure.id, { duration: 9000 }), "recorded");
    arrive();
    assert.equal(host.run("s1", fake.answer).state, "complete");
  },

  duplicateCallback() {
    const { host } = studio();
    const { job } = host.advance("s1");
    assert.equal(host.advance("s1").state, "waiting");
    assert.equal(host.deliver(job.id, { source: "one" }), "recorded");
    const after = save(host.table);
    assert.equal(host.deliver(job.id, { source: "one" }), "duplicate");
    assert.equal(host.deliver(job.id, { error: "late" }), "duplicate");
    assert.equal(host.deliver("job-9", { source: "x" }), "unknown");
    assert.equal(save(host.table), after);
  },

  failure() {
    const broken = { joint: () => ({ error: "overloaded" }) };
    const strict = studio().host;
    const fake = service(15000, broken);
    assert.deepEqual(strict.run("s1", fake.answer), { state: "failed", tool: "joint" });
    assert.deepEqual(fake.calls, ["speech", "measure", "joint", "joint"]);
    // The limit still holds, so nothing in the document says that joint generation is ruled out.
    assert.equal(strict.plan("s1").tool, "joint");
    assert.deepEqual(tags(strict), ["audio"]);

    const lenient = studio({ policy: { switchOnFailure: true } }).host;
    assert.equal(lenient.run("s1", service(15000, broken).answer).route, "done-synced");

    // A failed measurement leaves the length unknown. It does not select the fallback.
    const unmeasured = studio().host;
    const lost = service(0, { measure: () => ({ error: "no signal" }) });
    assert.deepEqual(unmeasured.run("s1", lost.answer), { state: "failed", tool: "measure" });
    assert.deepEqual(unmeasured.plan("s1").pending, ["duration"]);
    assert.equal(lost.calls.includes("silent"), false);
  },

  termination() {
    // A tool that reports success without a result would otherwise be called forever.
    const idle = studio().host;
    const empty = service(0, { measure: () => ({}) });
    assert.deepEqual(idle.run("s1", empty.answer), { state: "repeated", tool: "measure" });
    assert.deepEqual(empty.calls, ["speech", "measure"]);

    // Dialogue that changes back leads to a state the host has already paid for.
    const { host, type } = studio();
    const fake = service(100);
    assert.equal(host.run("s1", fake.answer).state, "complete");
    type("l1", "ALICE — Go.");
    assert.equal(host.run("s1", fake.answer).state, "complete");
    type("l1", "ALICE — Wait.");
    assert.deepEqual(host.run("s1", fake.answer), { state: "repeated", tool: "speech" });

    const limited = studio({ policy: { maxJobs: 2 } }).host;
    assert.deepEqual(limited.run("s1", service(100).answer), { state: "limit", tool: "joint" });
  },

  undo() {
    const { host, client, alice, authority, type } = studio();
    const fake = service(15001);
    assert.equal(host.run("s1", fake.answer).state, "complete");
    type("l3", "BOB — Cab!");
    client.undo(host.jobs.at(-1).group);
    assert.equal(submit(authority, client, [alice]).outcome, "applied");
    assert.deepEqual(tags(host), ["audio", "video"]);
    assert.match(save(host.table), /Cab!/);
    // The finished job and its cost stay. The host does not order the same work again.
    assert.equal(host.jobs.length, 4);
    assert.deepEqual(host.run("s1", fake.answer), { state: "repeated", tool: "lipsync" });
    assert.equal(fake.calls.length, 4);
  },
};

const scenario = scenarios[process.argv[2]];
assert.ok(scenario, `unknown scenario ${process.argv[2]}`);
scenario();
console.log("SCREENPLAY_OK");
