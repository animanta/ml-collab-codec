# Repairing content that almost fits a template

Find content that differs from a template in a few places, and decide about each
difference. This guide extends [matching](template-matching.md), which covers content
that already fits.

Run the complete example with `node examples/template-repair.mjs` after
`bun run build`.

## Find repairs

```js
const { repairs, exhausted } = proposeRepairs(table, schema, definitions, { within: ROOT_ID });
```

`proposeRepairs` writes nothing. It takes the definitions and places of `matchTemplates`.
For “Payment is expected within 30 days” and a template that says “due”, it returns two
separate things:

- `steps`, the visible changes. Here there is one, which replaces “expected” with “due”.
- `inputs`, `values`, `missing`, `conflicts` and `applicability`, the semantic side, as in a
  [match](template-matching.md#read-a-match). Here `days` is `proposed` with the value 30.

| Step        | Change                                                                       |
| ----------- | ---------------------------------------------------------------------------- |
| `wording`   | Replaces, adds or removes words of the fixed text                            |
| `missing`   | Adds an element, an optional part or a row, such as a signature              |
| `extra`     | Removes something the template has no place for, such as a stage direction   |
| `value`     | Writes the value of an input that is absent or unreadable here               |
| `property`  | Changes a property that the template fixes                                   |
| `reference` | Reports a reference to another element than in the template. Always blocked. |

Each step names the template element (`template`), its position (`at`), the content it
affects (`parts`) and what it `removes` and `adds`. `difference` is the weight of all
changes relative to the fixed content that the template shows here.

A step with a `blocker` cannot be accepted. The blocker names the elements and the reason,
for example a word that is somebody's answer, or a row that another row refers to. The
other steps stay available.

`needs` lists inputs without a known value. For a step inside a repeated item, `item` gives the position of
the item, and `needs` puts the path of the collection in front, as in `services.month`.

`tolerance` (0.5) is the largest `difference` to consider. `maxRepairs` (20) and `maxSteps`
(300,000) bound the work. `exhausted` names the limit and the position where the search
stopped. No repair and no `exhausted` means that nothing comes close enough. `work` counts the
explanations compared and the steps spent. [Measurements](../reports/template-search.md) show both for tables
of up to 1,000 rows.

## Optional parts, alternatives and rows

A repair follows the [optional parts, alternatives and repeated rows](template-matching.md#optional-parts-and-alternatives)
of a template. The result has to agree with itself, so a contradiction can call for a repair even
where the words fit.

| Content                                               | Repair                                                                    |
| ----------------------------------------------------- | ------------------------------------------------------------------------- |
| An amount above the limit, but no approval paragraph  | Adds the paragraph                                                        |
| An amount below the limit with an approval paragraph  | Removes the paragraph                                                     |
| An approval paragraph with a wrong word and no amount | Corrects the word. The amount stays `missing` and its condition `pending` |
| None of the alternatives of a choice                  | One repair for each alternative                                           |
| “Pay by bank” followed by the card alternative        | Exchanges the alternative                                                 |
| A price without a delivery in the schedule            | Adds the delivery at its place and asks for the month                     |
| A damaged row                                         | Changes the row. It keeps its pair in the other place.                    |

Values that the document states are never changed to satisfy a condition. If two places
disagree about an item, or if nothing says which item a place lacks, there is no repair, and
`matchTemplates` reports the conflict or the ambiguity.

For a row that is missing in one place, the other place supplies what both show. Give the rest
for the step:

```js
repairMatch(builder, schema, newId, repair, { items: { 1: { month: "2027-05" } } });
```

The key is the `id` of the step, and the fields are those of the item. `node examples/template-rows.mjs`
runs this case.

## Accept all, some or none

```js
const reads = contentReads(table, schema, [...repair.rows, repair.definition.region]);
client.transact(
  (builder) => {
    const { matches, repairs } = repairMatch(builder, schema, newId, repair, {
      accept: ["1", "3"],
      values: { name: "Ada" },
    });
  },
  { policy: "example.repair/1", guards: captureActionGuards(table, reads) },
);
```

`repairMatch` applies the accepted steps, all of them by default, and checks the same place
again. `matches` holds the fits. If nothing fits yet, or only with a conflict, `repairs` holds what still differs. To
discard a repair, do nothing.

- **Repair alone.** The words change. Existing variables and answers stay, and no link to
  the template is created.
- **Repair, then convert.** Pass one of the `matches` to `linkMatch` or `copyMatch`, in the
  same transaction for one undoable step or later as a second decision.
- **Convert alone.** Content that fits without repair goes directly from `matchTemplates` to
  `linkMatch`.

A step lists the inputs without a known value under `needs`. Supply them in `values`.
Codec never invents one. If the input corresponds to an existing variable, the new content
uses that variable, answered or not.

To preview the result, call `repairMatch` over a detached `ChangeBuilder` and project it. If the
content lies in a named region, `previewTemplateImpact` shows which linked uses change too.

The repair is computed again first. Unrelated edits may have moved the content. If the
content or the template has changed, the call throws a `TemplateError` and the builder
must be discarded. [Guards](template-matching.md#link-a-match) apply the same check at the authority. Undo restores the
earlier words and keeps later work of other people.

## Decisions

The tests named T06 in `template-repair.test.ts`, `template-repair-rows.test.ts` and
`template-constrained.test.ts` hold the evidence. `template-repair-generated.test.ts` damages content of random
templates and checks that the repairs lead to a fit.

1. **A repair never touches meaning.** Changing words and creating a link are separate
   decisions. After each repair, every existing input must have the same answer and
   constraints, or the repair is refused.
2. **Whole words, not characters.** People decide about words. Neighboring changes to one
   fixed text form one step.
3. **The smallest change wins, and ties are kept.** Weights count words, punctuation, elements
   and properties. Equally small repairs that capture different values are all returned. A
   shifted start that needs more changes for the same content is left out.
4. **Blocked steps are shown.** Hiding them would suggest that the content is further from the
   template than it is, or that nothing prevents the change.
5. **An element corresponds only if it shares half of its fixed words.** Otherwise a missing
   signature would be “repaired” by rewriting an unrelated paragraph.
6. **Conflicting uses are not repaired.** If a text says 30 and a property 45, both are reported
   under `conflicts`. Which one is right is not a question of wording.
7. **A contradiction guides the search.** The first comparison ignores conditions. If its result
   contradicts itself, the content is compared again with the part shown or left out as the recovered values
   require, or with the missing rows. This avoids trying every combination of branches. At most 20
   such comparisons are made at one position, so a cheaper combination can remain unseen.
8. **A whole part counts as one change.** Alternatives of different length are equally likely, and a
   required paragraph is not less required because it is long.
9. **A row has to be recognizable by itself.** Its changes have to stay within the tolerance of
   that row. Its readable values count too, because a table row often has no fixed words. Otherwise a long
   table would turn any text between its rows into another row.
10. **Conflicts between places are not decided.** Adding a row is offered only if the rows of the shorter
    place are all paired. If names differ, one of them is wrong, and Codec cannot know which.

## Try a variant of the template

Where the author controls the template, change its wording instead. Edit the region in a draft,
pass that draft as `table` of the definition and match again. Keep the tool's
`requires` in the definition, so that `applicability` still answers for the original contract.

## Limits

- An element is never changed into one of another type. It counts as extra, and the right one
  as missing.
- Missing document content, as opposed to a value, has to be written first. The step is blocked
  and names the input.
- When the words after a text value are missing, its end is a guess. The first eight possible
  ends and the end of the content are tried.
- Properties that name or refer to elements are reported and not changed.
- Where no place shows the stored order of a missing row, the row follows the order of the place
  that names it.
- The place of a missing row in a list with `orderBy` depends on a value that the search does not
  know, so `at` of its step names the end of the list. `repairMatch` puts the row where the supplied
  value belongs, and equal values follow the stored order. Without a supplied value the row stays at
  the end. To show the final place, build the repair on a detached builder first.
- A missing table is added without rows. The next repair adds them.
- Nested repetitions with nothing fixed between them can be divided in another way once a row is
  added. The check afterwards then returns the conflict and further repairs.
- New content can bring up an optional part that needs a further input. The call then names that
  input.
- Content that a stored repetition of the document shows is not edited, because one stored row
  stands for all items.
- Where the last part of a template is optional, only the repair that covers the most content is
  returned.
- Repairing a table of 1,000 rows exceeds the default limit, although an exact match does not. `exhausted`
  says so. Raise `maxSteps` or search a smaller range.
