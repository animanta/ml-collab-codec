# Template examples and decisions

These examples specify observable behavior for the [template design](document-derived-templates.md).
Use the host's existing text, properties and ordered children. Names below
describe data. They prescribe neither markup nor a new host schema.

## One value in two places

**T01.** Start with “Due in 30 days” and an element whose required integer
property also holds 30. Select the digits and the property and explicitly
bind both to `terms.days` as an integer. The preview shows one integer under
`terms` with 30 as its proposed value. Accept the binding, and 30 becomes the
current answer. Equal values elsewhere stay independent.

Try 45. The preview reads “Due in 45 days” and the property projects as the
integer 45. Discard restores the original view. Accept, save and reopen.
Changing either editable use updates both. Repeat in the opposite authoring
order. An incompatible declaration identifies both sites. A plain element
missing its required property still fails ordinary validation.

Reuse the structure without the supplied answers. The new use needs a value
for days. Capturing 30 alone never establishes a default or a fixed constraint.
An explicitly authored default remains overridable. A fixed decision in a
specialization remains binding.

## A region that already contains a variable

**T02, T03, T05, T06.** A named region says “Due in … days” with an integer
input `days`. Elsewhere, the same phrase contains an unanswered integer
`terms.days`, also used outside the phrase. Try the named pattern here.

- Report the correspondence between the two paths and retain the unresolved
  input. No answer has been recovered yet. Matching leaves the source untouched.
- Preview a linked use. Preserve the existing connection to `terms.days`.
  Supplying 45 later must update the phrase and the outside use. Editing
  the pattern's fixed wording affects linked uses, leaving copies independent.
  If preserving a connection would violate isolation, identify the crossing
  and leave conversion unapplied.
- Start instead with “Pay in … days”. Offer the wording repair separately.
  Accepting only that repair preserves the original variable and creates no
  link to the named region. Recheck before conversion. Undo a conversion
  without reversing another author's later answer.
- Name the existing phrase without changing its bindings. Sealing it requires
  resolving its external dependency. Cancel or explicitly localize the answer.
  Copy a sealed region twice and change only one copy. A pinned use keeps
  its selected source revision and its own answers.

## One collection in two places

**T04, T05, T06, T07.** Take two ordered items with distinct keys A and B,
both labelled “Service”, with amounts 2 and 3. A second region shows the
labels in reverse key order. Mark the first group as a multiplicator and
bind the second to the same collection. Alternatively, fit that known pattern
to the two plain regions. Both routes yield two items and a total of 5. Fitting
proposes the items and their pairing. They persist only after acceptance.

Rename A. The first label in one region and the last in the other change.

Repeat without any keys. Label the items “Design” and “Review” and show both
labels in each region, in different orders. The labels are now distinct, so
they pair the items. Report them as the evidence. Then label both “Service”
again, with nothing else to tell them apart. Report the ambiguous pairing and
leave it unresolved. Duplicate keys give the same result when no other evidence
separates the items. Stable identities, declared keys and structure can all
serve as evidence. None of them is mandatory.

An unexpected child between items must appear in the preview.

Give a tool the ordered values directly, then try a tool requiring persistent
structure. Only the latter requires conversion. After writing a result, query
a different set of templates against the changed document. The host chooses
the next set. The [screenplay case](document-derived-templates.md#screenplay-acceptance-scenario)
exercises pending inputs, fallback and termination with the same operations.

## Decision register

The behavior above and the [acceptance scenarios](../acceptance.md#document-derived-template-scenarios)
constrain the following open choices. Record each resolution and its reason
in the owning contract before coding the dependent behavior.

| Open choice                                                                                                               | Check before settling it                                                                                                                           | Issue    |
| ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Type inference, answer location and property binding                                                                      | Settled by T01 in both orders. See the [format decisions](../template-variables.md#format-decisions).                                              | #80      |
| Removing or copying a source                                                                                              | Settled by T02. See [region decisions](../template-regions.md#decisions) and [removal of the last use](../template-variables.md#format-decisions). | #80, #83 |
| Representing unresolved bindings during repair (matching and conversion are [settled](../template-matching.md#decisions)) | T05–T06. Preserve owner identity through repair, conversion and undo.                                                                              | #86      |
| Offline content of pinned structure (owner lookup and revision advancement are [settled](../shared-values.md#decisions))  | T02. Distinguish permission to use structure from access to live answers. Preserve specialization constraints.                                     | #79, #89 |
| Sum over a collection ([arithmetic and rounding](../template-choices.md#decisions) are settled)                           | T04. An empty collection totals zero, and an unknown one stays pending.                                                                            | #84, #85 |
