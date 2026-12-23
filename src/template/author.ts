import { segments } from "../composition/native.ts";
import type { ChangeBuilder } from "../core/builder.ts";
import { publicId } from "../core/supplied.ts";
import { ROOT_ID, TEXT_TAG, children, textOf } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { sameValue, scalarText } from "./answers.ts";
import type { TemplateExpression } from "./expression.ts";
import { TAGS, reject, within } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import type { OwnerReads } from "./owners.ts";
import { projectTemplate } from "./projection.ts";
import type { TemplateInput } from "./resolved.ts";
import { computeValueAt, createChoice, refuseComputed } from "./author-derive.ts";
import type { ChoiceUse, TemplateAlternative } from "./author-derive.ts";
import { addAnswer, carriers, writeAnswer } from "./author-answer.ts";
import type { Authoring } from "./author-answer.ts";
import type { IsolationChoice } from "./isolate.ts";
import { isolateRegion } from "./isolate.ts";
import { copyRegion } from "./copy.ts";
import { pathOf, prop } from "./rows.ts";
import { isIsolated, scopeOwner } from "./isolation.ts";

export interface VariableUse {
  readonly path: string;
  readonly type?: "string" | "integer" | "number" | "boolean" | "array" | "object";
  /** Further JSON Schema facts, such as bounds, an explicit default or a fixed constant. */
  readonly contract?: JsonObject;
}

export interface TextRange {
  readonly run: string;
  readonly from: number;
  readonly to: number;
}

/**
 * Template edits compiled into ordinary reversible changes. Use one inside `client.transact`
 * for a single undoable step, or over a detached `ChangeBuilder` to preview the result.
 * A method that throws leaves its builder unusable: discard the builder.
 */
export class TemplateAuthor {
  constructor(
    private readonly builder: ChangeBuilder,
    private readonly schema: TemplateSchema,
    /** Fresh persistent IDs for the elements this author adds. */
    private readonly newId: () => string,
    /** Lets a further use of a shared value be compared with it. See `resolveOwners`. */
    private readonly owners?: OwnerReads,
  ) {}

  /** Turn selected text into a variable. The text becomes the current answer. */
  markText({ run, from, to }: TextRange, use: VariableUse): string {
    const row = this.row(run);
    const length = [...textOf(row)].length;
    if (row.tag !== TEXT_TAG || from < 0 || to > length || from >= to)
      reject(run, "select a nonempty range inside one text run");
    const text = [...textOf(row)].slice(from, to).join("");
    this.builder.split(run, to);
    const selected = this.builder.split(run, from);
    const { parent, index } = this.builder.position(selected);
    const id = this.variable(parent, index, use);
    const { input, scope } = this.inputAt(id, use.path);
    if (settled(input)) {
      if (input.value === undefined || scalarText(input.value) !== text)
        reject(input.sites, `${use.path}: "${text}" differs from the current value`, use.path);
      this.builder.deleteNode(selected);
    } else if (input.contract?.["type"] === "string") {
      // Moving the run keeps concurrent edits to the selected words.
      this.builder.moveNode(selected, this.addAnswer(scope, use.path, {}), 0);
    } else {
      this.builder.deleteNode(selected);
      this.addAnswer(scope, use.path, { value: text });
    }
    this.check();
    return id;
  }

  /** Turn adjacent sibling nodes into a content variable. The nodes keep their identities. */
  markContent(first: string, last: string, path: string): string {
    const { parent, index, ids } = this.range(first, last);
    const id = this.variable(parent, index, { path }, "content");
    const { input, scope } = this.inputAt(id, path);
    if (input.state !== "unanswered")
      reject(input.sites, `${path}: the content already has an answer`, path);
    const answer = this.addAnswer(scope, path, {});
    ids.forEach((node, position) => this.builder.moveNode(node, answer, position));
    this.check();
    return id;
  }

