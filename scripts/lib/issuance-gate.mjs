// Checks shared by the GitHub workflows of Freecorps over the hosted site's fiscal features: the
// NFS-e issuance (`scripts/lib/nfse-fiscal.mjs`, ADR 0013) and the fiscal capture
// (`scripts/lib/capture-release.mjs`, ADR 0007). The run must be the very workflow on `main`,
// dispatched by hand by a person in `deploy/issuance-gate.json`; the deploy key must be the
// site's. Pure functions: the runners read the files, the environment and the GitHub API and hand
// them here. Everything fails closed, and nothing reaches Convex before these checks pass.
import { isProjectRepository } from "./repository.mjs";

export class GateRefusal extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}
const refuse = (code, message) => {
  throw new GateRefusal(code, message);
};

/** GitHub login: 1 to 39 letters, digits or single hyphens, not at either end. */
export const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

/** `deploy/issuance-gate.json`: who may trigger the emergency switch-off and the probe. */
export function gateConfig(config) {
  if (!config || typeof config !== "object" || config.version !== 1)
    refuse("GATE_CONFIG_INVALID", "deploy/issuance-gate.json fora do formato da versão 1.");
  const actors = config.authorizedActors;
  if (
    !Array.isArray(actors) ||
    actors.length === 0 ||
    !actors.every((login) => typeof login === "string" && GITHUB_LOGIN.test(login)) ||
    new Set(actors.map((login) => login.toLowerCase())).size !== actors.length
  )
    refuse("GATE_CONFIG_INVALID", "authorizedActors precisa ser uma lista de logins do GitHub.");
  // Keeps the version: the runners validate the file once and `verifiedRun` validates it again.
  return { version: 1, authorizedActors: actors };
}

/**
 * C0 and C1 controls, DEL and every Unicode `Bidi_Control`, the same rule as `hasUnsafeText` in
 * `platform/convex/lib/issuanceGate.ts` (a test keeps both equal).
 */
export function hasUnsafeText(value) {
  for (const char of value) {
    const code = char.codePointAt(0);
    if (
      code < 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x061c ||
      code === 0x200e ||
      code === 0x200f ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    )
      return true;
  }
  return false;
}

/** The deploy key must be the fiscal production deployment's, never another one's. */
export function deployKeyFor(key, deployment) {
  const prefix = `prod:${deployment}|`;
  if (typeof key !== "string" || !key.startsWith(prefix) || key.length === prefix.length)
    refuse(
      "DEPLOY_KEY_MISMATCH",
      "CONVEX_DEPLOY_KEY do environment não é a do deployment do plano.",
    );
  return key;
}

/**
 * The GitHub run, read from the API, is this very workflow on `main`, dispatched by hand and
 * still running; who triggered it comes from the API, never from an input: `operator` is
 * `triggering_actor` (who triggered this attempt) and `actor` is `actor` (who dispatched the run)
 * when it is someone else. Both must be in `authorizedActors`. No action needs another person's
 * approval since the fiscal production deployment was retired (ADR 0013): the release of the
 * issuance and of the capture is the company's, in the console.
 *
 * `workflows` maps each action to its file and environment: the NFS-e operations
 * (`NFSE_WORKFLOWS`) or the capture's (`CAPTURE_WORKFLOWS`).
 *
 * @param {{
 *   action: string;
 *   env: Record<string, string | undefined>;
 *   run: any;
 *   config: unknown;
 *   workflows: Record<string, { file: string; environment: string }>;
 * }} input
 */
export function verifiedRun({ action, env, run, config, workflows }) {
  const workflow = Object.hasOwn(workflows, action) ? workflows[action] : undefined;
  if (!workflow?.file) refuse("ACTION_INVALID", "Ação desconhecida.");
  const repository = env.GITHUB_REPOSITORY;
  if (!isProjectRepository(repository))
    refuse("RUN_INVALID", "O run não é de um repositório do projeto.");
  if (env.GITHUB_REF !== "refs/heads/main" || env.GITHUB_EVENT_NAME !== "workflow_dispatch")
    refuse("RUN_INVALID", "O workflow só roda por workflow_dispatch na main.");
  if (env.GITHUB_WORKFLOW_REF !== `${repository}/${workflow.file}@refs/heads/main`)
    refuse("RUN_INVALID", `Esta ação só roda pelo workflow ${workflow.file}.`);
  const runId = String(env.GITHUB_RUN_ID ?? "");
  const runAttempt = Number(env.GITHUB_RUN_ATTEMPT);
  if (!/^[1-9]\d{0,19}$/.test(runId) || !Number.isSafeInteger(runAttempt) || runAttempt < 1)
    refuse("RUN_INVALID", "Run ou tentativa inválidos.");
  if (
    String(run?.id) !== runId ||
    run?.run_attempt !== runAttempt ||
    run?.event !== "workflow_dispatch" ||
    run?.head_branch !== "main" ||
    run?.head_sha !== env.GITHUB_SHA ||
    run?.path !== workflow.file ||
    run?.status !== "in_progress" ||
    run?.repository?.full_name !== repository
  )
    refuse("RUN_INVALID", "A API do GitHub não confirma este run.");
  const operator = run.triggering_actor?.login;
  const dispatcher = run.actor?.login;
  if (typeof operator !== "string" || !GITHUB_LOGIN.test(operator))
    refuse("RUN_INVALID", "O run não tem triggering_actor válido.");
  if (typeof dispatcher !== "string" || !GITHUB_LOGIN.test(dispatcher))
    refuse("RUN_INVALID", "O run não tem actor válido.");
  const actor = same(dispatcher, operator) ? undefined : dispatcher;
  const base = { operator, ...(actor ? { actor } : {}), runId, runAttempt };
  const allowed = gateConfig(config).authorizedActors;
  if (!allowed.some((login) => same(login, operator)))
    refuse(
      "ACTOR_NOT_AUTHORIZED",
      `${operator} não está em authorizedActors de deploy/issuance-gate.json.`,
    );
  if (actor && !allowed.some((login) => same(login, actor)))
    refuse(
      "ACTOR_NOT_AUTHORIZED",
      `${actor} não está em authorizedActors de deploy/issuance-gate.json.`,
    );
  return base;
}
