// Avisa quando um workflow não iniciou (.github/workflows/startup-failure-alert.yml). Um run com
// `startup_failure` não cria job nem check vermelho na PR, e um workflow de triagem ou um check
// não obrigatório pode passar dias assim sem ninguém ver (#347). Lista os runs com essa conclusão
// nas últimas 24 h; com algum, abre uma issue com a label `startup-failure-alert` ou comenta na
// que já está aberta; sem nenhum, fecha a issue aberta.
//   GITHUB_TOKEN=… GITHUB_REPOSITORY=dono/repo node scripts/triage/startup-failure-alert.mjs [--dry-run]
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { githubClient } from "../lib/github-api.mjs";

export const ALERT_LABEL = "startup-failure-alert";
export const WINDOW_HOURS = 24;
export const ALERT_TITLE = "Alerta: workflow que não iniciou";
const HOUR_MS = 60 * 60 * 1000;
const GUIDE = "docs/desenvolvimento/ci.md#workflow-que-não-inicia";

/**
 * Agrupa os runs por workflow, do mais recente ao mais antigo.
 * @param {{ name: string; path?: string; event: string; created_at: string; html_url: string }[]} runs
 */
export function summarizeRuns(runs) {
  /** @type {Map<string, { name: string; count: number; events: Set<string>; first: string; last: string; url: string }>} */
  const groups = new Map();
  for (const run of runs) {
    const key = run.path || run.name;
    const group = groups.get(key);
    if (!group) {
      groups.set(key, {
        name: run.name,
        count: 1,
        events: new Set([run.event]),
        first: run.created_at,
        last: run.created_at,
        url: run.html_url,
      });
      continue;
    }
    group.count += 1;
    group.events.add(run.event);
    if (run.created_at < group.first) group.first = run.created_at;
    if (run.created_at > group.last) {
      group.last = run.created_at;
      group.url = run.html_url;
    }
  }
  return [...groups.values()]
    .map(({ events, ...group }) => ({ ...group, events: [...events].sort() }))
    .sort((a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : 0));
}

/**
 * @param {{ total: number; since: string; groups: ReturnType<typeof summarizeRuns>; runUrl?: string }} input
 */
export function alertBody({ total, since, groups, runUrl }) {
  const listed = groups.reduce((sum, group) => sum + group.count, 0);
  return [
    `${total} run(s) terminaram em \`startup_failure\` desde ${since}, sem job e sem check na PR.`,
    "",
    "| Workflow | Runs | Eventos | Primeiro | Último |",
    "| --- | --- | --- | --- | --- |",
    ...groups.map(
      (group) =>
        `| ${group.name} | ${group.count} | ${group.events.join(", ")} | ${group.first} | [${group.last}](${group.url}) |`,
    ),
    ...(listed < total ? ["", `A tabela mostra os ${listed} mais recentes.`] : []),
    "",
    "A página do último run mostra o erro no navegador; a API só diz que o arquivo do workflow pode estar errado.",
    `Roteiro: ${GUIDE}`,
    ...(runUrl ? [`Verificação: ${runUrl}`] : []),
  ].join("\n");
}

/**
 * @param {{ client: ReturnType<typeof githubClient>; now: Date; dryRun?: boolean; runUrl?: string; assignee?: string; log?: (line: string) => void }} input
 */
export async function checkStartupFailures({
  client,
  now,
  dryRun = false,
  runUrl,
  assignee,
  log = console.log,
}) {
  const since = new Date(now.getTime() - WINDOW_HOURS * HOUR_MS).toISOString().slice(0, 19) + "Z";
  /** @type {{ total_count: number; workflow_runs: { name: string; path?: string; event: string; created_at: string; html_url: string }[] }} */
  const page = await client.get(
    `/actions/runs?status=startup_failure&created=${encodeURIComponent(`>=${since}`)}&per_page=100`,
  );
  /** @type {{ number: number; pull_request?: unknown }[]} */
  const open = (
    await client.list(`/issues?state=open&labels=${encodeURIComponent(ALERT_LABEL)}&per_page=100`)
  ).filter((/** @type {{ pull_request?: unknown }} */ issue) => !issue.pull_request);
  const total = page.total_count;
  const suffix = dryRun ? " [simulação]" : "";

  if (total === 0) {
    log(`Nenhum startup_failure desde ${since}.`);
    for (const { number } of open) {
      log(`#${number}: fecha${suffix}`);
      if (dryRun) continue;
      await client.post(`/issues/${number}/comments`, {
        body: `Nenhum workflow terminou em \`startup_failure\` desde ${since}.${runUrl ? ` Verificação: ${runUrl}` : ""}`,
      });
      await client.patch(`/issues/${number}`, { state: "closed", state_reason: "completed" });
    }
    return { total, issue: null };
  }

  const body = alertBody({ total, since, groups: summarizeRuns(page.workflow_runs), runUrl });
  log(`${total} startup_failure desde ${since}.`);
  if (dryRun) log(body);
  if (open.length > 0) {
    const { number } = open[0];
    log(`#${number}: comenta${suffix}`);
    if (!dryRun) await client.post(`/issues/${number}/comments`, { body });
    return { total, issue: number };
  }
  log(`abre a issue de alerta${suffix}`);
  if (dryRun) return { total, issue: null };
  try {
    await client.post("/labels", {
      name: ALERT_LABEL,
      color: "B60205",
      description: "Workflow que terminou em startup_failure",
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
  return { total, issue: created.number };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const { GITHUB_TOKEN = "", GITHUB_REPOSITORY = "", RUN_URL, ALERT_ASSIGNEE } = process.env;
  await checkStartupFailures({
    client: githubClient({ token: GITHUB_TOKEN, repository: GITHUB_REPOSITORY }),
    now: new Date(),
    dryRun: process.argv.includes("--dry-run"),
    runUrl: RUN_URL || undefined,
    assignee: ALERT_ASSIGNEE || undefined,
  });
}
