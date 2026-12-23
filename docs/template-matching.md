# Matching templates against existing content

Try a known template on content that somebody already wrote. Codec reports where it
fits and which values would account for the content. Linking the content to the
template is a separate step. This guide extends
[template variables and linked uses](template-variables.md).

Run the complete example with `node examples/template-matching.mjs` after
`bun run build`.

## Find matches

```js
const definitions = [{ id: "payment", region: "r" }];
const { matches, mismatches, exhausted } = matchTemplates(table, schema, definitions, {
  within: "chapter-2",
});
```

`matchTemplates` writes nothing. A definition names a `templateRegion` of the searched
document, or of another document of the same format given as `table`. Without a
`region`, the template is that whole document and fits only a whole document.
The template's own answers play no part.

| Place                            | Search                                                                         |
| -------------------------------- | ------------------------------------------------------------------------------ |
| `{ at: { parent, index } }`      | One position between children. `offset` moves it into the text run at `index`. |
| `{ within: id }`                 | Every position inside an element, region or `ROOT_ID`                          |
| `{ within: id, from: 2, to: 5 }` | The same, limited to these children, for ranges that no element can wrap       |

Results come in document order, then in the order of the definitions. Nothing is
ranked. Overlapping matches and every way to divide the content are kept. A search
skips the region itself, its linked uses and content that a condition leaves out.

`maxMatches` (100) and `maxSteps` (100,000) bound the work. When one is reached,
`exhausted` names the limit, the definition and the position. An empty result means
"no match" only when `exhausted` is absent. A mismatch names the template element
and the position that got furthest, and is a `structure`, `constraint` or `reference`
problem.

## Read a match

| Field           | Meaning                                                                                  |
| --------------- | ---------------------------------------------------------------------------------------- |
| `start`, `end`  | The consumed content. Pass `end` as `at` to resume.                                      |
| `fit`           | `exact`, or `conflict` when the structure fits but the uses of an input disagree         |
| `inputs`        | Each input with its state, value and the content behind it                               |
| `values`        | All known values as one object. A tool can take them directly, without any conversion.   |
| `missing`       | Needed inputs without a value, including unresolved ones                                 |
| `conflicts`     | The disagreeing uses, each with its own source                                           |
| `applicability` | Whether the region's condition and the caller's `requires` hold. Independent of the fit. |
| `identities`    | Which source element corresponds to which template element                               |

An input is in one of these states.

- `proposed`: recovered from ordinary content. It becomes an answer only when somebody
  accepts the conversion. It never becomes a default or a constant.
- `current`: an existing variable already holds this answer.
- `unresolved`: corresponds to an existing variable without an answer. `variables` names its
  path. No value is invented.
- `missing`: the content does not supply it, for example an absent optional property.
- `conflict`: its uses disagree. No value is chosen.

`requires` lists inputs a tool needs, with a type or contract. `facts` holds
values the host already knows, such as a voice for a speaker. An unknown requirement
leaves `applicability` `pending`. It is not treated as failed.

## Link a match

```js
const reads = contentReads(table, schema, [...match.rows, match.definition.region]);
client.transact((builder) => linkMatch(builder, schema, newId, match), {
  policy: "example.link/1",
  guards: captureActionGuards(table, reads),
});
```

`linkMatch` replaces the content with a linked use of the region. Proposed values
become its answers. A corresponding variable becomes a connection, so its answer
stays where it was and later fills both places. Call it over a detached
`ChangeBuilder` to preview the result.

It first finds the match again in the current document. Unrelated edits may have
moved it. If the content or the template changed, the call fails. The guards apply the
same check to edits that reach the authority first. Without guards, text that moves
into an answer keeps a concurrent edit.

The visible document, its references, existing answers and stated constraints have to
stay the same. Otherwise the call throws a `TemplateError` naming the elements,
and the builder must be discarded. This happens, for example, when

- the template fixes words that the document supplies through a variable,
- an input corresponds to two different variables,
- an element outside the match refers to a key inside it,
- a variable inside the match carries a constraint or default that nothing else states,
- moved content uses a variable whose name the template also uses, or
- the match crosses the boundary of a named or isolated region.

Elements get new identities in a linked use. `linkMatch` returns them as
`identities`, so a host can move its comments or selections.

`expandUse` does the reverse. It replaces one linked use with the content it shows,
under the same identities. Connected inputs stay variables. Other uses and the
region do not change. An unanswered input that is not connected has to be answered or
connected first.

### Copy instead of link

`copyMatch` takes the same arguments and puts an [isolated copy](template-regions.md)
in place of the content. The region may then belong to another document. Proposed values
become answers of the copy, and the template's current answers are not carried over.
A copy cannot depend on variables around it. If an input corresponds to an existing
variable, the call is refused and names both ends of the connection.

### Link to a region of another document

`PinAuthor.addRegion(parent, reference)` stores a [pinned region](pinned-regions.md) in the
draft and returns its ID. Match with that ID and call `linkMatch` in the same
transaction. The content becomes a use of the pinned region in one undoable step.

## Decisions

The tests named T05 and T06 in `template-matching.test.ts`,
`template-matching-generated.test.ts` and `template-conversion.test.ts` hold the
evidence.

1. **Matching compares effective content.** Regions, answered variables and linked uses
   are read as they appear. This finds a template in partly marked content without
   flattening it. Each value still leads back to its stored element.
2. **An open variable does not match fixed words.** Its answer could be anything.
3. **Disagreement is a result, not a failure.** A caller sees both uses. When the
   same position also has a division without conflict, only that one is reported.
4. **Free ends follow words.** Where no fixed content says where a value or match
   ends, it ends at the edge of a word or number. "Pay 12.50" never yields 12, and
   "Overdue in 5 days" is not "due in 5 days". Two adjacent variables may also divide a
   number from its unit, as in "30px". Scripts written without spaces divide anywhere.
5. **Keys only have to correspond.** Domain keys declared inside the match may have
   other names if every reference follows. Other references have to be equal.
6. **Conversion verifies its result.** It compares both projections instead of trusting
   the match. An unforeseen case is refused and not written.

## Limits

- One exact template is compared at a time. Alternatives and repeated units, including a
  condition inside a template, follow in
  [#87](https://github.com/animanta/ml-collab-codec/issues/87). Such a template is refused.
- The first difference ends a comparison. [Repairs](template-repair.md) look further and propose
  the changes that would make content fit.
- A linked use cannot cross the border of an isolated region. Copy the match instead.
- Two adjacent text variables are not divided inside a word.
- Guards accept at most 1024 reads. `contentReads` returns one for each child list and
  property of the matched rows and the region, so convert large ranges in parts.
