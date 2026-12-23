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
| `missing`   | Adds an element, such as a signature                                         |
| `extra`     | Removes something the template has no place for, such as a stage direction   |
| `value`     | Writes the value of an input that is absent or unreadable here               |
| `property`  | Changes a property that the template fixes                                   |
| `reference` | Reports a reference to another element than in the template. Always blocked. |

Each step names the template element (`template`), its position (`at`), the content it
affects (`parts`) and what it `removes` and `adds`. `difference` is the weight of all
changes relative to the fixed content of the template.

A step with a `blocker` cannot be accepted. The blocker names the elements and the reason,
for example a word that is somebody's answer, or a row that another row refers to. The
other steps stay available.

`tolerance` (0.5) is the largest `difference` to consider. `maxRepairs` (20) and `maxSteps`
(300,000) bound the work. `exhausted` names the limit and the position where the search
stopped. No repair and no `exhausted` means that nothing comes close enough.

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
again. `matches` holds the fits. If nothing fits yet, `repairs` holds what still differs. To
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
must be discarded. Guards apply the same check at the authority. Undo restores the
earlier words and keeps later work of other people.

## Decisions

The tests named T06 in `template-repair.test.ts` and `template-repair-rows.test.ts` hold the
evidence.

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
- Templates with choices, conditions inside them or computed values follow with
  [#87](https://github.com/animanta/ml-collab-codec/issues/87), and repairs across alternatives and
  collections with [#90](https://github.com/animanta/ml-collab-codec/issues/90).
