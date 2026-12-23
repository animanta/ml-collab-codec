import { expect, test } from "bun:test";
import { computeValue, defineTemplateSchema, parseDocument } from "../../src/index.ts";
import type { TemplateExpression } from "../../src/index.ts";
import { offer } from "../support/templates.ts";

const own = '<service id="s" units="12" price="12.50" currency="EUR" />';

test("T04 A decimal contract holds in ordinary documents, references and variants", () => {
  const parse = (price: string) =>
    parseDocument(
      own.replace("12.50", price).replace(/^/, '<offer id="o">') + "</offer>",
      offer.host,
    );
  for (const price of ["0", "-0.50", "12.50", "9".repeat(60)]) expect(parse(price).ok).toBe(true);
  for (const price of ["", "+1", "01", "1.", ".5", "1e3", "1,5", " 1", "9".repeat(101)])
    expect(parse(price)).toMatchObject({
      ok: false,
      diagnostics: [{ code: "invalidValue", message: 'expected an exact decimal such as "12.50"' }],
    });
  const variant = (props: object) =>
    defineTemplateSchema({
      id: "v",
      version: "1",
      rootTag: "v",
      components: {
        v: {
          identity: "none",
          props: { type: "object", properties: { price: props } },
          content: { mode: "none" },
        },
      },
    });
  const { host } = variant({ anyOf: [{ type: "string", "x-decimal": true }, { type: "boolean" }] });
  expect(parseDocument('<v price="1.0" />', host).ok).toBe(true);
  expect(parseDocument('<v price="one" />', host).ok).toBe(false);
  expect(() => variant({ type: "number", "x-decimal": true })).toThrow("requires a string type");
  expect(() => variant({ type: "string", "x-decimal": true, default: "ten" })).toThrow(
    "default is invalid",
  );
});

test("T04 Exact arithmetic keeps scales and rounds only as declared", () => {
  const value = (expression: unknown) =>
    computeValue(expression as TemplateExpression, () => ({ contract: {} })).value;
  expect(value({ add: [{ value: "0.1" }, { value: "0.2" }] })).toBe("0.3");
  expect(value({ add: [{ value: "10.50" }, { value: 2 }] })).toBe("12.50");
  expect(value({ subtract: [{ value: "1" }, { value: "1.00" }] })).toBe("0.00");
  expect(value({ multiply: [{ value: "-0.05" }, { value: "0.5" }] })).toBe("-0.025");
  expect(value({ multiply: [{ value: 6 }, { value: 7 }, { value: 2 }] })).toBe(84);
  const modes = ["halfUp", "halfEven", "up", "down"];
  const rounded = (text: string, scale = 2) =>
    modes.map((mode) => value({ round: { value: text }, scale, mode }));
  expect(rounded("2.345")).toEqual(["2.35", "2.34", "2.35", "2.34"]);
  expect(rounded("2.355")).toEqual(["2.36", "2.36", "2.36", "2.35"]);
  expect(rounded("-2.345")).toEqual(["-2.35", "-2.34", "-2.35", "-2.34"]);
  expect(rounded("2.3401")).toEqual(["2.34", "2.34", "2.35", "2.34"]);
  expect(rounded("-0.001")).toEqual(["0.00", "0.00", "-0.01", "0.00"]);
  expect(rounded("7")).toEqual(["7.00", "7.00", "7.00", "7.00"]);
  expect(rounded("0.5", 0)).toEqual(["1", "0", "1", "0"]);
  expect(() => value({ add: [{ value: Number.MAX_SAFE_INTEGER }, { value: 1 }] })).toThrow(
    "outside the range of exact integers",
  );
  const long = { value: `0.${"1".repeat(90)}` };
  expect(() => value({ multiply: [long, long] })).toThrow("Round it");
  expect(value({ round: { multiply: [long, long] }, scale: 4, mode: "down" })).toBe("0.0123");
});
