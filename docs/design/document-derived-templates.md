# Document-derived templates and staged matching

This is the target behavior for [templates](../specification.md#21-templates-and-guarded-semantic-actions). The guide to [template variables](../template-variables.md) and the guides it links describe the implementation. See the [implementation inventory](../../PLANS.md) for status.

The [template authoring language](template-language.md) defines the next source format and its delivery checks.
See [three worked examples and open decisions](template-examples.md) for the
behavior required across host schemas.

## Scope and evolution

Replace a changed template contract outright. Remove superseded template
elements, storage representations and APIs when their replacements land.
Update in-repository template consumers, examples and fixtures together.
Do not retain old template readers, aliases, dual writes or migration paths.
This exception applies only to templates. Preserve the established behavior
of the general codec, schema profiles, non-template documents, collaboration,
history, authorization and distribution.

A pinned reference identifies authored content under the current template
contract. Independent copies, provenance, revision identity and reopening
current documents remain required. None requires interpreting obsolete syntax.

The entire design below is the delivery target. A feature that authors may
choose to use, such as isolation or reference reuse, is still required in
the implementation. See the [completion criteria](../acceptance.md#template-completion)
for the evidence required across increments.

## What the author is trying to do

Start with an existing document, possibly already partly parameterized. The author can alternate between two activities on any legal region.

1. **Introduce individual constructs.** Mark a name as a variable, link selected uses, or turn several rows into a multiplicator. Recover current values from the selected content. Inspect the inferred interface and try alternative inputs.
2. **Introduce a known structure.** Try a template built from those same constructs and ordinary document elements. Show whether it could produce the region, which inputs would account for it and what edits would be necessary. Compatibility alone cannot establish how the document was originally produced.

Both activities support two independent goals. A reusable document accepts new input objects and projects new content. A document prepared for a tool exposes the structure and typed arguments that the tool needs to produce a derivative. Either goal can be achieved locally while the rest of the document remains ordinary content.

For each experiment, preview the semantic changes separately from visible changes. Show which existing values become linked, which edits affect content, what remains unresolved and which tool requirements are satisfied. Let the author revise the proposal, accept a coherent subset and recheck, or discard it. Where the author controls the template, allow trying a local variation. Recheck the original tool contract before claiming compatibility.

### Acceptance example across both activities

Start with two ordinary lines, “ALICE — Wait.” and “BOB — Why?”.

- Mark the speaker and dialogue in the first line, then try the inferred line pattern on the second. Preserve punctuation and wording. After explicitly generalizing both speaker positions to an item-local field and selecting both lines as repetitions, obtain two ordered items with independent speaker and text fields. Project the original script and then try a different cast without overwriting the original.
- Start again with the plain lines and an existing dialogue template. Matching should recover equivalent ordered items and identify the source of each field. A speech tool accepting ordered speaker and text pairs can consume this projection if its contract permits derived data. A tool requiring persistent dialogue nodes needs a structural conversion first.
- Add an unmarked stage direction between the lines. Keep it visible in the preview. If the template permits directions, preserve its position. Otherwise report the gap or offer two smaller matches. Never drop the direction to make the fit look exact.
- Require a voice identifier for audio generation. The script can fit the dialogue structure perfectly while a voice assignment is missing. Supplying the mapping should enable the tool without rewriting dialogue. A new line or changed speaker triggers a fresh check of the affected inputs.

## Authoring contract

A document is an implicit template root. A writer or agent can mark a variable in existing content and immediately inspect the inferred interface. Changing that use updates the interface. Shared facts have one authoritative carrier where needed. Other uses contribute compatible constraints or report conflicts at the affected uses. A compiled interface can be cached and inspected. Authors never have to maintain a parallel declaration list.

An optional named root gives existing visible content a stable extent for reuse and recognition. The host defines legal extents, including rows or ranges where wrappers would violate its schema. Naming a region alone preserves existing bindings. An isolated root prevents cross-boundary semantic references in either direction. Resolve names by owner, scope, item identity and dotted path. A path groups data within a scope. Two isolated imports using the same spelling cannot collide. Report outstanding dependencies before sealing an existing region. Copy required values locally by explicit choice or leave the operation unapplied. Never silently rebind.

Reuse takes one of three forms, chosen explicitly by the author:

| Form             | Where                                 | When the source is edited                            |
| ---------------- | ------------------------------------- | ---------------------------------------------------- |
| Linked use       | Same document as the source region    | Fixed content updates in every use. Answers remain.  |
| Independent copy | Any document                          | Nothing changes in the copy.                         |
| Pinned reference | Any document that can resolve the pin | Nothing changes until the author selects a revision. |

A linked use keeps its own answers and identity. Its inputs can instead connect to variables in an enclosing scope, including unanswered ones. Editing the source region and filling a use are distinct operations with separate permissions. Before accepting a source edit, preview which uses change and which stay the same. Admission checks every affected use against the edited source, and undo restores the shared content while keeping later answers and other people's edits. Linked uses never cross a document boundary.

An independent copy retains the authored constructs. Preserve semantic markup and partial answers, allocate fresh identities and remap internal references. A separate optional reference operation may reuse a named root at a pinned revision with local answers. Reference imports must respect isolation. A reference to source structure does not grant access to its live answers. Automatic updates of pinned references and use tracking across documents are deferred.

## Recognizing and applying a template

A host supplies a snapshot, a position or legal search region, a set of template roots and search limits. It can issue a different query on every pass. Matching is pure. It discovers and describes correspondence. Creating a persistent link is a later transformation that the caller may choose to apply. Return candidates with consumed extent and resume position, source correspondence, proposed bindings, conflicts, missing inputs, remaining constraints and proposed edits. Report incomplete search separately from absence of matches. Preserve overlapping candidates.

Keep structural fit, answer completeness and applicability independent. An exact fit may be incomplete. A condition can be unknown even for an exact fit. A failed measurement is a host error. Neither case implies a false predicate. Keep evidence distinct from guesses and accepted answers. A recovered value is a proposed binding. It becomes the current answer only when the author accepts the transformation. It never becomes a default or a fixed constraint by itself.

The host chooses priority, fallback policy, external work and stopping conditions. Codec supports evaluating declared predicates over supplied facts, previewing edits, admission against current state and reversible document changes. A host can request repair alone, semantic conversion alone when lossless, or conversion after accepting repairs. Preserve existing semantic relationships and external references or report why the conversion is unsafe.

### Screenplay acceptance scenario

This fixture exercises two possible host decisions with deterministic results.
Duration constrains eligibility only. A person or agent can decline either route,
restructure a shot, change prompts or rewrite dialogue and query again. See
[recognition and creative work](template-language.md#recognition-and-creative-work).

1. A plain scene fits the audio preparation template. Apply it to that scene, retaining script identity. The host obtains audio and records a measured duration in integer milliseconds against the exact script and voice inputs.
2. Query the preferred set for joint video and audio generation. An unknown duration leaves the candidate pending. A duration of 15000 passes the inclusive limit. A duration of 15001 rules it out. In this example the host waits for a measurement before falling back.
3. For the longer scene the host selects video-only generation. Once video and audio exist, a fresh query enables lip-sync. The joint route skips lip-sync. A completed scene triggers neither generation route again.
4. Edit the dialogue while measurement is pending. Reject the stale result for this scene and re-evaluate. An unrelated scene edit should leave valid work usable. A failed job stays distinct from an over-limit result. Retry or switch routes only under host policy.
5. Run the scenario with deterministic fake results, including a duplicate callback and a no-progress cycle. Deduplicate by operation and relevant inputs. Stop on completion, no progress, repeated state or an explicit work limit. Undo restores document edits within collaborative history. External jobs and charges cannot be undone by Codec.

## Common vocabulary across formats

| Construct      | Meaning                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Variable       | Capture or supply a typed property, text or structured value. Repeated uses in the same resolved context share an answer. |
| Computed value | Derive a value from declared dependencies. Report missing inputs and cycles.                                              |
| Condition      | Include a region when its predicate holds. Unknown inputs remain pending.                                                 |
| Choice         | Select one or several alternatives according to declared cardinality. Preserve inactive answers for reactivation.         |
| Multiplicator  | Project an ordered collection into a region, with a stable identity and local scope for each item.                        |

A price table and a delivery schedule can both iterate over `services`. Each item contributes a name, price and delivery date even if the two views display different subsets. Changing a shared name through either view updates both. Equal-looking items remain distinct after reordering. Reusing the same path under a different owner creates no link.

Codec owns these meanings, type inference, projection, matching and guarded document edits. Hosts supply legal regions, presentation and tool contracts. Directly authored content and variable uses remain editable native elements in tagged source and equivalent JSON. Structured property data can still use the ordinary JSON encoding. The [MLDoc semantics](https://github.com/animanta/ml-doc/blob/main/docs/semantics.md) illustrate document-derived declarations.

## What a match establishes

An exact candidate explains the selected content with zero visible repairs. Verify it by projecting the recovered values and checking effective properties, ordered content and references under a consistent identity mapping. The preview distinguishes a new semantic link from a change to wording. Existing semantic ownership and references must survive lossless conversion. Conflicting captures identify both uses.

For example, against “Payment is due within {days} days”, recover 30 from “Payment is expected within 30 days” and propose changing “expected” to “due”. Braces here illustrate a typed use in prose. The author can accept the wording change alone. Editing a local template variant instead requires checking the instrument's original requirements again.

Known alternatives and repetitions allow several explanations. Report ties, ambiguous partitions and uncertain item associations. Pair repeated items through stable identities, declared keys, structural correspondence or other sufficiently reliable evidence. Ordinary documents often have no explicit keys, so never require them. Report the evidence for each pair and leave ambiguous pairs unresolved. A known branch requiring an amount above 10000 can constrain the amount without supplying a value. A missing required value remains unresolved. Bound the search and ensure scanning progresses even for empty repetitions.

Heuristic discovery of new variables or repeating patterns is deferred. User-directed selection and fitting known patterns remain in scope. Inferring arbitrary business rules from one document and guaranteeing a globally optimal fit for unrestricted template logic are excluded.
