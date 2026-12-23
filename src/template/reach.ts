import type { Contribution } from "./contribution.ts";
import type { Expression, TemplateRead } from "./expression.ts";
import { within } from "./format.ts";
import type { Interface } from "./interface.ts";
import type { Resolved } from "./resolved.ts";

/** Where a read finds its input. Without a scope only the type is known. */
export interface Place {
  readonly model: Interface;
  readonly scope?: Resolved;
}

export interface Bound {
  /** Every sum holds one operand for each item, and every read is an object of its own. */
  readonly expression: Expression;
  readonly places: ReadonlyMap<TemplateRead, Place>;
}

/** Tie every read of an expression to the scope that it reads, down to the items of a sum. */
export function bind(expression: Expression, own: Place, document: () => Place): Bound {
  const places = new Map<TemplateRead, Place>();
  const placed = (read: TemplateRead, place: Place): TemplateRead => {
    const copy = { ...read };
    places.set(copy, place);
    return copy;
  };
  const visit = (item: Expression, near: Place): Expression => {
    switch (item.kind) {
      case "value":
        return item;
      case "read": {
        const place = item.read.from === undefined ? near : document();
        return { ...item, read: placed(item.read, place) };
      }
      case "round":
        return { ...item, operand: visit(item.operand, near) };
      case "operation":
        return { ...item, operands: item.operands.map((operand) => visit(operand, near)) };
      case "sum": {
        const place = item.read.from === undefined ? near : document();
        const model = itemModel(place, item.read.read);
        const items = place.scope?.collections.get(item.read.read)?.items;
        return {
          ...item,
          read: placed(item.read, place),
          operand: model === undefined ? item.operand : visit(item.operand, { model }),
          ...(items === undefined
            ? {}
            : { items: items.map((scope) => visit(item.operand, { model: scope.model, scope })) }),
        };
      }
    }
  };
  return { expression: visit(expression, own), places };
}

/** What a repetition shares with its items has its contract in the enclosing scope. */
function itemModel({ model, scope }: Place, path: string): Interface | undefined {
  const link = scope?.links.find((candidate) => within(path, candidate.path));
  if (scope?.item !== undefined && link !== undefined && scope.outer !== undefined) {
    const { outer } = scope;
    const to = link.to + path.slice(link.path.length);
    return itemModel({ model: outer.model, scope: outer }, to);
  }
  return model.collections.get(path)?.model;
}

/**
 * The uses that an expression makes of its own scope, or of the document. The operand of a sum
 * uses fields of the items.
 */
export function usesOf(
  expression: Expression,
  at: string,
  from: TemplateRead["from"],
): Contribution[] {
  const base = { at, content: false, optional: false };
  switch (expression.kind) {
    case "value":
      return [];
    case "read": {
      const { read: path, type, contract } = expression.read;
      return expression.read.from === from
        ? [contract ?? {}, type === undefined ? {} : { type }].map((facts) => ({
            ...base,
            path,
            facts,
          }))
        : [];
    }
    case "round":
      return usesOf(expression.operand, at, from);
    case "operation":
      return expression.operands.flatMap((operand) => usesOf(operand, at, from));
    case "sum": {
      const { read, operand } = expression;
      const items = usesOf(operand, at, undefined);
      return [
        ...(read.from === from ? [{ ...base, path: read.read, facts: {}, items }] : []),
        ...(from === undefined ? [] : usesOf(operand, at, from)),
      ];
    }
  }
}