  /** Bind a property of an existing element. Its value becomes the current answer. */
  markProperty(element: string, property: string, use: VariableUse): string {
    const row = this.row(element);
    const address = publicId(row);
    if (address === undefined || (row.id !== ROOT_ID && !row.persisted))
      reject(element, "a bound element needs a persistent ID");
    const value = row.props[property];
    if (value !== undefined) this.builder.set(row.id, property, undefined);
    const parent = this.enclosing(row.id, [TAGS.region]) ?? ROOT_ID;
    const id = this.newId();
    this.append(parent, {
      id,
      tag: TAGS.binding,
      props: { element: address, property, ...useProps(use) },
    });
    const { input, scope } = this.inputAt(id, use.path);
    if (value !== undefined) {
      if (settled(input)) {
        if (input.value === undefined || !sameValue(input.value, value))
          reject(
            input.sites,
            `${use.path}: ${JSON.stringify(value)} differs from the current value`,
            use.path,
          );
      } else this.write(scope, use.path, value);
    }
    this.check();
    return id;
  }

  /**
   * Set, replace or clear (`undefined`) an answer. The instance lists the owners from the
   * outermost inward, as in `TemplateScope`. A connected input writes to its source.
   */
  setAnswer(instance: readonly string[], path: string, value: JsonValue | undefined): this {
    segments(path);
    const scope = instance.at(-1) ?? ROOT_ID;
    const connection = this.carriers(scope, TAGS.connection).find((row) =>
      within(path, pathOf(row)),
    );
    if (connection !== undefined)
      return this.setAnswer(
        instance.slice(0, -1),
        pathOf(connection, "to") + path.slice(pathOf(connection).length),
        value,
      );
    if (instance.slice(0, -1).some((id) => this.row(id).tag === TAGS.use))
      reject(scope, `${path}: this answer is part of the shared region`, path);
    this.write(scope, path, value);
    return this;
  }

  /** Name a range of siblings so that linked uses can repeat it. Bindings stay as they are. */
  nameRegion(first: string, last: string, name?: string): string {
    const { parent, index, ids } = this.range(first, last);
    const id = this.newId();
    this.builder.insertNode(parent, index, {
      id,
      tag: TAGS.region,
      props: name === undefined ? {} : { name },
    });
    ids.forEach((node, position) => this.builder.moveNode(node, id, position));
    const inside = this.addresses(id);
    for (const row of children(this.builder.current(), ROOT_ID))
      if (row.tag === TAGS.binding && inside.has(prop(row, "element")))
        this.builder.moveNode(row.id, id, this.row(id).children.length);
    this.check();
    return id;
  }

  /** Show a region only while a condition is met. `undefined` shows it always. */
  setCondition(region: string, condition: TemplateExpression | undefined): this {
    if (this.row(region).tag !== TAGS.region) reject(region, "only a region can have a condition");
    this.builder.set(region, "when", condition as JsonValue | undefined);
    this.check();
    return this;
  }

  /**
   * Turn adjacent regions into alternatives. A choice of one stores the selected option at
   * `path`. A choice of many stores a boolean at `path.option` for each alternative.
   */
  createChoice(alternatives: readonly TemplateAlternative[], use: ChoiceUse): string {
    const id = createChoice(this.authoring, alternatives, use);
    this.check();
    return id;
  }

  /**
   * Derive the value at `path` from other inputs, or change how it is derived. In a region, each
   * linked use derives its own value. An equal answer is replaced, a different one is refused.
   */
  compute(path: string, expression: TemplateExpression, region: string = ROOT_ID): string {
    const id = computeValueAt(this.authoring, path, expression, region);
    this.check();
    return id;
  }

  /** Repeat a region of this document. The new use starts without answers. */
  insertUse(parent: string, index: number, region: string): string {
    const id = this.newId();
    this.builder.insertNode(parent, index, { id, tag: TAGS.use, props: { region } });
    this.check();
    return id;
  }

  /** Let an input of a linked use share a variable of the enclosing scope, answered or not. */
  connect(use: string, path: string, to: string): string {
    const id = this.newId();
    this.append(use, { id, tag: TAGS.connection, props: { path, to } });
    this.check();
    return id;
  }

  /**
   * Give a region its own answers and refuse references across its border. Every crossing is
   * reported. List a shared path in `localize` to copy its current answer into the region.
   */
  isolateRegion(region: string, { localize = [] }: IsolationChoice = {}): this {
    isolateRegion(this.builder, this.schema, this.newId, region, {
      localize,
      copying: false,
      owners: this.owners,
    });
    this.check();
    return this;
  }

