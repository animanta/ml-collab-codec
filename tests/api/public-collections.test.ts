import { expect, test } from "bun:test";
import {
  ChangeBuilder,
  CollectionAuthor,
  ROOT_ID,
  TemplateAuthor,
  createAllocator,
  defineTemplateSchema,
  parseDocument,
  projectTemplate,
  toTable,
} from "../../src/index.ts";
import type { CollectionAddress, ItemOrder, RepeatOptions } from "../../src/index.ts";

test("Public collection types address items and their order", () => {
  const schema = defineTemplateSchema({
    id: "note",
    version: "1",
    rootTag: "note",
    components: {
      note: { identity: "stable", props: { type: "object" }, content: { mode: "mixed" } },
    },
  });
  const parsed = parseDocument('<note id="n">Ada</note>', schema.stored);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
  const table = toTable(parsed.value, createAllocator());
  const builder = new ChangeBuilder(table, { replica: "r", seq: 1 });
  const ids = createAllocator("n");
  const run = table.get(ROOT_ID)?.children[0] ?? "";
  new TemplateAuthor(builder, schema, ids).markText({ run, from: 0, to: 3 }, { path: "name" });
  const collections = new CollectionAuthor(builder, schema, ids);
  const variable = builder.read(ROOT_ID)?.children.find((id) => builder.read(id)?.tag !== "#text");
  const options: RepeatOptions = { shared: [] };
  const repeat = collections.repeat(variable ?? "", variable ?? "", "people", options);
  const order: ItemOrder = { by: "name", descending: true };
  collections.setOrder(repeat, order);
  const people: CollectionAddress = { instance: [], path: "people" };
  const item = collections.insertItem(people.instance, people.path, 1, { name: "Bo" });
  const projection = projectTemplate(builder.current(), schema);
  expect(projection.root.content).toEqual(["BoAda"]);
  expect(projection.scopes[0]?.inputs[0]?.items?.[1]).toBe(item);
  expect(projection.scopes[2]).toMatchObject({ instance: [item], collection: "people" });
});
