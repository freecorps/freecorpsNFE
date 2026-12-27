import { createHash } from "node:crypto";
import { mkdirSync, rmdirSync } from "node:fs";
import { isProjectRepository, projectRepository } from "./repository.mjs";
import { smokeFailureDetails, smokeDiagnosticText } from "./smoke-diagnostic.mjs";
import { subprocessFailureDetails } from "./publication-subprocess.mjs";

export async function withRehearsalLock(directory, operation) {
  // Shared Git directory makes linked worktrees contend for the same writer.
  // No expiry: a crashed operator must inspect the process before clearing this lock.
  mkdirSync(directory);
  try {
    return await operation();
  } finally {
    rmdirSync(directory);
  }
}

const SHA = /^[a-f0-9]{40}$/;
export async function requireRehearsalWindow(token, request = fetch, env = process.env) {
  if (!token?.trim()) throw new Error("Rehearsal requires authenticated GitHub access");
  const base = `https://api.github.com/repos/${projectRepository(env)}`;
  const options = {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  };
  const ref = await request(`${base}/git/ref/heads/main`, options);
  if (!ref.ok) throw new Error("Cannot authenticate access to the integration branch");
  const head = (await ref.json()).object?.sha;
  if (!SHA.test(head)) throw new Error("Invalid integration revision");
  const directory = await request(`${base}/contents/.github/workflows?ref=${head}`, options);
  if (!directory.ok) throw new Error("Cannot prove the automatic writer is absent");
  const files = await directory.json();
  if (
    !Array.isArray(files) ||
    !files.some((file) => file.name === "ci.yml") ||
    files.some((file) => file.name === "deploy-validation.yml")
  )
    throw new Error(
      "Rehearsal requires the automatic writer to be absent; use the pipeline after integration",
    );
}

// The SHA validation serves, read before any write from the backend's /health: the backend is
// written first, so after a partial publication it is newer than the Worker, whose /build.json
// would let an older revision through. A /health that does not answer refuses; in validation
// its 503 means a misconfigured environment, which the preflight already refuses. Lenient on
// the body, only `sha`: a backend that answers without one (deployed by hand, without
// buildInfo) is unknown, null. The strict comparison stays in the backend step and the smoke.
/**
 * @param {string} siteUrl
 * @param {typeof fetch} [request]
 * @returns {Promise<string | null>}
 */
