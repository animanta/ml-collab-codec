import type { ChangeBuilder } from "../core/builder.ts";
import { ROOT_ID } from "../core/table.ts";
import type { TableNode } from "../core/table.ts";
import type { JsonValue } from "../core/types.ts";
import { sameValue } from "./answers.ts";
import { TemplateAuthor } from "./author.ts";
import { TAGS, TemplateError, reject } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import { referenceKey, referenceOf } from "./owners.ts";
import type { OwnerRead, OwnerReads, PinnedReference } from "./owners.ts";
import { projectTemplate } from "./projection.ts";
import { pathOf } from "./scope.ts";

/**
 * Edits that share an answer owned by another document. They change only the referring
 * document. Like `TemplateAuthor`, use one inside `client.transact` or over a detached builder.
 */
export class OwnerAuthor {
  private readonly template: TemplateAuthor;

  constructor(
    private readonly builder: ChangeBuilder,
    private readonly schema: TemplateSchema,
    private readonly newId: () => string,
    /** Results of `resolveOwners`, including the references about to be linked or selected. */
    private readonly reads: OwnerReads,
  ) {
    this.template = new TemplateAuthor(builder, schema, newId, reads);
  }

  /**
   * Take the input `path` of the document or of a linked use from its owner. An equal local
   * answer gives way to the link. A different one has to be cleared first.
   */
  link(instance: readonly string[], path: string, reference: PinnedReference): string {
    const scope = instance.at(-1) ?? ROOT_ID;
    if (instance.length > 1)
      reject(scope, `${path}: this answer is part of the shared region`, path);
    const id = this.newId();
    const read = this.read(id, path, reference);
    const input = projectTemplate(this.builder.current(), this.schema, this.reads)
      .scopes.find((candidate) => candidate.instance.join("/") === instance.join("/"))
      ?.inputs.find((candidate) => candidate.path === path);
    if (input === undefined) reject(scope, `${path}: no use needs this input`, path);
    if (input.connectedTo !== undefined || input.owners !== undefined)
      reject(input.sites, `${path}: the value already comes from another owner`, path);
    if (input.state === "answered") {
      const { value } = input;
      if (value === undefined || read.value === undefined || !sameValue(value, read.value))
        reject(input.sites, `${path}: the current answer differs from the owner's`, path);
      this.template.setAnswer(instance, path, undefined);
    }
    const { document, epoch, revision, node, field } = reference;
    this.builder.insertNode(scope, this.children(scope), {
      id,
      tag: TAGS.owner,
      props: {
        path,
        document,
        epoch,
        revision,
        ...(node === undefined ? {} : { node }),
        ...(field === undefined ? {} : { field }),
        ...(read.type === undefined ? {} : { type: read.type }),
      },
    });
    this.verify(id);
    return id;
  }

  /** Move one link to another exact revision of the same answer. No other link follows. */
  selectRevision(link: string, pin: Pick<PinnedReference, "epoch" | "revision">): this {
    const row = this.row(link);
    const { epoch, revision } = pin;
    const { type } = this.read(link, pathOf(row), { ...referenceOf(row), epoch, revision });
    for (const [name, value] of Object.entries({ epoch, revision, type }))
      if (row.props[name] !== value) this.builder.set(link, name, value);
    this.verify(link);
    return this;
  }

  /** End sharing. The input becomes unanswered unless the author supplies a local answer. */
  release(link: string, answer?: JsonValue): this {
    const row = this.row(link);
    const { parentId } = row;
    this.builder.deleteNode(link);
    if (answer !== undefined)
      this.template.setAnswer(
        parentId === null || parentId === ROOT_ID ? [] : [parentId],
        pathOf(row),
        answer,
      );
    projectTemplate(this.builder.current(), this.schema, this.reads);
    return this;
  }

  private row(link: string): TableNode {
    const row = this.builder.read(link);
    return row?.tag === TAGS.owner ? row : reject(link, "expected a link to an owner");
  }

  private children(id: string): number {
    return this.builder.read(id)?.children.length ?? reject(id, "unknown scope");
  }

  private read(
    at: string,
    path: string,
    reference: PinnedReference,
  ): Extract<OwnerRead, { status: "read" }> {
    const read = this.reads.get(referenceKey(reference));
    return read?.status === "read"
      ? read
      : reject(
          at,
          `${path}: the owner's answer is not available (${read?.status ?? "unread"})`,
          path,
        );
  }

  private verify(link: string): void {
    const { scopes } = projectTemplate(this.builder.current(), this.schema, this.reads);
    const owner = scopes
      .flatMap(({ inputs }) => inputs.flatMap(({ owners }) => owners ?? []))
      .find((candidate) => candidate.link === link);
    if (owner?.diagnostics !== undefined) throw new TemplateError(owner.diagnostics);
  }
}
