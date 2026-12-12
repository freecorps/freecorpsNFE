// Alerta de CI vermelho na `main` (.github/workflows/ci-alert.yml). O push na `main` publica
// pelo `deploy.yml` sem esperar o CI (docs/desenvolvimento/ci.md#produção-sem-nova-validação);
// quando o CI do push termina em falha, abre uma issue com a label `ci-alert` atribuída ao dono,
// ou comenta na que já está aberta; quando o CI do topo da `main` termina verde, comenta e fecha
// a issue aberta. A issue diz o SHA, o run e o roteiro, nunca o log do run.
//   GITHUB_TOKEN=… GITHUB_REPOSITORY=dono/repo CONCLUSION=failure CI_RUN_ID=123 HEAD_SHA=… \
//     node scripts/triage/ci-alert.mjs [--dry-run]
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { githubClient } from "../lib/github-api.mjs";

export const ALERT_LABEL = "ci-alert";
export const ALERT_TITLE = "Alerta: CI vermelho na main";
export const CLOSING_PREFIX = "CI da main de volta ao verde";
const GUIDE = "docs/operacao/monitoramento.md#ci-vermelho-na-main";
/**
 * Conclusões que são falha do CI. `cancelled` e `skipped` não são, e `startup_failure` fica com o
 * Startup failure alert, para não abrir duas issues do mesmo run.
 */
export const FAILED = new Set(["failure", "timed_out"]);
const SHA = /^[a-f0-9]{40}$/;
const RUN_ID = /^\d+$/;

/**
 * @param {{ conclusion: string; headSha: string; runUrl: string; now: Date; checkUrl?: string }} input
 */
export function alertBody({ conclusion, headSha, runUrl, now, checkUrl }) {
  return [
    `O CI do push \`${headSha.slice(0, 7)}\` na \`main\` terminou em \`${conclusion}\` (${now.toISOString().slice(0, 16)}Z). O \`Deploy production\` não espera o CI: este commit pode já estar publicado.`,
    "",
    `- Run: ${runUrl}`,
    `- Commit: \`${headSha}\``,
    "",
    "Corrija numa PR ou reverta; a decisão é do dono. Uma falha de infraestrutura pode ser reenviada pelo `CI retry` e fechar a issue sozinha.",
    "A issue fecha sozinha quando o CI do topo da `main` terminar verde.",
    `Roteiro: ${GUIDE}`,
    ...(checkUrl ? [`Verificação: ${checkUrl}`] : []),
  ].join("\n");
}

/**
 * @param {{
 *   client: ReturnType<typeof githubClient>;
 *   conclusion: string;
 *   runId: string;
 *   headSha: string;
 *   runUrl: string;
 *   now: Date;
 *   dryRun?: boolean;
 *   checkUrl?: string;
 *   assignee?: string;
 *   log?: (line: string) => void;
 * }} input
 */
export async function checkCi({
  client,
  conclusion,
  runId,
  headSha,
  runUrl,
  now,
  dryRun = false,
  checkUrl,
  assignee,
  log = console.log,
}) {
  if (!RUN_ID.test(runId)) throw new Error("CI_RUN_ID inválido");
  if (!SHA.test(headSha)) throw new Error("HEAD_SHA inválido");
  const suffix = dryRun ? " [simulação]" : "";
  const failed = FAILED.has(conclusion);
  if (!failed && conclusion !== "success") {
    log(`run ${runId}: ${conclusion}, sem alerta`);
    return { action: "none" };
  }
  /** @type {{ number: number }[]} */
  const open = (
    await client.list(`/issues?state=open&labels=${encodeURIComponent(ALERT_LABEL)}&per_page=100`)
  ).filter((/** @type {{ pull_request?: unknown }} */ issue) => !issue.pull_request);

  // Só o topo da `main` diz o estado dela: um run de um commit já superado (atrasado ou
  // reexecutado) não abre, não comenta e não fecha. Num burst de pushes vermelhos, o do topo avisa.
  /** @type {{ commit: { sha: string } }} */
  const main = await client.get("/branches/main");
  if (main.commit.sha !== headSha) {
    log(`run ${runId}: ${headSha} não é o topo da main, o alerta fica como está`);
    return { action: "none" };
  }

  if (!failed) {
    if (open.length === 0) log(`run ${runId}: verde, nenhum alerta aberto`);
    for (const { number } of open) {
      log(`#${number}: fecha${suffix}`);
      if (dryRun) continue;
      await client.post(`/issues/${number}/comments`, {
        body: `${CLOSING_PREFIX}: o run ${runUrl} do topo da \`main\` (\`${headSha.slice(0, 7)}\`) terminou verde em ${now.toISOString().slice(0, 16)}Z.`,
      });
      await client.patch(`/issues/${number}`, { state: "closed", state_reason: "completed" });
    }
    return { action: open.length ? "closed" : "none" };
  }

  const body = alertBody({ conclusion, headSha, runUrl, now, checkUrl });
  if (dryRun) log(body);
  // Cada push vermelho é um evento próprio (um commit, um run): a issue aberta ganha um
  // comentário, sem abrir outra.
  if (open.length > 0) {
    log(`#${open[0].number}: comenta${suffix}`);
    if (!dryRun) await client.post(`/issues/${open[0].number}/comments`, { body });
    return { action: "commented", issue: open[0].number };
  }
  log(`abre a issue de alerta${suffix}`);
  if (dryRun) return { action: "opened", issue: null };
  try {
    await client.post("/labels", {
      name: ALERT_LABEL,
      color: "B60205",
      description: "CI de um push na main terminou em falha",
    });
  } catch {
    // A label já existe; a issue abaixo a usa do mesmo jeito.
  }
  const created = await client.post("/issues", {
    title: ALERT_TITLE,
    body,
    labels: [ALERT_LABEL],
    ...(assignee ? { assignees: [assignee] } : {}),
  });
  return { action: "opened", issue: created.number };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const {
    GITHUB_TOKEN = "",
    GITHUB_REPOSITORY = "",
    GITHUB_SERVER_URL = "https://github.com",
    CONCLUSION = "",
    CI_RUN_ID = "",
    HEAD_SHA = "",
    CHECK_URL,
    ALERT_ASSIGNEE,
  } = process.env;
  await checkCi({
    client: githubClient({ token: GITHUB_TOKEN, repository: GITHUB_REPOSITORY }),
    conclusion: CONCLUSION,
    runId: CI_RUN_ID,
    headSha: HEAD_SHA,
    runUrl: `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${CI_RUN_ID}`,
    now: new Date(),
    dryRun: process.argv.includes("--dry-run"),
    checkUrl: CHECK_URL || undefined,
    assignee: ALERT_ASSIGNEE || undefined,
  });
}
