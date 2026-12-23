# Template variables and linked uses

Mark a value in an ordinary document as a variable, reuse a region of the same
document, and preview either change before accepting it. This guide defines the
native format chosen for the [document-derived templates](design/document-derived-templates.md).
[Conditions and exact decimals](template-conditions.md) extend it, and
[matching](template-matching.md) finds a template in existing content. [Collections](template-collections.md)
repeat content for ordered items. See the
[implementation inventory](../PLANS.md#document-derived-templates) for the remaining work.

## Set up a host format

`defineTemplateSchema` takes the host's own schema definition and returns two
profiles. Use `stored` to parse, edit and save. `host` is the unchanged host
schema, and every projection has to satisfy it. Containers with an
`allowedTags` list also accept variables, regions and linked uses in `stored`.

Install `templateValidator(schema)` as an authority validator beside the
`stored` schema. Run the complete example with `node examples/template-variables.mjs`
after `bun run build`.

## Stored format

```html
<agreement id="a">
  <templateRegion id="r" name="payment">
    <p id="p">Due in <templateVariable id="v" path="terms.days" /> days</p>
    <deadline id="d" />
    <templateBinding id="b" element="d" property="days" path="terms.days" />
  </templateRegion>
  <templateUse id="u" region="r">
    <templateAnswer id="x" path="terms.days" value="45" />
  </templateUse>
  <templateAnswer id="y" path="terms.days" value="30" />
</agreement>
```

| Element              | Meaning                                                                                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `templateVariable`   | Shows the answer at `path` as text. With `type="content"` it shows document nodes.                                                                                       |
| `templateBinding`    | Supplies one `property` of the `element` with that ID. The element itself holds no value.                                                                                |
| `templateAnswer`     | The only stored copy of an answer. It is a child of the document root, a linked use or an isolated region.                                                               |
| `templateRegion`     | Names a range of siblings. It changes no binding unless it is [isolated](template-regions.md). A `when` [condition](template-conditions.md) decides whether it is shown. |
| `templateUse`        | Repeats a region of the same document with its own answers.                                                                                                              |
| `templateConnection` | Lets the input `path` of a linked use share the variable `to` of the enclosing scope, answered or not.                                                                   |
| `templateChoice`     | Holds regions as alternatives, each named by its `option`. See [choices](template-choices.md).                                                                           |
| `templateComputed`   | Derives the input at `path` from other inputs. See [computed values](template-choices.md#compute-a-value).                                                               |
| `templateOwner`      | Takes the input `path` from another document at an exact revision. See [shared values](shared-values.md).                                                                |
| `templatePin`        | Holds a region of another document at an exact revision, without answers. See [pinned regions](pinned-regions.md).                                                       |

An answer uses one carrier: child text for a string, child nodes for content,
`value` for a number or boolean, and `data` for an array or object.

Variables and bindings accept `type` and a `contract` with further JSON Schema
facts. A `default` in a contract stays overridable. A `const` is fixed, and a
different answer is refused. Neither is ever derived from a current answer.

## Author, fill and preview

`TemplateAuthor` compiles each edit into ordinary reversible changes. Call it
inside `client.transact` for one undoable step. Call it over a detached
`ChangeBuilder` to preview, then discard the builder or repeat the call on the client.

`projectTemplate(table, schema)` returns the projected document and, for the
document and each linked use, the inputs with their contract, sites, state and
value. An unanswered variable stays in the projected content as a
`templateVariable` node so that a host can show a placeholder. `complete` is
false while a needed answer is missing or a condition is pending. `previewTemplateImpact` compares
linked uses before and after a source edit.

`editsOnlyAnswers(changes, table)` recognizes a request that only fills. Use it
in `authorize` for people who may fill a template but not edit it.

Projected IDs inside a linked use start with the ID of that use, for example
`u/p`. Domain keys declared inside the region follow the same rule, and
references to them stay inside the repeated copy.

## Rename a path

`planTemplateRename(table, schema, "terms.days", "period")` renames the last
segment of a path. It covers every variable, binding, contract, answer and
connection that shares the path, every condition that reads it, including linked uses of a renamed region and
members stored inside an object answer. Submit the plan with
[`submitSemanticPlan`](guarded-actions.md) for one undoable step.

The path belongs to the document scope. To rename an input that exists only in
a linked use, rename it in the source region. The plan is refused when the new
path exists, when the host schema names the member, or when a connection shares
the containing object. A link to another document keeps its reference and only its
local path moves. A concurrent edit that adds or changes a use or answer
of either path makes the request stale. In a restricted view the request is
refused if a hidden element uses either path.

Pass the ID of an [isolated region](template-regions.md) as the last argument to
rename one of its own paths, or the ID of a repetition to rename a
[field of its items](template-collections.md#rename-a-field).

## Admission cost

`templateValidator` keeps the evaluation of the last accepted document. An edit
of ordinary content outside regions, answers and bound elements needs no
projection. Filling an answer evaluates the filled scope, the linked uses
connected to it and the scopes that contain them. A new value for an input that
a condition reads can show or hide a region, so it is not such a fill. Every other edit, and every
edit the quick path cannot accept, gets the complete projection, which also
writes the diagnostic. Random edits check that both paths decide alike.

`projectTemplate` always projects the whole document. Call it when the host
needs the projected content, not to validate an edit.

## Provider output

Provider schemas for whole documents list a required property as optional when a binding could
supply it, because these schemas cannot express the condition. `localOnly`
names each such property. Decoding still refuses a missing property unless a
binding in the same output supplies it.

## Format decisions

The T01 example was tried in both authoring orders on prose and on childless
rows before these rules were settled. Tests named T01 and T03 hold the evidence.

1. **Type.** Uses merge their contracts. A binding contributes the host
   property's schema without its default. Prose contributes nothing. A path is
   text only when no use supplies a type. This keeps both orders equivalent,
   and a later binding can type an existing prose answer without rewriting it.
   The text must convert to the type and back unchanged, so "30" is accepted
   as an integer while "030" and "thirty" are reported with both sites.
2. **Answer.** A number is one atomic `value`. The prototype showed why: when
   two people replaced the text "30" with "45" and "60" at once, character
   merging produced "4560", a valid but wrong integer. The same holds for text with a
   fixed form: an exact decimal, or a contract with `enum`, `const`, `pattern` or
   any other fact beyond a length. `setAnswer` replaces such a text as a whole, and a second
   person who enters a different value meanwhile gets a conflict. Prose answers remain
   text runs and keep concurrent edits. Selected words move into the answer
   with their run, so an edit made meanwhile is kept.
3. **Connected inputs.** A connection is stored without needing an answer.
   Contracts flow outward through it, so an untyped outer variable gains the
   region's type. Undoing the connection keeps answers in the enclosing scope.
4. **Properties.** The host schema stays as it is. The binding component
   declares [`suppliesProperty`](schemas.md), and validation excuses exactly the
   named property of the named node. Removing the binding restores the
   requirement. A binding belongs to the scope that contains its element,
   wherever the binding itself is stored. This covers childless elements and
   lets a region carry its bindings.
5. **Removal.** Deleting the last use of a path keeps its answer and reports it
   as `unused`. A region with linked uses cannot be deleted. Delete the uses
   first. A binding whose element was deleted is reported as `detached`
   and works again if the deletion is undone.

Two people who answer an empty path for the first time at the same moment
create two answers. The second request is refused with the path and both rows.

## Extension points

Later constructs keep these rules. A [collection item](template-collections.md) is another owner of
answers beside the document root, a linked use and an isolated region. Conditions and computed
values read paths of the enclosing scopes. A [shared owner](shared-values.md) in
another document supplies answers through a link, not through a second copy.

## Limits

- Restricted views do not yet hide an answer while showing its uses.
- A JSON number that does not survive conversion, such as "12.50", is reported. Use an
  [exact decimal](template-conditions.md#exact-decimals) to keep the digits.
