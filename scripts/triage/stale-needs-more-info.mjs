// Fecha as issues que esperam o autor há mais de 14 dias
// (.github/workflows/stale-needs-more-info.yml). Uma issue aberta com a label
// `needs-more-info` conta o prazo desde a última vez que a label foi aplicada;
// um comentário do autor depois disso a mantém aberta. Ao fechar, comenta como
// voltar e tira a label, para que uma reabertura não seja fechada de novo na
// execução seguinte. PRs com a label ficam de fora.
//   GITHUB_TOKEN=… GITHUB_REPOSITORY=dono/repo node scripts/triage/stale-needs-more-info.mjs [--dry-run]
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { githubClient } from "../lib/github-api.mjs";

export const WAITING_LABEL = "needs-more-info";
export const WAIT_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

export const CLOSING_COMMENT = [
  `Esta issue esperava mais informações do autor havia ${WAIT_DAYS} dias, sem resposta, e foi fechada.`,
  "",
  "Se ainda faz sentido, comente aqui com o que foi pedido: um mantenedor lê e reabre a issue.",
].join("\n");

/**
 * Se a issue já esperou o prazo sem resposta do autor, e por quê.
 * @param {{
 *   author: string;
 *   labeledAt: string[];
 *   comments: { author: string; createdAt: string }[];
 *   now: Date;
 * }} input `labeledAt` são as datas em que a label foi aplicada
 */
export function staleDecision({ author, labeledAt, comments, now }) {
  const last = labeledAt.map((at) => Date.parse(at)).reduce((a, b) => Math.max(a, b), -Infinity);
  if (!Number.isFinite(last))
    return { close: false, since: null, reason: "sem registro de quando a label entrou" };
  const since = new Date(last).toISOString();
  const replied = comments.some(
    (comment) => comment.author === author && Date.parse(comment.createdAt) > last,
  );
  if (replied) return { close: false, since, reason: "o autor respondeu depois da label" };
  const days = Math.floor((now.getTime() - last) / DAY_MS);
  if (days < WAIT_DAYS)
    return { close: false, since, reason: `espera há ${days} de ${WAIT_DAYS} dias` };
  return { close: true, since, reason: `sem resposta do autor há ${days} dias` };
}

/**
 * @param {{ client: ReturnType<typeof githubClient>; now: Date; dryRun?: boolean; log?: (line: string) => void }} input
 */
export async function closeStaleIssues({ client, now, dryRun = false, log = console.log }) {
  /** @type {{ number: number; user: { login: string }; pull_request?: unknown }[]} */
  const listed = await client.list(
    `/issues?state=open&labels=${encodeURIComponent(WAITING_LABEL)}&per_page=100`,
  );
  // A listagem de issues da API inclui as PRs.
  const issues = listed.filter((issue) => !issue.pull_request);
  const closed = [];
  for (const issue of issues) {
    const { number } = issue;
    /** @type {{ event: string; label?: { name: string }; created_at: string }[]} */
    const events = await client.list(`/issues/${number}/events?per_page=100`);
    /** @type {{ user: { login: string } | null; created_at: string; body?: string }[]} */
    const comments = await client.list(`/issues/${number}/comments?per_page=100`);
    const decision = staleDecision({
      author: issue.user.login,
      labeledAt: events
        .filter((event) => event.event === "labeled" && event.label?.name === WAITING_LABEL)
        .map((event) => event.created_at),
      comments: comments.map((comment) => ({
        author: comment.user?.login ?? "",
        createdAt: comment.created_at,
      })),
      now,
    });
    log(
      `#${number}: ${decision.close ? "fecha" : "fica aberta"}, ${decision.reason}` +
        (decision.close && dryRun ? " [simulação]" : ""),
    );
    if (!decision.close) continue;
    closed.push(number);
    if (dryRun) continue;
    // Comenta antes de fechar, e só uma vez por espera: se o fechamento falhar,
    // a execução seguinte fecha sem repetir o comentário.
    const commented = comments.some(
      (comment) =>
        comment.body?.replace(/\r\n/g, "\n") === CLOSING_COMMENT &&
        Date.parse(comment.created_at) > Date.parse(decision.since ?? ""),
    );
    if (!commented) await client.post(`/issues/${number}/comments`, { body: CLOSING_COMMENT });
    await client.patch(`/issues/${number}`, { state: "closed", state_reason: "not_planned" });
    await client.remove(`/issues/${number}/labels/${encodeURIComponent(WAITING_LABEL)}`);
  }
  log(
    `${closed.length} de ${issues.length} com a label ${dryRun ? "seriam fechadas" : "fechadas"}.`,
  );
  return closed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const { GITHUB_TOKEN = "", GITHUB_REPOSITORY = "" } = process.env;
  await closeStaleIssues({
    client: githubClient({ token: GITHUB_TOKEN, repository: GITHUB_REPOSITORY }),
    now: new Date(),
    dryRun: process.argv.includes("--dry-run"),
  });
}
