import {
  ROOT_ID,
  Authority,
  ChangeBuilder,
  Client,
  SequenceAllocator,
  createAllocator,
  decodeDocumentJson,
  defineTemplateSchema,
  fromTable,
  parseDocument,
  projectTemplate,
  serializeDocument,
  schemaValidator,
  templateValidator,
  TemplateAuthor,
  TemplateError,
  toTable,
} from "../../src/index.ts";
import type {
  Authorizer,
  OwnerReads,
  Result,
  Table,
  TemplateProjection,
  TemplateSchema,
} from "../../src/index.ts";

const text = { type: "string" } as const;

/** Prose with a childless element whose integer property is required. */
export const contract = defineTemplateSchema({
  id: "contract",
  version: "1",
  rootTag: "contract",
  components: {
    contract: {
      identity: "stable",
      props: { type: "object" },
      content: { mode: "element", allowedTags: ["p", "deadline"] },
    },
    p: {
      identity: "stable",
      props: { type: "object" },
      content: { mode: "mixed", allowedTags: ["em"] },
    },
    em: { identity: "none", props: { type: "object" }, content: { mode: "mixed" } },
    deadline: {
      identity: "stable",
      props: {
        type: "object",
        properties: {
          days: { type: "integer", minimum: 0 },
          grace: { type: "integer", default: 5 },
          label: text,
        },
        required: ["days"],
        additionalProperties: false,
      },
      content: { mode: "none" },
    },
  },
});

/** Structured rows only: no element of this host accepts text. */
export const quote = defineTemplateSchema({
  id: "quote",
  version: "1",
  rootTag: "quote",
  $defs: { money: { type: "number", minimum: 0 } },
  components: {
    quote: {
      identity: "stable",
      props: { type: "object", properties: { client: text }, required: ["client"] },
      content: { mode: "element", allowedTags: ["row"] },
    },
    row: {
      identity: "stable",
      props: {
        type: "object",
        properties: {
          key: { type: "string", "x-reference": "definition" },
          after: { type: "string", "x-reference": "reference" },
          price: { $ref: "#/$defs/money" },
          unit: { type: "string", enum: ["hour", "day"] },
          contact: {
            type: "object",
            properties: { name: text, city: text },
            required: ["name", "city"],
            additionalProperties: false,
          },
        },
        required: ["price", "unit"],
        additionalProperties: false,
      },
      content: { mode: "none" },
    },
  },
});

/** The host decides that prices are exact decimals and that a currency is an ordinary field. */
export const offer = defineTemplateSchema({
  id: "offer",
  version: "1",
  rootTag: "offer",
  $defs: { money: { type: "string", "x-decimal": true } },
  components: {
    offer: {
      identity: "stable",
      props: {
        type: "object",
        properties: { installation: { type: "string", enum: ["yes", "no"] } },
      },
      content: { mode: "element", allowedTags: ["service", "note"] },
    },
    note: { identity: "stable", props: { type: "object" }, content: { mode: "mixed" } },
    service: {
      identity: "stable",
      props: {
        type: "object",
        properties: {
          name: text,
          units: { type: "integer", minimum: 0 },
          price: { $ref: "#/$defs/money" },
          currency: { type: "string", enum: ["EUR", "USD"] },
          rate: { type: "number" },
        },
        required: ["units", "price", "currency"],
        additionalProperties: false,
      },
      content: { mode: "none" },
    },
  },
});

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.value;
}

export function open(source: string, { stored }: TemplateSchema): Table {
  return toTable(value(parseDocument(source, stored)), createAllocator());
}

export function save(table: Table, { stored }: TemplateSchema): string {
  return serializeDocument(fromTable(table, stored.id, stored.version), stored);
}

/** Reopen through tagged source and through JSON. */
export function reopened(table: Table, schema: TemplateSchema): Table[] {
  const { stored } = schema;
  const json: unknown = JSON.parse(JSON.stringify(fromTable(table, stored.id, stored.version)));
  return [
    open(save(table, schema), schema),
    toTable(value(decodeDocumentJson(json, stored)), createAllocator()),
  ];
}

