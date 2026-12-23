import { createHash } from "node:crypto";
import {
  canonicalJson,
  captureActionGuards,
  contentReads,
  copyMatch,
  createAllocator,
  matchTemplates,
  projectTemplate,
} from "ml-collab-codec";
import { submit } from "./composition.mjs";
import { catalog, schema } from "./screenplay-templates.mjs";

/**
 * Template sets in the order of the host's preference. The host moves on to the next set only
 * when Codec has ruled the current one out. A pending set is never skipped.
 */
const ROUTES = [
  { regions: ["done-joint", "done-synced"] },
  { regions: ["unrecorded"], tool: "speech", adds: "audio" },
  { regions: ["joint"], tool: "joint", adds: "video", props: { mode: "joint" } },
  { regions: ["recorded"], tool: "silent", adds: "video", props: { mode: "silent" } },
  { regions: ["filmed"], tool: "lipsync", adds: "synced" },
];

const childOf = (table, parent, tag) =>
  table.get(parent)?.children.find((id) => table.get(id)?.tag === tag);
const find = (nodes, id) => {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    const found = node.id === id ? node : find(node.content ?? [], id);
    if (found !== undefined) return found;
  }
  return undefined;
};

/**
 * The dialogue of a scene as ordered speaker and text pairs, read without editing the document.
 * `others` lists everything between the lines that is not dialogue, so nothing gets lost.
 */
export function readDialogue(table, scene, voices = {}) {
  const script = childOf(table, scene, "script");
  const definition = { id: "dialogue", table: catalog, region: "dialogue" };
  const { matches, exhausted } = matchTemplates(table, schema, [definition], { within: script });
  const lines = matches.map((match) => {
    const { speaker, text } = match.values;
    // Ask again with what the speech tool needs. The fit stays exact without a voice.
    const voice = Object.hasOwn(voices, speaker) ? { voice: voices[speaker] } : {};
    const [ready] = matchTemplates(
      table,
      schema,
      [{ ...definition, requires: [{ path: "voice", type: "string" }], facts: voice }],
      { at: match.start },
    ).matches;
    const source = match.identities[0].source;
    return { source, speaker, text, ...voice, match, applicability: ready.applicability };
  });
  const spoken = new Set(lines.map(({ source }) => source));
  const others = find(projectTemplate(table, schema).root.content, script)
    .content.filter(({ id }) => !spoken.has(id))
    .map(({ id, tag }) => ({ id, tag }));
  return { script, lines, others, complete: exhausted === undefined };
}

/** Coordinates tools for one document. It owns jobs, retries, budgets and the choice of route. */
export class ScreenplayHost {
  jobs = [];
  newId = createAllocator("take-");

  constructor({ authority, client, peers = [], voices = {}, policy = {} }) {
    Object.assign(this, { authority, client, peers, voices });
    this.policy = { attempts: 2, switchOnFailure: false, maxJobs: 20, ...policy };
  }

  get table() {
    return this.client.getSnapshot().table;
  }

  /** What the current document and voices call for. Starts nothing and writes nothing. */
  plan(scene) {
    const { table } = this;
    const { script, lines, others, complete } = readDialogue(table, scene, this.voices);
    if (!complete) return { state: "incomplete", reason: "search limit" };
    const unread = others.filter(({ tag }) => tag === "line");
    const silent = lines.filter(({ applicability }) => applicability.state !== "satisfied");
    if (unread.length > 0) return { state: "blocked", lines: unread.map(({ id }) => id) };
    if (silent.length > 0)
      return { state: "blocked", voices: [...new Set(silent.map(({ speaker }) => speaker))] };
    if (lines.length === 0) return { state: "blocked", lines: [] };
    const dialogue = lines.map(({ speaker, text, voice }) => ({ speaker, text, voice }));
    const basis = createHash("sha256").update(canonicalJson(dialogue)).digest("hex");
    const takes = childOf(table, scene, "takes");
    const at = { parent: scene, index: table.get(scene).children.indexOf(takes) };
    const rows = [script, takes];
    const step = (route, args) => ({
      state: "ready",
      ...route,
      basis,
      args,
      rows,
      takes,
      key: canonicalJson([scene, route.tool, args]),
    });
    let mismatches = [];
    for (const route of ROUTES) {
      const definitions = route.regions.map((region) => ({
        id: region,
        table: catalog,
        region,
        // Takes count only if they were made from exactly this dialogue and these voices.
        requires: [{ path: "basis", contract: { const: basis } }],
        facts: { basis },
      }));
      const found = matchTemplates(table, schema, definitions, { at });
      if (found.exhausted !== undefined) return { state: "incomplete", reason: "search limit" };
      mismatches = [...mismatches, ...found.mismatches];
      const [match] = found.matches;
      if (match === undefined) continue;
      const { applicability, fit, values } = match;
      if (fit === "conflict" || applicability.failed.length > 0)
        return { state: "outdated", rows, takes };
      if (applicability.state === "pending")
        return step({ tool: "measure", pending: applicability.pending }, { audio: values.audio });
      if (applicability.state === "unsatisfied") continue;
      if (route.tool === undefined) return { state: "complete", route: match.definition.id };
      const next = step(route, { dialogue, ...values });
      if (this.policy.switchOnFailure && this.attempts(next.key) >= this.policy.attempts) continue;
      return next;
    }
    return { state: "unmatched", mismatches };
  }

