# Conditions and exact decimals

Show a region only while a condition on the document's inputs holds. This guide
extends [template variables and linked uses](template-variables.md). A linked use
evaluates the condition of its region with its own answers, and so does each
[collection item](template-collections.md).

Run the complete example with `node examples/template-conditions.mjs` after
`bun run build`.

## Write a condition

```js
const region = author.nameRegion("row", "row", "service");
author.setCondition(region, {
  all: [
    { equals: [{ read: "installation", from: "document" }, { value: "yes" }] },
    { atLeast: [{ read: "units" }, { value: 10 }] },
    { not: { equals: [{ read: "price" }, { value: "10.50" }] } },
    { equals: [{ read: "currency" }, { value: "EUR" }] },
  ],
});
```

The condition is stored as JSON in the `when` property of `templateRegion`.
Every expression is an object with one operator.

| Expression                             | Result                                                               |
| -------------------------------------- | -------------------------------------------------------------------- |
| `{ read: path }`                       | The input at `path` in the scope that shows the region               |
| `{ read: path, from: "document" }`     | The document's own input, also inside a linked use                   |
| `{ value: x }`                         | Text, an integer or a boolean written in the condition               |
| `equals`                               | Both operands have the same value                                    |
| `less`, `atMost`, `greater`, `atLeast` | Order of two numbers. `atMost` and `atLeast` include the limit.      |
| `all`, `any`                           | Every operand holds, or at least one does. The list cannot be empty. |
| `not`                                  | The opposite of one condition                                        |

A read is a use like a variable or a binding. It makes the path an input, and it
can add a `type` or a `contract`. An input that only a condition uses needs
such a type unless it is text, for example `{ read: "signed", type: "boolean" }`.

Inside an [isolated region](template-regions.md), `from: "document"` reads that
region's own inputs, because the region stands in for the document.

To read an input of an enclosing linked use, connect the path with
`templateConnection`. An input shared from [another document](shared-values.md)
works the same way, and an unavailable one leaves the condition pending.

[Choices and computed values](template-choices.md) adds arithmetic, `if` and rounding.

## Read the result

`projectTemplate` reports the `conditions` of each scope.

| State     | Projection                                        | `complete`                      |
| --------- | ------------------------------------------------- | ------------------------------- |
| `met`     | The region's content                              | Depends on the answers it needs |
| `unmet`   | Nothing                                           | Its answers are not needed      |
| `pending` | An empty `templateRegion` node marks the position | `false`                         |

`reads` and `waitingFor` name each input by the linked use that holds the answer,
so a host can ask the right question once. An unknown input matters only while it
can change the result. When one operand of `all` fails, the condition is `unmet`
whatever the others are.

Leaving a region out changes no stored answer. Its inputs are reported as
`dormant`, keep their identity and return with the region. They can still be
edited and still have to satisfy their contracts. `previewTemplateImpact` marks
only the linked uses that a new answer affects.

## Evaluate facts without a document

`evaluateCondition(condition, lookup)` applies the same rules to facts the host
holds, such as a measured duration. `lookup` receives each read and returns its
`contract` and, when known, its `value`.

```js
const limit = { atMost: [{ read: "duration" }, { value: 15000 }] };
evaluateCondition(limit, () => ({ contract: { type: "integer" }, value: 15001 }));
// { state: "unmet", waitingFor: [] }
```

A failed measurement is an error of the host. Leave the value out to wait for it,
and do not turn the failure into a value.

## Exact decimals

A host declares an exact decimal as `{ type: "string", "x-decimal": true }`. An
author can declare one in the `contract` of a variable. The text needs plain
digits with an optional minus sign and fraction, at most 100 characters. Exponents,
separators and extra leading zeros are refused. The digits stay as written, so
`10.50` keeps its zero and equals `10.5`. An amount is [replaced as a whole](template-variables.md#format-decisions),
so two amounts entered at once never mix.

Integers and decimals compare exactly with each other. Text in a condition counts
as a decimal only beside a decimal input.

## Decisions

The tests named T04 and T07 in `template-conditions.test.ts` and `template-decimals.test.ts` hold the evidence.

1. **Integers stay ordinary numbers.** They compare directly. A value outside the
   safe integer range is refused, because JSON numbers there are not exact.
2. **Decimals are opt-in.** Only a field with `x-decimal` holds one. Codec does not
   guess from text that looks like a number.
3. **A `number` input is refused, whatever its value.** The candidate rule refused
   only a fractional value. In the test, a condition on a rate worked for 2
   and would have failed for the person who later entered 2.5. The author now
   learns it when writing the condition. Reading the input with
   `type: "integer"` narrows it, or the host declares a decimal.
4. **Currency belongs to the host.** It is an ordinary field and an ordinary
   equality. Codec attaches no unit to an amount.
5. **Unknown is a third state.** It is never treated as false. The candidate rule
   made every unanswered input pending. The service example showed that this asks
   for an amount that cannot matter once the currency rules the item out.
6. **The scope of a read is explicit.** A path without `from` never falls back to an
   outer input with the same name. Adding an input elsewhere cannot change what a
   condition means.
7. **Conditions read answers, not visibility.** An answer counts even when all its
   other uses are left out. Regions therefore cannot depend on each other in a cycle.

A condition is checked against its inputs before any of them is answered. A
mismatch names the region and the declarations that give the input its type.

## Limits

- Conditions compare scalars. Objects, lists and document content are refused.
- A comparison with a choice that an `enum` does not contain is accepted and never
  holds.
- A reference from shown content to a key in a region that is left out makes the
  projection invalid, and admission refuses the answer that causes it. While the
  region is pending, the reference is accepted.
