import { publicId } from "../core/supplied.ts";
import { TEXT_TAG, children } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { ContentItem } from "../core/types.ts";
import { readPath } from "./paths.ts";
import type { Edit } from "./edits.ts";
import { shown } from "./shown.ts";
import type { Explainer, Explanation } from "./explain.ts";
import { TAGS, isTemplateTag } from "./format.ts";
import { alone, requirementsOf } from "./insertion.ts";
import { readRoles } from "./match-properties.ts";
import type { RepairStep } from "./repair-types.ts";
import { isolation } from "./isolation.ts";
import { prop } from "./rows.ts";
import { decide } from "./rules.ts";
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
      last.part === edit.part &&
      last.item === edit.item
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

/** An input that a step has to write, and what is known about it. */
interface Needed {
  /** The whole path, with the collection in front of a field of an item. */
  readonly name: string;
  readonly blocker?: Blocker;
  /** Neither the content nor an existing variable supplies it. */
  readonly open: boolean;
}

/** Describes the edits of one alignment for a person who decides about each of them. */
export class StepWriter {
  constructor(
    private readonly explainer: Explainer,
    private readonly explained: Pick<Explanation, "scopes" | "broken">,
  ) {}

  steps(edits: readonly Edit[]): RepairStep[] {
    const steps = edits.map((edit, index) => this.step(edit, String(index + 1)));
    const { broken } = this.explained;
    if (broken === undefined) return steps;
    const { site, place, message, source } = broken;
    const target = place.sequence.units[place.at];
    const at = typeof target === "object" && target.kind === "element" ? target.row.id : source.key;
    const base = this.base({ site, sequence: place.sequence, from: place.at });
    const id = String(steps.length + 1);
    return [...steps, { ...base, id, kind: "reference", message, blocker: { at: [at], message } }];
  }

  private base({ site, sequence, from, item }: Pick<Edit, "site" | "sequence" | "from" | "item">) {
    const at = this.explainer.places.before(sequence, from);
    const index = item === undefined ? undefined : this.explained.scopes.view(item)?.index;
    return {
      template: site,
      at,
      parts: [],
      removes: [],
      adds: [],
      needs: [],
      ...(index === undefined ? {} : { item: index }),
    };
  }

  private step(edit: Edit, id: string): RepairStep {
    const { change, sequence, from, to, text, path, element, insert } = edit;
    const base = { ...this.base(edit), id, kind: change };
    if (edit.property !== undefined && element !== undefined)
      return this.property(base, edit, edit.property, element);
    const content = insert?.content ?? (element && alone(sequence, element));
    const adds: ContentItem[] =
      content !== undefined
        ? shown(content)
        : path !== undefined
          ? [{ tag: TAGS.variable, props: { path }, content: [] }]
          : text
            ? [text]
            : [];
    const needed = this.needed(edit, content);
    const blocker =
      this.blocker(edit) ?? needed.find((input) => input.blocker !== undefined)?.blocker;
    return {
      ...base,
      parts: this.explainer.places.parts(sequence, from, to),
      removes: shown(sequence, from, to),
      adds,
      needs: names(needed),
      message: message(edit, sequence),
      ...(blocker === undefined ? {} : { blocker }),
    };
  }

  private property(
    base: Omit<RepairStep, "message">,
    edit: Edit,
    { name, link, role, message, expected, path, instance }: NonNullable<Edit["property"]>,
    element: Element,
  ): RepairStep {
    const before = link === undefined ? element.props[name] : link.value;
    const known =
      path === undefined
        ? expected
        : readPath(this.explained.scopes.view(edit.item, instance)?.values ?? {}, path);
    const needed = this.needed(edit, undefined);
    const blocker: Blocker | undefined =
      edit.locked !== undefined
        ? locked(edit.locked)
        : link !== undefined
          ? { at: [link.row.id], message: `${link.path} supplies this property` }
          : role === true
            ? { at: [element.row.id], message: "this property names or refers to an element" }
            : needed.find((input) => input.blocker !== undefined)?.blocker;
    return {
      ...base,
      property: {
        node: element.row.id,
        name,
        ...(before === undefined ? {} : { before }),
        ...(known === undefined ? {} : { after: known }),
      },
      needs: names(needed),
      message,
      ...(blocker === undefined ? {} : { blocker }),
    };
  }

  /** The inputs of new content, and those that decide which of its parts are shown. */
  private needed({ site, path, instance = [], rule, item }: Edit, content?: Sequence): Needed[] {
    const { scopes } = this.explained;
    if (content === undefined)
      return path === undefined
        ? []
        : [this.input({ site, path, instance, ...(rule && { rule }) }, item)];
    const known = scopes.known(item);
    const { inputs, waiting } = requirementsOf(this.explainer.pattern, content, (condition) =>
      decide(condition, known),
    );
    return [
      ...inputs.map((input) => this.input(input, item)),
      ...waiting.flatMap((target): Needed[] => {
        if (target.kind === "input")
          return [this.input({ site, path: target.path, instance: target.instance }, item)];
        if (target.kind !== "document") return [];
        const message = `whether a part of this is shown depends on ${target.path}`;
        return [{ name: target.path, open: false, blocker: { at: [site], message } }];
      }),
    ];
  }

  private input(
    { site, path, instance, rule }: ReturnType<typeof requirementsOf>["inputs"][number],
    item: Edit["item"],
  ): Needed {
    const view = this.explained.scopes.view(item, instance);
    const block = (message: string): Needed => ({
      name: `${view?.prefix ?? ""}${path}`,
      open: false,
      blocker: { at: [site], message: `${path}: ${message}` },
    });
    if (view === undefined) return block("the template itself leaves this input open");
    // Document content has no single value that a caller could supply.
    if (this.explainer.pattern.scope(instance).model.content.has(path))
      return block("write this content first");
    const known = readPath(view.values, path) !== undefined;
    if (rule !== undefined && !known)
      return block("the template computes this from values that are not known");
    const variable = view.inputs.some((input) => input.path === path && input.variables.length > 0);
    return { name: view.prefix + path, open: !known && !variable };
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
}

const names = (needed: readonly Needed[]): string[] => [
  ...new Set(needed.flatMap(({ name, open }) => (open ? [name] : []))),
];

const locked = (site: string): Blocker => ({
  at: [site],
  message: "this content is shown by a variable or a linked use and cannot be edited in place",
});

const repeated = (site: string): Blocker => ({
  at: [site],
  message: "one stored row shows this in every item, so it cannot be edited here",
});

function message(
  { change, from, to, text, path, element, insert }: Edit,
  sequence: Sequence,
): string {
  const found = describe(sequence, from, to);
  switch (change) {
    case "missing":
      if (insert === undefined) return `add the missing <${element?.row.tag ?? ""}>`;
      return insert.over === undefined
        ? "add the part that the template shows here"
        : `add the row of ${insert.over} that another place shows`;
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
