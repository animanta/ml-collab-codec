import { expect, test } from "bun:test";
import { defineTemplateSchema, parseDocument } from "../../src/index.ts";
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
