/** Text form of an exact decimal: no exponent, sign prefix `+` or redundant leading zero. */
export const DECIMAL_PATTERN = "^(?=.{1,100}$)-?(0|[1-9][0-9]*)(\\.[0-9]+)?$";

const pattern = new RegExp(DECIMAL_PATTERN, "u");

/** The exact number `units / 10 ** scale`. The authored text stays with its owner. */
export interface Decimal {
  readonly units: bigint;
  readonly scale: number;
}

export function parseDecimal(text: string): Decimal | undefined {
  if (!pattern.test(text)) return undefined;
  const [whole = "", fraction = ""] = text.split(".");
  return { units: BigInt(whole + fraction), scale: fraction.length };
}

/** Negative, zero or positive as `a` is less than, equal to or greater than `b`. */
export function compareDecimals(a: Decimal, b: Decimal): number {
  const scale = Math.max(a.scale, b.scale);
  const at = ({ units, scale: own }: Decimal): bigint => units * 10n ** BigInt(scale - own);
  const difference = at(a) - at(b);
  return difference === 0n ? 0 : difference < 0n ? -1 : 1;
}
