# Matching templates against existing content

Try a known template on content that somebody already wrote. Codec reports where it
fits and which values would account for the content. Linking the content to the
template is a separate step. This guide extends
[template variables and linked uses](template-variables.md).

Run the complete examples with `node examples/template-matching.mjs` and, for tables and
optional parts, `node examples/template-rows.mjs` after `bun run build`.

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
`exhausted` names the limit, the definition and the position. `work` counts the explanations
compared and the steps spent. An empty result means
"no match" only when `exhausted` is absent. A mismatch names the template element
and the position that got furthest, and is a `structure`, `constraint` or `reference`
problem.

## Read a match

| Field           | Meaning                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------- |
| `start`, `end`  | The consumed content. Pass `end` as `at` to resume.                                         |
| `fit`           | `exact`, or `conflict` when the structure fits but the uses of an input disagree            |
| `inputs`        | Each input with its state, value and the content behind it                                  |
| `conditions`    | Each part that the template can leave out, whether it is shown and what its condition gives |
| `values`        | All known values as one object. A tool can take them directly, without any conversion.      |
| `missing`       | Needed inputs without a value, including unresolved ones                                    |
| `conflicts`     | The disagreeing uses, each with its own source                                              |
| `applicability` | Whether the region's condition and the caller's `requires` hold. Independent of the fit.    |
| `identities`    | Which source element corresponds to which template element                                  |

An input is in one of these states.

- `proposed`: recovered from ordinary content. It becomes an answer only when somebody
  accepts the conversion. It never becomes a default or a constant.
- `current`: an existing variable already holds this answer.
- `unresolved`: corresponds to an existing variable without an answer. `variables` names its
  path. No value is invented.
- `missing`: the content does not supply it, for example an absent optional property.
- `conflict`: its uses disagree. No value is chosen.
- `computed`: the template derives it from other inputs, so it needs no answer. Content that
  shows another result is a conflict.
- `pending`: the template derives it, but the content does not say what from.
- `ambiguous`: a collection whose places show items that nothing tells apart.

`requires` lists inputs a tool needs, with a type or contract. `facts` holds
values the host already knows, such as a voice for a speaker. An unknown requirement
leaves `applicability` `pending`. It is not treated as failed.

## Optional parts and alternatives

A template can contain [conditions](template-conditions.md),
[choices and computed values](template-choices.md). Matching compares the content with each
part both shown and left out, and then checks the conditions against the recovered values.

- The alternative that the content shows is the proposed selection. If two alternatives look the
  same, both matches are returned.
- A condition that compares an input with one value proposes that value. Its capture names
  the region instead of content.
- Any other condition only limits an unknown input. If a part is shown for amounts above 10,000 and
  the amount is not written anywhere, the condition is `pending`, `waitingFor` names the amount,
  and the amount is `missing`. No amount is invented.
- A part that contradicts the recovered values makes the match a `conflict`.
- If only a value of the document (`from: "document"`) stands against it, the match stays `exact`
  and `applicability` is `unsatisfied`.

At the end of a template, a last optional part that is shown may also be unrelated content. Both
readings are returned.

## Tables and other repeated content

A template with a `templateRepeat` fits any number of rows, also none, between its fixed content:

```js
const { items, state, unpaired } = match.inputs.find(({ path }) => path === "services");
```

The input of a collection lists its `items` in the order in which they would be stored. An item
has its own `inputs`, `values`, `missing` and `conditions`, and nested collections work the same way.
`places` says where each repetition shows the item. `match.values.services` is an ordered array of
plain objects, ready for a tool. `requires` and `missing` name a field of the items as
`services.amount`.

A row that does not fit ends the repetition. If the template has fixed content after it, there is
no match, and the mismatch names that row. Otherwise a new match can begin after the row. The
rows between the `end` of one match and the `start` of the next are not part of either, so a caller
sees what was not recognized.

A run is reported once with all its rows. Its shorter parts are not listed as further matches, but
different ways to divide the same words into items are.

### The same items in several places

When two repetitions show the same collection, their rows have to be paired. No key is needed.
Each place of an item carries the `evidence` for it:

| Evidence   | Why it is the same item                                                                 |
| ---------- | --------------------------------------------------------------------------------------- |
| `identity` | Both rows already show the same stored item                                             |
| `key`      | A field that names or refers to an element has the same key                             |
| `value`    | A field shown in both places has the same value                                         |
| `only`     | No other item is left                                                                   |
| `position` | The order agrees, and the definition lists the collection in `inOrder` to say it counts |

