import type { SchemaProfile } from "../core/schema.ts";
import type { TableNode } from "../core/table.ts";
import { isJsonArray, isJsonObject } from "../core/types.ts";
import { typedSites } from "./answers.ts";
import { alternatives } from "./choice.ts";
import { collectionsOf, computationOrder, levelOf } from "./computed.ts";
import type { ComputedRow } from "./computed.ts";
import type { Contribution } from "./contribution.ts";
import { compute } from "./evaluator.ts";
import type { TemplateRead } from "./expression.ts";
import { reject } from "./format.ts";
import { resolveReference } from "./host-contract.ts";
import { contractAt, inferInterface } from "./interface.ts";
import type { Interface, ItemInterface } from "./interface.ts";
import { bind } from "./reach.ts";
import { pathOf, prop } from "./rows.ts";
import type { ScopeReader } from "./scope.ts";

/** Choices and computed values of one scope. An item has those of every repetition it is in. */
export interface Rules {
  readonly choices: readonly TableNode[];
  /** Each group follows the values it reads. */
  readonly computed: readonly (readonly ComputedRow[])[];
}

/** Infers the interface of each scope, including the types that computed values give. */
export class Interfaces {
  constructor(
    private readonly reader: ScopeReader,
    private readonly host: SchemaProfile,
    private readonly models = new Map<string, Interface>(),
  ) {}

  /** The same interfaces over a later table whose uses and contracts did not change. */
  over(reader: ScopeReader): Interfaces {
    return new Interfaces(reader, this.host, this.models);
  }

  model(id: string): Interface {
    const known = this.models.get(id);
    if (known !== undefined) return known;
    const model = this.typed(id, this.reader.contributions(id));
    this.models.set(id, model);
    return model;
  }

  /** Infer an interface, adding the types that computed values of the scope get from their inputs. */
  typed(id: string, contributions: readonly Contribution[]): Interface {
    const base = this.reader.baseOf(id);
    return this.infer(contributions, [id], base === id ? undefined : () => this.model(base));
  }

  /**
   * `scopes` hold the choices and computed values. `document` is the interface that
   * `from: "document"` reads, unless it is this one.
   */
  infer(
    contributions: readonly Contribution[],
    scopes: readonly string[],
    document?: () => Interface,
  ): Interface {
    let uses = contributions;
    let model = inferInterface(uses, this.host.definitions);
    const levels = this.levels(model, scopes);
    const computed = levels.flatMap((level) => this.computed(level.scopes, level.level));
    for (const group of computationOrder(computed, document === undefined)) {
      const before = model;
      uses = [...uses, ...group.map((item) => this.computedUse(item, before, document))];
      model = inferInterface(uses, this.host.definitions);
    }
    for (const { level, scopes: rows } of levels)
      this.checkChoices(
        rows.flatMap((id) => this.reader.scope(id).choices),
        modelAt(model, level),
      );
    return model;
  }

  /** Content written into an item's answer can hold variables that only this item has. */
  item(shared: ItemInterface, id: string, document: () => Interface): Interface {
    const own = this.reader.contributions(id);
    return own.length === 0
      ? shared.model
      : this.infer([...shared.uses, ...own], [...shared.repeats, id], document);
  }

  /** The scope and the items of every collection below it. */
  private levels(model: Interface, scopes: readonly string[], level = ""): Level[] {
    const inner = [...model.collections].flatMap(([path, shared]) =>
      this.levels(shared.model, shared.repeats, levelOf(level, path)),
    );
    return [{ level, scopes }, ...inner];
  }

  /** The type of a computed value, expressed as a use in the scope that holds its collection. */
  private computedUse(
    item: ComputedRow,
    model: Interface,
    document: (() => Interface) | undefined,
  ): Contribution {
    const { row, level } = item;
    const { expression, places } = bind(item.expression, { model: modelAt(model, level) }, () => ({
      model: document?.() ?? model,
    }));
    const { contract } = compute(
      expression,
      (read) => this.declared(places.get(read)?.model ?? model, read),
      row.id,
    ).result;
    const base = { at: row.id, content: false, optional: false };
    const use: Contribution = { ...base, path: item.path, facts: contract, computed: true };
    return collectionsOf(level).reduceRight<Contribution>(
      (inner, path) => ({ ...base, path, facts: {}, items: [inner], link: true }),
      use,
    );
  }

  private computed(scopes: readonly string[], level = ""): ComputedRow[] {
    return scopes.flatMap((id) =>
      this.reader.scope(id).computed.flatMap((row) => {
        const expression = this.reader.expression(row.id);
        return expression === undefined ? [] : [{ row, path: pathOf(row), expression, level }];
      }),
    );
  }

  rules(scopes: readonly string[], isBase = false): Rules {
    return {
      choices: scopes.flatMap((id) => this.reader.scope(id).choices),
      computed: computationOrder(this.computed(scopes), isBase),
    };
  }

  /** An alternative that no answer can select is a mistake of the author. */
  private checkChoices(choices: readonly TableNode[], model: Interface): void {
    for (const row of choices) {
      const path = pathOf(row);
      const { enum: allowed } = this.declared(model, { read: path }).contract;
      if (!isJsonArray(allowed) || row.props["select"] !== "one") continue;
      for (const region of alternatives(this.reader.table, row))
        if (!allowed.includes(prop(region, "option")))
          reject(
            [region.id, ...typedSites(model, path)],
            `${path}: another use does not allow "${prop(region, "option")}"`,
            path,
          );
    }
  }

  declared(model: Interface, { read }: TemplateRead) {
    const contract = resolveReference(contractAt(model, read), this.host.definitions);
    return { contract: isJsonObject(contract) ? contract : {}, sites: typedSites(model, read) };
  }
}

interface Level {
  readonly level: string;
  readonly scopes: readonly string[];
}

function modelAt(model: Interface, level: string): Interface {
  return collectionsOf(level).reduce(
    (outer, path) => outer.collections.get(path)?.model ?? outer,
    model,
  );
}
