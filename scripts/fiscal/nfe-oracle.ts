/**
 * Oráculo fiscal de NF-e (#923). Uso, depois de `bun run packages:build` (o atalho
 * `bun run xml:oracle` compila antes):
 *
 *   bun scripts/fiscal/nfe-oracle.ts                       referência contra o revisado
 *   bun scripts/fiscal/nfe-oracle.ts --candidate <módulo>  e o candidato contra a referência
 *   bun scripts/fiscal/nfe-oracle.ts --candidate mutant:xsd-event-detail
 *   bun scripts/fiscal/nfe-oracle.ts --case <id> [--case <id>] [--json]
 *   bun scripts/fiscal/nfe-oracle.ts --update              regrava as expectativas (revise o diff)
 *
 * O módulo candidato exporta `processNfe(bytes, { source, evaluatedAt })`, como o pacote.
 * Saída 0: sem divergência; 1: divergência; 2: uso inválido. Nunca imprime XML.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { processNfe } from "../../packages/fiscal-nfe/dist/index.js";
import { ORACLE_OPTIONS, oracleCases } from "./nfe-oracle/cases";
import { MUTANTS } from "./nfe-oracle/mutants";
import {
  buildExpectations,
  formatReport,
  runOracle,
  type Expectations,
  type Processor,
} from "./nfe-oracle/oracle";

export const EXPECTATIONS = new URL(
  "../../tests/fixtures/nfe/oracle/expectations.json",
  import.meta.url,
);

const args = process.argv.slice(2);
const usage = (message: string): never => {
  console.error(
    `${message}\nUso: bun scripts/fiscal/nfe-oracle.ts [--candidate <módulo>|mutant:<${Object.keys(MUTANTS).join("|")}>] [--case <id>]... [--json] [--update]`,
  );
  process.exit(2);
};
let candidateArg: string | undefined,
  json = false,
  update = false;
const only: string[] = [];
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--candidate") candidateArg = args[++i] ?? usage("--candidate pede um valor");
  else if (arg === "--case") only.push(args[++i] ?? usage("--case pede um id"));
  else if (arg === "--json") json = true;
  else if (arg === "--update") update = true;
  else usage(`Argumento desconhecido: ${arg}`);
}

const reference = processNfe as unknown as Processor;
let cases = oracleCases();
if (only.length) {
  const missing = only.filter((id) => !cases.some((c) => c.id === id));
  if (missing.length) usage(`Caso desconhecido: ${missing.join(", ")}`);
  cases = cases.filter((c) => only.includes(c.id));
}

if (update) {
  if (candidateArg || only.length) usage("--update regrava todos os casos e só com a referência");
  const next = buildExpectations(cases, reference, ORACLE_OPTIONS);
  writeFileSync(EXPECTATIONS, JSON.stringify(next, null, 2) + "\n");
  console.log(
    `${Object.keys(next.cases).length} casos gravados em tests/fixtures/nfe/oracle/expectations.json; revise o diff antes do commit.`,
  );
  process.exit(0);
}

let candidate: Processor | undefined;
if (candidateArg?.startsWith("mutant:")) {
  const mutant = MUTANTS[candidateArg.slice("mutant:".length)];
  if (!mutant) usage(`Mutante desconhecido: ${candidateArg}`);
  candidate = mutant!(reference);
} else if (candidateArg) {
  const module = (await import(pathToFileURL(resolve(candidateArg)).href)) as {
    processNfe?: Processor;
  };
  if (typeof module.processNfe !== "function") usage(`${candidateArg} não exporta processNfe`);
  candidate = module.processNfe;
}

const expectations = JSON.parse(readFileSync(EXPECTATIONS, "utf8")) as Expectations;
if (only.length)
  expectations.cases = Object.fromEntries(
    only.map((id) => [id, expectations.cases[id]!]).filter(([, e]) => e),
  );
const report = runOracle({
  cases,
  reference,
  candidate,
  candidateName: candidateArg ?? "referência",
  expectations,
  options: ORACLE_OPTIONS,
});
console.log(json ? JSON.stringify(report, null, 2) : formatReport(report));
process.exit(report.summary.divergent ? 1 : 0);
