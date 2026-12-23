# Guarded actions

Plan an action together with its consequences, show both before submitting, and refuse
the whole action if something it relied on has changed. The mechanism is independent
of templates. [Renaming a template path](template-variables.md#rename-a-path) uses it.

Run the complete example with `node examples/guarded-actions.mjs` after `bun run build`.
It moves an entry of a schedule and pushes the entries behind it, and it adds an item to
a [collection](template-collections.md) and features it in one step.

## Plan

`planSemanticAction(table, policy, reads, requested, consequences, checks)` runs the
requested step and then each consequence on a private candidate. The result lists every
primitive change with its rule and whether it was requested. The caller names the
policy with its version and the data the decision read. Every written property and the
child order of a parent that receives a node are added to these reads.

Steps set properties or insert leaves. An inserted leaf needs a persisted ID, which
later steps and the preview can refer to. Rules run once in the given order and have to
be synchronous and deterministic. Commands, rules and reads are bounded. A step that breaks
a rule throws a `SemanticActionError`, and so does a failed check of `checks`. Codec
never evaluates code that a document supplies.

| Read                         | Becomes stale when                                                          |
| ---------------------------- | --------------------------------------------------------------------------- |
| `{ node }`                   | the ordered children of the node change                                     |
| `{ node, property }`         | the property changes                                                        |
| `{ …, objectPath }`          | that member of the property, or the shape of an object around it, changes   |
| `{ node, properties: true }` | any property of the node changes or is added                                |
| `{ node, next: true }`       | another node, or none, directly follows the node                            |
| `{ node, templatePath }`     | a template element that uses the path, or one containing or inside it, does |

A read has at most one of `property`, `templatePath`, `properties` and `next`.
A read with `objectPath` lets an action commute with edits of sibling members.

## Submit

`submitSemanticPlan(client, plan)` creates one guarded transaction. The authority
rebases the changes, authorizes them, compares the reads with the current table and
validates the final candidate. A stale plan is refused even if its rebased writes
would produce a valid document. A guarded request has its own undo group and is never
packed with others.

Set `authorizeActionReads` on an authority that serves restricted views.
`RestrictedAuthority` checks reads against its own visibility rules. A `templatePath`
read needs access to every matching element, since a hidden use would otherwise keep
the old name.

The request carries guards, policy and rule names. Published transitions attribute each
effect to its rule and omit the values that were read. A duplicate delivery receives the
recorded decision. Undo and redo transform the accepted effects and do not run
the policy again.

Authorities and collaborators have to support the same reads. An older one refuses a
request with a field it does not know. Update authorities before the clients that
use a new read.
