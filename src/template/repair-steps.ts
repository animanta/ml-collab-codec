import { publicId } from "../core/supplied.ts";
import { TEXT_TAG, children } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { ContentItem, JsonObject, JsonValue } from "../core/types.ts";
import { readPath } from "./paths.ts";
import type { Edit } from "./edits.ts";
import { brokenKey } from "./match-keys.ts";
import { shown } from "./shown.ts";
import type { Explainer } from "./explain.ts";
import { TAGS, isTemplateTag } from "./format.ts";
import type { TemplateMatch } from "./match-types.ts";
import { readRoles } from "./match-properties.ts";
import type { Fact } from "./match-properties.ts";
import type { RepairStep } from "./repair-types.ts";
import { isolation } from "./isolation.ts";
import { prop } from "./rows.ts";
import { describe, pieceAt } from "./text-edges.ts";
import type { Element, Sequence } from "./units.ts";

type Blocker = NonNullable<RepairStep["blocker"]>;

/** Join neighboring changes to one fixed text. The space between them stays part of it. */
export function joinEdits(edits: readonly Edit[]): Edit[] {
  const out: Edit[] = [];
  for (const edit of edits) {
    const last = out.at(-1);
    const between =
      last?.change === "wording" &&
      edit.change === "wording" &&
      last.sequence === edit.sequence &&
      last.part === edit.part
        ? last.sequence.units.slice(last.to, edit.from)
        : undefined;
    const joins = between?.every((unit) => typeof unit === "string" && /\s/u.test(unit)) ?? false;
    if (last === undefined || between === undefined || !joins) out.push(edit);
    else {
      const locked = last.locked ?? edit.locked;
      const text = (last.text ?? "") + between.map(String).join("") + (edit.text ?? "");
      out[out.length - 1] = { ...last, to: edit.to, text, ...(locked && { locked }) };
    }
  }
  return out;
}

/** The inputs that a missing element needs. */
function inputsOf(element: Element): string[] {
  const own = [...element.bound.values()]
    .filter(({ open, optional }) => open && !optional)
    .map(({ path }) => path);
  const inner = element.content.units.flatMap((unit) =>
    typeof unit === "string"
      ? []
      : unit.kind === "hole"
        ? [unit.path]
        : unit.kind === "element"
          ? inputsOf(unit)
          : [],
  );
  return [...new Set([...own, ...inner])];
}

/** Elements and relationships that would be lost with a removed element. */
function lost(table: Table, root: string, { host }: Explainer): Blocker | undefined {
  const inside = new Set<string>();
  const addresses = new Set<string>();
  const template: string[] = [];
  const visit = (row: TableNode): void => {
    inside.add(row.id);
    addresses.add(publicId(row) ?? row.id);
    if (isTemplateTag(row.tag)) template.push(row.id);
    children(table, row.id).forEach(visit);
  };
  const row = table.get(root);
  if (row !== undefined) visit(row);
  for (const other of table.values())
    if (other.tag === TAGS.binding && addresses.has(prop(other, "element")))
      template.push(other.id);
  if (template.length > 0)
    return { at: template, message: "removing this would discard template elements inside it" };
  const defined = new Set<string>();
  const references: { key: string; site: string }[] = [];
  const [border] = row === undefined ? [] : isolation(table, row);
  for (const other of table.values()) {
    if (other.tag === TEXT_TAG || isTemplateTag(other.tag)) continue;
    // Isolated regions and pinned content keep their keys to themselves.
    if (isolation(table, other)[0] !== border) continue;
    for (const { role, key } of readRoles(other.tag, other.props, host).keys)
      if (role === "definition" && inside.has(other.id)) defined.add(key);
      else if (role === "reference" && !inside.has(other.id))
        references.push({ key, site: other.id });
  }
  const inbound = references.filter(({ key }) => defined.has(key)).map(({ site }) => site);
  return inbound.length > 0
    ? { at: inbound, message: "these elements refer to a key inside the removed content" }
    : undefined;
}

/** Describes the edits of one alignment for a person who decides about each of them. */
export class StepWriter {
  constructor(
    private readonly explainer: Explainer,
    private readonly match: TemplateMatch,
  ) {}

  steps(edits: readonly Edit[], facts: readonly Fact[]): RepairStep[] {
    const steps = edits.map((edit, index) => this.step(edit, String(index + 1)));
    const broken = brokenKey(facts.flatMap((fact) => (fact.kind === "key" ? [fact] : [])));
    if (broken === undefined) return steps;
    const { site, place, message, source } = broken;
    const target = place.sequence.units[place.at];
    const at = typeof target === "object" && target.kind === "element" ? target.row.id : source.key;
    const base = this.base({ change: "property", site, sequence: place.sequence, from: place.at });
    const id = String(steps.length + 1);
    return [...steps, { ...base, id, kind: "reference", message, blocker: { at: [at], message } }];
  }

