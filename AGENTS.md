# Agent instructions

## Shared agent workflow

Work directly on `main` using trunk-based development. Do not create task branches or use pull requests as the delivery path. Preserve unrelated work. Synchronize with `origin/main`, validate the integrated changes with the applicable repository checks, commit and push directly to `origin/main` without force. If the remote advances, reconcile, rerun affected checks and retry. Verify the commit is reachable from remote `main`. Respect branch protection and report any exact publication blocker and unpublished commit.

### Developer

Implement the assignment given directly by the owner or in GitHub Issues. Read the current issue body, linked requirements and any blockers before starting issue work. Continue into subsequent ready tasks only within an explicitly assigned autonomous scope. Observe any applicable acceptance gates. For a bounded assignment, recommend the next task when there is a useful one.

Write the delivery summary for someone who has not followed the task or its implementation. Explain the problem, why it mattered and how it fits into the larger goal when applicable. Describe what changed, the key decisions and their rationale, and any remaining gaps. Give concrete steps to verify the outcome, with the entry point or artifact and expected result. Report which checks actually ran, their results, any unverified boundaries, and the published commit. For issue work, record the outcome and verification evidence in the issue.

### Reviewer

Check the delivered behavior against the assignment, acceptance criteria and relevant contracts. Report what you verified and where evidence is missing. Search existing GitHub Issues before recording actionable findings. Update the matching issue or open a new issue for a bounded outcome.

Write each issue so a developer can pick it up without the review conversation. Explain the current behavior and evidence, why the task matters, the expected outcome and scope, key decisions already made, and any decisions delegated to the implementer. Include concrete acceptance checks with expected results. Link real blockers and explain what they prevent. Record required sequencing in the affected issues or the repository's existing plan when it matters. Avoid ranking independent work by default.

## Deliverable and authority

Start with [Codec product design](docs/design.md), then read the owning
[behavioral specification](docs/specification.md) and [acceptance criteria](docs/acceptance.md).
These documents define target behavior. [PLANS.md](PLANS.md) records the implementation
state and GitHub Issues own the remaining work. Explicit owner direction takes
precedence. Preserve accepted product behavior and resolve reversible engineering
choices autonomously. All repository-facing prose, identifiers, diagnostics, tests,
and comments are English; multilingual text fixtures are intentional.

The collaboration contract uses one scalar-prefix logical authority per document,
paired inclusion transformation, forward rebasing with private recovery, replica
request identity, stable effect origins and self-contained reversible records.
Collaborative own-group undo and redo preserve foreign work. Do not substitute
snapshot restoration, reject-all concurrency, or a multi-writer model.

The agent interface uses effective optional values. Do not reintroduce lexical
presence unions or collapse false, zero, and empty strings. Use public synthetic
fixtures and supported repository tools. Missing access to a private consumer,
paid provider or production system blocks only the check that needs it.

## Start an assignment

