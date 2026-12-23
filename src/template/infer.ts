import type { SchemaProfile } from "../core/schema.ts";
import type { TableNode } from "../core/table.ts";
import { isJsonArray, isJsonObject } from "../core/types.ts";
import { typedSites } from "./answers.ts";
import { alternatives } from "./choice.ts";
import { computationOrder, computedFacts } from "./computed.ts";
import type { ComputedRow } from "./computed.ts";
import type { Contribution } from "./contribution.ts";
import type { TemplateRead } from "./expression.ts";
import { reject } from "./format.ts";
import { resolveReference } from "./host-contract.ts";
import { contractAt, inferInterface } from "./interface.ts";
import type { Interface } from "./interface.ts";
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
    return this.infer(
      contributions,
      this.rules([id], base === id),
      base === id ? undefined : () => this.model(base),
    );
  }

  /** `document` is the interface that `from: "document"` reads, unless it is this one. */
  infer(
    contributions: readonly Contribution[],
    { choices, computed }: Rules,
    document?: () => Interface,
  ): Interface {
    let uses = contributions;
    let model = inferInterface(uses, this.host.definitions);
    for (const group of computed) {
      const before = model;
      const typed = group.map((item) => ({
        path: item.path,
        facts: computedFacts(item, (read) =>
          this.declared(
            read.from === undefined || document === undefined ? before : document(),
            read,
          ),
        ),
        at: item.row.id,
        content: false,
        optional: false,
        computed: true as const,
      }));
      uses = [...uses, ...typed];
      model = inferInterface(uses, this.host.definitions);
    }
    this.checkChoices(choices, model);
    const own = model;
    const collections = [...model.collections].map(
      ([path, shared]) =>
        [
          path,
          {
            ...shared,
            model: this.infer(shared.uses, this.rules(shared.repeats), document ?? (() => own)),
          },
        ] as const,
    );
    return { ...model, collections: new Map(collections) };
  }

  rules(scopes: readonly string[], isBase = false): Rules {
    const rows = scopes.map((id) => this.reader.scope(id));
    const computed = rows.flatMap((scope) =>
      scope.computed.flatMap((row) => {
        const expression = this.reader.expression(row.id);
        return expression === undefined ? [] : [{ row, path: pathOf(row), expression }];
      }),
    );
    return {
      choices: rows.flatMap((scope) => scope.choices),
      computed: computationOrder(computed, isBase),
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