export function shown(projection: TemplateProjection, { host }: TemplateSchema): string {
  return serializeDocument(
    { schemaId: host.id, schemaVersion: host.version, root: projection.root },
    host,
  );
}

let drafts = 0;

/** Stage an edit on a detached builder, as a host does for a preview. */
export function draft(
  table: Table,
  schema: TemplateSchema,
  edit: (author: TemplateAuthor, builder: ChangeBuilder) => void,
  prefix = "new",
): Table {
  const builder = new ChangeBuilder(table, { replica: "preview", seq: ++drafts });
  edit(new TemplateAuthor(builder, schema, createAllocator(prefix)), builder);
  const candidate = builder.current();
  const reason = schemaValidator(schema.stored)(candidate, builder.changes, table);
  if (reason !== null) throw new Error(reason);
  return candidate;
}

/** The same document with an isolated copy of its first region at the start. */
export function withIsolatedCopy(table: Table, localize: readonly string[]): Table {
  const [region = ""] = ids(table, "templateRegion");
  return draft(
    table,
    contract,
    (author) => author.copyRegion(table, region, ROOT_ID, 0, { localize }),
    "i",
  );
}

export function run(table: Table, parent: string, index = 0): string {
  const id = table.get(parent)?.children[index];
  if (id === undefined) throw new Error(`no run ${index} in ${parent}`);
  return id;
}

export function inputs(
  table: Table,
  schema: TemplateSchema,
  instance: readonly string[] = [],
  owners?: OwnerReads,
) {
  const scope = projectTemplate(table, schema, owners).scopes.find(
    (candidate) => candidate.instance.join("/") === instance.join("/"),
  );
  if (scope === undefined) throw new Error("unknown instance");
  return Object.fromEntries(
    scope.inputs.map(({ path, state, value }) => [
      path,
      value === undefined ? state : [state, value],
    ]),
  );
}

/** IDs of a kind of template element, in table order. */
export function ids(table: Table, tag: string): string[] {
  return [...table.values()].filter((row) => row.tag === tag).map(({ id }) => id);
}

export function sites(edit: () => unknown): string[] {
  try {
    edit();
  } catch (error) {
    if (error instanceof TemplateError) return error.diagnostics.map(({ at }) => at).sort();
    throw error;
  }
  throw new Error("expected a template error");
}

export function room(table: Table, schema: TemplateSchema, authorize?: Authorizer) {
  const authority = Authority.create("doc", "epoch", table, {
    schema: schema.stored,
    validators: [templateValidator(schema)],
    ...(authorize === undefined ? {} : { authorize }),
  });
  const clients: Client[] = [];
  const join = (actor: string) => {
    const client = new Client({
      ...authority.scope(),
      actor,
      allocator: SequenceAllocator.ephemeral(actor),
      table: authority.getTable(),
      revision: authority.getRevision(),
    });
    clients.push(client);
    const submit = () => {
      const request = client.nextRequest();
      if (request === undefined) throw new Error("no request");
      const decision = authority.submit(request, { actor });
      if (decision.kind !== "decided") throw new Error(decision.reason);
      if (decision.transition !== undefined)
        for (const peer of clients) peer.receive(decision.transition);
      client.receive(decision.receipt);
      return decision.receipt;
    };
    const edit = (change: (author: TemplateAuthor, builder: ChangeBuilder) => void) =>
      client.transact((builder) =>
        change(new TemplateAuthor(builder, schema, createAllocator(`${actor}-`)), builder),
      );
    return { client, submit, edit };
  };
  return { authority, join };
}

/** Add a total that the condition of the first region reads, and a choice around `q`. */
export function derived(table: Table): Table {
  const days = { read: "terms.days", type: "integer" } as const;
  return draft(table, contract, (author) => {
    const [region = ""] = ids(table, "templateRegion");
    author.compute("spare", { add: [days, { read: "hold", from: "document" }] }, region);
    author.createChoice([{ region: author.nameRegion("q", "q"), option: "wait" }], {
      path: "extras",
      select: "many",
    });
    author.setCondition(region, { less: [{ read: "spare" }, { value: 60 }] });
    author.setAnswer([], "extras.wait", true);
  });
}
