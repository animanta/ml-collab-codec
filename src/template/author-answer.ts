import { segments } from "../composition/native.ts";
import type { ChangeBuilder } from "../core/builder.ts";
import { textHunks } from "../core/diff-text.ts";
import { getAtPath } from "../core/json-path.ts";
import { textOf } from "../core/table.ts";
import type { TableNode } from "../core/table.ts";
import type { JsonObject, JsonValue } from "../core/types.ts";
import { isJsonObject } from "../core/types.ts";
import { answerText, assign, scalarText } from "./answers.ts";
import { TAGS, reject, within } from "./format.ts";
import type { TemplateSchema } from "./format.ts";
import type { OwnerReads } from "./owners.ts";
import { pathOf } from "./rows.ts";

/** What the parts of `TemplateAuthor` share. */
export interface Authoring {
  readonly builder: ChangeBuilder;
  readonly schema: TemplateSchema;
  readonly newId: () => string;
  readonly owners: OwnerReads | undefined;
  /** The document root is also addressed by its public ID. */
  readonly row: (id: string) => TableNode;
}

export function carriers({ row: read }: Authoring, scope: string, tag: string): TableNode[] {
  return read(scope).children.flatMap((id) => {
    const row = read(id);
    return row.tag === tag ? [row] : [];
  });
}

export function addAnswer(
  { builder, newId, row }: Authoring,
  scope: string,
  path: string,
  carrier: JsonObject,
): string {
  const id = newId();
  builder.insertNode(scope, row(scope).children.length, {
    id,
    tag: TAGS.answer,
    props: { path, ...carrier },
  });
  return id;
}

/** Set, replace or clear the answer of one scope, reusing the row that holds it. */
export function writeAnswer(
  authoring: Authoring,
  scope: string,
  path: string,
  value: JsonValue | undefined,
): void {
  const { builder } = authoring;
  const owner = carriers(authoring, scope, TAGS.owner).find(
    (row) => within(path, pathOf(row)) || within(pathOf(row), path),
  );
  if (owner !== undefined)
    reject(owner.id, `${path}: another document owns this answer. Edit it there`, path);
  const answers = carriers(authoring, scope, TAGS.answer);
  const whole = answers.find((row) => within(path, pathOf(row)));
  if (whole !== undefined && pathOf(whole) !== path) {
    const member = segments(path.slice(pathOf(whole).length + 1));
    const at = pathOf(whole);
    if (whole.props["data"] === undefined) reject(whole.id, `${at}: not an object`, at);
    // Write below the deepest object that exists, so edits to siblings still merge.
    let depth = 1;
    while (
      depth < member.length &&
      isJsonObject(getAtPath(whole.props, ["data", ...member.slice(0, depth)]))
    )
      depth += 1;
    if (depth < member.length && value === undefined) return;
    const nested = value === undefined ? undefined : assign({}, member.slice(depth - 1), value);
    const key = member[depth - 1] ?? "";
    builder.set(whole.id, ["data", ...member.slice(0, depth)], nested?.[key]);
    return;
  }
  if (value === undefined || value === null) {
    if (whole !== undefined) builder.deleteNode(whole.id);
    return;
  }
  const id = whole?.id ?? addAnswer(authoring, scope, path, {});
  const text = typeof value === "string" ? value : undefined;
  const scalar = text === undefined ? scalarText(value) : undefined;
  builder.set(id, "value", scalar);
  builder.set(id, "data", text === undefined && scalar === undefined ? value : undefined);
  writeText(authoring, id, text ?? "");
}

/** Text answers keep distant concurrent edits. Other scalars are replaced as one value. */
function writeText({ builder, row: read }: Authoring, id: string, text: string): void {
  const row = read(id);
  const [run, ...rest] = row.children;
  const current = answerText(builder.current(), row);
  if (run === undefined) {
    if (text !== "") builder.insertNode(id, 0, text);
  } else if (rest.length > 0 || current === undefined) {
    row.children.forEach((child) => builder.deleteNode(child));
    if (text !== "") builder.insertNode(id, 0, text);
  } else
    for (const hunk of textHunks(textOf(read(run)), text).reverse())
      builder.textReplace(run, hunk.from, hunk.to, hunk.insert);
}
