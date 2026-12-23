# Partial filling and reusable specialization

A document may keep accepted answers while required inputs are unanswered. Saving
and reopening it keeps the answers, the open inputs and the content of every linked
use. An invalid answer is diagnosed.

A specialized template is a separate, reusable document. It fixes some decisions and
keeps the other inputs, their validation and the identities of the content that
remains. A `default` stays overridable. A `const` refuses other answers. Reopening uses
the saved document, even when its source has a newer version.

## Report example

A report has a summary and a detailed layout, a unit and a required title. Its author
fixes the detailed layout with a `const` on the path of the [choice](../template-choices.md).
The unit defaults to m and permits km. Two linked uses take different titles and
units. Wrong answers name the affected paths. Fixing independent decisions in either
order gives the same inputs and content. That does not follow when one choice depends on
another. The C21 tests in `template-baseline.test.ts` cover the example.

To reuse a published template from another document, store it as a
[pinned region](../pinned-regions.md). It keeps the exact revision and no answers of its source.

## Provenance on handoff

Separate the identity and version of the catalog source from the identity of the derived
entry and from the path and value of each fixed decision. Distinguish a choice fixed
by specialization, an authored constant and an overridable default.

Keep provenance in host-owned catalog metadata. A direct handoff may carry a
host-owned sidecar or manifest bound to the exact saved document bytes. Verify
that any supplied descriptor refers to those bytes and agrees with the
executable constraints. Source attribution depends on the trusted delivery of
the descriptor. Independently reopen and validate the document without
a catalog. A missing descriptor leaves constraints visible without attributing
their origin. The document remains a normal Codec document.

See [template variables](../template-variables.md) and
[acceptance](../acceptance.md#persistent-composition).