Inspect current `main` and preserve unrelated changes. Use the existing Bun setup
and lockfile. Identify the affected acceptance IDs and inspect their tests before
changing behavior. Use the legacy import rules in [Schemas](docs/schemas.md#legacy-compact-profiles).
Resolve delegated technical decisions in the owning specification when they change a
public contract, with short reasons and acceptance examples.

Choose the smallest coherent design that can pass the required rich-text, numeric,
invariant, and hidden-region scenarios. Do not silently replace OT with whole-node
last-writer-wins, locks, CRDTs, or rejection of every stale write. A separately named
optimistic-concurrency mode is permitted, but is not completion of the OT goal.

## Test-driven work loop

For each increment:

- Select a small group of acceptance IDs and write actual failing assertions first.
- Implement the minimum coherent behavior, including error cases and diagnostics.
- Run focused tests, then `bun run check:dev`; inspect failures rather than hiding them.
- Remove superseded code, temporary adapters, unused exports, and dependencies.
- Update the relevant behavioral contract or implementation inventory when needed, then continue.

For template work, follow the [full delivery plan](PLANS.md#document-derived-templates).
Replace superseded template contracts outright and update affected examples,
consumers and tests together. Preserve the behavioral coverage of C21–C25.
Legacy template compatibility is excluded. Keep established non-template
contracts and their regression tests intact. A prototype or increment proves
only its tested scope. Record remaining work against the full target before
claiming progress. Only the owner can reduce the agreed scope.

Keep passing prior cases within the applicable contract. Convert minimized property-test failures to regression
fixtures with a seed and explanation. Expected states come from the behavioral specification, not snapshots
blindly regenerated from the implementation. Never weaken an outcome solely to make
CI green. A genuine ambiguity should be resolved explicitly in the behavioral specification before coding
that behavior; do not manufacture a domain requirement absent from the handoff.

Use real public API integration tests in addition to unit tests. Test imports of the
built package and types. A mock OT engine, hard-coded demo transcript, or broad
conflict fallback does not satisfy the behavioral scenarios.

## Quality baseline

TypeScript with strict checking and Bun as the development/test runner. The clean
core has no filesystem, network, process, DOM, Node, or Bun runtime requirement.
Runtime facilities live in adapters/tooling and are passed in explicitly when needed.

Starting limits, configured in ESLint:

| Area                             | Maximum nonblank, noncomment lines per file |
| -------------------------------- | ------------------------------------------: |
| Production TypeScript            |                                         300 |
| Test, example, and tooling files |                                         450 |

Production/tooling functions start with an 80-line limit. Split by responsibility,
not arbitrary numbered fragments; test `describe` wrappers are exempt from the
function limit. These are engineering defaults chosen for this handoff, not numbers
previously dictated by the owner. Change them only with an explicit narrow reason,
not by disabling the rule globally or minifying code onto fewer lines.

ESLint and TypeScript detect local issues; Knip checks unused files, exports, and
dependencies. Do not mark all source files as entry points, add blanket ignores,
export dead helpers from the public index, or disable a gate to keep dead code.
Knip includes entry-file exports too. Keep public exports intentional and exercised by consumer tests. Any necessary
exception must be local and explained. Static analysis is not proof of reachability
through every plugin path; review registered runtime hooks deliberately.

No `any` as an escape hatch, broad `@ts-ignore`, empty catch blocks, silent recovery,
placeholder returns, speculative generic frameworks, or commented-out alternative
implementations. Do not add wrappers or dependencies before they are used. Prettier
handles layout; avoid style debates and duplicate formatting rules.

`clean` only removes generated outputs. Never clean source fixtures, source documents,
lockfiles, user files, or unrelated working-tree changes. Do not use destructive git
commands as a shortcut to a clean report.

## Acceptance test layout

The [acceptance inventory](docs/acceptance.md) lists 60 baseline IDs, the 54 revision families R01–R54, and the
remediation families MR01–MR44 ([library acceptance](docs/acceptance-library.md)) plus the
causal own-undo repair families MR45–MR46. Each ID has at
least one real `test("C01 ...", () => { ... })`-style case using its literal ID prefix;
the inventory guard recognizes all three. Keep the IDs. More tests for one ID
are welcome. P06 now requires working collaborative undo.
Use loops/parameterization inside that named case when appropriate. Add new scenarios
to ACCEPTANCE before assigning new baseline IDs.

The completion guard requires literal named cases and rejects `.todo`, `.skip`, and
`.only` in this directory. It is a small inventory check, not a testing framework and
not a proof of meaningful assertions. Do not game it with an empty callback or a
comment containing a fake test declaration. Required provider-baseline tests are
local deterministic tests; optional paid/live calls are a separate suite with
explicit environment-based skips.

Seeded property tests (transform TP1/inversion, diff law) and a simulated
authoritative server with three clients, pending queues, duplicate and reordered
delivery, rejection, undo/redo, and reconnect run with fixed small seeds in normal CI;
`bun run test:property` runs the larger reproducible budget (`PROPERTY_BUDGET`,
`PROPERTY_SEED_START`, `PROPERTY_STEPS`). Keep minimized counterexamples as pinned
regressions with their seed and explanation.

## Delivery evidence

Use the [verification guide](docs/verification.md) for the full gate, larger
property budgets, and runtime evidence. Record commands, results, versions and
unverified boundaries in the issue or delivery report. Keep status in PLANS.md
and tasks in GitHub. Keep design and API documentation focused on durable target
behavior, with examples reachable from docs/design.md. Preserve accepted consumer
references, local offline use and real package/runtime checks. Apache-2.0 and the
public GitHub repository are selected; npm publication needs separate authorization.
