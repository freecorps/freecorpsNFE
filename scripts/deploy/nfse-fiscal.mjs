// Runner of the Freecorps workflow over the real NFS-e issuance of the hosted site (ADR 0013):
// `emergency_withdraw` and `unblock` for one company, and the read-only `probe`, `distribution`
// and `verify_issued` of a released company's production. The checks are in
// `scripts/lib/nfse-fiscal.mjs` and, for the run, `scripts/lib/issuance-gate.mjs`. Order, each
// step closed before the next: the versioned plan of the site, the dispatch inputs, the run read
// from the GitHub API, the deploy key of the site, its summary (`operatorSummary:deployment`) as
// the hosted site, and only then the internal Convex function. A summary that does not confirm
// the site stops everything but the emergency withdraw, which goes on with a warning
// (`healthGate`). The log and the public receipt show codes, ids and outcomes; the full answer
// goes only into the receipt sealed for the custodians (`scripts/lib/sealed-receipt.mjs`).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GateRefusal, deployKeyFor, gateConfig, verifiedRun } from "../lib/issuance-gate.mjs";
import { siteTarget } from "../lib/capture-release.mjs";
import {
  CONVEX_REFUSALS,
  NFSE_WORKFLOWS,
  healthGate,
  nfseCall,
  nfseDivergence,
  nfseInputs,
  nfseSummary,
} from "../lib/nfse-fiscal.mjs";
import { writeSealedReceipt } from "../lib/sealed-receipt.mjs";
import { repoRoot } from "../lib/repo-root.mjs";

const root = repoRoot;
const action = process.argv[2];
const output = join(root, ".ci-results/nfse-fiscal");
const read = (path) => JSON.parse(readFileSync(join(root, path), "utf8"));

async function github(path) {
  const response = await fetch(
    `https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}${path}`,
    {
      headers: {
        Authorization: `Bearer ${process.env.GH_TOKEN}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok)
    throw new GateRefusal("GITHUB_API_FAILED", `GitHub respondeu ${response.status}.`);
  return response.json();
}

async function convex(target, key, call) {
  const response = await fetch(`${target.cloud}/api/${call.type}`, {
    method: "POST",
    redirect: "error",
    headers: { Authorization: `Convex ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ path: call.path, args: call.args, format: "json" }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new GateRefusal("CONVEX_HTTP", `Convex respondeu ${response.status}.`);
  const result = await response.json();
  if (result.status !== "success") {
    const code =
      typeof result.errorData?.code === "string" ? result.errorData.code : "CONVEX_ERROR";
    throw new GateRefusal(
      code,
      Object.hasOwn(CONVEX_REFUSALS, code) ? CONVEX_REFUSALS[code] : "O Convex recusou a chamada.",
    );
  }
  return result.value;
}

function record(receipt, sensitive) {
  writeSealedReceipt({
    directory: output,
    receipt,
    sensitive,
    plan: () => read("deploy/offsite-backup.json"),
  });
}

const started = new Date().toISOString();
try {
  if (!Object.hasOwn(NFSE_WORKFLOWS, action))
    throw new GateRefusal(
      "ACTION_INVALID",
      "Use: nfse-fiscal.mjs probe|distribution|verify_issued|emergency_withdraw|unblock",
    );
  const target = siteTarget(read("deploy/platform-release.json"));
  const config = gateConfig(read("deploy/issuance-gate.json"));
  const inputs = nfseInputs(process.env, action);
  const runId = process.env.GITHUB_RUN_ID,
    attempt = process.env.GITHUB_RUN_ATTEMPT;
  const run = await github(
    `/actions/runs/${encodeURIComponent(runId)}/attempts/${encodeURIComponent(attempt)}`,
  );
  const verified = verifiedRun({
    action,
    env: process.env,
    run,
    config,
    workflows: NFSE_WORKFLOWS,
  });
  const key = deployKeyFor(process.env.CONVEX_DEPLOY_KEY, target.deployment);
  // The profile and switches of the deployment the key opens; the anonymous `/health` only says
  // it is up. A failed read is an unconfirmed site, which `healthGate` weighs per action.
  const health = await convex(target, key, {
    type: "query",
    path: "operatorSummary:deployment",
    args: {},
  }).catch(() => null);
  const checked = healthGate(action, health);
  // A workflow annotation, so the warning shows on the run's summary.
  if (!checked.verified) console.log(`::warning title=Health não confirmado::${checked.warning}`);
  const value = await convex(target, key, nfseCall(action, inputs, verified));
  const summary = nfseSummary(action, value);
  console.log(JSON.stringify({ action, deployment: target.deployment, ...summary }));
  const divergence = nfseDivergence(action, summary);
  if (divergence) console.log(`::warning title=Cancelamento diverge::${divergence}`);
  // Convex already acted: a failure to write the receipt must not read as a refusal, or the
  // operator might repeat a withdraw that happened.
  try {
    record(
      {
        action,
        result: "passed",
        deployment: target.deployment,
        operator: verified.operator,
        ...(verified.actor ? { actor: verified.actor } : {}),
        runId: verified.runId,
        runAttempt: verified.runAttempt,
        organizationId: inputs.organizationId,
        companyId: inputs.companyId,
        ...(inputs.issuanceId ? { issuanceId: inputs.issuanceId } : {}),
        health: checked.verified ? "verified" : "unverified",
        sha: health?.sha ?? null,
        summary,
        started,
      },
      { value },
    );
  } catch {
    console.error(
      "O Convex concluiu a operação, mas o recibo não foi gravado; confira o log acima antes de repetir.",
    );
    process.exitCode = 1;
  }
} catch (error) {
  const code = error instanceof GateRefusal ? error.code : "UNEXPECTED";
  const message =
    error instanceof GateRefusal
      ? error.message
      : "Falha inesperada; nada foi registrado como sucesso.";
  console.error(message);
  record({ action, result: "refused", code, started });
  process.exitCode = 1;
}
