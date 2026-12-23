import type { ContentItem, JsonValue } from "../core/types.ts";
import { joinText } from "./content.ts";
import { TAGS } from "./format.ts";
import type { Sequence } from "./units.ts";

/** Shown content without identities, for comparison and for direct use by a tool. */
export function shown({ units }: Sequence, from = 0, to = units.length): ContentItem[] {
  return joinText(
    units.slice(from, to).flatMap((unit): ContentItem[] => {
      if (typeof unit === "string") return [unit];
      if (unit.kind === "blank")
        return unit.link.answered
          ? []
          : [{ tag: TAGS.variable, props: { path: unit.link.path }, content: [] }];
      if (unit.kind === "hole")
        return [{ tag: TAGS.variable, props: { path: unit.path }, content: [] }];
      if (unit.kind === "repeat")
        return [{ tag: TAGS.repeat, props: { over: unit.path }, content: [] }];
      if (unit.kind !== "element") return [{ tag: TAGS.region, props: {}, content: [] }];
      const props: Record<string, JsonValue> = { ...unit.props };
      for (const [name, { value }] of unit.bound) if (value !== undefined) props[name] = value;
      return [{ tag: unit.row.tag, props, content: shown(unit.content) }];
    }),
  );
}
