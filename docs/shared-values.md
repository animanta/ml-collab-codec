# Shared values across documents

Let an input take its answer from another document, at a revision the author
chose. The other document stays the only owner of the answer. This guide extends
the [native template format](template-variables.md) and defines the pinned
reference that reuse across documents also uses.

Run the complete example with `node examples/shared-values.mjs` after `bun run build`.

## Stored format

```html
<letter id="l">
  <p id="p">Dear <templateVariable id="v" path="recipient" /></p>
  <templateOwner
    id="o"
    path="recipient"
    type="string"
    document="people/ada"
    epoch="2026"
    revision="7"
    field="name"
  />
</letter>
```

A `templateOwner` is a child of the document root or of a linked use, like an
answer. `path` is the local name of the input, so two documents can call one
shared value by different names. `type` records the owner's type. Untyped prose
takes it, and an incompatible use is refused with both sites even when nobody
can read the owner. The saved document never holds the shared value.

### Pinned reference

| Attribute  | Meaning                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------- |
| `document` | The host's identity for the source document                                                                   |
| `epoch`    | The history that numbers its revisions (`historyEpoch`)                                                       |
| `revision` | The exact revision in that history                                                                            |
| `node`     | A record or named region in it. Nested linked uses are written `outer/inner`. Absent for the document itself. |
| `field`    | Dotted path of one input. Present for an answer, absent for structure.                                        |

`PinnedReference` is the same data in TypeScript. For a shared value, a record
is the source document itself or one of its linked uses. References to
structure omit `field` and belong to
[#89](https://github.com/animanta/ml-collab-codec/issues/89).

## Resolve and project

1. `resolveOwners(table, lookup)` calls the host's `lookup` once for each
   reference stored in the document.
2. `projectTemplate(table, schema, owners)` uses the results. Each affected
   input lists its `owners` with the link, the reference, the record, its
   region and a status.

A shared input has the state `unavailable` when its value could not be used.
This differs from `unanswered`, where the owner was read and has no answer.
A local default never stands in for an unavailable value, and the projection is
not `complete`.

| Status        | Meaning                                                            |
| ------------- | ------------------------------------------------------------------ |
| `read`        | The owner was read                                                 |
| `unread`      | No lookup result was supplied, as when opening offline             |
| `denied`      | This reader may not see the answer                                 |
| `missing`     | The document, revision, record or field cannot be recovered        |
| `unreachable` | The owner did not respond. Try again later.                        |
| `elsewhere`   | The record shares the value from a third document. Link that one.  |
| `mismatch`    | The value breaks the contract here. `diagnostics` names the sites. |

## Link, advance and release

`OwnerAuthor` edits only the referring document. Pass the reference to
`resolveOwners` as a candidate first, because linking needs read access.

- `link(instance, path, reference)` replaces an equal local answer and refuses a
  different one. Clear that answer first.
- `selectRevision(link, { epoch, revision })` moves one link. Stage it over a
  detached `ChangeBuilder` and project to preview the changed value.
- `release(link, answer?)` ends sharing. A local copy of the value is stored only
  when the author passes one.

To change the shared value, use `TemplateAuthor.setAnswer` in the owner document
with the reported `instance` and `field`. `setAnswer` in the referring document is
refused. The two documents are separate transactions with separate undo.
`editsOnlyAnswers` does not count linking or selecting a revision as filling.

## What the host provides

Codec defines the reference, how a value enters the projection and the edits.
The host defines who may read what, and where revisions are kept.

- **Authorize every lookup** for the current reader before reading. A reference
  with a `field` asks for an answer. One without asks for structure. Permission
  for either does not imply the other. Return `denied` for unknown documents too
  if their existence is private.
- **Read on the owner's side.** `tableAtRevision(authority, reference)` restores a
  retained revision, and `readOwner(table, schema, reference)` extracts one field.
  Send only that result to the reader.
- **Keep pinned revisions.** Once an authority prunes a revision, `tableAtRevision`
  returns `undefined`. Pass a stored snapshot to `readOwner` instead. Codec keeps
  no list of documents that pin a revision.
- **Keep results with their reader.** `OwnerReads` hold answers. Do not store them
  in a document or share them between readers. Resolve again after access changes.
- **Report the latest revision** to people who may read it. Codec never looks for a
  newer one.

Admission does not contact the owner. `templateValidator` checks the link, its
recorded type and the local uses. It cannot check the value, so a direct edit can
create a `mismatch`, which readers see in the projection.

## Decisions

The tests named T01 and T02 in `template-owners.test.ts` hold the evidence.

1. **Exact revision.** The value stays the same until someone selects another
   revision. Two people who select different revisions at once conflict. The epoch
   is part of the reference because a restarted history reuses numbers.
2. **No stored value.** Anyone who can read the referring document could read a
   stored copy, whatever their access to the owner. The cost is that a shared
   value is unavailable offline.
3. **No owner check at admission.** Reading the owner there would join two
   documents in one transaction. A refusal could also reveal the value to an
   editor without access.
4. **One owner.** Linking a value that is itself shared is refused with
   `elsewhere`. Each reference then needs one access check, and cycles cannot form.
5. **The field separates the rights.** The host sees from the reference alone
   whether structure or an answer is requested.

## Limits

- Document content cannot be shared this way. It has no single JSON value.
- A shared value that is valid here can still break a rule across elements of the
  host schema, such as a missing reference target. The projection then fails
  with that diagnostic.
- An [isolated region](template-regions.md) accepts no link to another document.
  Isolation copies a readable value on request and is refused otherwise.
