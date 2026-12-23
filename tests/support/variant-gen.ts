import { CollectionAuthor, ROOT_ID, createAllocator, projectTemplate } from "../../src/index.ts";
import type { ContentItem, JsonValue, Table, TemplateScope } from "../../src/index.ts";
import { isJsonArray } from "../../src/core/types.ts";
import type { Rng } from "./random.ts";
import { contract, draft, open, shown } from "./templates.ts";
import { choice, derive, only, repeat, variable } from "./variants.ts";

const words = ["a", "b c", "x1", "12", "é"];

/**
 * Source of a random template with nested conditions, choices, repetitions, shared collections and
 * computed values. Inputs have few names, so that parts often depend on each other.
 */
export function variedTemplate(rng: Rng): string {
  let count = 0;
  const id = (kind: string): string => `${kind}${(count += 1)}`;
  /** Scopes that show the computed value `k`, outermost first. */
  const derived = [false];
  const condition = (): unknown =>
    rng.chance(0.5)
      ? { greater: [{ read: `n${rng.int(2)}`, type: "integer" }, { value: 4 }] }
      : { equals: [{ read: `s${rng.int(2)}` }, { value: "a" }] };
  const value = (): string => {
    const kind = rng.int(5);
    if (kind < 2) return variable(id("v"), `n${rng.int(2)}`, "integer");
    if (kind < 4) return variable(id("v"), `s${rng.int(2)}`);
    derived[derived.length - 1] = true;
    return variable(id("v"), "k", "integer");
  };
  const scoped = (content: () => string): string => {
    derived.push(false);
    const shows = content();
    const sum = { add: [{ read: "n0", type: "integer" }, { value: 1 }] };
    return derived.pop() === true ? shows + derive(id("c"), "k", sum) : shows;
  };
  const select = (content: () => string): string =>
    choice(id("h"), id("c"), rng.chance(0.4) ? "many" : "one", { one: content(), two: content() });
  const inline = (depth: number, scope: string): string => {
    const inner = (): string => inline(depth + 1, scope);
    const kind = rng.int(depth > 1 ? 4 : 8);
    if (kind < 3) return `${rng.pick(["-", "due", "No"])} ${value()}${rng.pick([" ", ";"])}`;
    if (kind === 3) return rng.pick(["+", "ok "]);
    if (kind === 4) return only(id("r"), condition(), inner());
    if (kind === 5) return select(inner);
    if (kind === 6)
      return repeat(
        id("m"),
        `w${depth}${scope}`,
        scoped(() => inline(depth + 1, `${scope}w`)),
      );
    return `<em>${inner()}</em>`;
  };
  const several = (limit: number, make: () => string): string =>
    Array.from({ length: 1 + rng.int(limit) }, make).join("");
  const block = (depth: number, scope: string): string => {
    const kind = rng.int(depth > 1 ? 2 : 6);
    if (kind < 2) return `<p id="${id("p")}">${several(2, () => inline(1, scope))}</p>`;
    if (kind === 2) return only(id("r"), condition(), block(depth + 1, scope));
    if (kind === 3) return select(() => block(depth + 1, scope));
    const order = rng.chance(0.25) ? { orderBy: "n0", descending: rng.chance(0.5) } : undefined;
    const content = scoped(() => several(2, () => block(depth + 1, `${scope}b`)));
    return repeat(id("m"), `b${depth}${scope}`, content, order);
  };
  return scoped(() => several(3, () => block(0, "")));
}

interface Filled {
  /** A document with only the content that the template shows, under other identities. */
  readonly content: Table;
  readonly rows: number;
  readonly use: string;
  readonly scopes: readonly TemplateScope[];
}

/** Answer everything a use of the region `r` asks for. Undefined when it then shows nothing. */
export function fill(table: Table, rng: Rng): Filled | undefined {
  let use = "";
  const filled = draft(table, contract, (author, builder) => {
    const collections = new CollectionAuthor(builder, contract, createAllocator("i"));
    use = author.insertUse(ROOT_ID, 0, "r");
    const next = () =>
      projectTemplate(builder.current(), contract)
        .scopes.filter(({ instance: [first] }) => first === use)
        .flatMap(({ instance, inputs }) => inputs.map((input) => ({ instance, ...input })))
        .find(({ state }) => state === "unanswered");
    for (let input = next(); input !== undefined; input = next()) {
      const { instance, path } = input;
      if (input.contract !== undefined)
        author.setAnswer(instance, path, answer(input.contract, rng));
      else {
        collections.supplyEmpty(instance, path);
        for (let items = rng.int(4); items > 0; items -= 1)
          collections.insertItem(instance, path, 0);
      }
    }
  });
  const projection = projectTemplate(filled, contract);
  const own = (projection.root.content ?? []).filter(
    (item) => typeof item !== "string" && item.id?.startsWith(`${use}/`) === true,
  );
  if (own.length === 0) return undefined;
  let count = 0;
  const plain = (item: ContentItem): ContentItem =>
    typeof item === "string"
      ? item
      : {
          ...item,
          ...(item.id === undefined ? {} : { id: `z${count++}` }),
          content: (item.content ?? []).map(plain),
        };
  const root = { id: "c", tag: "contract", props: {}, content: own.map(plain) };
  return {
    content: open(shown({ ...projection, root }, contract), contract),
    rows: own.length,
    use,
    scopes: projection.scopes,
  };
}

function answer({ enum: options, type }: Readonly<Record<string, JsonValue>>, rng: Rng): JsonValue {
  if (options !== undefined && isJsonArray(options)) return rng.pick(options);
  return type === "integer" ? rng.int(9) : type === "boolean" ? rng.chance(0.5) : rng.pick(words);
}
