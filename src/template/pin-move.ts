import type { ChangeBuilder } from "../core/builder.ts";
import { TAGS } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import { isolation } from "./isolation.ts";
import { pinsOf } from "./pins.ts";
import { rewriteRegion } from "./rewrite.ts";

/** Give a newly isolated region its own pins, so its pinned uses stay inside its border. */
export function collectPins(
  builder: ChangeBuilder,
  schema: TemplateSchema,
  newId: () => string,
  region: string,
): void {
  const table = builder.current();
  const end = (): number => builder.read(region)?.children.length ?? 0;
  for (const pin of pinsOf(table)) {
    const [pinned = ""] = pin.children;
    const uses = [...table.values()].filter(
      ({ tag, props }) => tag === TAGS.use && props["region"] === pinned,
    );
    const inside = uses.filter((use) => isolation(table, use)[0] === region);
    if (inside.length === 0 || isolation(table, pin)[0] === region) continue;
    if (inside.length === uses.length) {
      builder.moveNode(pin.id, region, end());
      continue;
    }
    const id = newId();
    const copy = rewriteRegion(table, schema, newId, pinned);
    builder.insertNode(region, end(), { id, tag: TAGS.pin, props: pin.props, children: [copy] });
    for (const use of inside) builder.set(use.id, "region", copy.id);
  }
}
