import { expect, test } from "bun:test";
import { declaresProperty, renameContract } from "../../src/template/contract-rename.ts";

const text = { type: "string" } as const;

test("Renaming a member reaches defaults, fixed values, choices and required names", () => {
  const contract = {
    type: "object",
    properties: {
      name: { ...text, maxLength: 9 },
      address: {
        type: "object",
        properties: { name: text, city: text },
        required: ["name"],
        default: { name: "Home", city: "Paris" },
      },
    },
    default: { name: "Ada", address: { name: "Office", city: "London" } },
    const: { name: "Ada", address: { name: "Office", city: "London" } },
    enum: [{ address: { name: "Office" } }, { address: { city: "Rome" } }, "none"],
  };
  const nested = renameContract(contract, ["address", "name"], "name", "alias");
  expect(nested).toEqual({
    type: "object",
    properties: {
      name: { ...text, maxLength: 9 },
      address: {
        type: "object",
        properties: { alias: text, city: text },
        required: ["alias"],
        default: { alias: "Home", city: "Paris" },
      },
    },
    default: { name: "Ada", address: { alias: "Office", city: "London" } },
    const: { name: "Ada", address: { alias: "Office", city: "London" } },
    enum: [{ address: { alias: "Office" } }, { address: { city: "Rome" } }, "none"],
  });
  expect(renameContract(nested, ["address", "alias"], "alias", "name")).toEqual(contract);
  expect(renameContract(contract, ["address", "street"], "street", "road")).toBe(contract);
  expect(() => renameContract(contract, ["address", "name"], "name", "city")).toThrow(
    "already exists",
  );
});

test("Renaming a member reaches oneOf and anyOf branches, which can also declare names", () => {
  for (const keyword of ["oneOf", "anyOf"]) {
    const branch = (name: string, value: string) => ({
      type: "object",
      properties: { [name]: { ...text, const: value }, city: text },
      required: [name],
    });
    const contract = {
      type: "object",
      properties: { name: text },
      [keyword]: [branch("name", "Ada"), branch("name", "Lin"), branch("title", "Dr")],
    };
    expect(renameContract(contract, ["name"], "name", "alias")).toEqual({
      type: "object",
      properties: { alias: text },
      [keyword]: [branch("alias", "Ada"), branch("alias", "Lin"), branch("title", "Dr")],
    });
    const outer = { type: "object", properties: { person: contract } };
    expect(declaresProperty(outer, ["person", "title"])).toBe(true);
    expect(declaresProperty(outer, ["person", "city"])).toBe(true);
    expect(declaresProperty(outer, ["person", "alias"])).toBe(false);
  }
});
