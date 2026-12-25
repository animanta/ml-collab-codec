# Codec product design

ml-collab-codec is the document foundation for applications that let people and
agents work on the same authored material. A document has a readable tagged
source, an equivalent JSON model and a schema-defined interpretation. A person
or an agent can edit a local file and reopen it without an account, history or
server. A shared document adds explicit admission, identity, revisions and
selective undo. The same schema defines valid state in both modes.

## Product experience and responsibilities

| Scenario                            | Target and ownership                                                                                                                                                                                                                                                                |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Edit a file or accept a proposal    | Codec parses, normalizes, validates, diffs and reports diagnostics. The host presents the document, preserves the read basis of proposals and makes acceptance explicit.                                                                                                            |
| Work together on one document       | One logical authority admits atomic changes, preserves causal identity and keeps other people's edits during own-group undo. The host supplies identity, access, storage and transport.                                                                                             |
| Parameterize existing content       | Authors mark uses in place or try a known structure. Preview visible repairs separately from semantic changes. Reuse the result or supply typed inputs to a tool.                                                                                                                   |
| Reuse a template                    | Authored uses determine the interface. Authors can copy a region or reference its pinned content. Partial answers survive reopening. Reusable derived definitions keep their constraints and stable source relationships. The host owns derivation policy and attribution metadata. |
| Compose different formats           | The host assembles compatible schema declarations, pins dependencies and resolves references. Each document has one interpretation and authority. Application modules own rendering, actions, resources and format-specific behavior.                                               |
| Play in a private World             | Codec supplies participant-scoped projections, atomic rule actions and durable coordination. World owns the game and interaction. Shell owns the room, invitations, transfer and sharing. A portable open-history copy cannot confer membership or reconstruct hidden play.         |
| Open an authorized browser document | A trusted host loads the inert tagged payload using the same interpretation as a non-browser consumer. Rendering and executable bundle trust belong to the host.                                                                                                                    |

Animanta provides one Shell where readers, viewers and editors operate on native
documents. Codec supplies the shared data and collaboration contract. It does
not define a house style, screens or visual assets for every consuming format.
Use the application-design references for read-first interaction, derived
views, access-aware actions and shared human/agent workflows. Consumer design
guides own their presentation and visual references.

## Normative requirements

- [Behavioral specification](specification.md) defines the model, public operations,
  authority and runtime contracts.
- [Acceptance inventory](acceptance.md) defines observable outcomes.
  [Collaboration acceptance](acceptance-collaboration.md) and
  [library acceptance](acceptance-library.md) provide the detailed scenarios.
- [Template authoring language](design/template-language.md) (target syntax and derived schemas)
- [Document-derived templates and staged matching](design/document-derived-templates.md)
- [Template composition, data and actions](proposals/template-proposal-composition-data-and-operations.md)
  defines persistent interfaces, repetition and guarded consequences.
- [World composition and versioned components](proposals/proposal-world-runtime-composition-and-evolution.md)
  defines host/schema boundaries and application examples.
- [Portable World history](design/portable-tabletop-history.md) and
  [template specialization](design/template-specialization.md) define the
  two file-handoff scenarios.

## API and integration guides

| Guide                                              | Contract                                                                               |
| -------------------------------------------------- | -------------------------------------------------------------------------------------- |
| [Installation](installation.md)                    | Build and consume a pinned package, supported runtimes and readable source schema pins |
| [Schemas](schemas.md)                              | JSON Schema, annotations, defaults and provider representations                        |
| [Documents](documents.md)                          | Source, JSON, effective values and operational tables                                  |
| [Operations](operations.md)                        | Reversible primitives, coordinates, builders and conflicts                             |
| [Collaboration](collaboration.md)                  | Receipts, joins, restricted views, sessions and selective undo                         |
| [Hosting](hosting.md)                              | Durable append, checkpointing and retention                                            |
| [Agent access and providers](agents.md)            | Proposals, true edit bases and validated structured output                             |
| [Ownership and runtime](runtime.md)                | Read-only snapshots, publication and derived recomputation                             |
| [Template variables](template-variables.md)        | Marking values, inferred inputs, linked uses and previews                              |
| [Matching](template-matching.md)                   | Finding a template in existing content, proposed values and guarded conversion         |
| [Repairs](template-repair.md)                      | Content that almost fits a template, accepted step by step                             |
| [Tools from matches](template-tools.md)            | Direct tool inputs, staged template sets, stale results and termination                |
| [Conditions and decimals](template-conditions.md)  | Regions shown by typed conditions, pending results and exact decimals                  |
| [Choices and computed values](template-choices.md) | Single and multiple selections, exact arithmetic and totals                            |
| [Template regions](template-regions.md)            | Isolating, copying and moving regions with their own answers                           |
| [Collections](template-collections.md)             | Repeating content over ordered items with stable identity                              |
| [Guarded actions](guarded-actions.md)              | Planned consequences, captured reads and stale requests                                |
| [Shared values](shared-values.md)                  | Owners in other documents, pinned revisions and access                                 |
| [Pinned regions](pinned-regions.md)                | Reusing a region of another document at an exact revision with local answers           |
| [Composition and extension](composition.md)        | Shared declarations, identity and version pinning                                      |
| [Verification](verification.md)                    | Reproducible checks, evidence and performance methodology                              |

## Consuming applications

- [Application design](design/README.md) links the human/agent workflow,
  document-product design and integration methods.
- [Development guides](development/README.md) link quality and configuration recipes.
- [Documentation index alias](README.md) remains a stable entry for existing links.

The [implementation inventory](../PLANS.md) records coverage and links the open
work. Issues schedule work against these requirements.
