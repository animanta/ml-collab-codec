import {
  CollectionAuthor,
  createAllocator,
  defineTemplateSchema,
  projectTemplate,
} from "../../src/index.ts";
import type { ChangeBuilder, Table, TemplateSchema } from "../../src/index.ts";
import { draft, open } from "./templates.ts";

const text = { type: "string" } as const;

/** A price table and a delivery schedule with different layouts, plus prose. */
export const plan = defineTemplateSchema({
  id: "plan",
  version: "1",
  rootTag: "plan",
  components: {
    plan: {
      identity: "stable",
      props: { type: "object" },
      content: { mode: "element", allowedTags: ["prices", "schedule", "p"] },
    },
    prices: {
      identity: "stable",
      props: { type: "object" },
      content: { mode: "element", allowedTags: ["price"] },
    },
    price: {
      identity: "stable",
      props: {
        type: "object",
        properties: {
          key: { type: "string", "x-reference": "definition" },
          label: text,
          amount: { type: "integer", minimum: 0 },
          cost: { type: "string", "x-decimal": true },
          currency: { type: "string", enum: ["EUR", "USD"] },
        },
        required: ["label", "amount"],
        additionalProperties: false,
      },
      content: { mode: "none" },
    },
    schedule: {
      identity: "stable",
      props: { type: "object" },
      content: { mode: "element", allowedTags: ["delivery", "p"] },
    },
    delivery: {
      identity: "stable",
      props: {
        type: "object",
        properties: {
          of: { type: "string", "x-reference": "reference" },
          date: text,
          amount: text,
        },
        additionalProperties: false,
      },
      content: { mode: "mixed" },
    },
    p: { identity: "stable", props: { type: "object" }, content: { mode: "mixed" } },
  },
});

/** Stage collection edits on a detached builder. */
export function arrange<T extends TemplateSchema>(
  table: Table,
  schema: T,
  edit: (collections: CollectionAuthor, builder: ChangeBuilder) => void,
  prefix = "c",
): Table {
  return draft(
    table,
    schema,
    (_author, builder) => {
      edit(new CollectionAuthor(builder, schema, createAllocator(prefix)), builder);
    },
    prefix,
  );
}

const source =
  '<plan id="doc"><prices id="t"><price id="r" key="A" label="Service" amount="2" /></prices>' +
  '<schedule id="s"><delivery id="d" of="A" date="May"><templateVariable id="n" path="name" /></delivery></schedule></plan>';

interface Services {
  readonly table: Table;
  readonly a: string;
  readonly b: string;
  /** The repetition in the price table, then the one in the schedule. */
  readonly prices: string;
  readonly deliveries: string;
}

/** Items A and B look alike. The schedule shows them in reverse key order. */
export function services(): Services {
  let [a, b, prices, deliveries] = ["", "", "", ""];
  const marked = draft(
    open(source.replace('<templateVariable id="n" path="name" />', "Service"), plan),
    plan,
    (author, builder) => {
      const collections = new CollectionAuthor(builder, plan, createAllocator("c"));
      author.markProperty("r", "key", { path: "key" });
      author.markProperty("r", "label", { path: "name" });
      author.markProperty("r", "amount", { path: "amount" });
      prices = collections.repeat("r", "r", "services");
      author.markProperty("d", "of", { path: "key" });
      author.markProperty("d", "date", { path: "date" });
      const run = builder.read("d")?.children[0] ?? "";
      author.markText({ run, from: 0, to: 7 }, { path: "name" });
      deliveries = collections.repeat("d", "d", "services");
      collections.setOrder(deliveries, { by: "key", descending: true });
      const [scope] = projectTemplate(builder.current(), plan).scopes;
      a = scope?.inputs.find(({ path }) => path === "services")?.items?.[0] ?? "";
      b = collections.insertItem([], "services", 1, {
        key: "B",
        name: "Service",
        amount: 3,
        date: "June",
      });
    },
    "m",
  );
  return { table: marked, a, b, prices, deliveries };
}