  private base({ site, sequence, from }: Pick<Edit, "change" | "site" | "sequence" | "from">) {
    const at = this.explainer.places.before(sequence, from);
    return { template: site, at, parts: [], removes: [], adds: [], needs: [] };
  }

  private step(edit: Edit, id: string): RepairStep {
    const { change, sequence, from, to, text, path, element } = edit;
    const base = { ...this.base(edit), id, kind: change };
    if (edit.property !== undefined && element !== undefined)
      return this.property(base, edit, edit.property, element);
    const removes = shown(sequence, from, to);
    const adds: ContentItem[] =
      element !== undefined
        ? shown({ ...sequence, units: [element] })
        : path !== undefined
          ? [this.value(path)]
          : text
            ? [text]
            : [];
    const inputs = path !== undefined ? [path] : element === undefined ? [] : inputsOf(element);
    const blocker = this.blocker(edit) ?? this.unavailable(edit.site, inputs);
    return {
      ...base,
      parts: this.explainer.places.parts(sequence, from, to),
      removes,
      adds,
      needs: this.needs(inputs),
      message: message(edit, sequence),
      ...(blocker === undefined ? {} : { blocker }),
    };
  }

  private property(
    base: Omit<RepairStep, "message">,
    edit: Edit,
    { name, link, role, message, expected, path }: NonNullable<Edit["property"]>,
    element: Element,
  ): RepairStep {
    const before = link === undefined ? element.props[name] : link.value;
    const known = path === undefined ? expected : readPath(this.match.values, path);
    const blocker: Blocker | undefined =
      edit.locked !== undefined
        ? locked(edit.locked)
        : link !== undefined
          ? { at: [link.row.id], message: `${link.path} supplies this property` }
          : role === true
            ? { at: [element.row.id], message: "this property names or refers to an element" }
            : undefined;
    return {
      ...base,
      property: {
        node: element.row.id,
        name,
        ...(before === undefined ? {} : { before }),
        ...(known === undefined ? {} : { after: known }),
      },
      needs: path === undefined ? [] : this.needs([path]),
      message,
      ...(blocker === undefined ? {} : { blocker }),
    };
  }

  private value(path: string): ContentItem {
    const props: JsonObject = { path };
    return { tag: TAGS.variable, props, content: [] };
  }

  private known(path: string): JsonValue | undefined {
    return readPath(this.match.values, path);
  }

  private needs(paths: readonly string[]): string[] {
    return paths.filter((path) => this.known(path) === undefined && !this.connected(path));
  }

  private connected(path: string): boolean {
    return this.match.inputs.some((input) => input.path === path && input.variables.length > 0);
  }

  private blocker({ change, locked: site, sequence, from }: Edit): Blocker | undefined {
    if (change === "extra") {
      const unit = sequence.units[from];
      if (typeof unit === "object" && unit.kind === "blank")
        return {
          at: [unit.link.row.id],
          message: `removing this would discard a use of ${unit.link.path}`,
        };
      if (typeof unit === "object" && unit.kind === "pending")
        return {
          at: [unit.site],
          message:
            unit.over === undefined
              ? "the condition of this region is still open"
              : "the collection of this repetition is not supplied",
        };
      if (typeof unit === "object" && unit.kind === "element" && site === undefined)
        return lost(this.explainer.places.table, unit.row.id, this.explainer);
    }
    if (site === undefined) return undefined;
    return pieceAt(sequence, from)?.repeated === undefined ? locked(site) : repeated(site);
  }

  /** Document content has no single value that a caller could supply. */
  private unavailable(site: string, inputs: readonly string[]): Blocker | undefined {
    const content = inputs.find((path) => this.explainer.pattern.top.model.content.has(path));
    return content === undefined
      ? undefined
      : { at: [site], message: `${content}: write this content first` };
  }
}

const locked = (site: string): Blocker => ({
  at: [site],
  message: "this content is shown by a variable or a linked use and cannot be edited in place",
});

const repeated = (site: string): Blocker => ({
  at: [site],
  message: "repeated content is not repaired yet",
});

function message({ change, from, to, text, path, element }: Edit, sequence: Sequence): string {
  const found = describe(sequence, from, to);
  switch (change) {
    case "missing":
      return `add the missing <${element?.row.tag ?? ""}>`;
    case "extra":
      return `remove ${found}, which the template has no place for`;
    case "value":
      return from === to
        ? `${path ?? ""}: no value here`
        : `${path ?? ""}: ${found} is not a value of this input`;
    default:
      return from === to
        ? `add "${text ?? ""}"`
        : text
          ? `replace ${found} with "${text}"`
          : `remove ${found}`;
  }
}
