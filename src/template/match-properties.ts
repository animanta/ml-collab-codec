import { mapReferenceRoles } from "../composition/fragments.ts";
import { canonicalJson } from "../core/change-codec.ts";
import type { SchemaProfile } from "../core/schema.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import type { Pattern } from "./pattern.ts";
import type { BoundProperty, Element, Link, Sequence } from "./units.ts";

/** Content a hole took, or a property that a binding took. */
export interface Taken {
  readonly kind: "taken";
  readonly path: string;
  readonly site: string;
  readonly value?: JsonValue;
  readonly link?: Link;
  readonly range?: { readonly sequence: Sequence; readonly from: number; readonly to: number };
  readonly property?: { readonly node: string; readonly name: string };
}

interface Paired {
  readonly kind: "paired";
  readonly template: string;
  readonly source: string;
}

export interface KeyPair {
  readonly kind: "key";
  readonly role: "definition" | "reference";
  readonly template: { readonly key: string; readonly within: readonly string[] };
  readonly source: { readonly key: string; readonly within: readonly string[] };
  readonly site: string;
  readonly place: { readonly sequence: Sequence; readonly at: number };
}

export type Fact = Taken | Paired | KeyPair;

export interface Trail {
  readonly fact: Fact;
  readonly previous: Trail | undefined;
}

interface PropertyFailure {
  readonly kind: "structure" | "constraint";
  readonly site: string;
  readonly path?: string;
  readonly message: string;
}

/** Compare one element's properties, or say why the template does not produce them. */
export class PropertyMatcher {
  constructor(
    private readonly pattern: Pattern,
    private readonly host: SchemaProfile,
  ) {}

  compare(
    template: Element,
    source: Element,
    place: KeyPair["place"],
    trail: Trail | undefined,
  ): { readonly trail: Trail } | PropertyFailure {
    const fail = (message: string): PropertyFailure => ({
      kind: "structure",
      site: template.site,
      message,
    });
    let out: Trail = {
      fact: { kind: "paired", template: template.site, source: source.site },
      previous: trail,
    };
    const fixed: Record<string, JsonValue> = {};
    const other: Record<string, JsonValue> = {};
    const names = [template.props, source.props].flatMap(Object.keys);
    for (const name of new Set([...names, ...template.bound.keys(), ...source.bound.keys()])) {
      const hole = template.bound.get(name);
      const link = source.bound.get(name);
      if (hole?.open === true) {
        const taken = this.take(hole, link, name, source);
        if ("message" in taken) return taken;
        out = { fact: taken, previous: out };
        continue;
      }
      if (hole !== undefined && !hole.answered && !hole.optional)
        return fail(`"${name}" is left open by a linked use inside the template`);
      if (link !== undefined && !link.answered && !link.optional)
        return fail(`"${name}" has no answer yet, and the template fixes its value`);
      const expected = hole === undefined ? template.props[name] : hole.value;
      const actual = link === undefined ? source.props[name] : link.value;
      if (expected !== undefined) fixed[name] = expected;
      if (actual !== undefined) other[name] = actual;
    }
    const wanted = readRoles(template.row.tag, fixed, this.host);
    const found = readRoles(source.row.tag, other, this.host);
    for (const name of new Set([wanted, found].flatMap(({ props }) => Object.keys(props))))
      if (canonicalJson(wanted.props[name]) !== canonicalJson(found.props[name]))
        return fail(
          `"${name}" is ${show(fixed[name])} in the template and ${show(other[name])} here`,
        );
    for (const [index, { role, key }] of wanted.keys.entries()) {
      const fact: KeyPair = {
        kind: "key",
        role,
        template: { key, within: template.within },
        source: { key: found.keys[index]?.key ?? "", within: source.within },
        site: template.site,
        place,
      };
      out = { fact, previous: out };
    }
    return { trail: out };
  }

  private take(
    hole: BoundProperty,
    link: BoundProperty | undefined,
    name: string,
    source: Element,
  ): Taken | PropertyFailure {
    const { path, site } = hole;
    const value = link === undefined ? source.props[name] : link.value;
    const property = { node: source.row.id, name };
    const taken: Taken = {
      kind: "taken",
      path,
      site,
      property,
      ...(link === undefined ? {} : { link }),
    };
    if (value === undefined)
      return link === undefined && this.pattern.hasPreset(path)
        ? {
            kind: "constraint",
            site,
            path,
            message: `${path}: the template supplies a value that is absent here`,
          }
        : taken;
    const reading = this.pattern.check(path, value);
    return "problem" in reading
      ? { kind: "constraint", site, path, message: reading.problem }
      : { ...taken, value: reading.value };
  }
}

function show(value: JsonValue | undefined): string {
  return value === undefined ? "absent" : JSON.stringify(value);
}

/** Separate domain keys, which only have to correspond, from values that have to be equal. */
export function readRoles(tag: string, props: JsonObject, host: SchemaProfile) {
  const keys: { role: KeyPair["role"]; key: string }[] = [];
  const sorted = JSON.parse(canonicalJson(props)) as JsonObject;
  const masked = mapReferenceRoles({ tag, props: sorted }, host, (role, key) => {
    keys.push({ role, key });
    return role;
  });
  return { props: masked, keys };
}
