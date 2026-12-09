/**
 * A prova do merge squash, que o `merge-base` não enxerga (veja `merged.mjs`):
 * a PR da branch mergeada na base cujo head contém o commit local.
 */
import { spawnSync } from "node:child_process";

import { tryGit } from "./exec.mjs";
import { parseMergedPullRequests } from "./merged.mjs";

/**
 * Devolve a consulta de uma varredura: `(branch, baseBranch)` dá o número da
 * PR mergeada na base cujo head contém o commit local da branch, ou `null`.
 *
 * O head da PR precisa conter o commit local: um commit feito depois do merge
 * não entrou em lugar nenhum, e com ele a branch não pode cair. O SHA do head
 * costuma estar no clone pela branch remota; se não estiver, o `merge-base`
 * falha e não há prova. Sem `gh`, sem login ou sem rede, também não há.
 *
 * A primeira falha do `gh` (ausente, sem login, sem rede, prazo estourado)
 * vale para o resto da varredura: o `prune` pergunta uma vez por candidato, e
 * um `gh` pendurado custaria o prazo inteiro em cada um. Com o `gh` fora, os
 * candidatos seguintes caem direto nos outros sinais.
 *
 * `runGh` existe para o teste trocar o `gh` sem rede; o git é o de verdade.
 */
export function createPullRequestProver(cwd, runGh = spawnSync) {
  let ghFailed = false;
  return (branch, baseBranch) => {
    if (ghFailed) return null;
    const result = runGh(
      "gh",
      [
        "pr",
        "list",
        "--head",
        branch,
        "--base",
        baseBranch,
        "--state",
        "merged",
        "--json",
        "number,headRefOid",
      ],
      { cwd, encoding: "utf8", stdio: "pipe", windowsHide: true, timeout: 10_000 },
    );
    if (result.error || result.status !== 0) {
      ghFailed = true;
      return null;
    }
    const pr = parseMergedPullRequests(result.stdout).find(
      (candidate) =>
        tryGit(["merge-base", "--is-ancestor", `refs/heads/${branch}`, candidate.headRefOid], {
          cwd,
        }).ok,
    );
    return pr?.number ?? null;
  };
}
