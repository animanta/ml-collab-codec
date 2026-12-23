import type { TableNode } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";

/** Where a stored template element shows an answer. */
export interface Link {
  readonly site: string;
  /** The stored variable or binding. */
  readonly row: TableNode;
  /** Scope that owns the path, as linked uses from the outermost inward. */
  readonly instance: readonly string[];
  readonly path: string;
  /** False when a nested linked use or an isolated region keeps the input to itself. */
  readonly open: boolean;
  readonly answered: boolean;
  readonly value?: JsonValue;
}

export interface BoundProperty extends Link {
  readonly optional: boolean;
}

/** A place that a template leaves for a value. */
export interface Hole {
  readonly kind: "hole";
  readonly site: string;
  readonly path: string;
  readonly content: boolean;
}

/** A variable that shows nothing: it has no answer yet, or its answer is empty. */
export interface Blank {
  readonly kind: "blank";
  readonly link: Link;
}

/** A region that may or may not be shown, because its condition waits for an input. */
interface Pending {
  readonly kind: "pending";
  readonly site: string;
}

export interface Element {
  readonly kind: "element";
  readonly row: TableNode;
  readonly site: string;
  /** Linked uses and repeated slots the element was reached through. They qualify its keys. */
  readonly within: readonly string[];
  /** Effective host properties, without the bound ones. */
  readonly props: JsonObject;
  readonly bound: ReadonlyMap<string, BoundProperty>;
  readonly content: Sequence;
}

export type Unit = string | Hole | Blank | Pending | Element;

/** The stored child that a stretch of units comes from. */
export interface Piece {
  readonly start: number;
  readonly parent: string;
  readonly index: number;
  /** A text run, an ordinary element, a variable or a linked use. */
  readonly row: string;
  /** A variable or linked use. No position exists inside it. */
  readonly atomic: boolean;
  readonly link?: Link;
}

/** Effective ordered content of one host element: one unit for each code point or element. */
export interface Sequence {
  readonly owner: string;
  readonly units: readonly Unit[];
  readonly pieces: readonly Piece[];
  /** Unit at which each stored child starts, by `placeKey`. */
  readonly places: ReadonlyMap<string, number>;
}

export const placeKey = (parent: string, index: number): string => JSON.stringify([parent, index]);
