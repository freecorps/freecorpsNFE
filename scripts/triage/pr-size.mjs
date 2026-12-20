// Label de tamanho de uma PR (.github/workflows/pr-size.yml). Lê na hora as
// linhas adicionadas e removidas e as labels da PR, deixa nela só a `size/*`
// da faixa e remove as outras. Repetir com a mesma PR não muda nada; um push
// que cruza uma faixa troca a label. Nada da PR é executado: só o número dela
// chega por env.
//   GITHUB_TOKEN=… GITHUB_REPOSITORY=dono/repo PR_NUMBER=123 node scripts/triage/pr-size.mjs [--dry-run]
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { githubClient } from "../lib/github-api.mjs";

/**
 * Faixas por linhas alteradas (adicionadas + removidas), com o limite
 * exclusivo de cada uma. Tiradas das labels postas à mão nas 94 PRs rotuladas
 * entre as 100 mescladas até a #287: estes limites reproduzem todas.
 */
export const SIZE_LIMITS = Object.freeze([
  ["size/XS", 10],
  ["size/S", 100],
  ["size/M", 500],
  ["size/L", 1000],
]);
export const LARGEST = "size/XL";
const SIZE_LABEL = /^size\/(XS|S|M|L|XL)$/;

/** @param {number} lines */
export function sizeLabel(lines) {
  if (!Number.isSafeInteger(lines) || lines < 0) throw new Error(`Linhas inválidas: ${lines}`);
  return SIZE_LIMITS.find(([, limit]) => lines < limit)?.[0] ?? LARGEST;
}

/**
 * O que muda nas labels para a PR ficar só com `target` entre as `size/*`.
 * @param {string[]} current
 * @param {string} target
 */
export function sizePlan(current, target) {
  return {
    add: current.includes(target) ? null : target,
    remove: current.filter((name) => SIZE_LABEL.test(name) && name !== target),
  };
}

/**
 * @param {{ client: ReturnType<typeof githubClient>; number: number; dryRun?: boolean; log?: (line: string) => void }} input
 */
export async function labelPullRequest({ client, number, dryRun = false, log = console.log }) {
  /** @type {{ additions: number; deletions: number; labels: { name: string }[] }} */
  const pull = await client.get(`/pulls/${number}`);
  const lines = pull.additions + pull.deletions;
  const target = sizeLabel(lines);
  const plan = sizePlan(
    pull.labels.map((label) => label.name),
    target,
  );
  log(
    `PR #${number}: ${lines} linhas alteradas, ${target}` +
      (plan.add || plan.remove.length
        ? ` (adiciona ${plan.add ?? "nada"}, remove ${plan.remove.join(", ") || "nada"})`
        : " (já rotulada)") +
      (dryRun ? " [simulação]" : ""),
  );
  if (dryRun) return plan;
  // Adiciona antes de remover: uma falha no meio deixa a PR com duas labels de
  // tamanho, que a próxima execução corrige, e nunca sem nenhuma.
  if (plan.add) await client.post(`/issues/${number}/labels`, { labels: [plan.add] });
  for (const name of plan.remove)
    await client.remove(`/issues/${number}/labels/${encodeURIComponent(name)}`);
  return plan;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const { GITHUB_TOKEN = "", GITHUB_REPOSITORY = "", PR_NUMBER = "" } = process.env;
  if (!/^[1-9]\d*$/.test(PR_NUMBER)) throw new Error(`PR_NUMBER inválido: ${PR_NUMBER}`);
  await labelPullRequest({
    client: githubClient({ token: GITHUB_TOKEN, repository: GITHUB_REPOSITORY }),
    number: Number(PR_NUMBER),
    dryRun: process.argv.includes("--dry-run"),
  });
}
