import { mapReferenceRoles } from "./reference-roles.ts";
import { readPath } from "./paths.ts";
import type { ChangeBuilder, NodeSpec } from "../core/builder.ts";
import { canonicalJson } from "../core/change-codec.ts";
import { ROOT_ID, TEXT_TAG } from "../core/table.ts";
import type { Table } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { scalarText } from "./answers.ts";
import { keyNames } from "./match-keys.ts";
import { TAGS, reject } from "./format.ts";
import type { ContentPosition, SourceVariable } from "./match-types.ts";
import { readRoles } from "./match-properties.ts";
import type { Proposal } from "./repair-search.ts";
import { alone, visibleUnits } from "./insertion.ts";
import { RowOrder } from "./row-order.ts";
import type { Step } from "./row-order.ts";
import { decide } from "./rules.ts";
import type { Known } from "./rules.ts";
import { pieceAt } from "./text-edges.ts";
import type { Element, Hole, Sequence } from "./units.ts";

/** Values from the caller, for the template itself and for the items of single steps. */
interface Supplied {
  readonly values: JsonObject;
  readonly items: Readonly<Record<string, JsonObject>>;
}

type Input = Pick<Hole, "site" | "path" | "instance">;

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
    private readonly supplied: Supplied,
  ) {
    this.table = builder.current();
  }

  write(accepted: ReadonlySet<string>): void {
    const { edits, keys, repair } = this.proposal;
    for (const { id, blocker } of repair.steps)
      if (accepted.has(id) && blocker !== undefined) reject(blocker.at, blocker.message);
    for (const { role, template, source } of keys)
      if (role === "definition")
        this.keys.set(keyNames(template)[0] ?? "", keyNames(source)[0] ?? "");
    const steps = edits.map((edit, index): Step => ({ edit, id: String(index + 1) }));
    for (const step of steps) {
      const { element, insert, sequence, change } = step.edit;
      if (change !== "missing") continue;
      const content = insert?.content ?? (element && alone(sequence, element));
      if (content !== undefined) this.defineKeys(step, content, accepted.has(step.id));
    }
    const { scopes } = this.proposal;
    const order = new RowOrder(scopes, this.host.definitions, this.supplied.items);
    // Later content first, so that every earlier position stays valid.
    for (const step of order.arrange(steps.filter(({ id }) => accepted.has(id))).reverse())
      this.apply(step);
    this.bind();
  }

  private apply(step: Step): void {
    const { change, sequence, from, to, element, insert, property, text = "" } = step.edit;
    const { path, instance = [], site } = step.edit;
    if (property !== undefined && element !== undefined) {
      const { name, expected } = property;
      const supply = path === undefined ? undefined : this.supply(step, { site, path, instance });
      if (supply !== undefined && "variable" in supply) {
        this.builder.set(element.row.id, name, undefined);
        this.addBinding(element.row.id, name, supply.variable.path);
      } else this.builder.set(element.row.id, name, supply === undefined ? expected : supply.value);
    } else if (change === "extra") this.builder.deleteNode(pieceAt(sequence, from)?.row ?? "");
    else if (insert !== undefined) this.add(sequence, from, this.specs(step, insert.content));
    else if (change === "missing" && element !== undefined)
      this.insert(this.position(sequence, from), this.spec(step, element));
    else if (path === undefined) this.replace(sequence, from, to, text);
    else {
      const shown = this.inline(step, { site, path, instance });
      if (typeof shown === "string") this.replace(sequence, from, to, shown);
      else {
        this.insert(this.position(sequence, to), shown);
        this.replace(sequence, from, to, "");
      }
    }
  }

  private add(sequence: Sequence, at: number, specs: readonly (NodeSpec | string)[]): void {
    for (const spec of [...specs].reverse())
      if (typeof spec === "string") this.replace(sequence, at, at, spec);
      else this.insert(this.position(sequence, at), spec);
  }

  private given({ id, edit }: Step, { path, instance }: Omit<Input, "site">) {
    const view = this.proposal.scopes.view(edit.item, instance);
    const own = view === undefined || view.index.length === 0;
    return readPath(own ? this.supplied.values : (this.supplied.items[id] ?? {}), path);
  }

  /** Prefer an existing variable, then a value from the caller, then the captured one. */
  private supply(step: Step, { site, path, instance }: Input): Supply {
    const { repair, explainer, scopes } = this.proposal;
    const view = scopes.view(step.edit.item, instance);
    const name = `${view?.prefix ?? ""}${path}`;
    const input = view?.inputs.find((candidate) => candidate.path === path);
    const [variable] = input?.variables ?? [];
    if (variable !== undefined) {
      if (canonicalJson(variable.instance) !== canonicalJson(repair.instance))
        reject(variable.site, `${name}: this variable cannot be used here`, name);
      return { variable };
    }
    const value = this.given(step, { path, instance }) ?? readPath(view?.values ?? {}, path);
    if (value === undefined)
      return reject(step.edit.site, `${name}: supply a value to accept this step`, name);
    const reading = explainer.pattern.check(instance, path, value);
    return "problem" in reading ? reject(site, reading.problem, name) : { value };
  }

  private inline(step: Step, input: Input): NodeSpec | string {
    const { site, path } = input;
    const supply = this.supply(step, input);
    if ("variable" in supply)
      return { id: this.newId(), tag: TAGS.variable, props: { path: supply.variable.path } };
    return (
      scalarText(supply.value) ?? reject(site, `${path}: this value cannot appear in text`, path)
    );
  }

  /** What new content shows, once the caller has said what the document does not. */
  private visible(step: Step, sequence: Sequence) {
    const known = this.proposal.scopes.known(step.edit.item);
    const more: Known = {
      ...known,
      input: (input) => known.input(input) ?? this.given(step, input),
    };
    const { pattern } = this.proposal.explainer;
    return visibleUnits(pattern, sequence, (rule) => decide(rule, more));
  }

  private keyNames({ edit }: Step, key: string, within: readonly string[]): string[] {
    return keyNames({ key, within: this.proposal.scopes.within(edit.item, within) });
  }

  private defineKeys(step: Step, sequence: Sequence, take: boolean): void {
    for (const unit of this.visible(step, sequence).units) {
      if (unit.kind !== "element") continue;
      const { row, props, within, content } = unit;
      for (const { role, key } of readRoles(row.tag, props, this.host).keys) {
        if (role !== "definition") continue;
        const name = this.keyNames(step, key, within)[0] ?? key;
        if (take) this.keys.set(name, this.newId());
        else this.undefinedKeys.add(name);
      }
      this.defineKeys(step, content, take);
    }
  }

  private get host() {
    return this.proposal.explainer.host;
  }

  /** Template content with values in place of its inputs. */
  private specs(step: Step, sequence: Sequence): (NodeSpec | string)[] {
    const { site } = step.edit;
    const { units, waiting } = this.visible(step, sequence);
    for (const target of waiting)
      if (target.kind === "input")
        reject(site, `${target.path}: supply a value to accept this step`, target.path);
    const out: (NodeSpec | string)[] = [];
    let text = "";
    for (const unit of units) {
      const item =
        unit.kind === "text"
          ? unit.points.join("")
          : unit.kind === "element"
            ? this.spec(step, unit)
            : unit.kind === "hole"
              ? this.inline(step, unit)
              : reject(site, "the template itself leaves an input of this content open");
      if (typeof item === "string") {
        text += item;
        continue;
      }
      if (text !== "") out.push(text);
      text = "";
      out.push(item);
    }
    return text === "" ? out : [...out, text];
  }

  private spec(step: Step, element: Element): NodeSpec {
    const { row, site, within, bound, content } = element;
    const id = row.persisted ? this.newId() : undefined;
    const props: Record<string, JsonValue> = { ...element.props };
    for (const [name, link] of bound) {
      const { open, path, optional, answered, value } = link;
      if (open && (!optional || this.isKnown(step, link))) {
        const supply = this.supply(step, link);
        if ("value" in supply) props[name] = supply.value;
        else if (id !== undefined) this.addBinding(id, name, supply.variable.path);
      } else if (!open && answered && value !== undefined) props[name] = value;
      else if (!open && !optional)
        reject(site, `${path}: the template itself leaves this input open`, path);
    }
    const renamed = mapReferenceRoles({ tag: row.tag, props }, this.host, (_role, key) => {
      const names = this.keyNames(step, key, within);
      const known = names.find((name) => this.keys.has(name));
      if (known !== undefined) return this.keys.get(known) ?? key;
      if (names.some((name) => this.undefinedKeys.has(name)))
        reject(site, `"${key}" belongs to another missing element. Accept that step too`);
      return key;
    });
    const inner = this.specs(step, content);
    return { ...(id === undefined ? {} : { id }), tag: row.tag, props: renamed, children: inner };
  }

  private isKnown(step: Step, input: Input): boolean {
    const view = this.proposal.scopes.view(step.edit.item, input.instance);
    return (
      (this.given(step, input) ?? readPath(view?.values ?? {}, input.path)) !== undefined ||
      view?.inputs.some(({ path, variables }) => path === input.path && variables.length > 0) ===
        true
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
