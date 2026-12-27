// Alerta de deploy vermelho (.github/workflows/deploy-alert.yml, #682). Quando um run de
// `Deploy production` da `main` termina em falha, ou é interrompido no meio da
// publicação, abre uma issue com a label `deploy-alert` atribuída ao dono, ou comenta na que já
// está aberta; quando o run do topo da `main` termina verde, comenta e fecha a issue aberta. A
// issue diz o SHA, o run e o roteiro, nunca o log do run: o log é lido no próprio GitHub, por
// quem tem acesso a ele.
//   GITHUB_TOKEN=… GITHUB_REPOSITORY=dono/repo CONCLUSION=failure DEPLOY_RUN_ID=123 HEAD_SHA=… \
//     node scripts/triage/deploy-alert.mjs [--dry-run]
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { githubClient } from "../lib/github-api.mjs";

export const ALERT_LABEL = "deploy-alert";
export const ALERT_TITLE = "Alerta: deploy de produção falhou";
export const CLOSING_PREFIX = "Deploy de volta ao verde";
const GUIDE = "docs/operacao/monitoramento.md#deploy-vermelho";
/**
 * Conclusões que são sempre falha do deploy. `cancelled` só é quando interrompeu a publicação,
 * `skipped` não é, e `startup_failure` fica com o Startup failure alert, para não abrir duas
 * issues do mesmo run.
 */
export const FAILED = new Set(["failure", "timed_out"]);
/** O passo de deploy.yml que escreve na produção. */
export const PUBLISH_STEP = "Publish the approved replacement platform";
const SHA = /^[a-f0-9]{40}$/;
const RUN_ID = /^\d+$/;

/**
 * @param {{ conclusion: string; headSha: string; runUrl: string; now: Date; checkUrl?: string }} input
 */
export function alertBody({ conclusion, headSha, runUrl, now, checkUrl }) {
  return [
    `O run de \`Deploy production\` do commit \`${headSha.slice(0, 7)}\` terminou em \`${conclusion}\` (${now.toISOString().slice(0, 16)}Z).`,
    "",
    `- Run: ${runUrl}`,
    `- Commit: \`${headSha}\``,
    "",
    "A produção pode ter ficado parcial: o recibo do run (artefato `platform-release-…`) diz o que foi publicado. Revert, reexecução ou correção são decisão do dono.",
    "A issue fecha sozinha quando o deploy do topo da `main` terminar verde.",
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
export async function checkDeploy({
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
  if (!RUN_ID.test(runId)) throw new Error("DEPLOY_RUN_ID inválido");
  if (!SHA.test(headSha)) throw new Error("HEAD_SHA inválido");
  const suffix = dryRun ? " [simulação]" : "";
  /** @returns {Promise<{ conclusion: string | null; steps?: { name: string; conclusion: string | null }[] }[]>} */
  const readJobs = async () => (await client.get(`/actions/runs/${runId}/jobs?per_page=100`)).jobs;
  // O job que estoura `timeout-minutes` termina `cancelled`, como o run que um push mais novo
  // tirou da fila; só o primeiro começou o passo que publica, que pode já ter falhado.
  const failed =
    FAILED.has(conclusion) ||
    (conclusion === "cancelled" &&
      (await readJobs()).some((job) =>
        job.steps?.some(
          ({ name, conclusion: step }) =>
            name === PUBLISH_STEP && step !== null && (step === "cancelled" || FAILED.has(step)),
        ),
      ));
  if (!failed && conclusion !== "success") {
    log(`run ${runId}: ${conclusion}, sem alerta`);
    return { action: "none" };
  }
  /** @type {{ number: number }[]} */
  const open = (
    await client.list(`/issues?state=open&labels=${encodeURIComponent(ALERT_LABEL)}&per_page=100`)
  ).filter((/** @type {{ pull_request?: unknown }} */ issue) => !issue.pull_request);

  if (!failed) {
    // Um run verde cujo job de publicação foi pulado (um dispatch com SHA diferente do aprovado)
    // não publicou nada e não prova que a produção voltou.
    if (!(await readJobs()).some((job) => job.conclusion === "success")) {
      log(`run ${runId}: nenhum job publicou, o alerta fica como está`);
      return { action: "none" };
    }
    // Um run antigo reexecutado deixa a produção num commit anterior ao topo da `main`: não prova
    // que o deploy voltou.
    /** @type {{ commit: { sha: string } }} */
    const main = await client.get("/branches/main");
    if (main.commit.sha !== headSha) {
      log(`run ${runId}: ${headSha} não é o topo da main, o alerta fica como está`);
      return { action: "none" };
    }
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
  // Cada deploy vermelho é um evento próprio (um commit, um run): a issue aberta ganha um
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
      description: "Deploy de produção terminou em falha",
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
    DEPLOY_RUN_ID = "",
    HEAD_SHA = "",
    CHECK_URL,
    ALERT_ASSIGNEE,
  } = process.env;
  await checkDeploy({
    client: githubClient({ token: GITHUB_TOKEN, repository: GITHUB_REPOSITORY }),
    conclusion: CONCLUSION,
    runId: DEPLOY_RUN_ID,
    headSha: HEAD_SHA,
    runUrl: `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${DEPLOY_RUN_ID}`,
    now: new Date(),
    dryRun: process.argv.includes("--dry-run"),
    checkUrl: CHECK_URL || undefined,
    assignee: ALERT_ASSIGNEE || undefined,
  });
}
