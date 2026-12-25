# Addendum — document computations and recipes

**Exploration only.** The [template language](template-language.md) stands on
its own. No extension, shared runtime, repository location or implementation
sequence has been decided. Revisit this note when the recipe language proposal
is available.

## A question worth testing

Could an author derive a cast list from a screenplay without keeping the list
in sync by hand? In pseudocode, one possible computation is

```text
speakers = select(script, "solo").character.name
cast = distinct(speakers)
```

A repeat could display that result. This example motivates a small vocabulary
of pure operations for inspecting fragments, filtering, grouping and transforming
collections. It also exposes the questions a language would need to answer.

- Does a query see authored applications, expanded host elements or a chosen
  projection? Expanding `solo` first can remove the very tag being queried.
- Which scope and revision can it read? Can the generated list select itself?
- How are unknown names, two people with the same name, order and item identity
  handled? A list of distinct spellings is only a list of credited names.
- Can a matcher verify the result given the source? Removing duplicates loses
  information. Never infer the original sequence from the cast list alone.

## Compare with the recipe proposal

The separate proposal starts from Makefile-like dependencies between shell
steps. Its intended language limits computation and access to I/O and explores
continuations for durable execution. Consider a sequence where the result of
a measurement determines a numeric parameter for the next operation. The
calculation can be specified before the measurement exists. After interruption,
the process should be able to resume at the relevant step with the right inputs.

Compare the proposals on one such example. Identify what each needs for values,
scope, missing data, types, expression trees, termination and resource limits.
Then ask whether sharing semantics, a library, or no code at all makes sense.
Distinguish resuming a suspended computation from deciding which completed
results remain valid after an edit. External operation identity and replay
safety belong in the execution discussion.

## Leave creative decisions open

A capability limit can exclude a particular shot. It cannot determine a new
shot breakdown, performance, prompt or line of dialogue. Changing to lip-sync
may require rewriting all four. Preserve the option to create ordinary content,
inspect evidence, reconsider the intent and introduce structure only when useful.
A person or agent can choose a different plan at every iteration. The availability
of a scripting language must never require encoding that judgment in a script.
