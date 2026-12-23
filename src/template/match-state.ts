import type { Sequence } from "./units.ts";

export interface Failure {
  readonly kind: "structure" | "constraint" | "reference";
  readonly progress: number;
  readonly site: string;
  readonly sequence: Sequence;
  readonly at: number;
  readonly path?: string;
  readonly message: string;
}

export interface Budget {
  steps: number;
}

/** Text or elements between two units of one sequence. */
export interface Extent {
  readonly sequence: Sequence;
  readonly from: number;
  /** The match may not read beyond this unit. */
  readonly limit: number;
}
