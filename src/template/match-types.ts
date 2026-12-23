import type { Table } from "../core/table.ts";
import type { ContentItem, JsonObject, JsonValue } from "../core/types.ts";
import type { TextRange, VariableUse } from "./author.ts";
import type { OwnerReads } from "./owners.ts";

/** A template to try, with what the caller needs from its inputs. */
export interface TemplateDefinition {
  /** Chosen by the caller to tell results apart. */
  readonly id: string;
  /** A document of the same format that holds the template. Omit it for the searched document. */
  readonly table?: Table;
  /** A `templateRegion`. Without one, the template is the whole document and fits only a whole one. */
  readonly region?: string;
  /** Inputs that the caller needs, beyond the structure of the template. */
  readonly requires?: readonly VariableUse[];
  /** Values the caller already knows. They count toward `requires` where the match has none. */
  readonly facts?: JsonObject;
  /**
   * Collections, by path, whose items may be paired by position where nothing else tells them
   * apart. Without this, such items stay unpaired.
   */
  readonly inOrder?: readonly string[];
}

/** A gap between stored children, or a code point offset inside a text run. */
export interface ContentPosition {
  readonly parent: string;
  readonly index: number;
  readonly offset?: number;
}

/** A cursor, or an element or region to search with everything inside it. */
export type MatchPlace =
  | { readonly at: ContentPosition }
  | {
      readonly within: string;
      /** Limit the search to the children from this index up to, but not including, `to`. */
      readonly from?: number;
      readonly to?: number;
    };

export interface MatchOptions {
  /** Matches to return. The default is 100. */
  readonly maxMatches?: number;
  /** Comparisons to spend. The default is 100,000. */
  readonly maxSteps?: number;
  /** Answers that other documents share with the searched one. See `resolveOwners`. */
  readonly owners?: OwnerReads;
}

/** Stored content a variable accounts for: whole children or parts of text runs. */
export type CapturedPart = { readonly node: string } | TextRange;

export interface MatchCapture {
  /** The variable or binding of the template. */
  readonly template: string;
  readonly parts?: readonly CapturedPart[];
  /** Set when a property was recovered. The property may be absent. */
  readonly property?: { readonly node: string; readonly name: string };
  /** The existing variable or repetition that already shows this content. */
  readonly variable?: SourceVariable;
  readonly value?: JsonValue;
}

export interface SourceVariable {
  /** Scope that owns the path, as in `TemplateScope`. */
  readonly instance: readonly string[];
  readonly path: string;
  readonly site: string;
}

/** One input of the template and what the content says about it. */
export interface MatchedInput {
  readonly path: string;
  /** Constraints on the value, or undefined for document content and collections. */
  readonly contract: JsonObject | undefined;
  /**
   * - `proposed`: recovered from ordinary content. It is not an answer until accepted.
   * - `current`: the existing variable already has this answer.
   * - `unresolved`: corresponds to an existing variable without an answer.
   * - `missing`: nothing in the content supplies it.
   * - `conflict`: its uses disagree.
   * - `computed`: the template derives it from other inputs, so it needs no answer.
   * - `pending`: the template derives it, but one of those inputs is unknown.
   * - `ambiguous`: a collection whose places show items that nothing tells apart.
   */
  readonly state:
    | "proposed"
    | "current"
    | "unresolved"
    | "missing"
    | "conflict"
    | "computed"
    | "pending"
    | "ambiguous";
  /** For a collection, the known values of each item. */
  readonly value?: JsonValue;
  /** Recovered document content, without identities. */
  readonly content?: readonly ContentItem[];
  /** The items of a collection, in the order in which the template would store them. */
  readonly items?: readonly MatchedItem[];
  /** Shown items whose place in the collection the evidence does not settle. */
  readonly unpaired?: readonly UnpairedItem[];
  readonly variables: readonly SourceVariable[];
  readonly captures: readonly MatchCapture[];
}

/** One item of a collection and what the content says about it. */
export interface MatchedItem {
  /** The existing collection item that the content already shows. */
  readonly item?: string;
  /** Where the content shows it: once for each repetition whose items could be paired. */
  readonly places: readonly ItemPlace[];
  readonly inputs: readonly MatchedInput[];
  readonly values: JsonObject;
  readonly missing: readonly string[];
  readonly conditions: readonly MatchedCondition[];
}

