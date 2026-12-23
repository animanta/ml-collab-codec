import { mapReferenceRoles } from "./reference-roles.ts";
import { readPath } from "./paths.ts";
import type { ChangeBuilder, NodeSpec } from "../core/builder.ts";
import { canonicalJson } from "../core/change-codec.ts";
import { ROOT_ID, TEXT_TAG } from "../core/table.ts";
import type { Table } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { scalarText } from "./answers.ts";
import type { Edit } from "./edits.ts";
import { keyNames } from "./match-keys.ts";
import { TAGS, reject } from "./format.ts";
import type { ContentPosition, SourceVariable } from "./match-types.ts";
import { readRoles } from "./match-properties.ts";
import type { Proposal } from "./repair.ts";
import { pieceAt } from "./text-edges.ts";
import type { Element, Sequence } from "./units.ts";

type Supply = { readonly variable: SourceVariable } | { readonly value: JsonValue };

/** Writes accepted repair steps as ordinary edits of the visible content. */
export class RepairWriter {
  private readonly table: Table;
  private readonly bindings: NodeSpec[] = [];
  /** Keys of the template by the keys that take their place in the document. */
  private readonly keys = new Map<string, string>();
  private readonly undefinedKeys = new Set<string>();

  constructor(
    private readonly builder: ChangeBuilder,
    private readonly newId: () => string,
    private readonly proposal: Proposal,
    private readonly values: JsonObject,
  ) {
    this.table = builder.current();
  }

  write(accepted: ReadonlySet<string>): void {
    const { edits, facts, repair } = this.proposal;
    for (const { id, blocker, needs, template } of repair.steps) {
      if (!accepted.has(id)) continue;
      if (blocker !== undefined) reject(blocker.at, blocker.message);
      for (const path of needs)
        if (readPath(this.values, path) === undefined)
          reject(template, `${path}: supply a value to accept this step`, path);
    }
    for (const fact of facts)
      if (fact.kind === "key" && fact.role === "definition")
        this.keys.set(keyNames(fact.template)[0] ?? "", keyNames(fact.source)[0] ?? "");
    const steps = edits.map((edit, index) => ({ edit, take: accepted.has(String(index + 1)) }));
    for (const { edit, take } of steps)
      if (edit.change === "missing" && edit.element !== undefined)
        this.defineKeys(edit.element, take);
    // Later content first, so that every earlier position stays valid.
    for (const { edit, take } of steps.reverse()) if (take) this.apply(edit);
    this.bind();
  }

  private apply(edit: Edit): void {
    const { change, sequence, from, to, element, property, path, text = "" } = edit;
    if (property !== undefined && element !== undefined) {
      const { name, expected } = property;
      const supply = path === undefined ? undefined : this.supply(edit.site, path);
      if (supply !== undefined && "variable" in supply) {
        this.builder.set(element.row.id, name, undefined);
        this.addBinding(element.row.id, name, supply.variable.path);
      } else this.builder.set(element.row.id, name, supply === undefined ? expected : supply.value);
    } else if (change === "extra") this.builder.deleteNode(pieceAt(sequence, from)?.row ?? "");
    else if (change === "missing" && element !== undefined)
      this.insert(this.position(sequence, from), this.spec(element));
    else if (path === undefined) this.replace(sequence, from, to, text);
    else {
      const shown = this.inline(edit.site, path);
      if (typeof shown === "string") this.replace(sequence, from, to, shown);
      else {
        this.insert(this.position(sequence, to), shown);
        this.replace(sequence, from, to, "");
      }
    }
  }

  /** Prefer an existing variable, then a value from the caller, then the captured one. */
  private supply(site: string, path: string): Supply {
    const { repair, explainer } = this.proposal;
    const input = repair.inputs.find((candidate) => candidate.path === path);
    const [variable] = input?.variables ?? [];
    if (variable !== undefined) {
      if (canonicalJson(variable.instance) !== canonicalJson(repair.instance))
        reject(variable.site, `${path}: this variable cannot be used here`, path);
      return { variable };
    }
    const value = readPath(this.values, path) ?? readPath(repair.values, path);
    if (value === undefined) return reject(site, `${path}: supply a value`, path);
    const reading = explainer.pattern.check(explainer.pattern.top.instance, path, value);
    return "problem" in reading ? reject(site, reading.problem, path) : { value };
  }

  private inline(site: string, path: string): NodeSpec | string {
    const supply = this.supply(site, path);
    if ("variable" in supply)
      return { id: this.newId(), tag: TAGS.variable, props: { path: supply.variable.path } };
    return (
      scalarText(supply.value) ?? reject(site, `${path}: this value cannot appear in text`, path)
    );
  }

  private defineKeys(element: Element, take: boolean): void {
    for (const { role, key } of readRoles(element.row.tag, element.props, this.host).keys) {
      if (role !== "definition") continue;
      const name = keyNames({ key, within: element.within })[0] ?? key;
      if (take) this.keys.set(name, this.newId());
      else this.undefinedKeys.add(name);
    }
    for (const unit of element.content.units)
      if (typeof unit === "object" && unit.kind === "element") this.defineKeys(unit, take);
  }

