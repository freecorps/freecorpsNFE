// Reexecuta uma vez o run do CI que falhou por infraestrutura (.github/workflows/ci-retry.yml).
// Runner perdido, download do Chromium ou do age, setup do Vite+ e checkout falham por motivo
// alheio à mudança, e o reenvio era manual (#445). Falha de teste, lint, tipos ou build nunca é
// repetida: só um job cujo primeiro passo reprovado está em INFRA_STEPS, ou que falhou sem passo
// reprovado com a annotation de runner perdido, conta como infraestrutura. Só a primeira
// tentativa é reenviada.
//   GITHUB_TOKEN=… GITHUB_REPOSITORY=dono/repo RUN_ID=… node scripts/triage/ci-retry.mjs [--dry-run]
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { githubClient } from "../lib/github-api.mjs";

export const WORKFLOW_PATH = ".github/workflows/ci.yml";

/**
 * Passos de ci.yml que só preparam a máquina: baixam, instalam ou configuram, sem conferir o
 * código da mudança. "Install locked dependencies" também falha com lockfile desatualizado; a
 * segunda tentativa repete a falha e para ali.
 */
export const INFRA_STEPS = [
  /^Set up job$/,
  /^Run actions\/checkout@/,
  /^Run voidzero-dev\/setup-vp@/,
  /^Install locked dependencies$/,
  /^Install pinned age$/,
  /^Install Chromium for the browser tests$/,
  /^Download the receipts of both halves$/,
];

/**
 * O que o GitHub anota num job cujo runner sumiu. Um job que estourou `timeout-minutes` também
 * termina sem passo reprovado, com "exceeded the maximum execution time": pode ser um teste
 * travado, e não volta.
 */
export const RUNNER_LOST = [/lost communication with the server/i, /received a shutdown signal/i];
const JOB_TIMEOUT = /exceeded the maximum execution time/i;

/**
 * @typedef {{ name: string; number: number; conclusion: string | null }} Step
 * @typedef {{ id: number; name: string; conclusion: string | null; check_run_url?: string; steps?: Step[] }} Job
 */

/** @param {Job} job */
const firstFailedStep = (job) =>
  [...(job.steps ?? [])]
    .sort((a, b) => a.number - b.number)
    .find((candidate) => candidate.conclusion === "failure");

/** O job de ci.yml que junta as metades do grafo e dá nome ao check obrigatório. */
const GATE_JOB = "Validate";

/** Jobs reprovados sem passo reprovado: a causa está só nas annotations. @param {Job[]} jobs */
export function jobsWithoutFailedStep(jobs) {
  return jobs.filter((job) => job.conclusion === "failure" && !firstFailedStep(job));
}

/**
 * Motivo de infraestrutura de cada job reprovado, ou `null` quando algum falhou por outro motivo.
 * @param {Job[]} jobs
 * @param {Record<number, string[]>} [annotations] mensagens das annotations de cada job sem passo reprovado
 * @returns {string[] | null}
 */
export function infrastructureFailures(jobs, annotations = {}) {
  const all = jobs.filter((job) => job.conclusion === "failure");
  // `Validate` só junta os jobs do grafo: quando um deles falha, ele falha atrás, e a causa é a
  // do outro. Sozinho, conta como qualquer job. O reenvio dos reprovados o roda de novo.
  const failed = all.some((job) => job.name !== GATE_JOB)
    ? all.filter((job) => job.name !== GATE_JOB)
    : all;
  if (failed.length === 0) return null;
  const reasons = [];
  for (const job of failed) {
    const step = firstFailedStep(job);
    if (!step) {
      const messages = annotations[job.id] ?? [];
      if (messages.some((message) => JOB_TIMEOUT.test(message))) return null;
      if (!messages.some((message) => RUNNER_LOST.some((pattern) => pattern.test(message))))
        return null;
      reasons.push(`${job.name}: runner perdido`);
    } else if (INFRA_STEPS.some((pattern) => pattern.test(step.name)))
      reasons.push(`${job.name}: ${step.name}`);
    else return null;
  }
  return reasons;
}

