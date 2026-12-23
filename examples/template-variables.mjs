import assert from "node:assert/strict";
import {
  ChangeBuilder,
  ROOT_ID,
  TemplateAuthor,
  createAllocator,
  defineTemplateSchema,
  fromTable,
  parseDocument,
  previewTemplateImpact,
  projectTemplate,
  serializeDocument,
  toTable,
} from "ml-collab-codec";
import { component, object, value } from "./lib/composition.mjs";

// The host declares its ordinary format. `days` is required and the element has no children.
const schema = defineTemplateSchema({
  id: "agreement",
  version: "1",
  rootTag: "agreement",
  components: {
    agreement: component(object(), ["p", "deadline"]),
    p: { ...component(object()), content: { mode: "mixed" } },
    deadline: component(object({ days: { type: "integer", minimum: 0 } })),
  },
});
const { stored, host } = schema;
const open = (source) => toTable(value(parseDocument(source, stored)), createAllocator());
const save = (table) => serializeDocument(fromTable(table, stored.id, stored.version), stored);
const show = (table) =>
  serializeDocument(
    { schemaId: host.id, schemaVersion: host.version, root: projectTemplate(table, schema).root },
    host,
  );

let previews = 0;
const newId = createAllocator("template-");
/** Stage edits without publishing them. A live client passes the same calls to `transact`. */
function stage(table, edit) {
  const builder = new ChangeBuilder(table, { replica: "example", seq: ++previews });
  edit(new TemplateAuthor(builder, schema, newId), builder);
  return builder.current();
}

const source =
  '<agreement id="a"><p id="p">Due in 30 days</p><deadline id="d" days="30" /></agreement>';
const plain = open(source);
const run = plain.get("p").children[0];
const marked = stage(plain, (author) => {
  author.markText({ run, from: 7, to: 9 }, { path: "terms.days" });
  author.markProperty("d", "days", { path: "terms.days" });
});
assert.equal(show(marked), source);
const [document] = projectTemplate(marked, schema).scopes;
assert.deepEqual(
  document.inputs.map(({ path, state, value, contract }) => [path, state, value, contract.type]),
  [["terms.days", "answered", 30, "integer"]],
);

let use;
const reused = stage(marked, (author) => {
  use = author.insertUse(ROOT_ID, 1, author.nameRegion("p", "d", "payment"));
});
assert.equal(projectTemplate(reused, schema).scopes[1].inputs[0].state, "unanswered");
const filled = open(save(stage(reused, (author) => author.setAnswer([use], "terms.days", 45))));
assert.ok(show(filled).includes(`<p id="${use}/p">Due in 45 days</p>`));

const lead = filled.get("p").children[0];
const edited = stage(filled, (_author, builder) => builder.textReplace(lead, 0, 3, "Payable"));
assert.deepEqual(previewTemplateImpact(filled, edited, schema), [
  { instance: [use], change: "changed" },
]);
assert.ok(show(edited).includes(`<p id="${use}/p">Payable in 45 days</p>`));
console.log(save(edited));
console.log("NATIVE_TEMPLATES_OK");
