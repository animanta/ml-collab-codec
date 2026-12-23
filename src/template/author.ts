import { segments } from "../composition/native.ts";
import type { ChangeBuilder } from "../core/builder.ts";
import { publicId } from "../core/supplied.ts";
import { ROOT_ID, TEXT_TAG, textOf } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { sameValue, scalarText } from "./answers.ts";
import { AnswerStore } from "./answer-store.ts";
import type { AnswerTarget, Authoring } from "./answer-store.ts";
import { Transplant } from "./transplant.ts";
import type { TemplateExpression } from "./expression.ts";
import { TAGS, reject } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import type { OwnerReads } from "./owners.ts";
import { projectTemplate, stagedScopes } from "./projection.ts";
import type { TemplateInput } from "./resolved.ts";
import { computeValueAt, createChoice, refuseComputed } from "./author-derive.ts";
import type { ChoiceUse, TemplateAlternative } from "./author-derive.ts";
import type { IsolationChoice } from "./isolate.ts";
import { isolateRegion } from "./isolate.ts";
import { copyRegion } from "./copy.ts";
import { prop } from "./rows.ts";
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
  private readonly store: AnswerStore;

  constructor(
    private readonly builder: ChangeBuilder,
    private readonly schema: TemplateSchema,
    /** Fresh persistent IDs for the elements this author adds. */
    private readonly newId: () => string,
    /** Lets a further use of a shared value be compared with it. See `resolveOwners`. */
    private readonly owners?: OwnerReads,
  ) {
    this.store = new AnswerStore(builder, newId);
  }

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
    const [first, ...others] = this.unanswered(id, use.path, text, (value) => scalarText(value));
    if (first?.input.contract?.["type"] === "string") {
      // Moving the run keeps concurrent edits to the selected words.
      this.builder.moveNode(selected, this.store.addAnswer(first.scope, first.path, {}), 0);
      for (const { scope, path } of others) this.store.write(scope, path, text);
    } else {
      this.builder.deleteNode(selected);
      for (const { scope, path } of first === undefined ? [] : [first, ...others])
        this.store.addAnswer(scope, path, { value: text });
    }
    this.check();
    return id;
  }

  /** Turn adjacent sibling nodes into a content variable. The nodes keep their identities. */
  markContent(first: string, last: string, path: string): string {
    const { parent, index, ids } = this.store.range(first, last);
    const id = this.variable(parent, index, { path }, "content");
    const targets = this.inputsAt(id, path);
    const taken = targets.find(({ input }) => input.state !== "unanswered");
    if (taken !== undefined)
      reject(taken.input.sites, `${path}: the content already has an answer`, path);
    const [target, ...others] = targets;
    const table = this.builder.current();
    // Every other item that showed the content gets a copy with identities of its own.
    for (const { scope, path: at } of others)
      this.store.append(scope, {
        id: this.newId(),
        tag: TAGS.answer,
        props: { path: at },
        children: new Transplant(
          table,
          this.schema,
          this.newId,
          ids.map((node) => this.row(node)),
        ).specs(),
      });
    if (target === undefined) ids.forEach((node) => this.builder.deleteNode(node));
    else {
      const answer = this.store.addAnswer(target.scope, target.path, {});
      ids.forEach((node, position) => this.builder.moveNode(node, answer, position));
    }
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
    const parent = this.store.enclosing(row.id, [TAGS.region, TAGS.repeat]) ?? ROOT_ID;
    const id = this.newId();
    this.store.append(parent, {
      id,
      tag: TAGS.binding,
      props: { element: address, property, ...useProps(use) },
    });
    const targets = value === undefined ? [] : this.unanswered(id, use.path, value, (item) => item);
    for (const { scope, path } of targets) this.store.write(scope, path, value);
    this.check();
    return id;
  }

  /**
   * Set, replace or clear (`undefined`) an answer. The instance lists the owners from the
   * outermost inward, as in `TemplateScope`. A connected input writes to its source.
   */
  setAnswer(instance: readonly string[], path: string, value: JsonValue | undefined): this {
    segments(path);
    const target = this.store.locate(instance, path);
    refuseComputed(this.authoring, target.scope, target.path);
    this.store.write(target.scope, target.path, value);
    return this;
  }

  /** Name a range of siblings so that linked uses can repeat it. Bindings stay as they are. */
  nameRegion(first: string, last: string, name?: string): string {
    const { parent, index, ids } = this.store.range(first, last);
    const id = this.newId();
    this.builder.insertNode(parent, index, {
      id,
      tag: TAGS.region,
      props: name === undefined ? {} : { name },
    });
    ids.forEach((node, position) => this.builder.moveNode(node, id, position));
    this.store.collectBindings(id);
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

  /**
   * Let an input of a linked use share a variable of the enclosing scope, answered or not. On a
   * repetition, every item shares it.
   */
  connect(use: string, path: string, to: string): string {
    const id = this.newId();
    this.store.append(use, { id, tag: TAGS.connection, props: { path, to } });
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
    const { builder, schema, newId, owners, store } = this;
    return { builder, schema, newId, owners, store };
  }

  private check(): void {
    projectTemplate(this.builder.current(), this.schema, this.owners);
  }

  private variable(parent: string, index: number, use: VariableUse, type?: "content"): string {
    const id = this.newId();
    const props = { ...useProps(use), ...(type === undefined ? {} : { type }) };
    this.builder.insertNode(parent, index, { id, tag: TAGS.variable, props });
    return id;
  }

  /**
   * The inputs behind a marked site. A site in a repetition stands for every item it shows, and
   * content written inside an answer belongs to the owner of that answer.
   */
  private inputsAt(site: string, path: string): MarkedInput[] {
    const row = this.row(site);
    const element = row.tag === TAGS.binding ? prop(row, "element") : site;
    const scopes = stagedScopes(this.builder.current(), this.schema, this.owners);
    const targets = this.store.targets(this.builder.read(element) ? element : ROOT_ID, path);
    return targets.map((target) => {
      const owner = target.scope === ROOT_ID ? undefined : target.scope;
      const found = scopes.find(({ instance }) => instance.at(-1) === owner);
      const input = found?.inputs.find((candidate) => candidate.path === target.path);
      if (input === undefined) reject(site, `${path}: the selection has no input`, path);
      return { ...target, input };
    });
  }

  /** The marked inputs that still need the value. An existing answer has to equal it. */
  private unanswered(
    site: string,
    path: string,
    value: JsonValue,
    read: (value: JsonValue) => JsonValue | undefined,
  ): MarkedInput[] {
    return this.inputsAt(site, path).filter(({ input }) => {
      if (!["answered", "fixed", "computed"].includes(input.state)) return true;
      const current = input.value === undefined ? undefined : read(input.value);
      if (current === undefined || !sameValue(current, value))
        reject(
          input.sites,
          `${path}: ${JSON.stringify(value)} differs from the current value`,
          path,
        );
      return false;
    });
  }

  private row(id: string): TableNode {
    return this.store.row(id);
  }
}

interface MarkedInput extends AnswerTarget {
  readonly input: TemplateInput;
}

function useProps({ path, type, contract }: VariableUse): JsonObject {
  return {
    path,
    ...(type === undefined ? {} : { type }),
    ...(contract === undefined ? {} : { contract }),
  };
}
