import { mapReferenceRoles } from "./reference-roles.ts";
import type { ChangeBuilder, NodeSpec } from "../core/builder.ts";
import type { SchemaProfile } from "../core/schema.ts";
import { ROOT_ID, children } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { TAGS, reject } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import { assertPreserved } from "./preserve.ts";
import type { OwnerReads } from "./owners.ts";
import { evaluateTemplate } from "./projection.ts";
import { SequenceReader } from "./sequence.ts";
import type { Element, Link, Sequence } from "./units.ts";
import { pieceAt } from "./text-edges.ts";

type Item = NodeSpec | string;

/** What the region states about an input, for the variable or binding that replaces it. */
function facts({ row, path }: Link): JsonObject {
  const { type, contract } = row.props;
  return {
    path,
    ...(type === undefined ? {} : { type }),
    ...(contract === undefined ? {} : { contract }),
  };
}

function fixedProps({ props, bound }: Element): JsonObject {
  const own: Record<string, JsonValue> = { ...props };
  for (const [name, { open, answered, value }] of bound)
    if (!open && answered && value !== undefined) own[name] = value;
  return own;
}

/** Writes the content that one linked use shows as ordinary elements. */
class Expansion {
  readonly bindings: NodeSpec[] = [];
  private readonly keys = new Set<string>();

  constructor(
    private readonly host: SchemaProfile,
    private readonly newId: () => string,
    root: Sequence,
  ) {
    this.collectKeys(root);
  }

  items(sequence: Sequence): Item[] {
    const out: Item[] = [];
    let text = "";
    let shown: Link | undefined;
    const flush = (): void => {
      if (text !== "") out.push(text);
      text = "";
    };
    for (const [index, unit] of sequence.units.entries()) {
      const { link, repeated } = pieceAt(sequence, index) ?? {};
      if (repeated !== undefined)
        reject(repeated.collection.site, "a repetition cannot become plain content");
      if (link !== undefined && link.open) {
        // A connected input stays a variable, now of the enclosing scope.
        if (link !== shown) {
          flush();
          out.push({ id: link.site, tag: TAGS.variable, props: facts(link) });
        }
        shown = link;
        continue;
      }
      shown = undefined;
      if (typeof unit === "string") text += unit;
      else {
        flush();
        if (unit.kind === "pending")
          reject(
            unit.site,
            "a repetition or a region with an open condition cannot become plain content",
          );
        if (unit.kind === "element") out.push(this.element(unit));
        else if (unit.kind === "blank" && !unit.link.answered) this.refuse(unit.link);
      }
    }
    flush();
    return out;
  }

  private refuse({ site, path }: Link): never {
    return reject(site, `${path}: answer or connect this input before expanding`, path);
  }

  private element(unit: Element): NodeSpec {
    for (const [name, bound] of unit.bound) {
      if (bound.open) {
        const props = { ...facts(bound), element: unit.site, property: name };
        this.bindings.push({ id: this.newId(), tag: TAGS.binding, props });
      } else if (!bound.answered && !bound.optional) this.refuse(bound);
    }
    return {
      ...(unit.row.persisted ? { id: unit.site } : {}),
      tag: unit.row.tag,
      props: this.rename(unit, fixedProps(unit)),
      children: this.items(unit.content),
    };
  }

  /** The same names the projection gives to keys declared inside a repeated region. */
  private rename(unit: Element, props: JsonObject): JsonObject {
    return mapReferenceRoles({ tag: unit.row.tag, props }, this.host, (_role, key) => {
      for (let depth = unit.within.length; depth > 0; depth -= 1) {
        const name = [...unit.within.slice(0, depth), key].join("/");
        if (this.keys.has(name)) return name;
      }
      return key;
    });
  }

  private collectKeys({ units }: Sequence): void {
    for (const unit of units) {
      if (typeof unit === "string" || unit.kind !== "element") continue;
      const { row, within } = unit;
      mapReferenceRoles({ tag: row.tag, props: fixedProps(unit) }, this.host, (role, key) => {
        if (role === "definition") this.keys.add([...within, key].join("/"));
        return key;
      });
      this.collectKeys(unit.content);
    }
  }
}

/**
 * Replace a linked use with the content it shows, under the identities it already shows.
 * Connected inputs stay variables of the enclosing scope. Other answers become plain content.
 * The region and its other uses do not change.
 */
export function expandUse(
  builder: ChangeBuilder,
  schema: TemplateSchema,
  newId: () => string,
  use: string,
  owners?: OwnerReads,
): void {
  const before = builder.current();
  const { host } = schema;
  if (before.get(use)?.tag !== TAGS.use) reject(use, "expected a linked use");
  const shared = children(before, use).find(({ tag }) => tag === TAGS.owner);
  if (shared !== undefined) reject(shared.id, "expanding would lose the link to another document");
  const reader = new SequenceReader(
    before,
    evaluateTemplate(before, schema, owners).resolver,
    host,
  );
  const sequence = reader.use(use);
  const expansion = new Expansion(host, newId, sequence);
  const items = expansion.items(sequence);
  const { parent, index } = builder.position(use);
  builder.deleteNode(use);
  items.forEach((item, offset) => builder.insertNode(parent, index + offset, item));
  let owner = parent;
  while (owner !== ROOT_ID && builder.read(owner)?.tag !== TAGS.region)
    owner = builder.read(owner)?.parentId ?? ROOT_ID;
  for (const binding of expansion.bindings)
    builder.insertNode(owner, builder.read(owner)?.children.length ?? 0, binding);
  assertPreserved(before, builder.current(), schema, use, owners);
}
