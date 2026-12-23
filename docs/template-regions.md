# Isolated, copied and moved regions

Give a named region its own answers, then move it or copy it into any document
of the same format. This guide extends the [native template format](template-variables.md).

Run the complete example with `node examples/template-regions.mjs` after `bun run build`.

## Stored format

```html
<agreement id="a">
  <templateRegion id="r" name="payment" isolated="true">
    <p id="p">Due in <templateVariable id="v" path="terms.days" /> days</p>
    <templateAnswer id="x" path="terms.days" value="45" />
  </templateRegion>
  <p id="q">Remember <templateVariable id="w" path="terms.days" /></p>
  <templateAnswer id="y" path="terms.days" value="30" />
</agreement>
```

A region only names a range of siblings until it has `isolated="true"`. An
isolated region owns answers, like the document root and a linked use. Its
answers are its direct children. The two paths above are spelled alike and
share nothing.

`projectTemplate` lists an isolated region among its `scopes`. Use its
`instance` with `TemplateAuthor.setAnswer`. The region is shown in place, so
its projected IDs and keys stay as stored. A linked use of an isolated region
starts without answers, as any other linked use does.

The region's own [condition](template-conditions.md) and every condition inside
it read the region's inputs. `from: "document"` stops at the region, which
stands in for the document. A condition therefore means the same in every copy.

## Isolate

`isolateRegion(region)` leaves the visible document unchanged or throws a
`TemplateError` that lists everything crossing the border:

| Crossing                                                                                        | How to resolve it                                                   |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| A path also used outside, also by a condition, or supplied by a linked use, connection or owner | List it in `localize`, or cancel. The diagnostics carry the `path`. |
| A linked use whose source is on the other side                                                  | Include the source in the region, or replace the use with a copy    |
| A host reference (`x-reference`) whose definition is on the other side                          | Change the reference, or choose a different region                  |
| A [shared value](shared-values.md) attached to a linked use inside the region                   | Release the link first, with a local answer if needed               |

`isolateRegion(region, { localize: ["terms.days"] })` copies the current answer
into the region and leaves the original outside. An unanswered input stays
unanswered on both sides. An answer that only the region uses moves in without
a choice, because nothing else loses it. Listing an object path covers its members.

A linked use of a [pinned region](pinned-regions.md) brings its pin along. If uses on
both sides share the pin, the isolated region gets one of its own.

After isolation, admission refuses any edit that creates a crossing.

## Copy

`copyRegion(source, region, parent, index, { localize })` inserts an isolated
copy into the author's document. `source` is a table of this or another
document, so a saved file is enough. The source is never modified.

- Every element gets a fresh ID and every domain key a fresh key. References
  among them follow, including keys held in answers, defaults, fixed values and
  conditions.
- Partial answers, contracts, conditions, linked uses and their connections are kept.
- A region that is not isolated must satisfy the rules above for what it
  depends on. References from outside to the source stay with the source.

## Move

`moveRegion(region, parent, index)` keeps all identities and answers. A region
that is not isolated can move only within its own scope. Elsewhere its paths
would silently meet other answers.

## Decisions

Tests named T02 in `template-regions.test.ts` and `template-isolation.test.ts`
hold the evidence.

1. **Answers inside the region.** The region then moves, saves and deletes as
   one unit, and a copy needs no other document.
2. **Both sides keep the contract.** Prose inside may owe its integer type to a
   property outside, or the reverse. Localizing records the merged contract on
   one variable or binding of each side. If only a linked use carries the input,
   isolation is refused, because no element there could hold the contract.
3. **Linked uses follow the border.** If a linked use fills an input of the
   region with its own answer, isolation reports the use. After localizing, the
   use shows the region's answer and its old one is reported as `unused`.
4. **Removing a source.** Deleting an isolated region deletes its answers with
   it, and undo restores both. Copies and outside answers are unaffected. A
   region with linked uses still cannot be deleted before them. Compare the
   effect first with `previewTemplateImpact`. Deleting an element that supplied
   a type leaves the answer to the remaining uses, which then read it as text.
5. **Undo.** Undoing isolation is refused if someone has since changed an
   answer inside. The region stays isolated and the answer is kept.
6. **No links to other documents.** A shared value inside an isolated region
   would make its copies depend on the owner. Localizing copies the value when
   it can be read and is refused otherwise.

## Limits

- A region inside the answer of a linked use cannot be isolated while a condition in it
  uses `from: "document"`. Connect the input to the linked use instead.
- Content that contains variables of its own cannot be localized.
- A person who answers a private input outside while another isolates the region
  leaves that answer outside, reported as `unused`.
- Removing isolation has no operation. Paths inside could meet other answers.
