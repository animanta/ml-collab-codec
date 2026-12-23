# Choices and computed values

Let a person select alternatives, and derive totals from the answers. This guide
extends [conditions and exact decimals](template-conditions.md), whose
expressions it uses. Both work the same on prose and on whole rows.

Run the complete example with `node examples/template-choices.mjs` after
`bun run build`.

## Offer a choice

```js
author.createChoice(
  [
    { region: card, option: "card" },
    { region: bank, option: "transfer" },
  ],
  { path: "payment", select: "one" },
);
author.setAnswer([], "payment", "card");
```

The regions have to be adjacent. They become children of one `templateChoice` element.

| `select` | Answer                                               | Limits                                                               |
| -------- | ---------------------------------------------------- | -------------------------------------------------------------------- |
| `one`    | The name of an alternative, stored as text at `path` | Exactly one. Any other name is refused.                              |
| `many`   | A boolean at `path.option` for each alternative      | Any number, or as many as the optional `minimum` and `maximum` allow |

Use `many` with `maximum: 1` when nothing has to be selected.

An alternative is a region with a [condition](template-conditions.md#read-the-result)
that the choice supplies, so its state is reported under `conditions`. Before the
selection is known, it is `pending` and leaves a placeholder. Answers inside an
alternative that is not selected stay stored and return with it. An alternative
can also have its own `when`, and is then shown only if both hold. Content is
shown in document order, whatever the order of selection.

With `many`, an alternative without an answer is undecided and keeps the document
incomplete. Once the maximum is reached, the undecided ones count as not
selected. A selection is refused when it exceeds the maximum or can no longer reach the
minimum. The diagnostic names the choice and the answers involved.

## Compute a value

```js
author.compute("total", {
  round: { multiply: [{ add: [{ read: "design" }, { read: "review" }] }, { value: "1.19" }] },
  scale: 2,
  mode: "halfUp",
});
```

The result is an ordinary input for variables, bindings, conditions and other
expressions. The document stores the expression as a `templateComputed` element,
never the result. Pass a region as the third argument to let every linked use of it
compute with its own answers, or a repetition to compute once for each
[item](template-collections.md#choices-and-computed-values-of-an-item).

| Expression                              | Result                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------- |
| `add`, `multiply`                       | Sum or product of two or more numbers                                     |
| `subtract`                              | The first number minus the second                                         |
| `if: [condition, a, b]`                 | `a` while the condition holds, otherwise `b`. Both need compatible types. |
| `round: x` with `scale` and `mode`      | An exact decimal with that many fraction digits, from 0 to 50             |
| `sum: collection` with `of: x`          | `x` of every item, added up. See [below](#add-up-a-collection).           |
| Any [condition](template-conditions.md) | A boolean                                                                 |

Integers give an integer. If one operand is an exact decimal, the result is one,
with every digit kept: `"10.50"` plus `2` is `"12.50"`, and `3` times `"0.335"` is
`"1.005"`. Text written in arithmetic is a decimal. Only `round` drops
digits. `halfUp` moves ties away from zero, `halfEven` to the even digit. `up` moves
every remainder away from zero, and `down` drops it.

An input that a computed value supplies has the state `computed`, or `pending` while a needed
answer is missing. Its `computed` field lists what it `reads` and is
`waitingFor`. A condition that waits for a total names the missing amounts, not the total.

`compute` replaces an equal answer at the same path and refuses a different one.
Afterwards the path accepts no answer, connection or shared owner. To compute without a
document, use `computeValue(expression, lookup)`, which works like
[`evaluateCondition`](template-conditions.md#evaluate-facts-without-a-document).

## Add up a collection

```js
author.compute("total", { sum: "services", of: { read: "amount" } });
```

`sum` names a [collection](template-collections.md). Paths in `of` belong to the item,
and `from: "document"` reads the document, as in a
[condition](template-conditions.md) inside a repetition. `of` can be any numeric
expression, also a value that the item computes or the sum of a nested collection.
`{ sum: "services", of: { value: 1 } }` counts the items.

An empty collection totals zero. One that was never supplied keeps the total pending, and so
does an item without its amount. `waitingFor` then names the collection or the item.
The type of `of` is the type of the total, so a mismatch is refused before any item exists.
Which places show the items, and in which order, makes no difference.

## Count only what is selected

An expression reads answers, whether or not they are shown. State the rule where it matters:

```js
{
  add: [{ read: "base" }, { if: [{ read: "extras.support" }, { read: "fee" }, { value: 0 }] }];
}
```

While support is not selected, its fee is `dormant` and does not have to be known.

## Decisions

The tests named T04 in `template-choices.test.ts`, `template-computed.test.ts`,
`template-sums.test.ts` and `template-decimals.test.ts` hold the evidence.

1. **The alternatives are the declaration.** The accepted names come from the regions,
   so no list can disagree with the document. If another use of the path
   rules a name out, both sites are reported.
2. **One answer for each optional alternative.** Two people can then select
   different clauses at the same moment and keep both. A single list would refuse the
   second. A clause added later is visibly undecided instead of silently left out.
3. **One name for a single choice.** Two concurrent selections conflict. Separate
   booleans would merge into two selected alternatives.
4. **The result is never stored.** It cannot be out of date, and undo needs no
   special case.
5. **The expression supplies the type.** A decimal total bound to an integer
   property is refused before any amount is known, and both declarations are named.
6. **`if` was added to the candidate operators.** The scenario needs a total without the
   amounts of clauses that are left out. Reading visibility instead would let
   regions and values depend on each other in a cycle.
7. **No division.** Its result can have endless digits. Multiply by a decimal and round.
8. **Cycles are refused when written.** The diagnostic names every value in the cycle. An
   enclosing scope never reads a linked use, so a cycle stays within one scope and the
   items of its collections.
9. **A sum depends on single fields.** An item can show its share of a total that adds up
   another field. Only a total that needs its own result is refused.
10. **The operand is an expression.** `units` times `rate` can be added up directly, without
    a computed value that every item would have to carry.

## Regions and matching

- A linked use repeats a whole choice, not one alternative.
- An alternative cannot be [isolated](template-regions.md) itself. Isolate a region inside it.
- Isolating a region that shows a total from outside copies its current value, if
  the path is listed in `localize`. A total computed inside and used outside has to
  be computed outside first.
- [Matching](template-matching.md) reads choices and totals of the searched document. A
  template that contains them is refused until
  [#87](https://github.com/animanta/ml-collab-codec/issues/87).

## Limits

- `computeValue` and `evaluateCondition` have no items, so they refuse a sum. Add up the amounts
  in the host.
- A sum over a connected collection in a linked use takes its type from the region. Give the
  read a `type` or `contract` if nothing in the region does.
- An option of `many` is one path segment. A choice of `one` holds text, so it cannot
  drive a numeric property directly.
- Rounding always gives a decimal. An integer property needs an integer expression.
- An integer result has to stay in the safe integer range, and a decimal result within 100
  characters.
