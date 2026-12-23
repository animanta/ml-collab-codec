/**
 * Work and time of template matching and repair on public fixtures: one collection shown as a
 * price table and as a schedule in another order, and a letter whose optional part depends on an
 * amount. Each row names the outcome, so that a limit that was reached is visible. Results go to
 * stdout and reports/template-search.md. They are evidence for the recorded environment, not a
 * guarantee and not a CI gate.
 *
 * Run with `bun run bench:templates` (BENCH_QUICK=1 for a small smoke run).
 */
import { mkdir, writeFile } from "node:fs/promises";
import { cpus, platform } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ROOT_ID, matchTemplates, proposeRepairs } from "../src/index.ts";
import type { SearchWork, Table, TemplateSchema } from "../src/index.ts";
import { plan } from "../tests/support/collections.ts";
import { contract, open } from "../tests/support/templates.ts";
import { binding, only, repeat, variable } from "../tests/support/variants.ts";

const QUICK = process.env["BENCH_QUICK"] === "1";
const SAMPLES = QUICK ? 1 : 5;

const region = `<templateRegion id="r"><prices id="t">${repeat("m", "services", `<price id="p" />${binding("b", "p", "label", "name")}${binding("a", "p", "amount", "amount")}`)}</prices><schedule id="s">${repeat("n", "services", `<delivery id="d">${variable("v", "name")} in ${variable("w", "month")}</delivery>`, { orderBy: "month" })}</schedule></templateRegion>`;

interface Case {
  readonly name: string;
  readonly table: Table;
  readonly schema: TemplateSchema;
  readonly repair: boolean;
}

/** `count` services by name in one place and by month in the other, which is the reverse order. */
function offer(
  count: number,
  edit: (rows: string[]) => string[],
  names = (at: number) => at,
): Table {
  const prices = Array.from(
    { length: count },
    (_, at) => `<price id="x${at}" label="Service ${names(at)}" amount="${at}" />`,
  );
  const schedule = Array.from({ length: count }, (_, at) => {
    const month = String(count - at).padStart(5, "0");
    return `Service ${names(at)} in ${month}`;
  }).reverse();
  const rows = edit(schedule).map((text, at) => `<delivery id="y${at}">${text}</delivery>`);
  return open(
    `<plan id="doc">${region}<prices id="t2">${prices.join("")}</prices><schedule id="s2">${rows.join("")}</schedule></plan>`,
    plan,
  );
}

function letter(paragraphs: number): Table {
  const when = { greater: [{ read: "amount", type: "integer" }, { value: 10_000 }] };
  const template = `<p id="p">Pay ${variable("v", "amount", "integer")} euros</p>${only("w", when, '<p id="q">Approval by the board needed</p>')}<p id="e">Thank you</p>`;
  const text = Array.from(
    { length: paragraphs },
    (_, at) => `<p id="z${at}">Clause ${at} stays as agreed</p>`,
  );
  return open(
    `<contract id="c"><templateRegion id="r">${template}</templateRegion>${text.join("")}<p id="a">Pay 20000 euros</p><p id="b">Thank you</p></contract>`,
    contract,
  );
}

const replaceOne = (rows: string[]): string[] =>
  rows.map((row, at) => (at === rows.length >> 1 ? row.replace(" in ", " on ") : row));
const dropOne = (rows: string[]): string[] => rows.filter((_, at) => at !== rows.length >> 1);

const sizes = QUICK ? [10] : [10, 100, 1000];
const cases: Case[] = [
  ...sizes.flatMap((count): Case[] => [
    {
      name: `${count} services, exact match`,
      table: offer(count, (rows) => rows),
      schema: plan,
      repair: false,
    },
    {
      name: `${count} services, one wrong word`,
      table: offer(count, replaceOne),
      schema: plan,
      repair: true,
    },
    {
      name: `${count} services, one row missing`,
      table: offer(count, dropOne),
      schema: plan,
      repair: true,
    },
  ]),
  {
    name: "20 services with one name, exact match",
    table: offer(
      20,
      (rows) => rows,
      () => 0,
    ),
    schema: plan,
    repair: false,
  },
  ...(QUICK ? [20] : [20, 500]).map((count): Case => ({
    name: `Approval missing after ${count} other paragraphs`,
    table: letter(count),
    schema: contract,
    repair: true,
  })),
];

interface Found {
  readonly work: SearchWork;
  readonly results: number;
  readonly outcome: string;
}

function search({ table, schema, repair }: Case): Found {
  const definitions = [{ id: "r", region: "r" }];
  const place = { within: ROOT_ID };
  if (repair) {
    const { repairs, work, exhausted } = proposeRepairs(table, schema, definitions, place);
    const steps = repairs[0]?.steps.map(({ kind }) => kind).join(", ") ?? "none";
    return {
      work,
      results: repairs.length,
      outcome: exhausted ? `limit: ${exhausted.limit}` : steps,
    };
  }
  const { matches, work, exhausted } = matchTemplates(table, schema, definitions, place);
  const state = matches[0]?.inputs.find(({ path }) => path === "services")?.state ?? "none";
  return {
    work,
    results: matches.length,
    outcome: exhausted ? `limit: ${exhausted.limit}` : state,
  };
}

const rows = cases.map((item) => {
  let found = search(item);
  const times: number[] = [];
  for (let sample = 0; sample < SAMPLES; sample += 1) {
    const started = performance.now();
    found = search(item);
    times.push(performance.now() - started);
  }
  const median = times.sort((a, b) => a - b)[times.length >> 1] ?? 0;
  const { work, results, outcome } = found;
  return `| ${[item.name, results, outcome, work.candidates, work.steps, median.toFixed(1)].join(" | ")} |`;
});
const lines = [
  "# Template search",
  "",
  `Generated by \`bun run bench:templates\` on ${new Date().toISOString().slice(0, 10)}. Bun ${Bun.version}, ${platform()}, ${cpus()[0]?.model ?? "unknown CPU"}; median of ${SAMPLES} runs after one warm-up run.`,
  "Default limits: 100,000 steps for a match and 300,000 for repairs.",
  "",
  "| Document | Results | Outcome | Candidates | Steps | Time in ms |",
  "| --- | ---: | --- | ---: | ---: | ---: |",
  ...rows,
  "",
  "`Outcome` is the state of the collection for a match, the steps of the first repair, or the limit",
  "that stopped the search. `Candidates` are complete explanations that were compared with every",
  "condition and value. `Steps` are single comparisons.",
];
console.log(lines.join("\n"));
if (!QUICK) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  await mkdir(resolve(root, "reports"), { recursive: true });
  await writeFile(resolve(root, "reports/template-search.md"), lines.join("\n") + "\n");
}
