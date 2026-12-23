import { canonicalJson } from "../core/change-codec.ts";
import type { JsonValue } from "../core/types.ts";
import { existingItem } from "./existing.ts";
import type { Group, Values } from "./match-groups.ts";
import type { ItemEvidence } from "./match-types.ts";
import { readPath } from "./paths.ts";

interface Feature {
  readonly evidence: ItemEvidence;
  readonly text: string;
}

export type Features = ReadonlyMap<string, Feature>;

/** Everything that can tell a shown item from others: the existing item behind it and its fields. */
export function featuresOf(group: Group, values: Values): Features {
  const out = new Map<string, Feature>();
  const existing = existingItem(group);
  if (existing !== undefined)
    out.set("item", { evidence: { kind: "identity" }, text: existing.item });
  const known = values.of(group);
  for (const { path, role, value: own } of group.taken) {
    const value: JsonValue | undefined = own === undefined ? undefined : readPath(known, path);
    if (value === undefined) continue;
    const kind = role === true || out.get(path)?.evidence.kind === "key" ? "key" : "value";
    out.set(path, { evidence: { kind, path, value }, text: canonicalJson(value) });
  }
  return out;
}

/** What two shown items have in common, or undefined when they cannot be the same item. */
export function agreement(a: Features, b: Features): ItemEvidence[] | undefined {
  const shared: ItemEvidence[] = [];
  for (const [name, { text, evidence }] of a) {
    const other = b.get(name);
    if (other === undefined) continue;
    if (other.text !== text) return undefined;
    shared.push(evidence);
  }
  return shared;
}

/** Finds the items that can agree with a shown one without comparing it with each of them. */
export class FeatureIndex {
  private readonly fields = new Map<string, Map<string | undefined, number[]>>();

  constructor(private readonly items: readonly Features[]) {}

  /** Indexes of items to compare: for the most telling field, those that share or lack it. */
  near(own: Features): readonly number[] {
    let best: readonly number[] | undefined;
    for (const [name, { text }] of own) {
      const field = this.field(name);
      const [same = [], lacking = []] = [field.get(text), field.get(undefined)];
      if (best === undefined || same.length + lacking.length < best.length)
        best = lacking.length === 0 ? same : [...same, ...lacking].sort((a, b) => a - b);
    }
    return best ?? this.items.map((_, index) => index);
  }

  /** The items by the value of one field, with those that do not show it under undefined. */
  private field(name: string): ReadonlyMap<string | undefined, number[]> {
    const known = this.fields.get(name);
    if (known !== undefined) return known;
    const field = new Map<string | undefined, number[]>();
    this.items.forEach((features, index) => {
      const text = features.get(name)?.text;
      const list = field.get(text);
      if (list === undefined) field.set(text, [index]);
      else list.push(index);
    });
    this.fields.set(name, field);
    return field;
  }
}
