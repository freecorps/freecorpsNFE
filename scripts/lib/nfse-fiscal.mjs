// Checks of the GitHub workflow of Freecorps over the real NFS-e issuance on the hosted site (ADR
// 0013): the company releases it in the console; Freecorps withdraws it from one company in an
// emergency, blocking a new release (`emergency_withdraw`), and unblocks it later (`unblock`);
// and reads the production of the tax authority for a released company: the mTLS and adhesion
// probe (`probe`), the ADN distribution of the company (`distribution`, #16) and the verification
// of an authorized note (`verify_issued`). All by an
// authorized person, without approval. Pure functions: the runner in
// `scripts/deploy/nfse-fiscal.mjs` reads the files, the environment and the GitHub API and hands
// them here. The run checks are `verifiedRun`; the site is the capture's (`siteTarget`).
import { GateRefusal, hasUnsafeText } from "./issuance-gate.mjs";
import { siteHealth } from "./capture-release.mjs";

/** Every operation runs through one workflow, chosen by its `operation` input, as the capture's. */
export const NFSE_WORKFLOW = ".github/workflows/nfse-fiscal.yml";

/**
 * The environment holds the site's deploy key (`FNFE_SITE_DEPLOY_KEY`), limited to `main`, with no
 * reviewers: the capture's, because both operate the same deployment. `stops` marks the action that
 * only closes something, which goes on when the deployment summary cannot confirm the site
 * (`healthGate`); `issuance` marks the one that names a note.
 */
export const NFSE_WORKFLOWS = {
  probe: { file: NFSE_WORKFLOW, environment: "capture-fiscal-emergency", stops: false },
  distribution: { file: NFSE_WORKFLOW, environment: "capture-fiscal-emergency", stops: false },
  verify_issued: {
    file: NFSE_WORKFLOW,
    environment: "capture-fiscal-emergency",
    stops: false,
    issuance: true,
  },
  emergency_withdraw: {
    file: NFSE_WORKFLOW,
    environment: "capture-fiscal-emergency",
    stops: true,
  },
  unblock: { file: NFSE_WORKFLOW, environment: "capture-fiscal-emergency", stops: false },
};

const refuse = (code, message) => {
  throw new GateRefusal(code, message);
};
const workflowOf = (action) =>
  Object.hasOwn(NFSE_WORKFLOWS, action)
    ? NFSE_WORKFLOWS[action]
    : refuse("ACTION_INVALID", "Ação desconhecida.");

/**
 * What a deployment summary that does not confirm the site means for each action. The emergency
 * withdraw goes on with a warning: a site that is down or misconfigured is exactly when it is
 * needed, the deploy key is still bound to the plan's deployment (`deployKeyFor`), and Convex
 * refuses a deployment that is not sandbox-based (`ISSUANCE_RELEASE_DEPLOYMENT_DENIED`). The
 * others refuse.
 */
export function healthGate(action, health) {
  const workflow = workflowOf(action);
  try {
    siteHealth(health);
    return { verified: true };
  } catch (error) {
    if (!workflow.stops) throw error;
    return {
      verified: false,
      warning:
        "O resumo do deployment não confirmou installation e sandbox; a retirada segue mesmo " +
        "assim, e o Convex recusa um deployment que não seja o site.",
    };
  }
}

const CONVEX_ID = /^[a-z0-9]{16,64}$/;

/**
 * The dispatch inputs, read from `env:` (never interpolated in a shell). The organization and
 * the company come only as Convex ids: the inputs of a run are public, so a CNPJ never goes there.
 * The issuance id only for `verify_issued`; one given to another operation is refused, never
 * ignored, because the workflow's form shows every input.
 */
export function nfseInputs(env, action) {
  const workflow = workflowOf(action);
  const id = (name, label) => {
    const value = (env[name] ?? "").trim();
    if (!CONVEX_ID.test(value))
      refuse(
        "INPUT_INVALID",
        `${label} precisa ser o id no Convex; o input do run é público, não use o CNPJ.`,
      );
    return value;
  };
  const organizationId = id("GATE_ORGANIZATION_ID", "organization_id");
  const companyId = id("GATE_COMPANY", "company");
  const reason = (env.GATE_REASON ?? "").trim();
  if (reason.length < 10 || reason.length > 500 || hasUnsafeText(reason))
    refuse("INPUT_INVALID", "reason precisa ter de 10 a 500 caracteres, sem controles.");
  if (!workflow.issuance) {
    if ((env.GATE_ISSUANCE_ID ?? "").trim() !== "")
      refuse("INPUT_UNEXPECTED", `${action} não recebe issuance_id; use verify_issued.`);
    return { organizationId, companyId, reason };
  }
  return { organizationId, companyId, reason, issuanceId: id("GATE_ISSUANCE_ID", "issuance_id") };
}

/**
 * The Convex call; `kind` and `environment` are fixed by the action here, never an input. `type`
 * is the endpoint: the release is a mutation, the reads are actions.
 */
export function nfseCall(action, inputs, run) {
  workflowOf(action);
  const scope = { organizationId: inputs.organizationId, companyId: inputs.companyId };
  const person = { operator: run.operator, reason: inputs.reason };
  if (action === "probe")
    return {
      type: "action",
      path: "issuanceProbe:verify",
      // The released company's production; the restricted one is read in the local proofs.
      args: { ...scope, ...person, environment: "producao" },
    };
  if (action === "distribution")
    return {
      type: "action",
      path: "issuanceProbe:distribution",
      // Cursor and pages stay at the code's defaults: a public input would only widen the reads.
      args: { ...scope, ...person },
    };
  if (action === "verify_issued")
    return {
      type: "action",
      path: "issuanceProbe:verifyIssued",
      args: { ...scope, issuanceId: inputs.issuanceId, ...person },
    };
  return {
    type: "mutation",
    path: "issuanceFiscal:set",
    args: {
      ...scope,
      kind: action,
      ...person,
      ...(run.actor ? { actor: run.actor } : {}),
      runId: run.runId,
      runAttempt: run.runAttempt,
    },
  };
}

