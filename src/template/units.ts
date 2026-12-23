import type { TableNode } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import type { Rule } from "./rules.ts";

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
  /** In a template: how the value follows from others, when no answer supplies it. */
  readonly rule?: Rule;
}

export interface BoundProperty extends Link {
  readonly optional: boolean;
}

/** A place that a template leaves for a value. */
export interface Hole {
  readonly kind: "hole";
  readonly site: string;
  readonly path: string;
  /** Scope that owns the path, as in `Link`. */
  readonly instance: readonly string[];
  readonly content: boolean;
  readonly rule?: Rule;
}

/** Content that a template shows only while its condition holds. */
export interface Optional {
  readonly kind: "optional";
  readonly site: string;
  readonly rule: Rule;
  readonly content: Sequence;
}

/** Alternatives of a choice that the content decides. */
export interface Choice {
  readonly kind: "choice";
  readonly site: string;
  readonly path: string;
  readonly instance: readonly string[];
  readonly alternatives: readonly (Optional & { readonly option: string })[];
  readonly select: "one" | "many";
  /** How many alternatives have to be selected, and how many can be. */
  readonly least: number;
  readonly most: number;
  /** A selected alternative can stay out because of a condition of its own. */
  readonly loose: boolean;
}

/** Content that a template shows once for each item of a collection. */
export interface Repeat {
  readonly kind: "repeat";
  readonly site: string;
  readonly row: TableNode;
  /** The collection, at the scope that owns it. */
  readonly path: string;
  readonly instance: readonly string[];
  /** Stands for any one item in the scopes of the content. */
  readonly item: string;
  readonly content: Sequence;
}

/** A variable that shows nothing: it has no answer yet, or its answer is empty. */
export interface Blank {
  readonly kind: "blank";
  readonly link: Link;
}

/** A region whose condition waits for an input, or a repetition without a collection. */
interface Pending {
  readonly kind: "pending";
  readonly site: string;
  /** Set for a repetition. */
  readonly over?: string;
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

export type Unit = string | Hole | Blank | Pending | Element | Optional | Choice | Repeat;

/** The collection item that a stretch of content shows. */
export interface Repeated {
  /** The collection, as the repetition that shows it here refers to it. */
  readonly collection: Pick<Link, "site" | "instance" | "path">;
  /** Items the repetition shows, in this order. */
  readonly items: readonly string[];
  readonly item: string;
}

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
  readonly repeated?: Repeated;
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
