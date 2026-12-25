# Template variables and linked uses

Mark a value in an ordinary document as a variable, reuse a region of the same
document, and preview either change before accepting it. This guide describes the
current package. The [proposed authoring language](design/template-language.md)
uses different syntax and awaits implementation.
[Conditions and exact decimals](template-conditions.md) extend it, and
[matching](template-matching.md) finds a template in existing content. [Collections](template-collections.md)
repeat content for ordered items. See the
[implementation inventory](../PLANS.md#document-derived-templates) for the remaining work.

## Start with one value

An ordinary document is already a template root. To make a number in a
sentence editable, mark it where it appears. This is a complete stored
document for the agreement schema below.

```html
<agreement id="a">
  <p id="p">Due in <templateVariable id="v" path="terms.days" type="integer" /> days</p>
  <templateAnswer id="y" path="terms.days" value="30" />
</agreement>
```

The reader sees **Due in 30 days**. The variable says where to display
`terms.days`. The answer records the current value of that input. The link
between them is the path in its owning scope. The IDs identify individual
elements. Ten uses of this path in the same scope share one value. An input
can have no answer, for example while filling is in progress. Capturing 30
does not make it a default or a fixed constraint.

For a string, put the text inside the answer, as in
`<templateAnswer id="a1" path="line">Can you see me?</templateAnswer>`.
Whitespace inside that text belongs to the value. To make an existing phrase
a variable programmatically, call `TemplateAuthor.markText` once. It creates
the variable and retains the selected text as the answer in the same edit.

Use a region only when you want to identify a range, reuse it, or govern it
with a condition. **A normal region appears in the document. A linked use
adds another appearance.** To fill just the original, supply its answer
in the document scope and omit the linked use.

## Set up a host format

`defineTemplateSchema` takes the host's own schema definition and returns two
profiles. Use `stored` to parse, edit and save. `host` is the unchanged host
schema, and every projection has to satisfy it. Containers with an
`allowedTags` list also accept variables, regions and linked uses in `stored`.

Install `templateValidator(schema)` as an authority validator beside the
`stored` schema. Run the complete example with `node examples/template-variables.mjs`
after `bun run build`.

## Stored format

### One clause, two appearances

Here the same number appears both in prose and in the required integer
property `deadline.days`. A childless deadline cannot contain a variable.
The nearby `templateBinding` names its target by ID and supplies that property
from the same path. The host property gives the path its integer type.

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

The projected document has four elements inside the agreement. Insignificant
indentation is omitted here.

```html
<agreement id="a">
  <p id="p">Due in 30 days</p>
  <deadline id="d" days="30" />
  <p id="u/p">Due in 45 days</p>
  <deadline id="u/d" days="45" />
</agreement>
```

- Region `r` groups the original paragraph and deadline. Both read the
  document's answer `y` (30). Naming a region creates no new value scope.
- Use `u` follows the structure of `r`. Its own answer `x` (45) supplies both
  the repeated text and property. Removing `y` leaves the original unanswered.
- To share the document's value instead, **replace** `x` inside `u` with
  `<templateConnection id="x" path="terms.days" to="terms.days" />`.
  The left path belongs to the use, the right to its enclosing scope. Both
  clauses now show 30 and follow later edits together, even if connected
  before the first value is supplied.

A document can contain several regions. The reference selects exactly one
by ID. Display names may repeat. Duplicate IDs are invalid and an unresolved
region reference fails projection. A use accepts answers, connections, external
owners and collections. Additional paragraphs or other structural overrides
are invalid. Edit the source to change every linked appearance, or make an
[independent copy](template-regions.md) to change just one. An answer for an
unused path adds no visible content.

## Which element do I need?

Use the first two elements below for ordinary text. Choose the others only
when the relationship calls for them.

| Element              | Meaning                                                                                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `templateVariable`   | Shows the answer at `path` as text. With `type="content"` it shows document nodes.                                                                                       |
| `templateAnswer`     | Stores a current input value on the document root, linked use, isolated region or collection item that owns it.                                                          |
| `templateBinding`    | Reads a path into one property of the target element. Its other properties stay on that element.                                                                         |
| `templateRegion`     | Names a range of siblings. It changes no binding unless it is [isolated](template-regions.md). A `when` [condition](template-conditions.md) decides whether it is shown. |
| `templateUse`        | Adds an appearance of a region with its own inputs. It can also use a pinned region.                                                                                     |
| `templateConnection` | Lets the input `path` of a linked use share the variable `to` of the enclosing scope, answered or not.                                                                   |
| `templateChoice`     | Holds regions as alternatives, each named by its `option`. See [choices](template-choices.md).                                                                           |
| `templateComputed`   | Derives the input at `path` from other inputs. See [computed values](template-choices.md#compute-a-value).                                                               |
| `templateOwner`      | Reads a [shared value](shared-values.md) from another document at an exact revision.                                                                                     |
| `templatePin`        | Stores a [snapshot of structure](pinned-regions.md) without source answers. The pin itself is invisible. A use displays it with local values.                            |

An answer uses one carrier: child text for a string, child nodes for content,
`value` for a number or boolean, and `data` for an array or object.

Variables and bindings accept `type` and a `contract` with further JSON Schema
facts. A `default` in a contract stays overridable. A `const` is fixed, and a
different answer is refused. Neither is ever derived from a current answer.

### When JSON appears

The tagged serializer uses inert `application/json` blocks for structured
properties. These include a variable’s schema constraints (`contract`), a
region’s condition (`when`), a calculation (`expression`) and an object or
array supplied as one answer (`data`). Even a simple predicate uses this
encoding today. Codec evaluates the declared operators. It never executes
the block as JavaScript. Neither agreement example requires a JSON block.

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