export async function publishedRevision(siteUrl, request = fetch) {
  let body;
  try {
    const response = await request(`${siteUrl}/health`, {
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error("not ok");
    body = await response.json();
  } catch {
    throw new Error("Cannot read the revision validation serves");
  }
  const sha = body?.sha;
  return SHA.test(sha ?? "") ? sha : null;
}

// Whether the tested revision may be published (#383). It must still be on main, but not
// necessarily its top: main moves every few minutes, faster than CI plus publication. It must
// not be older than what validation already serves, so a run queued behind a newer one does
// not roll validation back. GitHub's compare base...head says "ahead" when head contains base.
/**
 * @param {string} sha
 * @param {{ token: string | undefined, published?: string | null, request?: typeof fetch,
 *   env?: Record<string, string | undefined> }} options
 * @returns {Promise<{ eligible: true } | { eligible: false, reason: "not-main" | "superseded",
 *   published?: string }>}
 */
export async function revisionEligibility(
  sha,
  { token, published = null, request = fetch, env = process.env },
) {
  if (!SHA.test(sha)) throw new Error("Invalid tested revision");
  const base = `https://api.github.com/repos/${projectRepository(env)}`;
  const options = {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  };
  const compare = async (from, to, failure) => {
    const response = await request(`${base}/compare/${from}...${to}?per_page=1`, options);
    // A published SHA GitHub does not know (an old operator rehearsal) cannot be a newer main.
    if (response.status === 404 && from !== sha) return "unknown";
    if (!response.ok) throw new Error(failure);
    return (await response.json()).status;
  };
  const toMain = await compare(sha, "main", "Cannot compare the tested revision with main");
  if (toMain !== "identical" && toMain !== "ahead") return { eligible: false, reason: "not-main" };
  if (SHA.test(published ?? "") && published !== sha) {
    // "behind": the tested revision is an ancestor of the published one.
    const fromPublished = await compare(
      published,
      sha,
      "Cannot compare the tested revision with the published one",
    );
    if (fromPublished === "behind") return { eligible: false, reason: "superseded", published };
  }
  return { eligible: true };
}

// Printed when the tested revision cannot be published; the run exits non-zero without writing.
/**
 * @param {string} testedSha
 * @param {{ eligible?: boolean, reason?: string, published?: string } | null} refusal
 */
export function obsoleteMessage(testedSha, refusal) {
  const published = /^[0-9a-f]{40}$/.test(refusal?.published ?? "") ? refusal.published : "unknown";
  return refusal?.reason === "superseded"
    ? `Obsolete revision: tested ${testedSha}, but validation already serves the newer ${published}. Nothing was published.`
    : `Obsolete revision: tested ${testedSha} is no longer on main. Nothing was published; dispatch again on the current main.`;
}

export function checkPublication(env, checkedSha) {
  if (
    env.GITHUB_ACTIONS !== "true" ||
    !isProjectRepository(env.GITHUB_REPOSITORY) ||
    env.GITHUB_REF !== "refs/heads/main" ||
    env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
    !SHA.test(checkedSha) ||
    checkedSha !== env.GITHUB_SHA ||
    checkedSha !== env.CI_TESTED_SHA
  )
    throw new Error("Publication requires CI for this exact integration revision");
  return checkedSha;
}

export function sameRevision(expected, frontend, backend) {
  if (
    !SHA.test(expected) ||
    frontend?.sha !== expected ||
    backend?.sha !== expected ||
    frontend.environment !== "validation" ||
    backend.appEnv !== "validation" ||
    backend.status !== "ok" ||
    backend.productEnv !== "sandbox" ||
    backend.fiscalEnv !== "disabled" ||
    // Every revision since #300 reports it: without it, the services are not the approved one.
    backend.issuanceFiscal !== "disabled"
  )
    throw new Error("Published services do not match the approved validation revision");
}

export function probeHash(probe) {
  if (!probe || probe.key !== "persistence-v1" || typeof probe.nonce !== "string")
    throw new Error("Persistent probe missing; initialize explicitly before publication");
  return createHash("sha256").update(JSON.stringify(probe)).digest("hex");
}

// The workflow owns serialization. This function never rechecks/cancels between services.
export async function publishRevision(sha, operations, record) {
  const receipt = {
    schemaVersion: 1,
    sha,
    state: "checking",
    phase: "preflight",
    before: null,
    after: null,
  };
  const save = () => record({ ...receipt });
  save();
  let started = false;
  try {
    await operations.preflight();
    // Optional: a revision that changes nothing published ends here, before any build or write.
    // The served revision goes through the final checks again: a green run closes the deploy
    // alert, and the publication of that revision may be the one that failed them (#1388).
    const unchanged = await operations.unchanged?.();
    if (unchanged?.skip) {
      receipt.phase = "smoke";
      save();
      await operations.smoke(unchanged.published);
      receipt.phase = "persistence";
      save();
      probeHash(await operations.probe());
      Object.assign(receipt, {
        state: "unchanged",
        phase: "complete",
        publishedSha: unchanged.published,
      });
      save();
      return receipt;
    }
    receipt.phase = "build";
    save();
    await operations.build();
    receipt.phase = "eligibility";
    save();
    receipt.before = probeHash(await operations.probe());
    // Read the remote branch immediately before the first write, inside the writer lock.
    if (!(await operations.eligible())) {
      receipt.state = "obsolete";
      save();
      return receipt;
    }
    started = true;
    receipt.state = "publishing";
    receipt.phase = "backend";
    save();
    await operations.backend();
    receipt.backendSha = sha;
    receipt.phase = "frontend";
    save();
    await operations.frontend();
    receipt.phase = "smoke";
    save();
    await operations.smoke();
    receipt.phase = "persistence";
    save();
    receipt.after = probeHash(await operations.probe());
    if (receipt.before !== receipt.after)
      throw new Error("Persistent probe changed during publication");
    receipt.state = "validated";
    receipt.phase = "complete";
    save();
    return receipt;
  } catch (error) {
    receipt.state = started ? "partial" : "failed-before-publication";
    if (receipt.phase === "smoke") Object.assign(receipt, smokeFailureDetails(error));
    const failure = subprocessFailureDetails(error);
    if (failure) receipt.failure = failure;
    save();
    // Do not print raw provider/auth responses, credentials or fixture contents.
    const diagnostic = receipt.diagnostic
      ? `; diagnostic=${smokeDiagnosticText(receipt.diagnostic)}`
      : "";
    const cleanup = receipt.cleanupDiagnostic
      ? `; cleanup=${smokeDiagnosticText(receipt.cleanupDiagnostic)}`
      : "";
    const subprocess = failure ? `; failure=${JSON.stringify(failure)}` : "";
    throw new Error(
      `Validation publication failed in ${receipt.phase}; state=${receipt.state}${diagnostic}${cleanup}${subprocess}`,
    );
  }
}
