import assert from "node:assert/strict";
import { Authority, fromTable, serializeDocument, templateValidator } from "ml-collab-codec";
import { join } from "./lib/composition.mjs";
import { ScreenplayHost, captionTool } from "./lib/screenplay-host.mjs";
import { open, schema } from "./lib/screenplay-templates.mjs";

// Two ordinary scenes. Nothing in them is marked for a tool.
const table = open(`<screenplay id="play">
  <scene id="short" title="Door"><script id="p1"><line id="l1">ALICE — Wait.</line><direction id="d1">(She turns.)</direction><line id="l2">BOB — Why?</line></script><takes id="k1" /></scene>
  <scene id="long" title="Street"><script id="p2"><line id="l3">BOB — It started on a Monday.</line></script><takes id="k2" /></scene>
</screenplay>`);
const authority = Authority.create("play", "epoch", table, {
  schema: schema.stored,
  validators: [templateValidator(schema)],
});
const host = new ScreenplayHost({
  authority,
  client: join(authority, "host"),
  voices: { ALICE: "voice-a" },
});

// Fixed results stand in for paid tools.
const durations = { short: 15000, long: 15001 };
const calls = [];
const service = ({ tool, scene }) => {
  calls.push(`${scene}: ${tool}`);
  return tool === "measure" ? { duration: durations[scene] } : { source: `${scene}-${tool}` };
};

// The dialogue fits, but BOB has no voice yet.
assert.deepEqual(host.run("short", service), { state: "blocked", voices: ["BOB"] });
assert.equal(calls.length, 0);
host.voices.BOB = "voice-b";

// 15,000 ms is inside the limit for joint generation and 15,001 ms is not.
assert.equal(host.run("short", service).route, "done-joint");
assert.equal(host.run("long", service).route, "done-synced");
console.log(calls.join("\n"));

// The speech tool took plain values. A tool that needs stored elements has to wait for them.
assert.throws(() => captionTool(host.table, "short"), /not a stored dialogue element/);
host.convertDialogue("short");
assert.deepEqual(
  captionTool(host.table, "short").map(({ speaker, text }) => `${speaker}: ${text}`),
  ["ALICE: Wait.", "BOB: Why?"],
);
assert.equal(host.plan("short").state, "complete");

const { stored } = schema;
console.log(serializeDocument(fromTable(host.table, stored.id, stored.version), stored));
console.log("TEMPLATE_SCREENPLAY_OK");