  private get host() {
    return this.proposal.explainer.host;
  }

  /** A template element with values in place of its inputs. */
  private spec(element: Element): NodeSpec {
    const { row, site, within, bound, content } = element;
    const id = row.persisted ? this.newId() : undefined;
    const props: Record<string, JsonValue> = { ...element.props };
    for (const [name, { open, path, optional, answered, value }] of bound) {
      const known = open && (!optional || this.isKnown(path));
      if (known) {
        const supply = this.supply(site, path);
        if ("value" in supply) props[name] = supply.value;
        else if (id !== undefined) this.addBinding(id, name, supply.variable.path);
      } else if (!open && answered && value !== undefined) props[name] = value;
      else if (!open && !optional)
        reject(site, `${path}: the template itself leaves this input open`, path);
    }
    const renamed = mapReferenceRoles({ tag: row.tag, props }, this.host, (_role, key) => {
      const names = keyNames({ key, within });
      const known = names.find((name) => this.keys.has(name));
      if (known !== undefined) return this.keys.get(known) ?? key;
      if (names.some((name) => this.undefinedKeys.has(name)))
        reject(site, `"${key}" belongs to another missing element. Accept that step too`);
      return key;
    });
    const children: (NodeSpec | string)[] = [];
    let text = "";
    const flush = (): void => {
      if (text !== "") children.push(text);
      text = "";
    };
    for (const unit of this.proposal.explainer.pattern.units(content)) {
      const item =
        unit.kind === "text"
          ? unit.points.join("")
          : unit.kind === "element"
            ? this.spec(unit)
            : unit.kind === "hole"
              ? this.inline(unit.site, unit.path)
              : reject(site, "the template itself leaves an input of this element open");
      if (typeof item === "string") text += item;
      else {
        flush();
        children.push(item);
      }
    }
    flush();
    return { ...(id === undefined ? {} : { id }), tag: row.tag, props: renamed, children };
  }

  private isKnown(path: string): boolean {
    const { inputs, values } = this.proposal.repair;
    return (
      (readPath(this.values, path) ?? readPath(values, path)) !== undefined ||
      inputs.some((input) => input.path === path && input.variables.length > 0)
    );
  }

  private addBinding(element: string, property: string, path: string): void {
    const props = { element, property, path };
    this.bindings.push({ id: this.newId(), tag: TAGS.binding, props });
  }

  private bind(): void {
    let owner = this.proposal.repair.start.parent;
    while (owner !== ROOT_ID && this.builder.read(owner)?.tag !== TAGS.region)
      owner = this.builder.read(owner)?.parentId ?? ROOT_ID;
    for (const binding of this.bindings)
      this.builder.insertNode(owner, this.builder.read(owner)?.children.length ?? 0, binding);
  }

  /** New content follows what precedes it, except at the start of the repaired range. */
  private position(sequence: Sequence, at: number): ContentPosition {
    const { places } = this.proposal.explainer;
    return this.isStart(sequence, at) ? places.before(sequence, at) : places.after(sequence, at);
  }

  private isStart(sequence: Sequence, at: number): boolean {
    const { extent } = this.proposal;
    return at === 0 || (sequence === extent.sequence && at === extent.from);
  }

  private insert({ parent, index, offset }: ContentPosition, spec: NodeSpec | string): void {
    const run = this.table.get(parent)?.children[index];
    if (offset === undefined || run === undefined) this.builder.insertNode(parent, index, spec);
    else {
      this.builder.split(run, offset);
      this.builder.insertNode(parent, index + 1, spec);
    }
  }

  private replace(sequence: Sequence, from: number, to: number, text: string): void {
    const { places } = this.proposal.explainer;
    const parts = places.parts(sequence, from, to).flatMap((part) => ("run" in part ? [part] : []));
    const last = parts.at(-1);
    if (text !== "") {
      if (last !== undefined) this.builder.textInsert(last.run, last.to, text);
      else this.writeText(sequence, from, text);
    }
    for (const part of parts.reverse())
      this.builder.textDelete(part.run, part.from, part.to - part.from);
  }

  /** Extend a neighboring run where there is one, so that prose stays in one piece. */
  private writeText(sequence: Sequence, at: number, text: string): void {
    const near = this.isStart(sequence, at) ? [at, at - 1] : [at - 1, at];
    for (const unit of near) {
      const piece = pieceAt(sequence, unit);
      if (unit < 0 || typeof sequence.units[unit] !== "string" || piece === undefined) continue;
      if (piece.atomic || this.table.get(piece.row)?.tag !== TEXT_TAG) continue;
      this.builder.textInsert(piece.row, at - piece.start, text);
      return;
    }
    this.insert(this.position(sequence, at), text);
  }
}
