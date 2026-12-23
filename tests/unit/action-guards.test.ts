import { expect, test } from "bun:test";
import {
  captureActionGuards,
  decodeActionGuards,
  staleAction,
} from "../../src/core/action-guards.ts";
import type { ActionRead } from "../../src/core/action-guards.ts";
import { ChangeBuilder } from "../../src/core/builder.ts";
import { ROOT_ID } from "../../src/core/table.ts";
import { setupGame } from "../support/game.ts";
import { build, envelope } from "../support/requests.ts";
import { contract, open } from "../support/templates.ts";

const table = open('<contract id="c"><p id="a">A</p><p id="b">B</p></contract>', contract);
const stale = (read: ActionRead, edit: (builder: ChangeBuilder) => unknown): boolean => {
  const builder = new ChangeBuilder(table, { replica: "test", seq: 1 });
  edit(builder);
  return staleAction(builder.current(), captureActionGuards(table, [read]));
};

test("A read of all properties notices ones that did not exist", () => {
  const read = { node: "a", properties: true } as const;
  expect(stale(read, (builder) => builder.set("a", "color", "blue"))).toBe(true);
  expect(stale(read, (builder) => builder.set("b", "color", "blue"))).toBe(false);
});

test("A read of the next sibling ignores changes elsewhere among the siblings", () => {
  const insert = (index: number) => (builder: ChangeBuilder) =>
    builder.insertNode(ROOT_ID, index, { id: "n", tag: "p" });
  const found = [0, 1, 2].map((index) => [
    stale({ node: "a", next: true }, insert(index)),
    stale({ node: "b", next: true }, insert(index)),
  ]);
  expect(found).toEqual([
    [false, false],
    [true, false],
    [false, true],
  ]);
});

test("A request with contradictory or malformed reads is refused", () => {
  const decode = (read: object) => () =>
    decodeActionGuards([{ node: "a", expected: "[]", ...read }]);
  expect(decode({ next: true })()).toEqual([{ node: "a", next: true, expected: "[]" }]);
  for (const read of [
    { next: false },
    { properties: "yes" },
    { next: true, properties: true },
    { next: true, property: "x" },
    { properties: true, templatePath: "x" },
    { property: "x", templatePath: "x" },
  ])
    expect(decode(read)).toThrow("invalid action read");
});

test("A read of the next sibling needs access to that sibling", () => {
  const attempt = (node: string) => {
    const game = setupGame();
    const full = game.fullView();
    const request = envelope(
      "replica-alice",
      1,
      0,
      build(full, "replica-alice", 1, (builder) => builder.set("cardA1", "rank", "2")),
    );
    const guards = captureActionGuards(full, [{ node, next: true }]);
    const meta = { ...request.meta, policy: "test/1", guards };
    return JSON.stringify(game.submit({ ...request, meta }, { actor: "alice" }).eventsFor("alice"));
  };
  expect(attempt("cardA1")).toContain('"outcome":"applied"');
  // Alice may see neither Bob's hand, which follows her own, nor what is in it.
  for (const node of ["handA", "handB", "cardB1"])
    expect(attempt(node)).toContain("not authorized");
});