  attempts(key) {
    return this.jobs.filter((job) => job.key === key && job.status === "failed").length;
  }

  /** Take one step: start the job the scene needs, or say why there is none. */
  advance(scene) {
    const plan = this.plan(scene);
    if (plan.state === "outdated") return this.discardTakes(plan);
    if (plan.state !== "ready") return plan;
    const { key, tool, args } = plan;
    const same = this.jobs.filter((job) => job.key === key);
    const running = same.find(({ status }) => status === "running");
    if (running !== undefined) return { state: "waiting", job: running };
    // The same call with the same inputs already finished. Paying again would not help.
    if (same.some(({ status }) => status === "done")) return { state: "repeated", tool };
    if (this.attempts(key) >= this.policy.attempts) return { state: "failed", tool };
    if (this.jobs.length >= this.policy.maxJobs) return { state: "limit", tool };
    const job = { id: `job-${this.jobs.length + 1}`, scene, key, tool, args, status: "running" };
    this.jobs.push(job);
    return { state: "started", job };
  }

  /**
   * Accept a callback. The scene is checked again first, and guards repeat the check at the
   * authority. A refused result can be delivered again once the missing edits have arrived.
   */
  deliver(id, { error, ...result }) {
    const job = this.jobs.find((candidate) => candidate.id === id);
    if (job === undefined) return "unknown";
    if (job.status !== "running") return "duplicate";
    if (error !== undefined) {
      job.status = "failed";
      job.error = error;
      return "failed";
    }
    const plan = this.plan(job.scene);
    if (plan.key !== job.key) {
      job.status = "stale";
      return "stale";
    }
    const outcome = this.write(plan, (builder) => {
      const { children } = this.table.get(plan.takes);
      if (job.tool === "measure") builder.set(children[0], "duration", result.duration);
      else
        builder.insertNode(plan.takes, children.length, {
          id: this.newId(),
          tag: plan.adds,
          props: { ...plan.props, basis: plan.basis, source: result.source },
        });
    });
    if (outcome.refused) return "refused";
    job.status = "done";
    job.group = outcome.group;
    return "recorded";
  }

  /** Remove takes that belong to an earlier script. */
  discardTakes(plan) {
    const outcome = this.write(plan, (builder) => {
      for (const id of this.table.get(plan.takes).children) builder.deleteNode(id);
    });
    return { state: outcome.refused ? "refused" : "discarded" };
  }

  /** One guarded, undoable edit. The guards cover everything the decision was based on. */
  write({ rows }, edit) {
    const guards = captureActionGuards(this.table, contentReads(this.table, schema, rows));
    const { status, group } = this.client.transact(edit, { policy: "screenplay.host/1", guards });
    if (status === "empty") return { refused: false };
    const { outcome } = submit(this.authority, this.client, this.peers);
    return { refused: outcome !== "applied", group };
  }

  /** Work until nothing more can be done now. `service` answers each job at once. */
  run(scene, service) {
    for (;;) {
      const step = this.advance(scene);
      if (step.state === "discarded") continue;
      if (step.state !== "started") return step;
      const outcome = this.deliver(step.job.id, service(step.job));
      if (outcome === "refused") return { state: "refused", job: step.job };
    }
  }

  /** Store the dialogue as persistent elements, for a tool that cannot use plain values. */
  convertDialogue(scene) {
    const { script, lines } = readDialogue(this.table, scene);
    const plain = lines.filter(({ match }) =>
      match.inputs.every(({ state }) => state === "proposed"),
    );
    return this.write({ rows: [script] }, (builder) => {
      for (const { match } of plain) copyMatch(builder, schema, this.newId, match);
    });
  }
}

/** A tool that works on stored dialogue elements and refuses lines that are only text. */
export function captionTool(table, scene) {
  const script = table.get(childOf(table, scene, "script"));
  const scopes = new Map(
    projectTemplate(table, schema).scopes.map((scope) => [scope.instance.join("/"), scope]),
  );
  return script.children
    .filter((id) => table.get(id).tag !== "direction")
    .map((id) => {
      const inputs = scopes.get(id)?.inputs;
      if (inputs === undefined) throw new Error(`${id} is not a stored dialogue element`);
      const { speaker, text } = Object.fromEntries(inputs.map(({ path, value }) => [path, value]));
      return { id, speaker, text };
    });
}
