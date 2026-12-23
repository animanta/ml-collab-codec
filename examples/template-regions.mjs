import assert from "node:assert/strict";
import {
  ChangeBuilder,
  ROOT_ID,
  TemplateAuthor,
  TemplateError,
  createAllocator,
  defineTemplateSchema,
  fromTable,
  parseDocument,
  projectTemplate,
  serializeDocument,
  toTable,
} from "ml-collab-codec";
import { component, object, value } from "./lib/composition.mjs";

// Rows refer to each other by a domain key, which has to stay unique in every document.
const text = { type: "string" };
const schema = defineTemplateSchema({
  id: "plan",
  version: "1",
  rootTag: "plan",
  components: {
    plan: component(object(), ["note", "step"]),
    note: { ...component(object()), content: { mode: "mixed" } },
    step: component({
      type: "object",
      properties: {
        key: { ...text, "x-reference": "definition" },
        after: { ...text, "x-reference": "reference" },
        days: { type: "integer", minimum: 0 },
      },
      required: ["days"],
      additionalProperties: false,
    }),
  },
});
const { stored } = schema;
const open = (source) => toTable(value(parseDocument(source, stored)), createAllocator());
const save = (table) => serializeDocument(fromTable(table, stored.id, stored.version), stored);

let previews = 0;
const newId = createAllocator("region-");
function stage(table, edit) {
  const builder = new ChangeBuilder(table, { replica: "example", seq: ++previews });
  edit(new TemplateAuthor(builder, schema, newId));
  return builder.current();
}
const input = (table, instance, path) =>
  projectTemplate(table, schema)
    .scopes.find((scope) => scope.instance.join() === instance.join())
    .inputs.find((candidate) => candidate.path === path);

const plain = open(
  '<plan id="s"><step id="draft" key="draft" days="5" /><step id="check" after="draft" days="2" /><note id="n">Allow 5 days</note></plan>',
);
let region;
const source = stage(plain, (author) => {
  author.markProperty("draft", "days", { path: "days" });
  author.markProperty("check", "days", { path: "review" });
  author.markText({ run: plain.get("n").children[0], from: 6, to: 7 }, { path: "days" });
  author.setAnswer([], "review", undefined);
  region = author.nameRegion("draft", "check", "writing");
});

// The note outside shares `days`, so isolation reports it instead of cutting the link.
assert.throws(
  () => stage(source, (author) => author.isolateRegion(region)),
  (error) =>
    error instanceof TemplateError && error.diagnostics.every(({ path }) => path === "days"),
);
const sealed = open(
  save(stage(source, (author) => author.isolateRegion(region, { localize: ["days"] }))),
);

// Import it twice into a document that already uses the same path and the same key.
const target = open(
  '<plan id="t"><step id="draft" key="draft" days="9" /><note id="m">Within <templateVariable id="v" path="days" /></note><templateAnswer id="a" path="days">9</templateAnswer></plan>',
);
let copies;
const imported = stage(target, (author) => {
  copies = [2, 3].map((index) => author.copyRegion(sealed, region, ROOT_ID, index));
});
const [first, second] = copies;
const edited = open(save(stage(imported, (author) => author.setAnswer([first], "days", 7))));
assert.equal(input(edited, [first], "days").value, 7);
assert.equal(input(edited, [second], "days").value, 5);
assert.equal(input(edited, [], "days").value, "9");
assert.equal(input(edited, [second], "review").state, "unanswered");
for (const { content } of projectTemplate(edited, schema).scopes.slice(1)) {
  const [draft, check] = content;
  assert.notEqual(draft.props.key, "draft");
  assert.equal(check.props.after, draft.props.key);
}
console.log(save(edited));
console.log("TEMPLATE_REGIONS_OK");
