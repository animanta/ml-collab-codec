import { segments } from "./paths.ts";
import type { ChangeBuilder, NodeSpec } from "../core/builder.ts";
import { textHunks } from "../core/diff-text.ts";
import { getAtPath } from "../core/json-path.ts";
import { ROOT_ID, textOf } from "../core/table.ts";
import type { TableNode } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { isJsonObject } from "../core/types.ts";
import { mergesAsProse } from "./answer-contract.ts";
import { answerText, assign, scalarText } from "./answers.ts";
import { TAGS, reject, within } from "./format.ts";
import { scopeOwner } from "./isolation.ts";
import type { TemplateSchema } from "./format.ts";
import type { OwnerReads } from "./owners.ts";
import { pathOf, prop } from "./rows.ts";

/** Where an answer is stored: the owner's row and the path it has there. */
export interface AnswerTarget {
  readonly scope: string;
  readonly path: string;
}

/** What the parts of `TemplateAuthor` share. */
export interface Authoring {
  readonly builder: ChangeBuilder;
  readonly schema: TemplateSchema;
  readonly newId: () => string;
  readonly owners: OwnerReads | undefined;
  readonly store: AnswerStore;
}

/** Finds and writes the stored answers of a staged document. */
export class AnswerStore {
  constructor(
    private readonly builder: ChangeBuilder,
    private readonly schema: TemplateSchema,
    private readonly newId: () => string,
  ) {}

  row(id: string): TableNode {
    const root = this.builder.read(ROOT_ID);
    const row = root?.rootId === id ? root : this.builder.read(id);
    return row ?? reject(id, "unknown element");
  }

  append(parent: string, spec: NodeSpec): void {
    this.builder.insertNode(parent, this.row(parent).children.length, spec);
  }

  range(first: string, last: string) {
    const { parent, index } = this.builder.position(first);
    const siblings = this.row(parent).children;
    const end = siblings.indexOf(last);
    if (end < index) reject([first, last], "select adjacent siblings in document order");
    return { parent, index, ids: siblings.slice(index, end + 1) };
  }

  enclosing(id: string, tags: readonly string[]): string | undefined {
    for (let row = this.row(id); row.parentId !== null; row = this.row(row.parentId))
      if (tags.includes(row.tag)) return row.id;
    return undefined;
  }

  carriers(scope: string, tag: string): TableNode[] {
    return this.row(scope).children.flatMap((id) => {
      const row = this.row(id);
      return row.tag === tag ? [row] : [];
    });
  }

  addAnswer(scope: string, path: string, carrier: JsonObject): string {
    const id = this.newId();
    this.append(scope, { id, tag: TAGS.answer, props: { path, ...carrier } });
    return id;
  }

  write(scope: string, path: string, value: JsonValue | undefined): void {
    const owner = this.carriers(scope, TAGS.owner).find(
      (row) => within(path, pathOf(row)) || within(pathOf(row), path),
    );
    if (owner !== undefined)
      reject(owner.id, `${path}: another document owns this answer. Edit it there`, path);
    const answers = this.carriers(scope, TAGS.answer);
    const whole = answers.find((row) => within(path, pathOf(row)));
    if (whole !== undefined && pathOf(whole) !== path) {
      const member = segments(path.slice(pathOf(whole).length + 1));
      const at = pathOf(whole);
      if (whole.props["data"] === undefined) reject(whole.id, `${at}: not an object`, at);
      // Write below the deepest object that exists, so edits to siblings still merge.
      let depth = 1;
      while (
        depth < member.length &&
        isJsonObject(getAtPath(whole.props, ["data", ...member.slice(0, depth)]))
      )
        depth += 1;
      if (depth < member.length && value === undefined) return;
      const nested = value === undefined ? undefined : assign({}, member.slice(depth - 1), value);
      const key = member[depth - 1] ?? "";
      this.builder.set(whole.id, ["data", ...member.slice(0, depth)], nested?.[key]);
      return;
    }
    if (value === undefined || value === null) {
      if (whole !== undefined) this.builder.deleteNode(whole.id);
      return;
    }
    const id = whole?.id ?? this.addAnswer(scope, path, {});
    const prose =
      typeof value === "string" && mergesAsProse(this.builder.current(), this.schema, scope, path);
    const text = prose ? value : undefined;
    const scalar = text === undefined ? scalarText(value) : undefined;
    this.builder.set(id, "value", scalar);
    this.builder.set(id, "data", text === undefined && scalar === undefined ? value : undefined);
    this.writeText(id, text ?? "");
  }

