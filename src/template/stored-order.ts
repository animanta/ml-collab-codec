/**
 * An order of `count` items that agrees with every chain, or undefined when none does. Items that
 * no chain relates stay as close to the given order as the chains allow.
 */
export function mergeOrders(
  count: number,
  chains: readonly (readonly number[])[],
): number[] | undefined {
  const before = Array.from({ length: count }, (): number[] => []);
  for (const chain of chains)
    chain.forEach((item, at) => {
      const previous = chain[at - 1];
      if (previous !== undefined) before[item]?.push(previous);
    });
  const order: number[] = [];
  const state = new Map<number, "open" | "done">();
  for (let start = 0; start < count; start += 1) {
    const stack = [start];
    for (let item = stack.at(-1); item !== undefined; item = stack.at(-1)) {
      const waiting = (before[item] ?? []).filter((other) => state.get(other) !== "done");
      if (state.get(item) !== "done" && waiting.length > 0) {
        // Work that is still open further down the stack waits for itself.
        if (waiting.some((other) => state.get(other) === "open")) return undefined;
        state.set(item, "open");
        stack.push(...waiting.reverse());
        continue;
      }
      if (state.get(item) !== "done") order.push(item);
      state.set(item, "done");
      stack.pop();
    }
  }
  return order;
}
