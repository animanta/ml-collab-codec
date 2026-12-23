import type { ChangeBuilder } from "../core/builder.ts";
import { ROOT_ID, children } from "../core/table.ts";
import type { TableNode } from "../core/table.ts";
import { TAGS, TemplateError, reject } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import { isIsolated } from "./isolation.ts";
import { referenceKey } from "./owners.ts";
import type { PinnedReference } from "./owners.ts";
import { digestOf, pinReference } from "./pins.ts";
import type { StructureRead, StructureReads } from "./pins.ts";
import { projectTemplate } from "./projection.ts";
import { regionTable, rewriteRegion } from "./rewrite.ts";
import { prop } from "./scope.ts";

/**
 * Edits that reuse a region of another document at an exact revision. Like `TemplateAuthor`, use
 * one inside `client.transact` or over a detached builder. Fill the result with `setAnswer`.
 */
export class PinAuthor {
  constructor(
    private readonly builder: ChangeBuilder,
    private readonly schema: TemplateSchema,
    private readonly newId: () => string,
    /** Results of `resolveStructures`, including the references about to be used or selected. */
    private readonly reads: StructureReads,
  ) {}

  /**
   * Store a pinned region beside `parent` without using it yet, or find the one already there.
   * The returned ID serves `matchTemplates` and `linkMatch` as a region of this document.
   */
  addRegion(parent: string, reference: PinnedReference): string {
    const region = this.region(this.container(parent), reference, parent);
    this.check();
    return region;
  }

  /** Add a linked use of the pinned region. It starts without answers. */
  insertUse(parent: string, index: number, reference: PinnedReference): string {
    const id = this.newId();
    const region = this.region(this.container(parent), reference, parent);
    this.builder.insertNode(parent, index, { id, tag: TAGS.use, props: { region } });
    this.check();
    return id;
  }

  /**
   * Move one use to another revision of the same region. Its ID, answers and connections stay.
   * An answer that no longer fits is refused, and one whose input is gone is kept as `unused`.
   */
  selectRevision(
    use: string,
    { epoch, revision }: Pick<PinnedReference, "epoch" | "revision">,
  ): this {
    const row = this.builder.read(use);
    const old = row?.tag === TAGS.use ? prop(row, "region") : reject(use, "expected a linked use");
    const pin = this.builder.read(this.builder.read(old)?.parentId ?? "");
    if (pin?.tag !== TAGS.pin) reject(use, "this use repeats a region of its own document");
    const reference = { ...pinReference(pin), epoch, revision };
    const region = this.region(pin.parentId ?? ROOT_ID, reference, use);
    if (region === old) return this;
    this.builder.set(use, "region", region);
    const shared = [...this.builder.current().values()].some(
      ({ tag, props }) => tag === TAGS.use && props["region"] === old,
    );
    if (!shared) this.builder.deleteNode(pin.id);
    this.check();
    return this;
  }

  /** The stored region for a reference. Uses of the same revision share one. */
  private region(container: string, reference: PinnedReference, at: string): string {
    const { structure, digest } = this.read(at, reference);
    const { document, epoch, revision, node } = reference;
    if (node === undefined) reject(at, "a pinned region needs the ID of its source region");
    const table = this.builder.current();
    const known = children(table, container).find(
      (row) =>
        row.tag === TAGS.pin &&
        row.props["digest"] === digest &&
        referenceKey(pinReference(row)) === referenceKey(reference),
    );
    if (known !== undefined) return known.children[0] ?? reject(known.id, "this pin is empty");
    if (digestOf(structure) !== digest) reject(at, "the structure differs from its digest");
    const received = regionTable(structure, this.schema);
    const copy = rewriteRegion(received.table, this.schema, this.newId, received.region);
    this.builder.insertNode(container, table.get(container)?.children.length ?? 0, {
      id: this.newId(),
      tag: TAGS.pin,
      props: { document, epoch, revision, node, digest },
      children: [copy],
    });
    return copy.id ?? reject(at, "the structure has no region");
  }

  /** A pin lies on the same side of every isolated border as its uses. */
  private container(id: string): string {
    let row: TableNode | undefined = this.builder.read(id) ?? reject(id, "unknown element");
    while (row !== undefined && !isIsolated(row)) row = this.builder.read(row.parentId ?? "");
    return row?.id ?? ROOT_ID;
  }

  private read(at: string, reference: PinnedReference): Extract<StructureRead, { status: "read" }> {
    const read = this.reads.get(referenceKey(reference));
    if (read?.status === "read") return read;
    const name = `${reference.document}/${reference.node ?? ""}`;
    if (read?.status === "refused")
      throw new TemplateError(
        read.diagnostics.map((item) => ({
          at,
          message: `${name}: ${item.at}: ${item.message}`,
        })),
      );
    return reject(at, `${name}: the structure is not available (${read?.status ?? "unread"})`);
  }

  private check(): void {
    projectTemplate(this.builder.current(), this.schema);
  }
}
