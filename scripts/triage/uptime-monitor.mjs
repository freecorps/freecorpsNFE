// Monitor externo do site (.github/workflows/uptime-monitor.yml, #665). A cada 5 minutos, de fora
// da Cloudflare e do Convex, lê o `/health` da API, o `/build.json` do console e o `/api/auth/ok`
// da autenticação nos endereços do plano de publicação (deploy/platform-release.json), com três
// tentativas por endereço. Com algum fora, abre uma issue com a label `uptime-alert` atribuída ao
// dono; com tudo de volta, comenta e fecha a issue aberta. A issue diz o endereço e o status, nunca
// o corpo da resposta. A página pública de status (`/status`, #821) lê essas issues como os
// incidentes.
//   GITHUB_TOKEN=… GITHUB_REPOSITORY=dono/repo node scripts/triage/uptime-monitor.mjs [--dry-run]
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { githubClient } from "../lib/github-api.mjs";

export const ALERT_LABEL = "uptime-alert";
export const ALERT_TITLE = "Alerta: site fora do ar";
export const CLOSING_PREFIX = "Site de volta";
export const ATTEMPTS = 3;
export const RETRY_DELAY_MS = 20_000;
const TIMEOUT_MS = 15_000;
const GUIDE = "docs/operacao/monitoramento.md#site-fora-do-ar";
const SHA = /^[a-f0-9]{40}$/;
// A linha que a página de status lê para dizer quais partes caíram
// (apps/console/src/status/service-status.ts); invisível na issue.
export const COMPONENTS_MARKER = "<!-- componentes-fora:";

/** A linha do marcador num corpo de issue, ou `null` sem ela (alerta de antes da #821). */
/** @param {string | null | undefined} body */
function markerOf(body) {
  return (body ?? "").split("\n").find((line) => line.startsWith(COMPONENTS_MARKER)) ?? null;
}

/**
 * Os endereços vigiados, do plano de publicação: a mesma fonte do deploy.
 * @param {{ frontend: string; api: string }} target
 */
export function targetsOf(target) {
  return [
    {
      id: "api",
      name: "API",
      url: new URL("/health", target.api).href,
      /** @param {any} body */
      healthy: (body) => body?.status === "ok" && SHA.test(body?.sha ?? ""),
    },
    {
      id: "console",
      name: "Console",
      url: new URL("/build.json", target.frontend).href,
      /** @param {any} body */
      healthy: (body) => SHA.test(body?.sha ?? ""),
    },
    {
      // O caminho do login: o Worker assina e repassa ao Better Auth no Convex, que confere a
      // assinatura e o limitador antes de responder, sem a lógica de sessão. Uma falha só aqui,
      // com o `/health` de pé, aponta o proxy ou a autenticação.
      id: "auth",
      name: "Autenticação",
      url: new URL("/api/auth/ok", target.frontend).href,
      /** @param {any} body */
      healthy: (body) => body?.ok === true,
    },
  ];
}

/**
 * Um endereço, até `ATTEMPTS` vezes: a primeira resposta saudável encerra. O resultado guarda o
 * último status (ou `null` sem resposta) e a revisão servida; o corpo não sai daqui.
 * @param {ReturnType<typeof targetsOf>[number]} target
 * @param {{ request?: typeof fetch; wait?: (ms: number) => Promise<void> }} [io]
 */