Rows that look alike stay `unpaired` with their `candidates`, and the collection is `ambiguous`. All
other rows keep their pairs. If the caller knows that both places use the same order, it can try
again with `inOrder: ["services"]`.

Places that show different rows, or show them in an order that the template would not give,
are a conflict. A repetition whose content is optional may leave items out. For those items its
condition counts as not met. A place without `orderBy` shows the stored order even if it leaves items
out, and a place with `orderBy` shows it among equal values. `items` follows both.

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
moved it. If the content or the template changed since the search, the call fails, even if both
changed alike and still fit. Search again and show the new match. The match keeps the searched
document as `source` for this comparison.

The guards apply the same check to edits that reach the authority first. A changed word or property,
a new property and something inserted between the matched rows all refuse the request. Edits outside
the match do not, with one exception: something added directly behind a match of a single
element or text run also refuses it, because its place beside the replacement could not be
settled. `expandUse` with `contentReads(table, schema, [use])` treats both sides this way. Without
guards, text that moves into an answer keeps a concurrent edit, and content inserted into the match
ends up beside the result.

The visible document, its references, existing answers and stated constraints have to
stay the same. Otherwise the call throws a `TemplateError` naming the elements,
and the builder must be discarded. This happens, for example, when

- the template fixes words that the document supplies through a variable,
- an input corresponds to two different variables,
- an element outside the match refers to a key inside it,
- the rows of a collection are not all paired,
- nothing says whether an optional part would be shown, or what a computed value comes from,
- a variable inside the match carries a constraint or default that nothing else states,
- moved content uses a variable whose name the template also uses, or
- the match crosses the boundary of a named or isolated region.

Elements get new identities in a linked use. `linkMatch` returns them as
`identities`, so a host can move its comments or selections.

`expandUse` does the reverse. It replaces one linked use with the content it shows,
under the same identities. Connected inputs stay variables. Other uses and the
region do not change. An unanswered input that is not connected has to be answered or
connected first.

### Items

Proposed items become a stored [collection](template-collections.md) of the new use or copy, with
one item for each row. Words move into the answers of their item and keep concurrent
edits. Without rows, an empty collection is stored.

If the content already comes from a collection with the same fields, that collection is connected, so
the template and the document share its items. New items cannot stay connected to single
variables of the document. Such a match is refused and names the variable.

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

The tests named T05 and T06 in `template-matching.test.ts`, `template-alternatives.test.ts`,
`template-repeated-matching.test.ts`, `template-conversion.test.ts` and
`template-item-conversion.test.ts` hold the evidence. `template-matching-generated.test.ts` and
`template-variants-generated.test.ts` fill random templates and check that the original values are
found again and that accepting a match changes nothing visible.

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
7. **Order alone does not pair rows.** Two lists that look the same could still mean different
   items. The caller has to say that the order counts. Everything else that pairs rows is visible as
   evidence.
8. **An item has to show something.** Otherwise any content would contain endless empty
   items. This also bounds the search by the length of the content.
9. **A missing part is evidence too.** If the approval note is absent, its condition does not hold.
   It limits the inputs but supplies a value only where exactly one is possible.
10. **A repetition or a linked use in the searched document is matched as a whole.** No position
    exists between two rows that one stored row produces, so a match cannot begin or end there.

## Limits

- An item that shows nothing anywhere leaves no trace, so it cannot be recovered. If one repetition
  shows the item and another leaves it out, it is found.
- Items cannot be sorted by a field that the content does not show. The match then lists the
  field as `missing`, and accepting it is refused if the order would change.
- A repetition in the searched document fits nothing until its collection is supplied.
- A match that waits for a value, such as an unknown amount in a condition, cannot be accepted yet,
  because the call takes no additional answers.
- Many short adjacent variables without fixed words between them can be divided in very many ways.
  The limits then stop the search and `exhausted` says so.
- The first difference ends a comparison. [Repairs](template-repair.md) look further and propose
  the changes that would make content fit, also for missing rows and contradicted conditions.
- A linked use cannot cross the border of an isolated region. Copy the match instead.
- Two adjacent text variables are not divided inside a word.
- Guards accept at most 1024 reads. `contentReads` returns one for each text run, two for each
  element and one for each gap between the matched rows, so convert large ranges in parts.
