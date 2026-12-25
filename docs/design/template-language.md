# The template authoring language

**Target design, pending implementation.** For syntax accepted by the current
package see [Template variables](../template-variables.md). This document defines
the replacement authoring language. The [semantic contract](document-derived-templates.md)
covers matching, collaboration, ownership and projections across host formats.

## From one occurrence to a new element

Start with ordinary content. Leave it ordinary for as long as that helps the work.
An author can mark just one input, anywhere in a document.

```html
<av-speech speaker="{character.name}=Mara">
  <av-text>Can you see me?</av-text>
</av-speech>
```

This still says Mara. The document now accepts an object with a `character.name`
field. There is no declaration to maintain elsewhere. Every document has an
implicit root scope.

To reuse the structure, mark the line too and give the existing passage a name.

```html
<template id="solo">
  <av-speech speaker="{character.name}=Mara">
    <av-text><variable path="line" content>Can you see me?</variable></av-text>
  </av-speech>
</template>

<solo character.name="Alice">I am right here.</solo>
```

The reader sees **two speeches**. The first remains the visible original.
The second follows the structure of the first and supplies independent values.
Changing Mara to another speaker leaves Alice alone. Adding a structural element
inside the template changes both projections. A fresh `<solo/>` has two unfilled
inputs. It inherits neither Mara nor the original line.

The author has introduced a word into the document's vocabulary. The ID supplies
the tag, the paths supply its properties, and `content` identifies the input that
receives its children. Without that marker the element is already usable as
`<solo character.name="Alice" line="I am right here."/>`. No registration,
signature, alias map or separate application syntax is required.

Examples show fragments and omit unrelated host identities. Use the same rules
for any host's properties, text and ordered children.

## Inputs and their current values

| Authored occurrence                                           | Meaning                                                                             |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `<variable path="character.name"/>`                           | Show the shared value here. Infer the input even if unfilled.                       |
| `<variable path="character.name">Mara</variable>`             | Also supply its current value.                                                      |
| `speaker="{character.name}"`                                  | Use the input as the entire property. This occurrence alone suffices for inference. |
| `speaker="{character.name}=Mara"`                             | Use it and supply the current value in place.                                       |
| `speaker="{character.name}="`                                 | Supply the empty string.                                                            |
| `speaker="Mara"`                                              | Keep a literal property.                                                            |
| `<variable path="days" type="integer" min="0" default="30"/>` | Constrain the input and give it an explicit fallback.                               |

Resolve each path within its scope. Infer nested objects from dots and combine
compatible evidence across occurrences in either order. Use the host property's
schema where available. Preserve string values where the host supplies no stronger
type. Diagnose incompatible types, scalar/object collisions and contradictory
constraints at their sources. A required input can remain pending during editing.

A value can live at a later occurrence. Keep one authoritative current value per
resolved input and diagnose competing suppliers. Editing through any occurrence
updates the shared value. Preserve it when removing its carrier while other uses
remain. Preview loss of information on removal of the last occurrence. Keep
missing, empty, zero and false distinct. A current value, an explicit default and
a fixed requirement have different effects on reuse and matching.

In a property, only a whole binding has special meaning. After `{path}=` the entire
remainder is literal data, including further equals signs. Do not evaluate data as
source. Dotted attributes must survive save and reopen in readable form, including
when the underlying model groups them into objects.

## Composition and scope

```html
<template id="exchange">
  <solo character.name="{first.name}"><variable path="question" /></solo>
  <solo character.name="{second.name}"><variable path="reply" /></solo>
</template>

<exchange first.name="Alice" second.name="Mara" question="Where were you?" reply="Here." />
```

On the first `solo`, the property name addresses the inner input and the braces
refer to the enclosing `first.name`. The child connects the inner content input
to `question`. Both connections exist before any values arrive. Using the same
outer path twice intentionally shares an input. Each application otherwise owns
its own values. Never capture a distant input because its spelling happens to match.

Naming a passage must preserve its existing relationships. When extracting a
boundary, show any links that would cross it and make them explicit or report
that extraction would be unsafe. An isolated copy has no implicit outside
dependencies. Keep source identity, value ownership and isolation distinct.

### Names and imports

Resolve definitions before validating uses, including forward references.
Require IDs usable as element names. Reject duplicate IDs in a scope, unresolved
imports and recursive expansion with a diagnostic showing the dependency chain.
Native tags retain their meaning. The proposed collision rule reserves `t-`
in template vocabulary so `<t-solo/>` can disambiguate a native `solo`. Prefer
the shortest unambiguous spelling and preserve existing host tags.

```html
<template id="monologue" ref="dialogue.ml#solo" />
<monologue character.name="Alice">Hello.</monologue>
```

Here `ref` imports a reusable structure under a local name. The import itself
renders nothing. Use URI references for resources and dotted paths for data.
Retain [revision pins and offline structure](../pinned-regions.md) independently
of [shared value ownership](../shared-values.md). An import must never silently
follow the latest revision or bring along somebody else's current values.

### Structured arguments

One input may receive implicit content. For additional fragments the proposed
spelling qualifies a property by the application tag.

