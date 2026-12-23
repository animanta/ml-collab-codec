import type { KeyPair } from "./match-properties.ts";

/** The names a key can have, innermost repetition first. */
export function keyNames({ key, within: uses }: KeyPair["source"]): string[] {
  return uses.map((_, depth) => [...uses.slice(0, uses.length - depth), key].join("/")).concat(key);
}

/** Keys declared inside the match may be renamed together. Any other reference has to be equal. */
export function brokenKey(pairs: readonly KeyPair[]): (KeyPair & { message: string }) | undefined {
  const renamed = new Map<string, string>();
  const own = new Set<string>();
  for (const { role, template, source } of pairs) {
    if (role !== "definition") continue;
    const target = keyNames(source)[0] ?? source.key;
    renamed.set(keyNames(template)[0] ?? template.key, target);
    own.add(target);
  }
  for (const pair of pairs) {
    if (pair.role !== "reference") continue;
    const inner = keyNames(pair.template).find((name) => renamed.has(name));
    const target = keyNames(pair.source);
    const fits =
      inner === undefined
        ? pair.template.key === pair.source.key && !target.some((name) => own.has(name))
        : target.find((name) => own.has(name)) === renamed.get(inner);
    if (!fits)
      return { ...pair, message: `reference "${pair.source.key}" leads to a different element` };
  }
  return undefined;
}
