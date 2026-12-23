import type { Table, TableNode } from "../core/table.ts";
import { TAGS } from "./format.ts";
import { prop } from "./rows.ts";

/** Finds out whether a use of an input inside a template takes part in what is shown. */
export class TemplateUses {
  /** Sites around each use. Undefined for an expression, which matters only while it is open. */
  private readonly known = new Map<string, readonly string[] | undefined>();

  constructor(private readonly table: Table) {}

  isShown(at: string, hidden: ReadonlySet<string>): boolean {
    if (!this.known.has(at)) this.known.set(at, this.around(at));
    return this.known.get(at)?.every((site) => !hidden.has(site)) ?? false;
  }

  private around(at: string): string[] | undefined {
    const parts = at.split("/");
    const out: string[] = [];
    for (let depth = parts.length - 1; depth >= 0; depth -= 1) {
      const prefix = parts.slice(0, depth);
      let row: TableNode | undefined = this.table.get(parts[depth] ?? "");
      if (row?.tag === TAGS.region || row?.tag === TAGS.computed) return undefined;
      if (row?.tag === TAGS.binding) row = this.table.get(prop(row, "element")) ?? row;
      for (; row !== undefined; row = this.table.get(row.parentId ?? ""))
        out.push([...prefix, row.id].join("/"));
    }
    return out;
  }
}