```html
<card>
  <card.title><strong>Introduction</strong></card.title>
  <p>Welcome.</p>
  <card.footer><link href="next">Continue</link></card.footer>
</card>
```

Here `body` was marked `content`. It receives the paragraph. Validate each
fragment against its inferred input. Reject unknown arguments, extra children
without a receiving input and supplying the same input through two routes.
A structural edit to one application requires an explicit change such as
expanding it into independent host content.

## Conditions, choices, computed values and repetition

```html
<computed path="total" expression="price * quantity" />
<condition test="duration <= 15 and audio.available">
  <p>Joint generation is available.</p>
</condition>
<choice path="delivery">
  <option value="email">Email</option>
  <option value="post">Post</option>
</choice>
```

A condition controls inclusion. Missing evidence can leave it pending. A choice
with a path infers a selection from its alternatives. `multiple` permits several
selections. Guarded alternatives use `<option test="…">`. Keep ambiguity,
unavailable alternatives and unresolved guards visible. A computed value is
derived from its dependencies. Diagnose cycles and retain the established exact
decimal, aggregate and rounding semantics.

Use one readable expression syntax in expression attributes. Parse it into a
typed tree for validation, dependency analysis, structural comparison and editing.
Use dotted references, literals, arithmetic, comparisons and `and`, `or`, `not`
and `in`. Preserve readable operators such as `<=` in quoted Codec expression
attributes on save. This is Codec source, which need not parse as XML. Keep
ordinary host serialization unchanged. Neither embedded JSON operators nor a
second author-facing tree syntax are part of the target language.

```html
<repeat path="characters" as="character">
  <p><variable path="character.name" /></p>
</repeat>
<repeat path="characters" as="character">
  <portrait subject="{character.name}" />
</repeat>
```

Both projections use one ordered collection. Each alias resolves within its
item. Fields from all projections contribute to the item schema. Preserve stable
item identity across edits, even for equal values. Optional `key="code"` supplies
matching evidence across independent structures. Report ambiguous pairings.
For collection arguments try repeated `item` children inside a qualified property
such as `<cast.characters>`.

## Agents and document-dependent schemas

Keep the host schema stable. From a snapshot, collect definitions and pins,
resolve dependencies, infer typed inputs and legal children, then derive the
effective schema for authored content. Validate the expansion in its host
position. Preserve authored applications for editing and queries even when an
instrument consumes only expanded host elements.

Use the same derived schema for humans and [structured output](../agents.md#structured-output-provider-exports).
An agent can introduce templates in one edit, refresh the schema, and use their
elements in the next. An unrestricted source author can submit both together.
Do not teach agents a generic application tag to accommodate a provider whose
schema must be fixed before generation.

Report provider limitations and local checks. Tie proposals to the read revision
and relevant definitions. Revalidate dependent applications and outstanding
proposals after interface changes. A current value edit alone must not change
the inferred vocabulary. Surface invalid uses after a rename instead of silently
discarding input or reinterpreting an existing tag.

## Recognition and creative work

Extract a template from existing content, recognize another candidate, or expand
an application back into ordinary content. Preview and authorize each edit
independently. A match explains how the content could have been made. Preserve
unanswered links as carefully as filled values. Show repairs separately from
lossless conversion. Requery after edits and let the caller choose the next
candidate set. A tool may only need the extracted arguments.

A screenplay can stay free-form during writing. A measured duration of 15.001
seconds rules out one model's 15-second shot. It says nothing about whether
to split the shot, rewrite a line, change a prompt, use separate audio or keep
the scene unchanged. Even a 12-second scene may be better served by another
approach. A person or agent can reconsider the scene and try another template
after revising it. Recheck evidence affected by that revision. The
[deterministic fixture](document-derived-templates.md#screenplay-acceptance-scenario)
tests feasibility and safe edits. It supplies no creative policy.

## Delivery checks

1. Mark the property or text first in two host formats. Save, reopen, move
   the value carrier and reuse without its value. Verify empty values, explicit
   defaults, fixed constraints and symbolic links.
2. Exercise the visible original, independent uses, nested composition, imports,
   copies, collisions, forward references and rejected cycles. Round-trip the
   readable source and compare authored and expanded identities.
3. Validate structured children, collection arguments, repeated projections,
   selections, unknown guards and computed values. Reject conflicting suppliers.
4. Export the derived vocabulary through supported provider profiles, decode a
   valid application, reject an invalid one and recheck a stale proposal after
   changing the template. Verify an unrelated host document is unaffected.
5. Run the [matching examples](template-examples.md) through extraction, repair,
   application, expansion and collaborative undo. Keep the existing
   [integration requirements](../acceptance.md#template-completion).

Before freezing the grammar, test literal brace escaping, explicit empty inline
values, metadata for attribute-only inputs, reserved names including `id`,
qualified children, collection items, pin spelling and expression precedence.
These details remain open. Replace superseded template syntax, APIs, fixtures and
guides together. No legacy template reader or migration layer is required.

The [computation addendum](template-computation-addendum.md) records a separate
question for later comparison. It adds no requirements to this language.
