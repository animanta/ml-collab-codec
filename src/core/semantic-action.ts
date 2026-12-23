import { ChangeBuilder } from "./builder.ts";
import type { PropPath } from "./json-path.ts";
import type { JsonObject, JsonValue } from "./types.ts";
import type { Change } from "./change.ts";
import type { Client } from "./client.ts";
import type { CandidateValidator } from "./invariants.ts";
import type { Authorizer } from "./authority-types.ts";
import type { Table } from "./table.ts";
import { captureActionGuards } from "./action-guards.ts";
import type { ActionGuard, ActionRead } from "./action-guards.ts";

/** A planned action that a check, a budget or its own shape refuses. */
export class SemanticActionError extends Error {
  constructor(
    readonly policy: string,
    message: string,
  ) {
    super(`${policy}: ${message}`);
    this.name = "SemanticActionError";
  }
}

function fail(policy: string, message: string): never {
  throw new SemanticActionError(policy, message);
}

export interface ActionStep {
  /** Stable identifier for a requested operation or a versioned consequence rule. */
  readonly rule: string;
  readonly apply: (builder: {
    set(node: string, path: PropPath | string, value: JsonValue | undefined): void;
    /** Insert a leaf with a persisted ID shared by preview and submission. */
    insertNode(
      parent: string,
      index: number,
      spec: { readonly id: string; readonly tag: string; readonly props?: JsonObject },
    ): string;
  }) => void;
}

export interface SemanticPlan {
  readonly policy: string;
  readonly guards: readonly ActionGuard[];
  readonly effects: readonly {
    readonly rule: string;
    readonly requested: boolean;
    readonly change: Change;
  }[];
}

export interface ActionChecks {
  readonly validators?: readonly CandidateValidator[];
  readonly authorize?: Authorizer;
  readonly actor?: string;
  readonly maxSteps?: number;
  readonly maxEffects?: number;
}

/** Run trusted synchronous steps once, in their declared dependency order, on a private candidate. */
export function planSemanticAction(
  table: Table,
  policy: string,
  reads: readonly ActionRead[],
  requested: ActionStep,
  consequences: readonly ActionStep[],
  checks: ActionChecks = {},
): SemanticPlan {
  if (policy.length === 0 || consequences.length + 1 > Math.min(checks.maxSteps ?? 64, 64))
    fail(policy, "action step budget exceeded or missing policy");
  const steps = [requested, ...consequences];
  if (
    steps.some((step) => !step.rule || step.rule.length > 128) ||
    new Set(steps.map((step) => step.rule)).size !== steps.length
  )
    fail(policy, "rules require unique names in dependency order");
  const readKey = (read: ActionRead): string =>
    JSON.stringify([
      read.node,
      read.property,
      read.objectPath,
      read.templatePath,
      read.properties,
      read.next,
    ]);
  const captured = new Map(reads.map((read) => [readKey(read), read]));
  let commands = 0;
  const maxEffects = Math.min(checks.maxEffects ?? 1024, 1024);
  const builder = new ChangeBuilder(table, { replica: "action-preview", seq: 1 });
  const effects: SemanticPlan["effects"][number][] = [];
  for (const [index, step] of steps.entries()) {
    step.apply({
      set: (...args) => {
        if (++commands > maxEffects) fail(policy, "action effect budget exceeded");
        const [node, path] = args;
        const property = typeof path === "string" ? path : path[0];
        if (typeof property !== "string") fail(policy, "expected a top-level property");
        const read = { node, property };
        const keys = typeof path === "string" ? [] : path.slice(1);
        const precise =
          keys.length > 0 &&
          keys.every((key) => typeof key === "string") &&
          captured.has(readKey({ ...read, objectPath: keys }));
        if (!precise) captured.set(readKey(read), read);
        builder.set(...args);
      },
      insertNode: (parent, index, { id, tag, props }) => {
        if (++commands > maxEffects) fail(policy, "action effect budget exceeded");
        if (typeof id !== "string" || id.length === 0)
          fail(policy, "planned insert needs a persisted ID");
        const read = { node: parent };
        captured.set(readKey(read), read);
        return builder.insertNode(parent, index, {
          id,
          tag,
          ...(props === undefined ? {} : { props }),
        });
      },
    });
    for (const change of builder.changes.slice(effects.length))
      effects.push({ rule: step.rule, requested: index === 0, change });
  }
  if (
    checks.authorize !== undefined &&
    !checks.authorize(checks.actor ?? "", builder.changes, table)
  )
    fail(policy, "not authorized");
  const candidate = builder.current();
  for (const validate of checks.validators ?? []) {
    const reason = validate(candidate, builder.changes, table);
    if (reason !== null) fail(policy, reason);
  }
  return { policy, guards: captureActionGuards(table, [...captured.values()]), effects };
}

/** Reattribute inspected effects to the actual local request; recorded undo keeps those origins. */
export function submitSemanticPlan(client: Client, plan: SemanticPlan) {
  return client.transact(
    (builder) => {
      for (const { change } of plan.effects) {
        if (change.kind === "set") {
          builder.set(change.node, change.path, change.after);
        } else if (
          change.kind === "nodeInsert" &&
          change.subtree.persisted &&
          change.subtree.children.length === 0
        ) {
          const { id, tag, props } = change.subtree;
          builder.insertNode(change.parent, change.index, { id, tag, props });
        } else fail(plan.policy, "unsupported planned primitive");
      }
    },
    { policy: plan.policy, guards: plan.guards, rules: plan.effects.map(({ rule }) => rule) },
  );
}