/** What the log says next to a Convex refusal code, so the person knows what to do. */
export const CONVEX_REFUSALS = {
  ISSUANCE_RELEASE_NOT_BLOCKED: "A empresa não está bloqueada; nada a desbloquear.",
  ISSUANCE_RELEASE_DEPLOYMENT_DENIED: "O deployment não é o site com base sandbox.",
  ISSUANCE_PROBE_DISABLED:
    "A emissão real da empresa não está liberada nem retirada, ou está cortada; não há produção a ler.",
  ISSUANCE_NOT_AUTHORIZED: "A emissão não é uma nota autorizada na produção do Emissor Nacional.",
  CERTIFICATE_UNAVAILABLE: "A empresa não tem certificado A1 ativo e utilizável.",
  NOT_FOUND: "Nenhuma empresa ou emissão com esse id (na organização informada).",
};

/** What the log shows: codes and outcomes, never response bodies, the access key or the CNPJ. */
export function nfseSummary(action, value) {
  workflowOf(action);
  if (action === "probe")
    return {
      consultations: (value?.consultations ?? []).map((c) => ({
        target: c.target,
        outcome: c.outcome,
        code: c.code ?? null,
        httpStatus: c.httpStatus ?? null,
      })),
      adhesion: (value?.adhesion ?? []).map((a) => ({
        source: a.source,
        httpStatus: a.httpStatus ?? null,
        aderenteEmissorNacional: a.aderenteEmissorNacional ?? null,
      })),
    };
  if (action === "distribution")
    return {
      openapi: {
        httpStatus: value?.openapi?.httpStatus ?? null,
        bytes: value?.openapi?.bytes ?? null,
        sha256: value?.openapi?.sha256 ?? null,
        title: value?.openapi?.title ?? null,
        version: value?.openapi?.version ?? null,
        servers: value?.openapi?.servers ?? [],
        // Methods, path and the parameters as `in:name` (`*` required), from the official document.
        paths: (value?.openapi?.paths ?? []).map(
          (p) =>
            `${p.methods.join(",")} ${p.path}` +
            (p.parameters?.length ? ` (${p.parameters.join(", ")})` : ""),
        ),
        transportError: value?.openapi?.transportError ?? null,
      },
      reads: (value?.reads ?? []).map((r) => ({
        purpose: r.purpose,
        nsu: r.nsu,
        lote: r.lote,
        outcome: r.outcome,
        code: r.code ?? null,
        httpStatus: r.httpStatus ?? null,
        transportError: r.transportError ?? null,
        // Names of the keys and codes only, never values (`ResponseDiagnostic`).
        diagnostic: r.diagnostic ?? null,
        status: r.status ?? null,
        codes: r.codes ?? [],
        alerts: r.alerts ?? [],
        // Field names of the refusal's items, never their values.
        itemKeys: r.itemKeys ?? [],
        // The public receipt keeps the last 6 digits of the key; the sealed one has it whole.
        documents: (r.documents ?? []).map((d) => ({
          nsu: d.nsu,
          keySuffix: typeof d.accessKey === "string" ? d.accessKey.slice(-6) : null,
          documentType: d.documentType,
          eventType: d.eventType,
          generatedAt: d.generatedAt,
          xmlSha256: d.xmlSha256,
          xmlBytes: d.xmlBytes,
          xmlError: d.xmlError,
          roles: d.roles,
          issuedHere: d.issuedHere,
        })),
      })),
      inclusive: value?.inclusive ?? null,
      repeatMatches: value?.repeatMatches ?? null,
      zeroEqualsOne: value?.zeroEqualsOne ?? null,
      lastNsu: value?.lastNsu ?? null,
      ended: value?.ended ?? false,
    };
  if (action === "verify_issued")
    return {
      single: value?.single ?? null,
      dps: value?.dps?.outcome ?? null,
      nfse: value?.nfse?.outcome ?? null,
      events: {
        outcome: value?.events?.outcome ?? null,
        code: value?.events?.code ?? null,
        // Type, sequence and processing date of each event; never its XML.
        items: (value?.events?.items ?? []).map((e) => ({
          type: e.type,
          sequence: e.sequence,
          processedAt: e.processedAt,
        })),
        cancelled: value?.events?.cancelled ?? null,
        siteCancelled: value?.events?.siteCancelled ?? null,
        matches: value?.events?.matches ?? null,
      },
    };
  return {
    organizationId: value?.organizationId,
    companyId: value?.companyId,
    production: value?.production,
    blocked: value?.blocked,
    version: value?.version,
  };
}

/**
 * The warning of a `verify_issued` whose Sefin events disagree with the site about the
 * cancellation, for a workflow annotation; null when they agree or the Sefin answered neither way.
 */
export function nfseDivergence(action, summary) {
  const events = summary?.events;
  // Only a real answer either way: `cancelled` null is no answer, whatever `matches` says.
  if (
    action !== "verify_issued" ||
    events?.matches !== false ||
    typeof events.cancelled !== "boolean"
  )
    return null;
  return events.cancelled
    ? "A Sefin tem o cancelamento da nota, e o site não o registrou."
    : "O site registrou o cancelamento da nota, e a Sefin não tem o evento.";
}
