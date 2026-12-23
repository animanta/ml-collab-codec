import { canonicalJson } from "../core/change-codec.ts";
import { getAtPath } from "../core/json-path.ts";
import type { Table, TableNode } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { isJsonObject } from "../core/types.ts";
import { segments } from "../composition/native.ts";
import { effectiveValues } from "./answers.ts";
import { TAGS, TemplateError, reject, within } from "./format.ts";
import type { TemplateDiagnostic } from "./format.ts";
import type { Interface } from "./interface.ts";
import { pathOf, prop } from "./rows.ts";

/** Content of another document at one exact revision. */
export interface PinnedReference {
  readonly document: string;
  /** The history that numbers the revision. A restarted history reuses numbers. */
  readonly epoch: string;
  readonly revision: number;
  /** A named region or a record. A nested linked use is written "outer/inner". Absent for the document. */
  readonly node?: string;
  /** Dotted input path. Present for an answer, absent for structure. */
  readonly field?: string;
}

/** What a host returns for one reference to an answer. It carries nothing else of the owner. */
export type OwnerRead =
  | {
      readonly status: "read";
      /** Absent when the owner has not answered the field. */
      readonly value?: JsonValue;
      readonly type?: string;
      /** The record in the owner document, as `TemplateAuthor.setAnswer` expects it. */
      readonly instance: readonly string[];
      /** The region that defines the record, when the record is a linked use. */
      readonly region?: string;
    }
  | {
      /**
       * `denied`: the reader may not see this answer. `missing`: the document, revision, record or
       * field cannot be recovered. `unreachable`: try again later. `elsewhere`: the record takes
       * this value from a third document, which is the one to link.
       */
      readonly status: "denied" | "missing" | "unreachable" | "elsewhere";
    };

/** The host authorizes the current reader for this exact reference, then reads it. */
export type OwnerLookup = (reference: PinnedReference) => Promise<OwnerRead>;

/** Answers one reader obtained, by reference. Keep them out of documents and shared caches. */
export type OwnerReads = ReadonlyMap<string, OwnerRead>;

/** Where a shared input comes from, and whether its value could be used. */
export interface TemplateOwner {
  /** The input path this owner supplies in the reported scope. */
  readonly path: string;
  /** ID of the `templateOwner` element. */
  readonly link: string;
  readonly reference: PinnedReference;
  /** `unread`: no lookup result was given. `mismatch`: the value breaks the contract here. */
  readonly status: OwnerRead["status"] | "unread" | "mismatch";
  readonly instance?: readonly string[];
  readonly region?: string;
  /** The declarations a mismatched value breaks. */
  readonly diagnostics?: readonly TemplateDiagnostic[];
}

export function referenceKey({ document, epoch, revision, node, field }: PinnedReference): string {
  return canonicalJson([document, epoch, revision, node ?? null, field ?? null]);
}

export function referenceOf(row: TableNode): PinnedReference {
  const { revision, node } = row.props;
  if (typeof revision !== "number") reject(row.id, "an owner needs an exact revision");
  return {
    document: prop(row, "document"),
    epoch: prop(row, "epoch"),
    revision,
    ...(typeof node === "string" ? { node } : {}),
    field: pathOf(row, "field"),
  };
}

/**
 * Look up every owner the document names, once each, and any further candidates such as a newer
 * revision to preview. A rejected lookup is a host failure and propagates.
 */
export async function resolveOwners(
  table: Table,
  lookup: OwnerLookup,
  candidates: readonly PinnedReference[] = [],
): Promise<OwnerReads> {
  const stored = [...table.values()].filter(({ tag }) => tag === TAGS.owner).map(referenceOf);
  const wanted = new Map([...stored, ...candidates].map((item) => [referenceKey(item), item]));
  return new Map(
    await Promise.all(
      [...wanted].map(async ([key, reference]) => [key, await lookup(reference)] as const),
    ),
  );
}

type Supplied = Map<string, { readonly value: JsonValue; readonly at: string }>;

/** Add the values of readable owners to `supplied`. An unusable owner supplies nothing. */
export function supplyOwners(
  model: Interface,
  rows: readonly TableNode[],
  supplied: Supplied,
  reads: OwnerReads,
): TemplateOwner[] {
  return rows.map((row) => {
    const path = pathOf(row);
    const whole = [...model.content, ...model.collections.keys()];
    if (whole.some((slot) => within(slot, path) || within(path, slot)))
      reject(
        row.id,
        `${path}: document content and collections cannot come from another document`,
        path,
      );
    const reference = referenceOf(row);
    const base = { path, link: row.id, reference };
    const read = reads.get(referenceKey(reference));
    if (read?.status !== "read") return { ...base, status: read?.status ?? "unread" };
    const { value, instance, region } = read;
    const source = { ...base, instance, ...(region === undefined ? {} : { region }) };
    if (value === undefined) return { ...source, status: "read" };
    const entry = { value, at: row.id };
    try {
      effectiveValues(model, new Map([...supplied, [path, entry]]));
    } catch (error) {
      if (!(error instanceof TemplateError)) throw error;
      return { ...source, status: "mismatch", diagnostics: error.diagnostics };
    }
    supplied.set(path, entry);
    return { ...source, status: "read" };
  });
}

/** The owners an input receives through a connection from `to` in the enclosing scope. */
export function connectedOwners(
  outer: readonly TemplateOwner[],
  path: string,
  to: string,
): TemplateOwner[] {
  return outer.flatMap((owner) =>
    within(owner.path, to)
      ? [{ ...owner, path: path + owner.path.slice(to.length) }]
      : within(to, owner.path)
        ? [{ ...owner, path }]
        : [],
  );
}

export function omit(values: JsonObject, [key, ...rest]: readonly string[]): JsonObject {
  const member = key === undefined ? undefined : values[key];
  if (key === undefined || member === undefined) return values;
  if (rest.length > 0)
    return isJsonObject(member) ? { ...values, [key]: omit(member, rest) } : values;
  return Object.fromEntries(Object.entries(values).filter(([name]) => name !== key));
}

/** A default must not stand in for a value that exists but could not be read. */
export function withoutUnavailable(
  values: JsonObject,
  owners: readonly TemplateOwner[],
): JsonObject {
  return owners.reduce(
    (rest, { path, status }) =>
      status === "read" || getAtPath(rest, segments(path)) === undefined
        ? rest
        : omit(rest, segments(path)),
    values,
  );
}