export async function probe(target, { request = fetch, wait = sleep } = {}) {
  /** @type {number | null} */
  let status = null;
  let reason = "sem resposta";
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    if (attempt > 1) await wait(RETRY_DELAY_MS);
    try {
      const response = await request(target.url, {
        headers: { accept: "application/json", "cache-control": "no-cache" },
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = response.status;
      /** @type {any} */
      let body = null;
      try {
        body = await response.json();
      } catch {
        // Corpo que não é JSON conta como resposta inesperada.
      }
      if (response.ok && target.healthy(body))
        return {
          id: target.id,
          name: target.name,
          url: target.url,
          ok: true,
          status,
          sha: body.sha,
          attempt,
        };
      reason = response.ok ? "resposta inesperada" : `HTTP ${status}`;
    } catch {
      status = null;
      reason = "sem resposta";
    }
  }
  return {
    id: target.id,
    name: target.name,
    url: target.url,
    ok: false,
    status,
    reason,
    attempt: ATTEMPTS,
  };
}

/** @param {number} ms */
function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

/**
 * @param {{ results: Awaited<ReturnType<typeof probe>>[]; now: Date; runUrl?: string }} input
 */
export function alertBody({ results, now, runUrl }) {
  return [
    `Verificação de ${now.toISOString().slice(0, 16)}Z: ${results.filter((r) => !r.ok).length} de ${results.length} endereço(s) fora, depois de ${ATTEMPTS} tentativas.`,
    "",
    "| Endereço | Resultado |",
    "| --- | --- |",
    ...results.map(
      (result) =>
        `| ${result.name}: \`${result.url}\` | ${result.ok ? (result.sha ? `ok (\`${result.sha.slice(0, 7)}\`)` : "ok") : result.reason} |`,
    ),
    "",
    "A issue fica aberta enquanto algum endereço não responder; a verificação que encontrar tudo de volta a fecha.",
    `Roteiro: ${GUIDE}`,
    ...(runUrl ? [`Verificação: ${runUrl}`] : []),
    `${COMPONENTS_MARKER} ${results
      .filter((result) => !result.ok)
      .map((result) => result.id)
      .join(",")} -->`,
  ].join("\n");
}

/**
 * @param {{
 *   client: ReturnType<typeof githubClient>;
 *   targets: ReturnType<typeof targetsOf>;
 *   now: Date;
 *   request?: typeof fetch;
 *   wait?: (ms: number) => Promise<void>;
 *   dryRun?: boolean;
 *   runUrl?: string;
 *   assignee?: string;
 *   log?: (line: string) => void;
 * }} input
 */
export async function checkUptime({
  client,
  targets,
  now,
  request,
  wait,
  dryRun = false,
  runUrl,
  assignee,
  log = console.log,
}) {
  const results = await Promise.all(targets.map((target) => probe(target, { request, wait })));
  for (const result of results)
    log(`${result.name}: ${result.ok ? `ok (${result.sha})` : result.reason}`);
  /** @type {{ number: number; body?: string | null }[]} */
  const open = (
    await client.list(`/issues?state=open&labels=${encodeURIComponent(ALERT_LABEL)}&per_page=100`)
  ).filter((/** @type {{ pull_request?: unknown }} */ issue) => !issue.pull_request);
  const suffix = dryRun ? " [simulação]" : "";
  const down = results.some((result) => !result.ok);

  if (!down) {
    for (const { number } of open) {
      log(`#${number}: fecha${suffix}`);
      if (dryRun) continue;
      /** @type {{ body?: string }[]} */
      const comments = await client.list(`/issues/${number}/comments?per_page=100`);
      if (!comments.at(-1)?.body?.startsWith(CLOSING_PREFIX))
        await client.post(`/issues/${number}/comments`, {
          body: `${CLOSING_PREFIX}: todos os endereços responderam em ${now.toISOString().slice(0, 16)}Z.${runUrl ? ` Verificação: ${runUrl}` : ""}`,
        });
      await client.patch(`/issues/${number}`, { state: "closed", state_reason: "completed" });
    }
    return { down, results, issue: null };
  }

  const body = alertBody({ results, now, runUrl });
  if (dryRun) log(body);
  // Uma issue aberta já avisou: um comentário a cada 5 minutos só faria ruído. Quando as partes
  // fora mudam, o corpo é reescrito (edição não notifica), para a página de status mostrar o
  // conjunto atual e não o da abertura.
  if (open.length > 0) {
    const [current] = open;
    if (markerOf(current.body) !== markerOf(body)) {
      log(`#${current.number}: partes fora mudaram${suffix}`);
      if (!dryRun) await client.patch(`/issues/${current.number}`, { body });
    } else log(`#${current.number}: continua aberta`);
    return { down, results, issue: current.number };
  }
  log(`abre a issue de alerta${suffix}`);
  if (dryRun) return { down, results, issue: null };
  try {
    await client.post("/labels", {
      name: ALERT_LABEL,
      color: "B60205",
      description: "Site ou API fora do ar no monitor externo",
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
  return { down, results, issue: created.number };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const { GITHUB_TOKEN = "", GITHUB_REPOSITORY = "", RUN_URL, ALERT_ASSIGNEE } = process.env;
  const plan = JSON.parse(readFileSync("deploy/platform-release.json", "utf8"));
  // O run termina verde mesmo com o site fora: o aviso é a issue. Um run vermelho a cada 5
  // minutos mandaria um e-mail do GitHub a cada um.
  await checkUptime({
    client: githubClient({ token: GITHUB_TOKEN, repository: GITHUB_REPOSITORY }),
    targets: targetsOf(plan.target),
    now: new Date(),
    dryRun: process.argv.includes("--dry-run"),
    runUrl: RUN_URL || undefined,
    assignee: ALERT_ASSIGNEE || undefined,
  });
}
