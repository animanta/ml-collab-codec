import { readPath } from "../composition/native.ts";
import type { TableNode } from "../core/table.ts";
import { overlaps } from "./computed.ts";
import { within } from "./format.ts";
import { contractAt } from "./interface.ts";
import { addresses, missingAnswers } from "./resolved.ts";
import type { Resolved, TemplateInput } from "./resolved.ts";

export interface Link {
  readonly row: TableNode;
  readonly path: string;
  readonly to: string;
}

/** Describe the inputs of a scope whose values are complete. */
export function inputsOf(scope: Resolved, links: readonly Link[]): Resolved["inputs"] {
  const { model, outer, supplied } = scope;
  return new Map(
    [...model.paths.keys()].map((path) => {
      const link = links.find((candidate) => within(path, candidate.path));
      const to = link === undefined ? undefined : link.to + path.slice(link.path.length);
      const given = [...supplied.keys()].some((key) => overlaps(path, key));
      const shared = to === undefined ? undefined : outer?.inputs.get(to)?.state;
      return [path, input(scope, path, given, shared, to)];
    }),
  );
}

function input(
  { model, values, slots, owners, computations, collections }: Resolved,
  path: string,
  given: boolean,
  shared: TemplateInput["state"] | undefined,
  connectedTo: string | undefined,
): Omit<TemplateInput, "dormant"> {
  const uses = model.paths.get(path) ?? [];
  const contract = contractAt(model, path);
  const value = readPath(values, path);
  const missing = (model.required.get(path) ?? []).filter(
    (member) =>
      readPath(values, member) === undefined &&
      readPath(values, member.slice(0, member.lastIndexOf("."))) !== undefined,
  );
  const collection = collections.get(path);
  const present =
    collection !== undefined || (model.content.has(path) ? slots.has(path) : value !== undefined);
  const sources = owners.filter((owner) => within(path, owner.path) || within(owner.path, path));
  const unavailable = sources.some(({ status }) => status !== "read");
  const computation = computations.get(path);
  const own =
    computation !== undefined
      ? "computed"
      : contract?.["const"] !== undefined
        ? "fixed"
        : given || slots.has(path) || collection !== undefined
          ? "answered"
          : "default";
  return {
    path,
    contract,
    sites: [...new Set(uses.map(({ at }) => at))],
    state: unavailable
      ? "unavailable"
      : present && missing.length === 0
        ? (shared ?? own)
        : computation !== undefined || shared === "pending"
          ? "pending"
          : "unanswered",
    ...(value === undefined ? {} : { value }),
    ...(collection === undefined ? {} : { items: collection.items.map(({ id }) => id) }),
    ...(connectedTo === undefined ? {} : { connectedTo }),
    ...(computation === undefined
      ? {}
      : {
          computed: {
            by: computation.row,
            reads: addresses(computation.reads),
            waitingFor: missingAnswers(computation.waiting),
          },
        }),
    ...(sources.length === 0 ? {} : { owners: sources }),
    ...(missing.length === 0 ? {} : { missing }),
    optional: uses.every(({ optional, computed }) => optional || computed === true),
  };
}
