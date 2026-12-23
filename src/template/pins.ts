import { canonicalJson } from "../core/change-codec.ts";
import { sha256 } from "../core/sha256.ts";
import { children } from "../core/table.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { ComponentNode } from "../core/types.ts";
import { TAGS, reject } from "./format.ts";
import type { TemplateDiagnostic, TemplateSchema } from "./format.ts";
import { isIsolated } from "./isolation.ts";
import { referenceKey } from "./owners.ts";
import type { PinnedReference } from "./owners.ts";
import { canonicalRegion } from "./rewrite.ts";
import { prop } from "./rows.ts";

/** What a host returns for one reference to a region. It never carries an answer. */
export type StructureRead =
  | {
      readonly status: "read";
      /** The isolated region with neutral IDs and keys. Ready for JSON transport. */
      readonly structure: ComponentNode;
      /** Identifies the content. Equal regions have equal digests in every document. */
      readonly digest: string;
    }
  | {
      /** The region cannot stand alone. The sites are elements of the region. */
      readonly status: "refused";
      readonly diagnostics: readonly TemplateDiagnostic[];
    }
  | {
      /**
       * `denied`: the reader may not see this structure. `missing`: the document, revision or
       * region cannot be recovered. `unreachable`: try again later. `elsewhere`: the region is
       * itself pinned from a third document, which is the one to reference.
       */
      readonly status: "denied" | "missing" | "unreachable" | "elsewhere";
    };

/** The host authorizes the current reader for this exact region, then reads it. */
export type StructureLookup = (reference: PinnedReference) => Promise<StructureRead>;

/** Structures one reader obtained, by reference. */
export type StructureReads = ReadonlyMap<string, StructureRead>;

export interface TemplatePin {
  /** ID of the `templatePin` element. */
  readonly id: string;
  readonly reference: PinnedReference;
  readonly digest: string;
  /** The stored region. A linked use of it reports the same ID as its `region`. */
  readonly region: string;
  readonly uses: readonly string[];
  /**
   * `unread`: no lookup result was given, as when opening offline. `verified`: the source still
   * has this content. `altered`: the source returned something else for the same revision.
   */
  readonly status: Exclude<StructureRead["status"], "read"> | "unread" | "verified" | "altered";
}

export function pinReference(row: TableNode): PinnedReference {
  const { revision } = row.props;
  if (typeof revision !== "number") reject(row.id, "a pinned region needs an exact revision");
  return {
    document: prop(row, "document"),
    epoch: prop(row, "epoch"),
    revision,
    node: prop(row, "node"),
  };
}

export function digestOf(structure: ComponentNode): string {
  return sha256(canonicalJson(structure));
}

export function pinsOf(table: Table): TableNode[] {
  return [...table.values()].filter(({ tag }) => tag === TAGS.pin);
}

/** The region a pin holds. It is stored without any answer, its own or of a use inside it. */
function pinnedRegion(table: Table, pin: TableNode): TableNode {
  const [region, ...rest] = children(table, pin.id);
  if (region === undefined || rest.length > 0 || !isIsolated(region))
    reject(pin.id, "a pin holds exactly one isolated region");
  const visit = (row: TableNode): void => {
    if (row.tag === TAGS.answer || row.tag === TAGS.owner || row.tag === TAGS.collection)
      reject(row.id, "a pinned region holds no answers. Answer a linked use of it");
    children(table, row.id).forEach(visit);
  };
  visit(region);
  return region;
}

/** Pins around a row, innermost first. */
export function pinsAround(table: Table, id: string): TableNode[] {
  const out: TableNode[] = [];
  for (let row = table.get(id); row !== undefined; row = table.get(row.parentId ?? ""))
    if (row.tag === TAGS.pin) out.push(row);
  return out;
}

/** The same region of the same document, at any revision. */
export function sameSource(a: PinnedReference, b: PinnedReference): boolean {
  return a.document === b.document && a.node === b.node;
}

/** Pinned content changes only by selecting a revision, so it always matches its digest. */
export function checkPins(table: Table, schema: TemplateSchema): void {
  for (const pin of pinsOf(table)) {
    const region = pinnedRegion(table, pin);
    const reference = pinReference(pin);
    const outer = pinsAround(table, pin.parentId ?? "").find((around) =>
      sameSource(pinReference(around), reference),
    );
    if (outer !== undefined)
      reject([outer.id, pin.id], "a pinned region cannot contain an earlier revision of itself");
    if (digestOf(canonicalRegion(table, schema, region.id)) !== prop(pin, "digest"))
      reject(
        pin.id,
        "this pinned region differs from its digest. Edit the source and select its new revision, or copy the region",
      );
  }
}

/**
 * Look up the source of every pinned region once, and any candidates to use or select. Opening a
 * document does not need this. A rejected lookup is a host failure and propagates.
 */
export async function resolveStructures(
  table: Table,
  lookup: StructureLookup,
  candidates: readonly PinnedReference[] = [],
): Promise<StructureReads> {
  const wanted = new Map(
    [...pinsOf(table).map(pinReference), ...candidates].map((item) => [referenceKey(item), item]),
  );
  return new Map(
    await Promise.all(
      [...wanted].map(async ([key, reference]) => [key, await lookup(reference)] as const),
    ),
  );
}

/** Pinned regions with their provenance, their uses and what a lookup said about the source. */
export function listPins(table: Table, reads: StructureReads = new Map()): readonly TemplatePin[] {
  return pinsOf(table).map((row) => {
    const reference = pinReference(row);
    const region = pinnedRegion(table, row).id;
    const digest = prop(row, "digest");
    const read = reads.get(referenceKey(reference));
    return {
      id: row.id,
      reference,
      digest,
      region,
      uses: [...table.values()].flatMap(({ id, tag, props }) =>
        tag === TAGS.use && props["region"] === region ? [id] : [],
      ),
      status:
        read?.status === "read"
          ? read.digest === digest
            ? "verified"
            : "altered"
          : (read?.status ?? "unread"),
    };
  });
}
