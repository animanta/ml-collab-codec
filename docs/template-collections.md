# Collections and repeated content

Show one ordered collection in several places, each with its own layout. Editing
an item in one place updates it everywhere. This guide extends the
[native template format](template-variables.md).

Run the complete example with `node examples/template-collections.mjs` after `bun run build`.

## Stored format

```html
<offer id="o">
  <prices id="p">
    <templateRepeat id="m" over="services">
      <price id="row" />
      <templateBinding id="b" element="row" property="service" path="name" />
      <templateBinding id="c" element="row" property="amount" path="amount" />
    </templateRepeat>
  </prices>
  <templateCollection id="s" path="services">
    <templateItem id="design">
      <templateAnswer id="x" path="name">Design</templateAnswer>
      <templateAnswer id="y" path="amount" value="2" />
    </templateItem>
  </templateCollection>
</offer>
```

| Element              | Meaning                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `templateRepeat`     | Shows its content once for each item of the collection `over`. `orderBy` and `descending` choose an order for this place only. |
| `templateCollection` | The only stored copy of a collection. It is placed like an answer, or inside an item.                                          |
| `templateItem`       | One item with its answers and nested collections. Its ID is its identity.                                                      |

A path inside a repetition belongs to the item. To show a value of the enclosing
scope, connect it with `templateConnection`, as in a linked use:
`author.connect(repeat, "currency", "currency")`. Every item then shares it.
[Conditions](template-conditions.md) inside a repetition are evaluated for each item.

## Author

`CollectionAuthor` compiles edits like `TemplateAuthor` does and takes the same arguments.

| Method                                       | Effect                                                                      |
| -------------------------------------------- | --------------------------------------------------------------------------- |
| `repeat(first, last, over, options)`         | Turns adjacent siblings into repeated content                               |
| `setOrder(repeat, { by, descending })`       | Orders one repetition by a scalar field of the item, or by the stored order |
| `insertItem(instance, path, index, answers)` | Adds an item and returns its ID                                             |
| `moveItem`, `removeItem`                     | Reorder or remove by item ID                                                |
| `supplyEmpty(instance, path)`                | States that the collection has no items                                     |
| `copyCollection(from, to)`                   | Copies the items with fresh IDs                                             |

The content selected for `repeat` stands for one item, which takes over its current
answers. If the collection exists already, that is its first item or the `item`
named in the options, and answers for the same field have to agree.

A path that is also used outside the selection could mean two things, so `repeat`
refuses it and names the uses. List it in `shared` to keep one answer for all
items, or in `fields` to copy the current answer into the item.

Values marked later inside repeated content are stored for every item that shows
them, so marking changes nothing visible.

