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

function units({ units: own, scale: from }: Decimal, scale: number): bigint {
  return own * 10n ** BigInt(scale - from);
}

/** Negative, zero or positive as `a` is less than, equal to or greater than `b`. */
export function compareDecimals(a: Decimal, b: Decimal): number {
  const scale = Math.max(a.scale, b.scale);
  const difference = units(a, scale) - units(b, scale);
  return difference === 0n ? 0 : difference < 0n ? -1 : 1;
}

/** The scale of a sum is the larger one, so `10.50 + 2` is `12.50`. */
export function addDecimals(a: Decimal, b: Decimal): Decimal {
  const scale = Math.max(a.scale, b.scale);
  return { units: units(a, scale) + units(b, scale), scale };
}

export function subtractDecimals(a: Decimal, b: Decimal): Decimal {
  return addDecimals(a, { ...b, units: -b.units });
}

/** Exact, so the scales add up. */
export function multiplyDecimals(a: Decimal, b: Decimal): Decimal {
  return { units: a.units * b.units, scale: a.scale + b.scale };
}

/** Ties of the `half` modes go away from zero or to the even digit. `up` leaves zero, `down` nears it. */
export const ROUNDING_MODES = ["halfUp", "halfEven", "up", "down"] as const;
export type RoundingMode = (typeof ROUNDING_MODES)[number];

/** Give a number exactly `scale` fraction digits, adding zeros when it has fewer. */
export function roundDecimal(value: Decimal, scale: number, mode: RoundingMode): Decimal {
  if (scale >= value.scale) return { units: units(value, scale), scale };
  const divisor = 10n ** BigInt(value.scale - scale);
  const size = value.units < 0n ? -value.units : value.units;
  const [whole, rest] = [size / divisor, size % divisor];
  const half = rest * 2n - divisor;
  const away =
    mode === "up"
      ? rest > 0n
      : mode !== "down" && (half > 0n || (half === 0n && (mode === "halfUp" || whole % 2n === 1n)));
  const rounded = away ? whole + 1n : whole;
  return { units: value.units < 0n ? -rounded : rounded, scale };
}

export function formatDecimal({ units: value, scale }: Decimal): string {
  const digits = (value < 0n ? -value : value).toString().padStart(scale + 1, "0");
  const cut = digits.length - scale;
  const fraction = scale === 0 ? "" : `.${digits.slice(cut)}`;
  return `${value < 0n ? "-" : ""}${digits.slice(0, cut)}${fraction}`;
}
