import { canonicalJson } from "../core/change-codec.ts";
import { ROOT_ID } from "../core/table.ts";
import type { Table } from "../core/table.ts";
import type { ComponentNode, ContentItem, JsonObject } from "../core/types.ts";
import { sameValue, scalarText } from "./answers.ts";
import { TAGS, TemplateError, reject } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import { readRoles } from "./match-properties.ts";
import { evaluateTemplate } from "./projection.ts";
import type { TemplateScope } from "./projection.ts";
import { isIsolated } from "./isolation.ts";
import type { OwnerReads } from "./owners.ts";
import type { TemplateInput } from "./resolved.ts";
import type { Contribution } from "./contribution.ts";
import type { Interface } from "./interface.ts";

type Evaluated = ReturnType<typeof evaluateTemplate>;

/** Collects one-to-one renamings and refuses a second meaning for either name. */
class Renaming {
  readonly names = new Map<string, string>();
  private readonly taken = new Map<string, string>();

  add(from: string, to: string): boolean {
    if ((this.names.get(from) ?? to) !== to || (this.taken.get(to) ?? from) !== from) return false;
    this.names.set(from, to);
    this.taken.set(to, from);
    return true;
  }
}

/**
 * Check that an edit of visible content keeps what the document already means: every existing
 * input has the same answer and constraints, and nothing loses its use.
 */
export function assertMeaning(
  before: Table,
  after: Table,
  schema: TemplateSchema,
  site: string,
  owners?: OwnerReads,
): void {
  const old = evaluateTemplate(before, schema, owners);
  const next = evaluateTemplate(after, schema, owners);
  compareInputs(old, next, site);
  compareContracts(before, after, old, next);
}

/**
 * Check that a change of structure leaves the document as it was: the same visible content and
 * references, the same answers and no weaker constraints. Returns the elements' new identities.
 */
export function assertPreserved(
  before: Table,
  after: Table,
  schema: TemplateSchema,
  site: string,
  owners?: OwnerReads,
): ReadonlyMap<string, string> {
  const old = evaluateTemplate(before, schema, owners);
  const next = evaluateTemplate(after, schema, owners);
  compareInputs(old, next, site);
  compareContracts(before, after, old, next);
  const ids = new Renaming();
  const keys = new Renaming();
  const same = (a: ComponentNode, b: ComponentNode): boolean => {
    if (a.tag !== b.tag) return false;
    if (a.id !== undefined && b.id !== undefined && !ids.add(a.id, b.id)) return false;
    // A connected input may have another name inside the linked use.
    if (a.tag === TAGS.variable) return true;
    const x = readRoles(a.tag, a.props, schema.host);
    const y = readRoles(b.tag, b.props, schema.host);
    return (
      canonicalJson(x.props) === canonicalJson(y.props) &&
      x.keys.length === y.keys.length &&
      x.keys.every(({ key }, index) => keys.add(key, y.keys[index]?.key ?? "")) &&
      sameItems(a.content ?? [], b.content ?? [])
    );
  };
  const sameItems = (a: readonly ContentItem[], b: readonly ContentItem[]): boolean =>
    a.length === b.length &&
    a.every((item, index) => {
      const other = b[index];
      return typeof item === "string" || typeof other === "string" || other === undefined
        ? item === other
        : same(item, other);
    });
  if (!same(old.projection.root, next.projection.root))
    reject(site, "the conversion would change visible content or a reference");
  return new Map([...ids.names].filter(([from, to]) => from !== to));
}

function sameAnswer(a: TemplateInput, b: TemplateInput): boolean {
  const open = ({ state }: TemplateInput): boolean => state === "unanswered" || state === "pending";
  if (open(a) !== open(b)) return false;
  if (a.value === undefined || b.value === undefined) return a.value === b.value;
  // Untyped prose gains a type from the region. "30" and 30 are the same answer.
  return sameValue(a.value, b.value) || scalarText(a.value) === scalarText(b.value);
}

function compareInputs(old: Evaluated, next: Evaluated, site: string): void {
  const key = ({ instance }: TemplateScope): string => canonicalJson(instance);
  const scopes = new Map(next.projection.scopes.map((scope) => [key(scope), scope]));
  for (const scope of old.projection.scopes) {
    const later = scopes.get(key(scope));
    if (later === undefined) continue;
    const inputs = new Map(later.inputs.map((input) => [input.path, input]));
    for (const input of scope.inputs) {
      const other = inputs.get(input.path);
      if (other === undefined || !sameAnswer(input, other))
        reject([...input.sites, site], `${input.path}: this would change its answer`, input.path);
    }
    const added = later.unused.find((id) => !scope.unused.includes(id));
    if (added !== undefined) reject(added, "this would leave this without a use");
  }
  const detached = next.projection.detached.find((id) => !old.projection.detached.includes(id));
  if (detached !== undefined) reject(detached, "this would detach this binding");
}

/** Everything a scope and the items of its collections ask of their values. */
function stated({ contract, collections }: Interface): JsonObject {
  const items = [...collections].map(([path, { model }]) => [path, stated(model)] as const);
  return { contract, items: Object.fromEntries(items) };
}

/** Uses with those inside repetitions, without the repetitions that no longer exist. */
function remaining(items: readonly Contribution[], table: Table): Contribution[] {
  return items.map(({ repeat, ...item }) => ({
    ...item,
    ...(repeat === undefined || !table.has(repeat) ? {} : { repeat }),
    ...(item.items === undefined ? {} : { items: remaining(item.items, table) }),
  }));
}

const flat = (items: readonly Contribution[], prefix = ""): Contribution[] =>
  items.flatMap(({ items: inner, ...item }) => {
    const path = prefix + item.path;
    return [{ ...item, path }, ...flat(inner ?? [], `${path}.`)];
  });

/** A variable that disappears into a linked use may carry constraints that nothing else states. */
function compareContracts(before: Table, after: Table, old: Evaluated, next: Evaluated): void {
  const plain = (items: readonly Contribution[]): string =>
    canonicalJson(items.map(({ path, facts }) => [path, facts]));
  const uses = [...before.values()].filter(
    (row) => (row.tag === TAGS.use || isIsolated(row)) && after.has(row.id),
  );
  const { interfaces, reader } = next.resolver;
  for (const id of [ROOT_ID, ...uses.map((row) => row.id)]) {
    const own = remaining(old.resolver.reader.contributions(id), after);
    const [earlier, later] = [flat(own), flat(reader.contributions(id))];
    if (plain(earlier) === plain(later)) continue;
    const both = interfaces.typed(id, [...own, ...reader.contributions(id)]);
    if (canonicalJson(stated(both)) === canonicalJson(stated(interfaces.model(id)))) continue;
    const kept = new Set(later.map(({ at }) => at));
    const gone = earlier.filter(({ at }) => !kept.has(at));
    const strict = gone.filter(({ facts }) => Object.keys(facts).length > 0);
    const lost = new Map((strict.length > 0 ? strict : gone).map(({ at, path }) => [at, path]));
    throw new TemplateError(
      [...lost].map(([at, path]) => ({
        at,
        path,
        message: `${path}: this would drop a constraint stated here`,
      })),
    );
  }
}
