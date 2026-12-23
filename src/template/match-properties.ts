import { mapReferenceRoles } from "./reference-roles.ts";
import { canonicalJson } from "../core/change-codec.ts";
import type { SchemaProfile } from "../core/schema.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import type { Pattern } from "./pattern.ts";
import type { Edit } from "./edits.ts";
import type { Rule } from "./rules.ts";
import type { BoundProperty, Choice, Element, Link, Optional, Repeat, Sequence } from "./units.ts";

/** Content a hole took, or a property that a binding took. */
export interface Taken {
  readonly kind: "taken";
  readonly path: string;
  /** Scope of the template that owns the path. */
  readonly instance: readonly string[];
  readonly site: string;
  readonly value?: JsonValue;
  readonly link?: Link;
  readonly rule?: Rule;
  readonly range?: { readonly sequence: Sequence; readonly from: number; readonly to: number };
  readonly property?: { readonly node: string; readonly name: string };
  /** The property names or refers to an element. */
  readonly role?: true;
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

/** Whether the content shows a part that the template can leave out. */
export interface Branch {
  readonly kind: "branch";
  readonly unit: Optional;
  readonly shown: boolean;
}

/** The alternatives of one choice have been compared. */
export interface Chosen {
  readonly kind: "chosen";
  readonly unit: Choice;
  /** Sites of the alternatives that the content shows. */
  readonly shown: readonly string[];
}

/** Repeated content begins, one item follows, or it ends. */
export interface Mark {
  readonly kind: "run" | "item" | "itemEnd" | "runEnd";
  readonly unit: Repeat;
  readonly sequence: Sequence;
  readonly at: number;
}

export type Fact = Taken | Paired | KeyPair | Edit | Branch | Chosen | Mark;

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

/** A property that keeps an element from fitting. */
export interface PropertyDifference {
  readonly name: string;
  readonly site: string;
  /** The value the template fixes. Without `path`, an absent value means no property. */
  readonly expected?: JsonValue;
  /** The input whose value belongs here instead, and the scope of the template that owns it. */
  readonly path?: string;
  readonly instance?: readonly string[];
  /** How the template computes that input. */
  readonly rule?: Rule;
  /** The existing variable that supplies the property now. */
  readonly link?: Link;
  /** The property names or refers to another element. */
  readonly role?: true;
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
    /** Continue past differences and report each of them. */
    differ?: (difference: PropertyDifference) => void,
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
      if (hole?.open === true || hole?.rule !== undefined) {
        const taken = this.take(hole, link, name, source);
        if ("message" in taken) {
          if (differ === undefined) return taken;
          const { site, message } = taken;
          const { path, instance, rule } = hole;
          differ({
            name,
            site,
            path,
            instance,
            message,
            ...(rule && { rule }),
            ...(link && { link }),
          });
          continue;
        }
        out = { fact: taken, previous: out };
        continue;
      }
      if (hole !== undefined && !hole.answered && !hole.optional)
        return fail(`"${name}" is left open by a linked use inside the template`);
      const expected = hole === undefined ? template.props[name] : hole.value;
      if (link !== undefined && !link.answered && !link.optional) {
        const message = `"${name}" has no answer yet, and the template fixes its value`;
        if (differ === undefined) return fail(message);
        differ({ name, site: template.site, message, link });
        continue;
      }
      const actual = link === undefined ? source.props[name] : link.value;
      if (expected !== undefined) fixed[name] = expected;
      if (actual !== undefined) other[name] = actual;
    }
    const roles = this.compareFixed(template, source, { fixed, other }, differ);
    if (typeof roles === "string") return fail(roles);
    const { wanted, found } = roles;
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

  /** Compare properties that the template fixes. Those that differ take no part in renaming. */
  private compareFixed(
    template: Element,
    source: Element,
    { fixed, other }: Readonly<Record<"fixed" | "other", Record<string, JsonValue>>>,
    differ: ((difference: PropertyDifference) => void) | undefined,
  ) {
    const read = () => ({
      wanted: readRoles(template.row.tag, fixed, this.host),
      found: readRoles(source.row.tag, other, this.host),
    });
    const { wanted, found } = read();
    for (const name of new Set([wanted, found].flatMap(({ props }) => Object.keys(props)))) {
      if (canonicalJson(wanted.props[name]) === canonicalJson(found.props[name])) continue;
      const [expected, actual] = [fixed[name], other[name]];
      const message = `"${name}" is ${show(expected)} in the template and ${show(actual)} here`;
      if (differ === undefined) return message;
      const link = source.bound.get(name);
      const role =
        canonicalJson(wanted.props[name]) !== canonicalJson(expected) ||
        canonicalJson(found.props[name]) !== canonicalJson(actual);
      differ({
        name,
        site: template.site,
        message,
        ...(expected === undefined ? {} : { expected }),
        ...(link === undefined ? {} : { link }),
        ...(role ? { role } : {}),
      });
      delete fixed[name];
      delete other[name];
    }
    return differ === undefined ? { wanted, found } : read();
  }

  private take(
    hole: BoundProperty,
    link: BoundProperty | undefined,
    name: string,
    source: Element,
  ): Taken | PropertyFailure {
    const { path, site, instance, rule } = hole;
    const value = link === undefined ? source.props[name] : link.value;
    const property = { node: source.row.id, name };
    const taken: Taken = {
      kind: "taken",
      path,
      instance,
      site,
      property,
      ...(link === undefined ? {} : { link }),
      ...(rule === undefined ? {} : { rule }),
    };
    if (value === undefined)
      return link === undefined && this.pattern.hasPreset(instance, path)
        ? {
            kind: "constraint",
            site,
            path,
            message: `${path}: the template supplies a value that is absent here`,
          }
        : taken;
    const reading = this.pattern.check(instance, path, value);
    if ("problem" in reading) return { kind: "constraint", site, path, message: reading.problem };
    const role = readRoles(source.row.tag, { [name]: value }, this.host).keys.length > 0;
    return { ...taken, value: reading.value, ...(role ? { role } : {}) };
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
