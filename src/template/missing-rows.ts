import type { Run } from "./match-groups.ts";
import type { MissingRow } from "./lessons.ts";
import { pairItems } from "./pairing.ts";
import type { PairingOptions } from "./pairing.ts";

/**
 * The items that some places lack, when they show fewer than another place and the evidence says
 * which ones they do show. Rows that disagree or that nothing tells apart give no answer.
 */
export function missingRows(
  runs: readonly Run[],
  options: PairingOptions,
): { readonly run: Run; readonly missing: readonly MissingRow[] }[] {
  const most = Math.max(...runs.map(({ items }) => items.length));
  const short = runs.filter(({ items, partial }) => !partial && items.length < most);
  const relaxed = runs.map((run) => (short.includes(run) ? { ...run, partial: true } : run));
  const [first, ...others] = relaxed;
  if (short.length === 0 || first === undefined) return [];
  const { items, unpaired, problem, order } = pairItems([first, ...others], options);
  if (problem !== undefined || unpaired.length > 0) return [];
  return relaxed.flatMap((run, index) => {
    const original = runs[index];
    if (original === undefined || !short.includes(original)) return [];
    const missing: MissingRow[] = [];
    let before = 0;
    // Without the field that decides the order, a new row comes last.
    const isHere = (at: number) => items[at]?.some((member) => member.run === run) === true;
    const all = items.map((_, at) => at);
    const known = order(run) ?? [...all.filter(isHere), ...all.filter((at) => !isHere(at))];
    for (const at of known) {
      const members = items[at] ?? [];
      if (isHere(at)) before += 1;
      else
        missing.push({ before, values: options.values.merged(members.map(({ group }) => group)) });
    }
    return [{ run: original, missing }];
  });
}
