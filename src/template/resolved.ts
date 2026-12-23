import type { TableNode } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { within } from "./format.ts";
import type { ConditionResult } from "./expression.ts";
import type { TemplateOwner } from "./owners.ts";

export interface TemplateInput {
  readonly path: string;
  /** The merged contract, or undefined for document content. */
  readonly contract: JsonObject | undefined;
  /**
   * Variables, bindings and conditional regions that use the path. Sites inside a linked use
   * carry its ID.
   */
  readonly sites: readonly string[];
  /** `unavailable`: another document owns the value and it could not be used. See `owners`. */
  readonly state: "answered" | "default" | "fixed" | "unanswered" | "unavailable";
  /** The current JSON value. Document content appears only in the projection. */
  readonly value?: JsonValue;
  /** Path in the enclosing scope that supplies this input. */
  readonly connectedTo?: string;
  /** Other documents that own this input, a member of it or an object that contains it. */
  readonly owners?: readonly TemplateOwner[];
  /** Required members still absent from a partly supplied object. */
  readonly missing?: readonly string[];
  /** Every use is a property that the host lets a document omit. */
  readonly optional: boolean;
  /**
   * Nothing depends on the input now: its uses are in regions that are left out, or in
   * conditions decided without it. The answer stays stored and is used again on reactivation.
   */
  readonly dormant: boolean;
}

/** An input together with the scope that owns its answer. */
export interface TemplateInputAddress {
  readonly instance: readonly string[];
  readonly path: string;
}

export interface TemplateCondition {
  readonly region: string;
  readonly state: ConditionResult["state"];
  /** Inputs the condition reads, at the scope that holds each answer. */
  readonly reads: readonly TemplateInputAddress[];
  /** Unanswered inputs that keep the result pending. */
  readonly waitingFor: readonly TemplateInputAddress[];
  /** The region lies inside another region that is left out. */
  readonly dormant: boolean;
}

/** Nodes that answer a content input. */
export interface Slot {
  readonly nodes: readonly TableNode[];
  readonly scope: Resolved;
  shown: boolean;
}

/** Inputs and values of one scope while a projection is built. */
export interface Resolved {
  readonly id: string;
  readonly outer: Resolved | undefined;
  readonly links: readonly { readonly path: string; readonly to: string }[];
  /** Raw values by path, with the answer, connection or owner that supplies each. */
  readonly supplied: ReadonlyMap<string, { readonly value: JsonValue; readonly at: string }>;
  inputs: ReadonlyMap<string, Omit<TemplateInput, "dormant">>;
  values: JsonObject;
  owners: readonly TemplateOwner[];
  readonly slots: Map<string, Slot>;
  readonly bindings: ReadonlyMap<string, readonly TableNode[]>;
  readonly unused: string[];
  readonly instance: readonly string[];
  readonly conditions: Map<string, TemplateCondition>;
  /** Paths that the visible content or a condition depends on. */
  readonly live: Set<string>;
  /** Live paths whose answer the projection cannot do without. */
  readonly needed: Set<string>;
}

/** An element with bound properties, as projected but before any key is renamed. */
export interface BoundNode {
  readonly row: TableNode;
  readonly scope: Resolved;
  readonly props: JsonObject;
}

/** Follow connections outward to the scope that holds the answer. */
export function ownerOf(scope: Resolved, path: string): TemplateInputAddress {
  const link = scope.links.find((candidate) => within(path, candidate.path));
  return link === undefined || scope.outer === undefined
    ? { instance: scope.instance, path }
    : ownerOf(scope.outer, link.to + path.slice(link.path.length));
}

/** Record that a path is in use, here and at every scope that supplies it. */
export function markLive(scope: Resolved, path: string): void {
  scope.live.add(path);
  if (scope.outer === undefined) return;
  for (const link of scope.links)
    if (within(path, link.path)) markLive(scope.outer, link.to + path.slice(link.path.length));
    else if (within(link.path, path)) markLive(scope.outer, link.to);
}
