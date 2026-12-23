import { DiagnosticError, diag } from "../core/diagnostics.ts";
import type {
  ComponentDefinition,
  DocumentSchemaDefinition,
  JsonSchema,
} from "../core/schema-definition.ts";
import { defineDocumentSchema } from "../core/schema-document.ts";
import type { SchemaProfile } from "../core/schema.ts";

/** Native template elements. Everything else in a document is ordinary host content. */
export const TAGS = {
  variable: "templateVariable",
  binding: "templateBinding",
  answer: "templateAnswer",
  region: "templateRegion",
  use: "templateUse",
  connection: "templateConnection",
  owner: "templateOwner",
  repeat: "templateRepeat",
  collection: "templateCollection",
  item: "templateItem",
  choice: "templateChoice",
  computed: "templateComputed",
  pin: "templatePin",
} as const;

const tags = new Set<string>(Object.values(TAGS));

export function isTemplateTag(tag: string | undefined): boolean {
  return tag !== undefined && tags.has(tag);
}

const text = { type: "string" } as const;
const facts = {
  path: text,
  type: {
    type: "string",
    enum: ["string", "integer", "number", "boolean", "array", "object", "content"],
  },
  contract: { type: "object", additionalProperties: true },
} as const satisfies Record<string, JsonSchema>;

/** See `TemplateExpression`. */
const expression = { type: "object", additionalProperties: true } as const;

/** Attributes of a pinned reference, shared by every element that refers to another document. */
const reference = {
  document: text,
  epoch: text,
  revision: { type: "integer", minimum: 0 },
  node: text,
  field: text,
} as const satisfies Record<string, JsonSchema>;

function element(
  properties: Record<string, JsonSchema>,
  required: string[],
  content: ComponentDefinition["content"] = { mode: "none" },
): ComponentDefinition {
  return {
    identity: "stable",
    content,
    props: { type: "object", properties, required, additionalProperties: false },
  };
}

const components: Record<string, ComponentDefinition> = {
  [TAGS.variable]: element(facts, ["path"]),
  [TAGS.binding]: element({ element: text, property: text, ...facts }, [
    "element",
    "property",
    "path",
  ]),
  // One carrier: `value` for a scalar, `data` for an array or object, otherwise the content.
  [TAGS.answer]: element(
    {
      path: text,
      value: text,
      data: {
        anyOf: [
          { type: "object", additionalProperties: true },
          { type: "array", items: {} },
        ],
      },
    },
    ["path"],
    { mode: "mixed" },
  ),
  // `when` holds a condition.
  // `option` names the region as one alternative of the choice that contains it.
  [TAGS.region]: element(
    { name: text, isolated: { type: "boolean" }, when: expression, option: text },
    [],
    { mode: "mixed" },
  ),
  // One alternative is the text answer at `path`. Several are booleans at `path.option`.
  [TAGS.choice]: element(
    {
      path: text,
      select: { type: "string", enum: ["one", "many"] },
      minimum: { type: "integer", minimum: 0 },
      maximum: { type: "integer", minimum: 1 },
    },
    ["path", "select"],
    { mode: "element", allowedTags: [TAGS.region] },
  ),
  [TAGS.computed]: element({ path: text, expression }, ["path", "expression"]),
  [TAGS.use]: element({ region: text }, ["region"], {
    mode: "element",
    allowedTags: [TAGS.answer, TAGS.connection, TAGS.owner, TAGS.collection],
  }),
  // Its content is the pattern for one item. `orderBy` is a path of the item.
  [TAGS.repeat]: element({ over: text, orderBy: text, descending: { type: "boolean" } }, ["over"], {
    mode: "mixed",
  }),
  [TAGS.collection]: element({ path: text }, ["path"], {
    mode: "element",
    allowedTags: [TAGS.item],
  }),
  [TAGS.item]: element({}, [], {
    mode: "element",
    allowedTags: [TAGS.answer, TAGS.collection],
  }),
  [TAGS.connection]: element({ path: text, to: text }, ["path", "to"]),
  // `path` is the input here. The rest is the pinned reference to the owner's `field`.
  [TAGS.owner]: element({ path: text, type: facts.type, ...reference }, [
    "path",
    "document",
    "epoch",
    "revision",
    "field",
  ]),
  // Holds one region of another document as it was at the pinned revision, without answers.
  [TAGS.pin]: element(
    {
      document: text,
      epoch: text,
      revision: reference.revision,
      node: text,
      digest: text,
    },
    ["document", "epoch", "revision", "node", "digest"],
    { mode: "element", allowedTags: [TAGS.region] },
  ),
};

export interface TemplateSchema {
  /** Accepts host content together with template elements. Use it to store and edit. */
  readonly stored: SchemaProfile;
  /** The host's own schema, unchanged. Every projection is checked against it. */
  readonly host: SchemaProfile;
}

/** Derive the authoring schema of a host format without editing the host's declarations. */
export function defineTemplateSchema(definition: DocumentSchemaDefinition): TemplateSchema {
  const host = defineDocumentSchema(definition);
  const reserved = Object.keys(components).find((tag) => Object.hasOwn(definition.components, tag));
  if (reserved !== undefined)
    throw new DiagnosticError([
      diag("invalidSchema", `components.${reserved}`, "this tag is reserved for templates"),
    ]);
  const extended = Object.entries(definition.components).map(([tag, component]) => {
    const { allowedTags, mode } = component.content;
    if (allowedTags === undefined || mode === "none") return [tag, component] as const;
    const added = [TAGS.variable, TAGS.region, TAGS.use, TAGS.repeat, TAGS.choice];
    const carriers = [TAGS.answer, TAGS.binding, TAGS.owner, TAGS.collection];
    const inRoot = [...carriers, TAGS.computed, TAGS.pin];
    const tags = [...allowedTags, ...added, ...(tag === definition.rootTag ? inRoot : [])];
    return [tag, { ...component, content: { mode, allowedTags: tags } }] as const;
  });
  const binding = {
    ...components[TAGS.binding],
    suppliesProperty: {
      node: "element",
      property: "property",
      tags: Object.keys(definition.components),
    },
  } as ComponentDefinition;
  const stored = defineDocumentSchema({
    ...definition,
    components: { ...Object.fromEntries(extended), ...components, [TAGS.binding]: binding },
  });
  return { host, stored };
}

export interface TemplateDiagnostic {
  readonly at: string;
  readonly message: string;
  /** The dotted path the problem concerns, when it concerns one. */
  readonly path?: string;
}

/** Every element that contributes to a problem has its own diagnostic. */
export class TemplateError extends Error {
  constructor(readonly diagnostics: readonly TemplateDiagnostic[]) {
    super(diagnostics.map(({ at, message }) => `${at}: ${message}`).join("\n"));
    this.name = "TemplateError";
  }
}

/** A problem inside a path or contract. A caller that knows the element reports it there. */
class ContractError extends TemplateError {}

export function fail(at: string, message: string): never {
  throw new ContractError([{ at, message }]);
}

export function reject(at: string | readonly string[], message: string, path?: string): never {
  throw new TemplateError(
    (typeof at === "string" ? [at] : at).map((site) => ({
      at: site,
      message,
      ...(path === undefined ? {} : { path }),
    })),
  );
}

/** The message of an expected contract problem. Anything else propagates. */
export function contractProblem(error: unknown): string {
  if (error instanceof ContractError)
    return error.diagnostics.map(({ message }) => message).join("; ");
  if (error instanceof DiagnosticError)
    return error.diagnostics.map(({ message }) => message).join("; ");
  throw error;
}

/** True when `path` is `prefix` or one of its members. */
export function within(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}.`);
}