  /** Prose keeps distant concurrent edits. Any other scalar is replaced as one value. */
  private writeText(id: string, text: string): void {
    const row = this.row(id);
    const [run, ...rest] = row.children;
    const current = answerText(this.builder.current(), row);
    if (run === undefined) {
      if (text !== "") this.builder.insertNode(id, 0, text);
    } else if (rest.length > 0 || current === undefined) {
      row.children.forEach((child) => this.builder.deleteNode(child));
      if (text !== "") this.builder.insertNode(id, 0, text);
    } else
      for (const hunk of textHunks(textOf(this.row(run)), text).reverse())
        this.builder.textReplace(run, hunk.from, hunk.to, hunk.insert);
  }
  /** Bindings stored elsewhere in the scope follow their elements into `container`. */
  collectBindings(container: string): void {
    const inside = (id: string): boolean => {
      for (let row = this.builder.read(id); row !== undefined;) {
        if (row.id === container) return true;
        row = row.parentId === null ? undefined : this.builder.read(row.parentId);
      }
      return false;
    };
    for (const row of this.builder.current().values())
      if (row.tag === TAGS.binding && !inside(row.id) && inside(prop(row, "element")))
        this.builder.moveNode(row.id, container, this.row(container).children.length);
  }

  /** Rename a path that a linked use or repetition shares with its enclosing scope. */
  private outward(connector: string, path: string): string | undefined {
    const link = this.carriers(connector, TAGS.connection).find((row) => within(path, pathOf(row)));
    return link && pathOf(link, "to") + path.slice(pathOf(link).length);
  }

  private owner(id: string): string {
    return scopeOwner((row) => this.builder.read(row), id);
  }

  private around(id: string): string {
    return this.row(id).parentId ?? ROOT_ID;
  }

  /** Every place that answers `path` for content at `site`: one, or one for each shown item. */
  targets(site: string, path: string): AnswerTarget[] {
    const scope = this.owner(site);
    const outer = this.outward(scope, path);
    if (outer !== undefined) return this.targets(this.around(scope), outer);
    if (this.row(scope).tag !== TAGS.repeat) return [{ scope, path }];
    return this.targets(this.around(scope), pathOf(this.row(scope), "over")).flatMap((target) =>
      (this.collection(target)?.children ?? []).map((item) => ({ scope: item, path })),
    );
  }

  collection({ scope, path }: AnswerTarget): TableNode | undefined {
    return this.carriers(scope, TAGS.collection).find((row) => pathOf(row) === path);
  }

  /** The owner of an input that `TemplateScope.instance` addresses. */
  locate(instance: readonly string[], path: string): AnswerTarget {
    const scope = instance.at(-1) ?? ROOT_ID;
    let outer = this.outward(scope, path);
    if (outer === undefined) {
      this.refuseShared(instance, scope, path);
      return { scope, path };
    }
    let rest = instance.slice(0, -1);
    // The content of a repetition can share the same input further outward.
    for (let at = this.owner(this.around(scope)); this.row(at).tag === TAGS.repeat;) {
      const next = this.outward(at, outer);
      if (next === undefined) break;
      outer = next;
      rest = rest.slice(0, -1);
      at = this.owner(this.around(at));
    }
    return this.locate(rest, outer);
  }

  /** An owner that belongs to repeated content has no answers for one appearance alone. */
  private refuseShared(instance: readonly string[], scope: string, path: string): void {
    if (instance.length < 2) return;
    const regions = instance.flatMap((id) => {
      const row = this.row(id);
      return row.tag === TAGS.use ? [prop(row, "region")] : [];
    });
    for (let row = this.row(scope); row.parentId !== null; row = this.row(row.parentId))
      if (row.tag === TAGS.repeat || regions.includes(row.id))
        reject(scope, `${path}: this answer is part of the shared region`, path);
  }
}
