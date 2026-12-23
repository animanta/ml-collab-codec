import { segments } from "../composition/native.ts";
import type { TableNode } from "../core/table.ts";
import { contractProblem, reject } from "./format.ts";

export function prop(row: TableNode, name: string): string {
  const value = row.props[name];
  return typeof value === "string" ? value : reject(row.id, `expected text in "${name}"`);
}

export function pathOf(row: TableNode, name = "path"): string {
  const path = prop(row, name);
  try {
    segments(path);
  } catch (error) {
    reject(row.id, contractProblem(error), path);
  }
  return path;
}