Other rows that already show further items are not absorbed. Adopt them as below, or let
[matching](template-matching.md#tables-and-other-repeated-content) find which row belongs to which item.

### Adopt rows that already exist

A price list and a schedule both show “Design” and “Review”, in different orders, and nothing is
marked yet. The author decides which rows show the same item. In one transaction:

1. Mark the fields of the first price and `repeat` it. The collection now has one item.
2. Read the values of the second price, pass them to `insertItem` and delete that row. The
   repetition shows it again.
3. In the schedule, keep one delivery. Read the others, write their fields to their items with
   `setAnswer([item], field, value)` and delete those rows.
4. Mark the kept delivery and pass its item to `repeat`:

```js
const deliveries = collections.repeat("delivery", "delivery", "services", { item: second });
collections.setOrder(deliveries, { by: "month" });
```

The document looks the same afterwards. `repeat` refuses a row whose values differ from its item.
Rows that were deleted are shown under IDs of their items. Run the whole sequence on prose
and on property rows with `node tests/fixtures/template-author-rows.mjs` after `bun run build`.
It gives the same inputs as matching the document against a known template.

## Choices and computed values of an item

A [choice](template-choices.md) inside repeated content has a selection for each item.
A computed value inside it is computed once for each item, and every place that shows
the collection can show it or order by it:

```js
author.compute("cost", { multiply: [{ read: "units" }, { read: "rate" }] }, repeat);
```

The expression reads fields of the item. Values of the document need `from: "document"`,
because a connection belongs to one place and the result has to be the same in all.

A total of the document can [add up the items](template-choices.md#add-up-a-collection).

## Rename a field

Pass the ID of any repetition that shows the collection, or of the stored collection:

```js
planTemplateRename(table, schema, "name", "title", {}, repeat);
```

The rename covers every repetition of the collection with its order, conditions and computed
values, every sum over it, every stored item, and linked uses with their own or a shared collection. Fields of
nested items and of the document keep their names, also when they are spelled alike. A path that
a repetition takes from its surroundings is renamed in that place alone. A
[pinned region](pinned-regions.md) that shows the items keeps the names of its source, so the
rename is refused. An item or repetition added meanwhile makes the request stale.

## Read and write back

`projectTemplate` reports the collection as an input whose `items` lists the item IDs in
stored order. Each item has one entry in `scopes`, however many places show it,
with the contracts of all places merged. Its `content` holds what all of them show.

A shown element's ID starts with the item ID, for example `design/row`. Everything
before the last slash is the `instance`, so an edit in any place finds its answer:

```js
author.setAnswer("design/row".split("/").slice(0, -1), "name", "Review");
```

`previewTemplateImpact` lists the items an edit changes. `editsOnlyAnswers` accepts
adding, moving and removing items, because the collection is an answer. The repeated
content itself needs authoring rights.

## Decisions

The tests in `template-collections.test.ts`, `template-repetition.test.ts` and
`template-item-values.test.ts` hold the evidence.

1. **Items are elements, not array members.** Concurrent edits, moves and undo then
   follow the item. Two rows that look the same stay different.
2. **Never supplied differs from empty.** Without a `templateCollection` the input is
   unanswered, the projection is incomplete and an empty `templateRepeat` marks the
   position. A collection without items is a complete answer and shows nothing.
3. **One contract for all places.** Types merge across every repetition of the
   collection, also when it has no items. A disagreement is refused at both uses.
4. **Sharing is explicit.** A path inside never falls back to an outer one with the
   same name, as in conditions.
5. **Order belongs to the place.** The collection keeps one stored order. Integers and
   [exact decimals](template-conditions.md#exact-decimals) are compared by value and text by
   its character codes. Equal values keep the stored order. An item without the value comes last and
   leaves the projection incomplete.
6. **Domain keys held by an item stay as they are.** They are data. A key written in the
   repeated content gets the item ID in front, as in a linked use.
7. **A computed field belongs to the item, not the place.** Otherwise two places could show
   different amounts for one item. Computing it in two places is refused, and so is a
   computed value or choice that depends on a connection of one place.
8. **A linked use has its own collection.** Connect the path to share one instead.

A linked use or an isolated region inside repeated content belongs to that content.
Its own answers are the same for every item. Connect its inputs to give each item
its own value.

Isolating or copying a region moves or copies its collections by the
[rules for answers](template-regions.md#isolate). Copied items get fresh IDs.

A [pinned region](pinned-regions.md) keeps its repetitions but never the items. Each use has
its own collection.

## Limits

- [Matching](template-matching.md) takes everything that a repetition of the searched document
  shows, or nothing of it.
- [Repair](template-repair.md#optional-parts-alternatives-and-rows) adds and corrects rows of ordinary content. It never
  changes what a stored repetition shows, because one stored row stands for all items.
- One rename changes about 1,000 properties at most, so a field that is answered in more items cannot
  be renamed in one step.
- A region inside repeated content, or inside an item's answer, cannot be isolated in place.
- A value computed for an item of a nested collection cannot read the item around it. Items
  connected into a use of an isolated region cannot compute with `from: "document"`.
- An item cannot take a value from [another document](shared-values.md). Connect it to a
  shared value of the enclosing scope. Other documents can refer to a value of an item.
- Editing an item always gets the complete projection at admission. A document of 6,000
  rows with 1,000 items shown twice took about 0.13 seconds.
