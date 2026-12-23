import type { TableNode } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { readPath } from "../composition/native.ts";
import type { ConditionResult } from "./evaluator.ts";
import { readsOf } from "./expression.ts";
import type { TemplateRead } from "./expression.ts";
import type { Bound } from "./reach.ts";
import { within } from "./format.ts";
import type { Interface } from "./interface.ts";
import type { TemplateOwner } from "./owners.ts";

export interface TemplateInput {
  readonly path: string;
  /** The merged contract, or undefined for document content and collections. */
  readonly contract: JsonObject | undefined;
  /**
   * Variables, bindings, choices, conditional regions and computed values that use the path.
   * Sites inside a linked use carry its ID.
   */
  readonly sites: readonly string[];
  /**
   * `unavailable`: another document owns the value and it could not be used. See `owners`.
   * `computed`: derived from other inputs. `pending`: derived, but one of them is unknown.
   */
  readonly state:
    "answered" | "default" | "fixed" | "unanswered" | "unavailable" | "computed" | "pending";
  /** The current JSON value. Document content appears only in the projection. */
  readonly value?: JsonValue;
  /** Path in the enclosing scope that supplies this input. */
  readonly connectedTo?: string;
  /** How the value is derived. It cannot be answered. */
  readonly computed?: TemplateComputation;
  /** Other documents that own this input, a member of it or an object that contains it. */
  readonly owners?: readonly TemplateOwner[];
  /** IDs of the items in stored order, when the input is a collection that has been supplied. */
  readonly items?: readonly string[];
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

export interface TemplateComputation {
  /** ID of the `templateComputed` element. */
  readonly by: string;
  /** Inputs the expression reads, at the scope that holds each answer. */
  readonly reads: readonly TemplateInputAddress[];
  /** Unanswered inputs that keep the value pending. */
  readonly waitingFor: readonly TemplateInputAddress[];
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

/** A supplied collection. Every repetition that shows it shares the same items. */
export interface Collection {
  readonly row: TableNode;
  readonly items: readonly Resolved[];
}

/** A path in the scope that reads it. */
interface Source {
  readonly scope: Resolved;
  readonly path: string;
}

export interface Sources {
  readonly reads: readonly Source[];
  /** Reads that the result depends on now. */
  readonly live: readonly Source[];
  readonly waiting: readonly Source[];
}

export interface Computation extends Sources {
  readonly row: string;
  readonly path: string;
  readonly value: JsonValue | undefined;
}

/** Inputs and values of one scope while a projection is built. */
export interface Resolved {
  readonly id: string;
  readonly outer: Resolved | undefined;
  /** The collection item that a repetition shows together with values it shares outward. */
  readonly item?: Resolved;
  readonly model: Interface;
  readonly collections: Map<string, Collection>;
  /** What `from: "document"` reads. An isolated region stands in for the document. */
  readonly base: Resolved;
  readonly links: readonly { readonly path: string; readonly to: string }[];
  /** Raw values by path, with the answer, connection or owner that supplies each. */
  readonly supplied: Map<string, { readonly value: JsonValue; readonly at: string }>;
  inputs: ReadonlyMap<string, Omit<TemplateInput, "dormant">>;
  values: JsonObject;
  owners: readonly TemplateOwner[];
  readonly slots: Map<string, Slot>;
  readonly bindings: ReadonlyMap<string, readonly TableNode[]>;
  readonly unused: string[];
  readonly instance: readonly string[];
  readonly conditions: Map<string, TemplateCondition>;
  readonly computations: Map<string, Computation>;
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

/** Whether an input has a value to show. */
export function available({ state }: Pick<TemplateInput, "state">): boolean {
  return state !== "unanswered" && state !== "unavailable" && state !== "pending";
}

/** Follow connections outward to the scope that holds the answer. */
function ownerOf(scope: Resolved, path: string): TemplateInputAddress {
  const link = scope.links.find((candidate) => within(path, candidate.path));
  if (link !== undefined && scope.outer !== undefined)
    return ownerOf(scope.outer, link.to + path.slice(link.path.length));
  return { instance: (scope.item ?? scope).instance, path };
}

/** What an evaluated expression read, and what its result depends on. */
export function sourcesOf(
  { expression, places }: Bound,
  { waitingFor }: { readonly waitingFor: readonly TemplateRead[] },
  skipped: ReadonlySet<TemplateRead>,
): Sources {
  const reads = readsOf(expression);
  const waiting = new Set(waitingFor);
  const at = (list: readonly TemplateRead[]): Source[] =>
    list.flatMap((read) => {
      const scope = places.get(read)?.scope;
      return scope === undefined ? [] : [{ scope, path: read.read }];
    });
  const known = (read: TemplateRead): boolean => {
    const scope = places.get(read)?.scope;
    return (
      scope !== undefined &&
      (scope.collections.has(read.read) || readPath(scope.values, read.read) !== undefined)
    );
  };
  return {
    reads: at(reads),
    live: at(reads.filter((read) => !skipped.has(read) && (waiting.has(read) || known(read)))),
    waiting: at(waitingFor),
  };
}

function distinct(list: readonly TemplateInputAddress[]): TemplateInputAddress[] {
  return [...new Map(list.map((item) => [JSON.stringify(item), item])).values()];
}

export function addresses(sources: readonly Source[]): TemplateInputAddress[] {
  return distinct(sources.map(({ scope, path }) => ownerOf(scope, path)));
}

/** The answers to ask for. A pending computed value stands for the inputs it waits for. */
export function missingAnswers(sources: readonly Source[]): TemplateInputAddress[] {
  const missing = ({ scope, path }: Source): TemplateInputAddress[] => {
    const link = scope.links.find((candidate) => within(path, candidate.path));
    if (link !== undefined && scope.outer !== undefined)
      return missing({ scope: scope.outer, path: link.to + path.slice(link.path.length) });
    const computation = scope.computations.get(path);
    return computation === undefined
      ? [{ instance: (scope.item ?? scope).instance, path }]
      : distinct(computation.waiting.flatMap(missing));
  };
  return distinct(sources.flatMap(missing));
}

/** Record that a path is in use, here and at every scope that supplies it. */
export function markLive(scope: Resolved, path: string, needed = false): void {
  const { item, outer } = scope;
  if (item === undefined) {
    if (scope.live.has(path) && (!needed || scope.needed.has(path))) return;
    scope.live.add(path);
    if (needed) scope.needed.add(path);
    for (const computation of scope.computations.values())
      if (within(path, computation.path) || within(computation.path, path))
        for (const source of computation.live) markLive(source.scope, source.path);
  } else if (!scope.links.some((link) => within(path, link.path))) {
    markLive(item, path, needed);
    return;
  }
  if (outer === undefined) return;
  for (const link of scope.links)
    if (within(path, link.path)) markLive(outer, link.to + path.slice(link.path.length), needed);
    else if (within(link.path, path)) markLive(outer, link.to);
}
