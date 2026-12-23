import type { Pattern, PatternUnit } from "./pattern.ts";
import type { Decision, Rule, Target } from "./rules.ts";
import type { Element, Hole, Repeat, Sequence } from "./units.ts";

type Input = Pick<Hole, "site" | "path" | "instance" | "rule">;
type Decide = (rule: Rule) => Pick<Decision, "state" | "waiting">;

/** Without further knowledge, only content that every use shows counts. */
const FIXED: Decide = () => ({ state: "unmet", waiting: [] });

/**
 * What new content shows: the parts whose conditions hold. A repetition shows nothing yet, because
 * its rows are added one by one. `waiting` names what an open condition depends on.
 */
export function visibleUnits(
  pattern: Pattern,
  sequence: Sequence,
  decide: Decide,
): { readonly units: readonly PatternUnit[]; readonly waiting: readonly Target[] } {
  const units: PatternUnit[] = [];
  const waiting: Target[] = [];
  const visit = (content: Sequence): void => {
    for (const unit of pattern.units(content)) {
      if (unit.kind === "repeat") continue;
      if (unit.kind !== "optional" && unit.kind !== "choice") {
        units.push(unit);
        continue;
      }
      for (const part of unit.kind === "choice" ? unit.alternatives : [unit]) {
        const decision = decide(part.rule);
        if (decision.state === "met") visit(part.content);
        if (decision.state === "pending") waiting.push(...decision.waiting);
      }
    }
  };
  visit(sequence);
  return { units, waiting };
}

/** The inputs that new content needs, and what decides about its open parts. */
export function requirementsOf(
  pattern: Pattern,
  sequence: Sequence,
  decide: Decide = FIXED,
): { readonly inputs: readonly Input[]; readonly waiting: readonly Target[] } {
  const inputs = new Map<string, Input>();
  const waiting: Target[] = [];
  const add = ({ site, path, instance, rule }: Input): void => {
    inputs.set(`${instance.join("/")}|${path}|${rule?.at ?? ""}`, {
      site,
      path,
      instance,
      ...(rule === undefined ? {} : { rule }),
    });
  };
  const visit = (content: Sequence): void => {
    const visible = visibleUnits(pattern, content, decide);
    waiting.push(...visible.waiting);
    for (const unit of visible.units) {
      if (unit.kind === "hole") add(unit);
      if (unit.kind !== "element") continue;
      for (const link of unit.bound.values()) if (link.open && !link.optional) add(link);
      visit(unit.content);
    }
  };
  visit(sequence);
  return { inputs: [...inputs.values()], waiting };
}

/** One element as content of its own. */
export const alone = (sequence: Sequence, element: Element): Sequence => ({
  ...sequence,
  units: [element],
});

export const inputsOf = (pattern: Pattern, sequence: Sequence): readonly Input[] =>
  requirementsOf(pattern, sequence).inputs;

/** Repetitions that new content always contains. They show no items at first. */
export function emptyRuns(pattern: Pattern, sequence: Sequence): Repeat[] {
  return pattern.units(sequence).flatMap((unit) => {
    if (unit.kind === "element") return emptyRuns(pattern, unit.content);
    return unit.kind === "repeat" ? [unit] : [];
  });
}