/**
 * @param {{ client: ReturnType<typeof githubClient>; runId: number; dryRun?: boolean; log?: (line: string) => void }} input
 * @returns {Promise<{ retried: boolean; reason: string }>}
 */
export async function retryInfrastructureFailure({
  client,
  runId,
  dryRun = false,
  log = console.log,
}) {
  if (!Number.isSafeInteger(runId) || runId <= 0) throw new Error(`RUN_ID inválido: ${runId}`);
  /** @type {{ path: string; run_attempt: number; status: string; conclusion: string | null; event: string; head_branch: string | null; head_repository?: { full_name: string } | null; workflow_id: number }} */
  const run = await client.get(`/actions/runs/${runId}`);
  /** @param {string} reason @param {boolean} [retried] */
  const done = (reason, retried = false) => {
    log(`Run ${runId}: ${reason}`);
    return { retried, reason };
  };
  // Algumas respostas da API anexam a ref ao caminho (`ci.yml@refs/...`).
  if (run.path.split("@")[0] !== WORKFLOW_PATH)
    return done(`não é o CI (${run.path}); nada a fazer`);
  if (run.status !== "completed" || run.conclusion !== "failure")
    return done(`terminou como ${run.conclusion ?? run.status}; nada a fazer`);
  if (run.run_attempt !== 1) return done(`tentativa ${run.run_attempt}; só a primeira é reenviada`);
  // Um push mais novo na mesma branch já tem o próprio run; o antigo não volta, e reenviá-lo
  // cancelaria o novo pelo grupo de concorrência da PR. A consulta filtra pela branch, e a branch
  // e o repositório de origem são comparados aqui, para que forks com branch de mesmo nome não
  // se substituam. A lista vem do mais novo ao mais antigo: o primeiro run da mesma origem é o
  // mais novo, e sem nenhum (janela esgotada, filtro que não alcança a branch de um fork) o
  // reenvio não acontece, porque não dá para saber se há um run mais novo.
  const latest = await client.get(
    `/actions/workflows/${run.workflow_id}/runs?branch=${encodeURIComponent(run.head_branch ?? "")}&event=${encodeURIComponent(run.event)}&per_page=100`,
  );
  const origin = run.head_repository?.full_name;
  const newest = latest.workflow_runs?.find(
    (
      /** @type {{ id: number; head_branch: string | null; head_repository?: { full_name: string } | null }} */ candidate,
    ) =>
      candidate.head_branch === run.head_branch && candidate.head_repository?.full_name === origin,
  )?.id;
  if (newest === undefined)
    return done("run fora da janela consultada; sem saber se há um mais novo, não reenvia");
  if (newest !== runId) return done(`substituído pelo run ${newest}; nada a fazer`);
  /** @type {{ jobs: Job[] }} */
  const { jobs } = await client.get(`/actions/runs/${runId}/attempts/1/jobs?per_page=100`);
  /** @type {Record<number, string[]>} */
  const annotations = {};
  for (const job of jobsWithoutFailedStep(jobs)) {
    // O check-run do job tem o mesmo id; `check_run_url` o diz explicitamente.
    const checkRun = /\/check-runs\/(\d+)$/.exec(job.check_run_url ?? "")?.[1] ?? String(job.id);
    /** @type {{ message: string }[]} */
    const found = await client.list(`/check-runs/${checkRun}/annotations?per_page=100`);
    annotations[job.id] = found.map((annotation) => annotation.message);
  }
  const reasons = infrastructureFailures(jobs, annotations);
  if (!reasons) return done("falha da mudança (teste, lint, tipos ou build); não reenvia");
  if (!dryRun) await client.post(`/actions/runs/${runId}/rerun-failed-jobs`, {});
  return done(
    `reenvia os jobs reprovados${dryRun ? " [simulação]" : ""}: ${reasons.join("; ")}`,
    !dryRun,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const { GITHUB_TOKEN = "", GITHUB_REPOSITORY = "", RUN_ID = "" } = process.env;
  await retryInfrastructureFailure({
    client: githubClient({ token: GITHUB_TOKEN, repository: GITHUB_REPOSITORY }),
    runId: Number(RUN_ID),
    dryRun: process.argv.includes("--dry-run"),
  });
}
