import type { TableNode } from "../core/table.ts";
import type { ComponentNode, ContentItem, JsonObject, JsonValue } from "../core/types.ts";

export interface TemplateInput {
  readonly path: string;
  /** The merged contract, or undefined for document content. */
  readonly contract: JsonObject | undefined;
  /** Variables and bindings that use the path. Sites inside a linked use carry its ID. */
  readonly sites: readonly string[];
  readonly state: "answered" | "default" | "fixed" | "unanswered";
  /** The current JSON value. Document content appears only in the projection. */
  readonly value?: JsonValue;
  /** Path in the enclosing scope that supplies this input. */
  readonly connectedTo?: string;
  /** Required members still absent from a partly supplied object. */
  readonly missing?: readonly string[];
  /** Every use is a property that the host lets a document omit. */
  readonly optional: boolean;
}

export interface TemplateScope {
  /** Linked uses and isolated regions, outermost first. Empty for the document itself. */
  readonly instance: readonly string[];
  readonly region?: string;
  readonly inputs: readonly TemplateInput[];
  /** Answers and connections whose path has no use left. They stay until removed. */
  readonly unused: readonly string[];
  /** Projected content of a linked use or isolated region. */
  readonly content?: readonly ContentItem[];
}

export interface TemplateProjection {
  /** Host content. An unanswered variable stays in place as a `templateVariable` node. */
  readonly root: ComponentNode;
  readonly complete: boolean;
  /** The document's own scope first, then the others in document order. */
  readonly scopes: readonly TemplateScope[];
  /** Bindings whose element was deleted. */
  readonly detached: readonly string[];
}

export interface Slot {
  readonly nodes: readonly TableNode[];
  readonly scope: Resolved;
  shown: boolean;
}

export interface Resolved {
  inputs: ReadonlyMap<string, TemplateInput>;
  values: JsonObject;
  readonly slots: ReadonlyMap<string, Slot>;
  readonly bindings: ReadonlyMap<string, readonly TableNode[]>;
  readonly unused: readonly string[];
  readonly instance: readonly string[];
  /** Raw values by path, with the answer or connection that supplies each. */
  readonly supplied: ReadonlyMap<string, { readonly value: JsonValue; readonly at: string }>;
  /** The enclosing scope that connections of a linked use read. */
  readonly outer: Resolved | undefined;
}

/** An element with bound properties, as projected but before any key is renamed. */
export interface BoundNode {
  readonly row: TableNode;
  readonly scope: Resolved;
  readonly props: JsonObject;
}
