# Pinned regions

Reuse a named region of another document as it was at one revision, with answers
of your own. This guide extends [template regions](template-regions.md) and uses the
[pinned reference](shared-values.md#pinned-reference) without a `field`.

Run the complete example with `node examples/pinned-regions.mjs` after `bun run build`.

## Stored format

```html
<agreement id="m">
  <templateUse id="u" region="s"><templateAnswer id="x" path="days" value="14" /></templateUse>
  <templatePin id="i" document="clauses" epoch="2026" revision="3" node="payment" digest="a340…">
    <templateRegion id="s" isolated="true">
      <p id="p">Due in <templateVariable id="v" path="days" type="integer" /> days</p>
    </templateRegion>
  </templatePin>
</agreement>
```

A `templatePin` holds one region of the document `clauses` and is not shown itself.
Ordinary [linked uses](template-variables.md) show it and own the answers, so
filling, connecting, conditions and [matching](template-matching.md) work as for any
region. Uses of the same revision share one pin. A pin is a child of the document
root or of the isolated region that contains its uses.

The pinned content is read-only. `digest` is a SHA-256 of the region without its IDs, and
admission refuses content that differs from it. The digest detects accidental
edits and lets a host compare the source. It is not a signature.

## Use a region

1. `resolveStructures(table, lookup, candidates)` calls the host's `lookup` once for each
   pinned reference, stored or proposed.
2. `new PinAuthor(builder, schema, newId, reads).insertUse(parent, index, reference)`
   stores the region and adds a use without answers. Fill it with `TemplateAuthor.setAnswer`.
3. `selectRevision(use, { epoch, revision })` moves one use to another revision. Its ID,
   answers and connections stay, and other uses do not follow. Stage it over a detached
   `ChangeBuilder` and compare with `previewTemplateImpact`.

`addRegion(parent, reference)` stores a region without a use, to
[match and link existing content](template-matching.md#link-to-a-region-of-another-document).

An answer that breaks the selected revision's contract is refused. One whose input is gone
stays and is reported as `unused`. Each edit is one undoable step.

`projectTemplate` needs no lookup. `listPins(table, reads)` reports each pin with its
reference, digest, uses and a status:

| Status                             | Meaning                                                           |
| ---------------------------------- | ----------------------------------------------------------------- |
| `unread`                           | No lookup result was supplied, as when opening offline            |
| `verified`                         | The source still has this content at the pinned revision          |
| `altered`                          | The source returned different content for the same revision       |
| `denied`, `missing`, `unreachable` | As for [shared values](shared-values.md#resolve-and-project)      |
| `elsewhere`                        | The region is pinned from a third document. Reference that one.   |
| `refused`                          | The region cannot stand alone. `diagnostics` of the read say why. |

To change the content locally, copy the pinned region with `TemplateAuthor.copyRegion`.
The copy has no link to its source.

## What the host provides

Serve the lookup where the source is stored. Authorize the reader for the region, restore the
revision with `tableAtRevision` and return only the result of
`readStructure(table, schema, reference)`. Permission for a region does not imply
permission for its answers. As with shared values, Codec never looks for newer
revisions and keeps no list of documents that use a region.

Everyone who can read the referring document can read the pinned content. Revoking
access to the source does not remove it. If a region is too private for that, share
single [values](shared-values.md) or do not share it.

## What leaves the source

| In the region                                                                     | In the pinned content                                                                  |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Fixed content, conditions, contracts                                              | Kept                                                                                   |
| A `default`                                                                       | Kept. Each use can override it.                                                        |
| A `const`                                                                         | Kept. No use can change it.                                                            |
| An answer, or a link to a shared value                                            | Removed. The input is unanswered.                                                      |
| A [choice or computed value](template-choices.md)                                 | Kept, and works on the answers of each use. A value computed outside becomes an input. |
| A [repetition](template-collections.md)                                           | Kept without its items. Each use supplies its own collection.                          |
| A variable that is also used outside                                              | An input of its own, with the contract inferred at the source                          |
| Inputs of a linked use `u` inside the region, unless connected, fixed or computed | Inputs named `u.days` and so on                                                        |
| A linked use of a pinned region                                                   | Kept with its own pin                                                                  |
| A reference, binding or linked use that depends on something outside              | Refused with status `refused`, naming only the region's sites                          |

## Decisions

Tests named T02 in `template-pins.test.ts` and `template-pin-structure.test.ts` hold the evidence.

1. **Content is stored, answers are not.** The document must open offline and after its
   source is deleted. A shared value makes the opposite choice, because it is an answer.
2. **Only `const` is a fixed decision.** An answer given inside the source, also to a nested
   linked use, may be private and is never turned into a constant or a default.
   Fix it at the source to make it part of the structure.
3. **Nested inputs take the ID of their use.** Otherwise nobody could answer them. The name
   does not depend on other inputs, so it stays the same in later revisions.
4. **Native elements and ordinary linked uses.** The pinned content needs no second
   evaluator, and it reads like the rest of the document.
5. **One use advances at a time**, as with shared values. A pin without uses is removed when
   its last use advances. It stays when the last use is deleted.
6. **No region inside itself.** A region that contains an earlier revision of itself, directly or
   through other documents, is refused as a source. Exact revisions always end, but each
   round would nest one more copy.

## Limits

- An [isolated region](template-regions.md) inside the source is accepted only if all its inputs
  are fixed. No use could answer the others.
- Elements shown by a use get new IDs when it advances to another revision, or when a region
  around it is isolated while other uses share its pin.
- Both documents need the same host format.
