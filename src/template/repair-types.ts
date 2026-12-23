import type { ContentItem, JsonObject, JsonValue } from "../core/types.ts";
import type {
  CapturedPart,
  ContentPosition,
  MatchOptions,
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
   * - `missing`: add an element that the template has and the content lacks.
   * - `extra`: remove something that the template has no place for.
   * - `value`: write the value of an input that is absent or unreadable here.
   * - `property`: change a property that the template fixes.
   * - `reference`: a reference leads to another element than in the template.
   */
  readonly kind: "wording" | "missing" | "extra" | "value" | "property" | "reference";
  /** The template element that asks for the change. */
  readonly template: string;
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
  /** Inputs without a known value. Supply them to `repairMatch` to accept the step. */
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
  /** Weight of the changes relative to the fixed content of the template. */
  readonly difference: number;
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
  readonly owners?: OwnerReads;
}

/** The same place, checked again after the accepted steps. */
export interface RepairedContent {
  /** Exact fits, ready for `linkMatch` or `copyMatch`. */
  readonly matches: readonly TemplateMatch[];
  /** What still differs when nothing fits. */
  readonly repairs: readonly TemplateRepair[];
}
