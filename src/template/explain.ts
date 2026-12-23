import type { SchemaProfile } from "../core/schema.ts";
import type { Table } from "../core/table.ts";
import { ROOT_ID } from "../core/table.ts";
import { Evaluator, Requirements } from "./evaluate.ts";
import { TAGS } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import type { MatchPlace, TemplateDefinition, TemplateMatch } from "./match-types.ts";
import type { Extent } from "./matcher.ts";
import type { Fact } from "./match-properties.ts";
import type { OwnerReads } from "./owners.ts";
import { Pattern } from "./pattern.ts";
import { Places } from "./places.ts";
import { evaluateTemplate } from "./projection.ts";
import { SequenceReader } from "./sequence.ts";
import { pieceAt } from "./text-edges.ts";
import type { Sequence } from "./units.ts";

/** A template prepared for one document, and what a way to divide the content says about it. */
export class Explainer {
  readonly pattern: Pattern;
  private readonly evaluator: Evaluator;
  private readonly requirements: Requirements;

  constructor(
    readonly definition: TemplateDefinition,
    readonly places: Places,
    readonly host: SchemaProfile,
  ) {
    const { table = places.table, region } = definition;
    this.pattern = new Pattern(table, host, region);
    this.evaluator = new Evaluator(this.pattern, places, places.reader.resolver.reader, host);
    this.requirements = new Requirements(definition, this.pattern, host);
  }

  /** A region always matches itself and its linked uses, which says nothing new. */
  isOwn(sequence: Sequence, at: number): boolean {
    const { region, table = this.places.table } = this.definition;
    if (region === undefined || table !== this.places.table) return false;
    const { parent = "", row = "" } = pieceAt(sequence, at) ?? {};
    const shows = table.get(row);
    return (
      this.places.inside(parent, region) ||
      (shows?.tag === TAGS.use && shows.props["region"] === region)
    );
  }

  explain({ sequence, from }: Extent, end: number, facts: readonly Fact[]): TemplateMatch {
    const { places, definition } = this;
    const taken = facts.flatMap((fact) => (fact.kind === "taken" ? [fact] : []));
    const evaluation = this.evaluator.evaluate(taken);
    // Content directly inside an isolated region belongs to that region, not to the element around it.
    const { parent } = pieceAt(sequence, from) ?? { parent: sequence.owner };
    const { scope, base } = places.reader.scopesOf(parent);
    const document = definition.table === undefined || definition.table === places.table;
    return {
      definition,
      start: places.before(sequence, from),
      end: places.after(sequence, end),
      rows: places
        .parts(sequence, from, end)
        .map((part) => ("node" in part ? part.node : part.run)),
      instance: scope.instance,
      fit: evaluation.conflicts.length === 0 ? "exact" : "conflict",
      ...evaluation,
      applicability: this.requirements.check(evaluation, document ? base.values : {}),
      identities: facts.flatMap((fact) =>
        fact.kind === "paired" ? [{ template: fact.template, source: fact.source }] : [],
      ),
    };
  }
}

/** Check the searched document and every template, and index the content to search. */
export function openPlaces(
  table: Table,
  schema: TemplateSchema,
  definitions: readonly TemplateDefinition[],
  owners: OwnerReads | undefined,
): Places {
  const { resolver } = evaluateTemplate(table, schema, owners);
  for (const source of new Set(definitions.map((definition) => definition.table ?? table)))
    if (source !== table) evaluateTemplate(source, schema);
  return new Places(table, new SequenceReader(table, resolver, schema.host, false));
}

/** The stretches of content that a place covers, and the one where it begins. */
export function extents(
  places: Places,
  place: MatchPlace,
): { list: () => Iterable<Extent>; at: Extent } {
  if ("at" in place) {
    const { sequence, unit } = places.locate(place.at);
    const at = { sequence, from: unit, limit: sequence.units.length };
    return { at, list: () => [at] };
  }
  const { id, children } = places.row(place.within);
  const { from = 0, to = children.length } = place;
  const first = places.locate({ parent: id, index: from });
  const { sequence } = first;
  const limit = places.locate({ parent: id, index: to }).unit;
  const at = { sequence, from: first.unit, limit };
  const all = function* (): Iterable<Extent> {
    yield at;
    for (const container of places.containers(id, from, to)) {
      const inner = places.around(container);
      yield { sequence: inner, from: 0, limit: inner.units.length };
    }
  };
  return { at, list: all };
}

/** Whether a whole-document template is being tried anywhere but on a whole document. */
export function misplaced({ pattern }: Explainer, { sequence, from }: Extent): boolean {
  return pattern.root !== undefined && !(sequence.owner === ROOT_ID && from === 0);
}