export interface ItemPlace {
  /** The repetition of the template. */
  readonly repeat: string;
  /** Position among the items that this repetition shows. */
  readonly position: number;
  readonly start: ContentPosition;
  readonly end: ContentPosition;
  readonly rows: readonly string[];
  /**
   * Why this is the same item as in the other places. The first place has none, because it lists
   * the items.
   */
  readonly evidence: readonly ItemEvidence[];
}

/**
 * - `identity`: both show the same existing item.
 * - `key`: a field that names or refers to an element has the same key.
 * - `value`: a field shown in both places has the same value.
 * - `only`: no other item is left.
 * - `position`: the order agrees, and the definition lists the collection under `inOrder`.
 */
export interface ItemEvidence {
  readonly kind: "identity" | "key" | "value" | "only" | "position";
  /** The field of the item. */
  readonly path?: string;
  readonly value?: JsonValue;
}

export interface UnpairedItem {
  readonly place: ItemPlace;
  /** Indexes in `items` that fit equally well. */
  readonly candidates: readonly number[];
}

/** A part that the template can leave out, and whether the content shows it. */
export interface MatchedCondition {
  /** The region of the template. */
  readonly template: string;
  readonly shown: boolean;
  /**
   * What the condition gives for the known values. While it is pending, `shown` constrains the
   * inputs it waits for.
   */
  readonly state: "met" | "unmet" | "pending";
  /** Unknown inputs of the template. An input of a repeated item has the collection in front. */
  readonly waitingFor: readonly string[];
}

export interface MatchConflict {
  /** An input of a repeated item has the path of its collection in front. */
  readonly path: string;
  /** Indexes of the items concerned, from the outermost collection inward. */
  readonly item?: readonly number[];
  readonly message: string;
  readonly captures: readonly MatchCapture[];
}

/** Whether the region's own condition and the caller's `requires` hold, whatever the fit. */
export interface Applicability {
  readonly state: "satisfied" | "pending" | "unsatisfied";
  /** Result of the condition stored on the region, when it has one. */
  readonly condition?: "met" | "unmet" | "pending";
  /** Inputs that are still unknown. */
  readonly pending: readonly string[];
  readonly failed: readonly { readonly path: string; readonly message: string }[];
}

export interface TemplateMatch {
  readonly definition: TemplateDefinition;
  /** The searched document. Accepting the match compares its content with the current one. */
  readonly source: Table;
  readonly start: ContentPosition;
  /** End of the consumed content, where a caller resumes. */
  readonly end: ContentPosition;
  /** Stored children that the match touches, in order. */
  readonly rows: readonly string[];
  /** Scope that contains the match, as in `TemplateScope`. Empty for the document itself. */
  readonly instance: readonly string[];
  /** With `conflict` the structure fits, but no single set of inputs explains it. */
  readonly fit: "exact" | "conflict";
  readonly inputs: readonly MatchedInput[];
  /** Conditions and alternatives inside the template, in document order, except those of items. */
  readonly conditions: readonly MatchedCondition[];
  /** Every known value as one object, ready for a tool. Nothing is written to obtain it. */
  readonly values: JsonObject;
  /** Inputs the template needs that have no value yet, including unresolved ones. */
  readonly missing: readonly string[];
  readonly conflicts: readonly MatchConflict[];
  readonly applicability: Applicability;
  readonly identities: readonly { readonly template: string; readonly source: string }[];
}

/** Why a template fits nowhere: the failure that came furthest through the template. */
export interface TemplateMismatch {
  readonly definition: TemplateDefinition;
  readonly kind: "structure" | "constraint" | "reference";
  /** The template element that was not satisfied. */
  readonly template: string;
  readonly at: ContentPosition;
  readonly path?: string;
  readonly message: string;
}

/** What a search did, to judge its limits. */
export interface SearchWork {
  /** Complete divisions of the content that were compared with all conditions and values. */
  readonly candidates: number;
  /** Comparisons spent, out of `maxSteps`. */
  readonly steps: number;
}

export interface TemplateMatches {
  /** In document order, then in the order of the definitions. None is preferred. */
  readonly matches: readonly TemplateMatch[];
  /** One entry for each definition without a match. */
  readonly mismatches: readonly TemplateMismatch[];
  readonly work: SearchWork;
  /** The search stopped early at this definition and position. More matches may exist. */
  readonly exhausted?: {
    readonly limit: "matches" | "steps";
    readonly definition: string;
    readonly at: ContentPosition;
  };
}