  /**
   * Insert an isolated copy of a region of this or another document of the same format. The copy
   * keeps its partial answers and gets fresh IDs and keys. The source is never modified.
   */
  copyRegion(
    source: Table,
    region: string,
    parent: string,
    index: number,
    { localize = [] }: IsolationChoice = {},
  ): string {
    const spec = copyRegion(source, this.schema, this.newId, region, localize, this.owners);
    const id = this.builder.insertNode(parent, index, spec);
    this.check();
    return id;
  }

  /** Move a region with its identities. Only an isolated region may change its enclosing scope. */
  moveRegion(region: string, parent: string, index: number): this {
    const row = this.row(region);
    if (row.tag !== TAGS.region) reject(region, "this element is not a region");
    const read = (id: string): TableNode => this.row(id);
    if (!isIsolated(row) && scopeOwner(read, region) !== scopeOwner(read, parent))
      reject([region, parent], "isolate the region before moving it to another scope");
    this.builder.moveNode(region, parent, index);
    this.check();
    return this;
  }

  private get authoring(): Authoring {
    const { builder, schema, newId, owners } = this;
    return { builder, schema, newId, owners, row: (id) => this.row(id) };
  }

  private check(): void {
    projectTemplate(this.builder.current(), this.schema, this.owners);
  }

  private row(id: string): TableNode {
    const root = this.builder.read(ROOT_ID);
    const row = root?.rootId === id ? root : this.builder.read(id);
    return row ?? reject(id, "unknown element");
  }

  private append(parent: string, spec: { id: string; tag: string; props: JsonObject }): void {
    this.builder.insertNode(parent, this.row(parent).children.length, spec);
  }

  private variable(parent: string, index: number, use: VariableUse, type?: "content"): string {
    const id = this.newId();
    const props = { ...useProps(use), ...(type === undefined ? {} : { type }) };
    this.builder.insertNode(parent, index, { id, tag: TAGS.variable, props });
    return id;
  }

  private range(first: string, last: string) {
    const { parent, index } = this.builder.position(first);
    const siblings = this.row(parent).children;
    const end = siblings.indexOf(last);
    if (end < index) reject([first, last], "select adjacent siblings in document order");
    return { parent, index, ids: siblings.slice(index, end + 1) };
  }

  private enclosing(id: string, tags: readonly string[]): string | undefined {
    for (let row = this.row(id); row.parentId !== null; row = this.row(row.parentId))
      if (tags.includes(row.tag)) return row.id;
    return undefined;
  }

  private addresses(id: string): Set<string> {
    const table = this.builder.current();
    const out = new Set<string>();
    const visit = (row: TableNode): void => {
      out.add(row.id);
      children(table, row.id).forEach(visit);
    };
    visit(this.row(id));
    return out;
  }

  /** Content written inside the answer of a linked use or isolated region belongs to that owner. */
  private inputAt(site: string, path: string): { input: TemplateInput; scope: string } {
    const row = this.row(site);
    const target = row.tag === TAGS.binding ? prop(row, "element") : site;
    const owner = scopeOwner((id) => this.row(id), this.builder.read(target) ? target : ROOT_ID);
    const scope = owner === ROOT_ID ? undefined : owner;
    const { scopes } = projectTemplate(this.builder.current(), this.schema, this.owners);
    const found = scopes.find(({ instance }) => instance.at(-1) === scope);
    const input = found?.inputs.find((candidate) => candidate.path === path);
    if (input === undefined) reject(site, `${path}: the selection has no input`, path);
    return { input, scope: scope ?? ROOT_ID };
  }

  private carriers(scope: string, tag: string): TableNode[] {
    return carriers(this.authoring, scope, tag);
  }

  private addAnswer(scope: string, path: string, carrier: JsonObject): string {
    return addAnswer(this.authoring, scope, path, carrier);
  }

  private write(scope: string, path: string, value: JsonValue | undefined): void {
    refuseComputed(this.authoring, scope, path);
    writeAnswer(this.authoring, scope, path, value);
  }
}

/** The path already has a value that selected content has to equal. */
function settled({ state }: TemplateInput): boolean {
  return state === "answered" || state === "fixed" || state === "computed";
}

function useProps({ path, type, contract }: VariableUse): JsonObject {
  return {
    path,
    ...(type === undefined ? {} : { type }),
    ...(contract === undefined ? {} : { contract }),
  };
}
