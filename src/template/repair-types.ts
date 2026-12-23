import type { ContentItem, JsonObject, JsonValue } from "../core/types.ts";
import type {
  CapturedPart,
  ContentPosition,
  MatchOptions,
  SearchWork,
  TemplateMatch,
  TemplateMatches,
} from "./match-types.ts";
import type { OwnerReads } from "./owners.ts";

/** One visible change that brings content closer to a template. */
export interface RepairStep {
  /** Names the step inside its repair. */
  readonly id: string;
  /**
   * - `wording`: replace, add or remove words of the fixed text.
   * - `missing`: add an element, an optional part or a row that the content lacks.
   * - `extra`: remove something that the template has no place for.
   * - `value`: write the value of an input that is absent or unreadable here.
   * - `property`: change a property that the template fixes.
   * - `reference`: a reference leads to another element than in the template.
   */
  readonly kind: "wording" | "missing" | "extra" | "value" | "property" | "reference";
  /** The template element that asks for the change. */
  readonly template: string;
  /**
   * Where the change is made. For a missing row in a list with `orderBy` this is the end of the
   * list. The value supplied for the row decides its final place when the repair is written.
   */
  readonly at: ContentPosition;
  /** Existing content that the step replaces or removes. */
  readonly parts: readonly CapturedPart[];
  /** What the step takes away and adds, without identities. A `templateVariable` marks an input. */
  readonly removes: readonly ContentItem[];
  readonly adds: readonly ContentItem[];
  readonly property?: {
    readonly node: string;
    readonly name: string;
    readonly before?: JsonValue;
    readonly after?: JsonValue;
  };
  /**
   * Position of the repeated item that the step belongs to, from the outermost collection inward.
   * An item that no evidence pairs with another has -1.
   */
  readonly item?: readonly number[];
  /**
   * Inputs without a known value. Supply them to `repairMatch` to accept the step. An input of a
   * repeated item has the path of its collection in front.
   */
  readonly needs: readonly string[];
  /** Why this step cannot be accepted, with the elements involved. */
  readonly blocker?: { readonly at: readonly string[]; readonly message: string };
  readonly message: string;
}

/**
 * Content that almost fits a template. The steps are the visible changes. The inputs are the
 * semantic side: values and connections that a later conversion would create.
 */
export interface TemplateRepair extends Omit<TemplateMatch, "fit"> {
  readonly steps: readonly RepairStep[];
  /** Weight of the changes relative to the fixed content that the template shows here. */
  readonly difference: number;
  /** The largest `difference` of the search that found it. */
  readonly tolerance: number;
}

export interface RepairOptions extends Pick<MatchOptions, "owners"> {
  /** Comparisons to spend. The default is 300,000. */
  readonly maxSteps?: number;
  /** Repairs to return. The default is 20. */
  readonly maxRepairs?: number;
  /** The largest `difference` to consider. The default is 0.5. */
  readonly tolerance?: number;
}

export interface TemplateRepairs {
  /** In document order, then in the order of the definitions. */
  readonly repairs: readonly TemplateRepair[];
  readonly work: SearchWork;
  /** The search stopped early here. More repairs may exist. */
  readonly exhausted?: Omit<NonNullable<TemplateMatches["exhausted"]>, "limit"> & {
    readonly limit: "repairs" | "steps";
  };
}

export interface RepairChoice {
  /** Steps to accept, by `id`. The default is all of them. */
  readonly accept?: readonly string[];
  /** Values for the inputs that the accepted steps need. */
  readonly values?: JsonObject;
  /** Values for the repeated item that a step belongs to, by the `id` of the step and the field. */
  readonly items?: Readonly<Record<string, JsonObject>>;
  readonly owners?: OwnerReads;
}

/** The same place, checked again after the accepted steps. */
export interface RepairedContent {
  /** What fits now. One with `fit: "exact"` is ready for `linkMatch` or `copyMatch`. */
  readonly matches: readonly TemplateMatch[];
  /** What still differs when nothing fits, or when the only fits contradict themselves. */
  readonly repairs: readonly TemplateRepair[];
}
