# Native templates and semantic actions

This guide describes the earlier component-first elements, which remain until their removal in [#80](https://github.com/animanta/ml-collab-codec/issues/80). New work uses [template variables and linked uses](template-variables.md) with [conditions](template-conditions.md) and [collections](template-collections.md), the native format of the [document-derived template design](design/document-derived-templates.md). These elements are removed as their replacements land. Changed template APIs and formats break compatibility. Update this guide and its examples as replacements land.

Add `compositionComponents` to the host schema and permit definition and occurrence
nodes where the host accepts template metadata. Definitions contain fixed fragment
data and `compositionField` children. An occurrence pins the definition ID and
version and has one value carrier. A repeating occurrence gives its collection a
canonical path and stores ordered `compositionItem` children with persistent IDs.
Each item owns its values, so reordering the collection preserves identity and data.
The occurrence must select a declared scope even when the collection is empty.
A definition with no fields accepts any scope.

```ts
import {
  compositionComponents,
  createAllocator,
  defineDocumentSchema,
  parseDocument,
  projectComposition,
  toTable,
} from "ml-collab-codec";

const schema = defineDocumentSchema({
  id: "form",
  version: "1",
  rootTag: "form",
  components: {
    ...compositionComponents,
    form: {
      identity: "stable",
      props: { type: "object" },
      content: {
        mode: "element",
        allowedTags: ["compositionDefinition", "compositionOccurrence"],
      },
    },
  },
});

const document = parseDocument(
  '<form id="form"><compositionDefinition id="person" version="1" />' +
    '<compositionOccurrence id="answer" definition="person" version="1" scope="form" /></form>',
  schema,
);
if (!document.ok) throw new Error(JSON.stringify(document.diagnostics));
const [answer] = projectComposition(toTable(document.value, createAllocator()), "answer");
if (answer?.owner !== "answer") throw new Error("Expected the native occurrence as value owner");
```

## Interfaces and ownership

`inferComposition` merges declarations in each named scope. Paths use case-sensitive
ASCII identifier segments separated by dots. Segments can contain hyphens after the
first character. Dots have no escape syntax. The typed path resolves through
`resolveCompositionPath` whether selected from an application suggestion or entered
directly. A request to create an existing path fails. Field row IDs distinguish
structural uses, and labels are display data.

Put JSON Schema contract facts in `contract` on field rows. The compiler merges
object properties recursively, narrows integer and number to integer, intersects
enums, combines inclusive bounds, and requires identical values for other repeated
facts, including defaults. The supported schema keywords are the same as in the
host codec. Compound schemas such as array item contracts and `oneOf` may be used
as a single fact or repeated identically. Arbitrary logical equivalence and general
schema satisfiability are outside the merge algorithm.

Authoring reads the definition and its carriers. Filling edits values under the
occurrence or item row. The result projection reads the same snapshot and identifies
each binding's owner, field, and path for writeback. Each binding's `active` flag
reports whether that field use applies to the resolved values. Uses sharing a
path can have different activity. An inactive binding has a `waitingFor` path
when its condition input has no effective value. Missing required inputs are
reported as paths. A conditional field with `when: { path, equals }` depends on an
explicit path in its own scope. Use it for requiredness and to exclude data from
inactive variants. Nested requirements apply only when their declaring field is active.
Omitted values, nulls, and defaults follow effective-value normalization in the
projection. An acyclic conditional path receives its default when at least one use
is active after resolving other defaults. This includes conditions that match an
object only after inactive members are removed. If the generated defaults do not
settle within the bounded resolution pass, as can happen with cyclic conditions,
projection falls back to removing inactive defaults without restoring them. False, zero, and empty text are preserved.

Bind a path to a fixed node ID and property, or use `$content` to supply fragment
children. Definition validation checks fixed fragment structure and binding targets
before any occurrence uses the definition. Writers sharing a node property in the
same scope must use equality conditions on one discriminator with distinct values.
The host's `validateResult` option checks complete results. The optional
`validateDraft` checks current content and missing paths while inputs are incomplete.
Both callbacks use composition invalidation. For dependencies on other document
rows, register a separate candidate validator that tracks those rows. Each result key
is derived from the occurrence and owner IDs. Fixed fragment IDs are local source
identities and can repeat across projections. Use `copyCompositionFragment` with a
fresh allocator before inserting copies as ordinary host nodes. It remaps structural
IDs and supported schema-declared internal reference keys and preserves external
keys. For a `oneOf` value, the copy helper uses JSON Schema validation of the
original value to select a unique branch and reads nested reference annotations
from both the common schema and the selected branch. Matching roles apply once.
Conflicting roles produce a diagnostic. Values with zero or multiple matching branches, `anyOf` values,
and schemas that combine `oneOf` and `anyOf` at the same level stay opaque to
nested reference discovery. Copying does not change how the codec normalizes
or validates compound values.

Install `compositionValidator` with the host schema at authority admission. The
same validator can check an independently opened native document by passing the
table as both candidate and prior state and an empty change list. Tagged source and
JSON retain definitions, occurrences, item identities, and supplied values after
filling. The host may deliberately export a flattened projection.

## Versions and review

Definitions and occurrences carry exact versions. Definitions can also pin host
dependencies by name and exact version. Supply those from a trusted dependency
catalog. A missing or incompatible pin prevents projection and admission when the
validator is installed. The native document remains loadable. A catalog change
requires a new validator and evaluation index. `compositionReviewKey` identifies
the exact definition data, field carriers, and persisted dependencies. A definition
edit changes that key. Store applicable review evidence against this key and the
host profile or policy version. Editing a shared definition affects its dependent
occurrences. The authority checks all of them against the new definition.

`planCompositionRename` renames one path segment under its existing parent. It
updates declaration paths, matching conditions, object defaults, and supplied values
in the selected scope. A condition comparing a containing object has the renamed
member updated in its comparison value. Object-valued `const` and `enum` literals
in the containing contracts migrate with the renamed member, including contracts
nested in `oneOf` and `anyOf` branches. The planner rejects destinations already
declared by a field or a containing object contract in the selected scope, including
properties inside `oneOf` and `anyOf` branches. It captures the set of occurrence
IDs for the selected definition and scope. A concurrent edit
that changes membership makes the plan stale, while an insertion in another scope
or definition leaves the plan valid. Pending rename plans generated without
this membership guard must be replanned. Scope names, collection mount paths, labels, and
cross-document paths have their own identities and policies.

## Action admission

`planSemanticAction` stages property writes and persisted leaf inserts, and checks ordered trusted consequence
rules, and exposes the requested and consequent primitives. The caller supplies
the read dependencies and policy version. Write guards are added automatically.
A planned leaf insert supplies its persisted ID and guards the parent's child
order. A consequence can use that same ID during preview and submission.
A read can name a top-level property, a node's child order, or the occurrence IDs
for a composition definition and scope. The planner bounds
commands, rules and captured reads. Rules run once in declared dependency order.
They must be synchronous and deterministic. The engine does not evaluate
document-supplied JavaScript.

Pass the plan to `submitSemanticPlan` to create one guarded transaction. Authority
rebases ordinary primitives, authorizes all transformed writes, compares the
captured reads against the current table, and validates the final candidate before
publishing. Set `authorizeActionReads` on custom authorities serving restricted views.
`RestrictedAuthority` checks guards against its own visibility rules.
A stale plan is rejected even if its rebased writes would produce a valid tree.
Upgrade the authority and collaborators together before using guarded actions.
Older protocol readers reject the added metadata fields.
The request's existing immutable envelope also carries its guards, policy, and
rule names indexed by effect origin ordinal. Published transitions carry effect
attribution and omit the captured read values. Duplicate delivery receives the
recorded decision. Undo and redo transform the accepted effects in current
context. They do not rerun the policy.

## Projection examples and cost

After `bun run build`, run `node examples/native-templates.mjs`. The four scenarios
exercise a text-bearing participant form, repeated cards, a schedule with a
protected and a stale consequence, and indexed evaluation against a cold rebuild.
The examples use the built public exports and the same authority and client as
other consumers.

The admission validator indexes affected rows. A shared definition edit can
recompute its dependent projections. Walking all items in a repeating
collection takes time proportional to its size even when surviving items
reuse cached results. An unrelated edit does not reevaluate existing bindings.

Use `CompositionIndex.projectItem(table, occurrenceId, ownerId)` for an editor
pane keyed to one repeat item. It looks up the item by its stable owner ID and
validates that it belongs to the named repeat. Use `project` for the ordered
collection. Both entry points share the same per-item cache.

Each projection `contentSources` entry associates a projected content position
with a path within the definition's fixed fragment or the binding's supplied
fragment. A binding source also gives the item or occurrence owner, field ID and
value path. Use that address to construct a source edit instead of matching
visible text. `previewCompositionImpact` compares projections of dependent
occurrences before and after a staged definition edit without submitting it.

An object field with a `oneOf` can retain an unfinished answer when every
branch requires the same discriminator and gives it a distinct string
`const`. Once a supplied discriminator selects a branch, its absent declared
members appear in `missing` with their full field paths. Supplied values still
have to pass the selected branch's assertions. Completed answers and
ordinary document schemas use their full JSON Schema checks.

A guarded rename within an object reads the exact source and destination
paths and checks their ancestor shapes. It can commute with writes to
independent siblings. The request adds an optional `objectPath` field to an
action read alongside its top-level `property`; read authorization can
still use the top-level property. Authorities that predate this field
reject requests using it, so upgrade them before sending new rename
plans. Existing whole-property plans retain their original behavior.

The [report specialization decision record](design/native-template-specialization.md)
compares saving a partially filled occurrence with saving a host-derived reusable
definition.
