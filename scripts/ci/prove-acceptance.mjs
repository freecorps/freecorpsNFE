// Prova de aceite recorrente: o grafo `validate` do CI, sem cache, e as
// fronteiras de pacote, com recibo da revisão, ambiente, comandos e hashes de
// log. Substitui os roteiros históricos das entregas 73, 74, 79 e 80; os
// recibos deles continuam em docs/v1.0/evidence (docs/desenvolvimento/ci.md).
//
//   bun scripts/ci/prove-acceptance.mjs [--base <ref>] [--output <dir>] [--input <arquivo>]...
import { execFileSync } from "node:child_process";
import { acceptanceSteps, proofArguments, runProof } from "../lib/proof-runner.mjs";
import { repoRoot } from "../lib/repo-root.mjs";
import { runInValidationQueue } from "../lib/validation-slot.mjs";

if (!process.versions.bun) throw new Error("Use Bun para a prova");
const root = repoRoot;
const options = proofArguments(process.argv.slice(2), { output: ".ci-results/acceptance" });
// A prova recusa árvore suja. Conferir antes da fila poupa a espera no caso comum; runProof
// confere de novo depois dela, porque a árvore pode mudar enquanto espera.
if (
  execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    cwd: root,
    encoding: "utf8",
  }).trim()
)
  throw new Error("Faça commit do candidato antes de registrar a prova");
// Uma validação completa por vez nesta máquina; as outras esperam (#445).
const receipt = runInValidationQueue(root, () =>
  runProof({
    root,
    proof: "acceptance",
    runner: "scripts/ci/prove-acceptance.mjs",
    output: options.output,
    base: options.base,
    inputs: options.inputs,
    uniqueAttempt: true,
    steps: acceptanceSteps(options.base),
  }),
);
if (receipt.result !== "passed") process.exitCode = 1;
