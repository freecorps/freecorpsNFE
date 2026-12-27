import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { fixture as xmlFixture } from "../../tests/helpers/nfe-corpus";
import { actor, documentsFixture } from "../../tests/helpers/documents";
import { person } from "../../tests/helpers/platform";
import { CAPTURE_TERMS_VERSION } from "./lib/fiscalCaptureRelease";
import { capturedReprocessTask, PROCESSOR_VERSION } from "./lib/importValues";
import type { ProcessedNfe } from "../../packages/fiscal-nfe/src/index";

/**
 * A captured NF-e in production is reprocessed from its stored original (#962): the hosted
 * sandbox serves it as the capture's processing, released or withdrawn, while imports stay closed.
 */
const parser = vi.hoisted(() => ({ old: false }));
/** What `processNfe` recorded for `invoice-pl010i` on 20/12/2026, with PL_010g still pinned. */
const before = JSON.parse(
  readFileSync(
    new URL("../../tests/fixtures/nfe/pl010g/invoice-pl010i.processed.json", import.meta.url),
    "utf8",
  ),
) as ProcessedNfe;
// The parser of before reads the same bytes as `before`; the current one reads them as today.
vi.mock("@freecorps/fiscal-nfe", async (actual) => {
  const module = await actual<typeof import("@freecorps/fiscal-nfe")>();
  return {
    ...module,
    processNfe: (...args: Parameters<typeof module.processNfe>) =>
      parser.old ? before : module.processNfe(...args),
  };
});

beforeEach(() => {
  vi.useFakeTimers();
  for (const [key, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5190",
    FNFE_CAPTURE_FISCAL: "enabled",
    CONVEX_SITE_URL: "http://127.0.0.1:3239",
    BETTER_AUTH_SECRET: "synthetic-import-secret",
  }))
    vi.stubEnv(key, value);
});
afterEach(() => {
  parser.old = false;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

type DocumentsFixture = Awaited<ReturnType<typeof documentsFixture>>;
/** The release state the approved workflow would leave (`captureRelease.set`). */
const release = (f: DocumentsFixture, released: boolean) =>
  f.t.run(async (ctx) => {
    const { organizationId, companyId } = f.scope;
    const prior = await ctx.db
      .query("captureReleases")
      .withIndex("by_companyId", (q) => q.eq("companyId", companyId))
      .unique();
    const version = (prior?.version ?? 0) + 1;
    const fields = { organizationId, companyId, released, blocked: false, minIntervalHours: 1 };
    const eventId = await ctx.db.insert("captureReleaseEvents", {
      ...fields,
      version,
      kind: released ? "console_release" : "console_withdraw",
      ...(released ? { terms: CAPTURE_TERMS_VERSION } : {}),
      revokedKeys: 0,
      reason: "Liberação sintética da captura",
      buildSha: null,
      deployment: "",
      createdAt: Date.now(),
    });
    const state = {
      ...fields,
      releasedBefore: true,
      actor: "operator:freecorps",
      reason: "Liberação sintética da captura",
      version,
      updatedAt: Date.now(),
      eventId,
    };
    if (prior) await ctx.db.replace("captureReleases", prior._id, state);
    else await ctx.db.insert("captureReleases", state);
  });
/** Runs the operation's attempts, each at its persisted time, until it leaves the queue. */
async function drive(f: DocumentsFixture, operationId: Id<"operations">) {
  for (let n = 0; n < 30; n++) {
    const op = (await f.t.run((ctx) => ctx.db.get("operations", operationId)))!;
    if (!["queued", "retry_wait", "reconciling"].includes(op.state)) return op;
    if (op.nextAttemptAt > Date.now()) vi.setSystemTime(op.nextAttemptAt);
    await f.t.action(internal.operationWorker.run, { operationId, generation: op.generation });
  }
  throw new Error("operation did not settle");
}

/**
 * The NF-e PL_010g refused in the XSD, as the production capture left it before #968: a document
 * in production whose only original was received by the capture.
 */
async function capturedBefore968() {
  const f = await documentsFixture();
  const bytes = xmlFixture("invoice-pl010i");
  const model = before.normalized?.document;
  const issuer = model?.kind === "invoice" ? model.issuer.document : null;
  await f.t.run((ctx) =>
    ctx.db.patch("companies", f.scope.companyId, { cnpj: issuer!, kind: "declared" }),
  );
  parser.old = true;
  const imported = await f.importXml(bytes);
  parser.old = false;
  const documentId = imported.file.documentId as Id<"fiscalDocuments">;
  await f.t.run(async (ctx) => {
    await ctx.db.patch("fiscalDocuments", documentId, { environment: "production" });
    await ctx.db.patch("documentArtifacts", imported.version.artifactId, {
      environment: "production",
      source: "distribution-xml",
      fileId: undefined,
    });
    // The document counts once, in the environment that holds it.
    for (const event of await ctx.db.query("usageEvents").collect())
      if (event.key === documentId)
        await ctx.db.patch("usageEvents", event._id, { environment: "production" });
  });
  const scope = { ...f.queryScope, environment: "production" as const, documentId };
  return { f, documentId, scope, artifactId: imported.version.artifactId };
}
/** An operator acts on the companies granted to it. */
async function grantedOperator(f: DocumentsFixture) {
  const operator = await actor(f.t, f.scope.organizationId, "operator");
  await f.t.run((ctx) =>
    ctx.db.insert("companyGrants", {
      organizationId: f.scope.organizationId,
      membershipId: operator.membershipId,
      companyId: f.scope.companyId,
      membershipEpoch: 0,
      active: true,
      version: 1,
      updatedAt: Date.now(),
    }),
  );
  return operator;
}
const read = (
  f: DocumentsFixture,
  documentId: Id<"fiscalDocuments">,
  artifactId: Id<"documentArtifacts">,
) =>
  f.t.run(async (ctx) => ({
    doc: (await ctx.db.get("fiscalDocuments", documentId))!,
    versions: await ctx.db
      .query("documentVersions")
      .withIndex("by_artifactId", (q) => q.eq("artifactId", artifactId))
      .collect(),
  }));

it("reprocesses a captured production NF-e refused by the old XSD into its right situation (#962)", async () => {
  const { f, documentId, scope, artifactId } = await capturedBefore968();
  await release(f, true);
  const start = await read(f, documentId, artifactId);
  expect(start.doc.fiscalSituation?.reportedStatus).toBe("unknown");
  expect(start.versions).toHaveLength(1);

  const owner = await actor(f.t, f.scope.organizationId, "owner");
  // Imports stay closed in production; the reprocessing of this document opens.
  const { documentId: _, ...companyScope } = scope;
  expect(await owner.client.query(api.documents.canProcess, companyScope)).toBe(false);
  expect(await owner.client.query(api.documents.canReprocess, scope)).toBe(true);
  const fetch = vi.spyOn(globalThis, "fetch");
  const first = await owner.client.mutation(api.documents.reprocess, { ...scope, key: "r-1" });
  // Asking again with the same key returns the same operation.
  expect(await owner.client.mutation(api.documents.reprocess, { ...scope, key: "r-1" })).toEqual({
    operationId: first.operationId,
    reused: true,
  });
  const done = await drive(f, first.operationId);
  expect(done).toMatchObject({ state: "succeeded", environment: "production" });
  expect(done.task.name).toBe(capturedReprocessTask.name);
  await f.rebuild(documentId);
  const after = await read(f, documentId, artifactId);
  expect(after.doc.fiscalSituation).toMatchObject({ reportedStatus: "authorized", conflicts: [] });
  // The earlier interpretation stays in the history, beside the one operation's version.
  expect(after.versions.map((v) => v.operationId)).toEqual([
    start.versions[0]!.operationId,
    first.operationId,
  ]);
  // Nothing leaves for the tax authority: the stored original is all it reads.
  expect(fetch).not.toHaveBeenCalled();

  // Withdrawn, what was already captured can still be read again.
  await release(f, false);
  vi.advanceTimersByTime(60_000);
  const operator = await grantedOperator(f);
  expect(await operator.client.query(api.documents.canReprocess, scope)).toBe(true);
  const late = await operator.client.mutation(api.documents.reprocess, { ...scope, key: "r-2" });
  expect((await drive(f, late.operationId)).state).toBe("succeeded");
  await f.rebuild(documentId);
  const withdrawn = await read(f, documentId, artifactId);
  expect(withdrawn.doc.fiscalSituation).toMatchObject({
    reportedStatus: "authorized",
    conflicts: [],
  });
  expect(withdrawn.versions).toHaveLength(3);
  expect(fetch).not.toHaveBeenCalled();
});

it("refuses the reprocessing to viewer, developer, another organization and an integration (#962)", async () => {
  const { f, documentId, scope, artifactId } = await capturedBefore968();
  await release(f, true);
  for (const role of ["viewer", "developer"] as const) {
    const member = await person(f.t, f.scope.organizationId, role, {
      companyId: f.scope.companyId,
    });
    expect(await member.query(api.documents.canReprocess, scope)).toBe(false);
    await expect(
      member.mutation(api.documents.reprocess, { ...scope, key: `deny-${role}` }),
    ).rejects.toThrow("SCOPE_DENIED");
  }
  const other = await documentsFixture(f.t);
  const outsider = await actor(other.t, other.scope.organizationId, "owner");
  await expect(outsider.client.query(api.documents.canReprocess, scope)).rejects.toThrow(
    "ACCESS_DENIED",
  );
  await expect(
    outsider.client.mutation(api.documents.reprocess, { ...scope, key: "deny-outsider" }),
  ).rejects.toThrow("ACCESS_DENIED");
  // Its own organization with this company as selector is not a way in either.
  await expect(
    outsider.client.mutation(api.documents.reprocess, {
      ...scope,
      organizationId: other.scope.organizationId,
      key: "deny-selector",
    }),
  ).rejects.toThrow("NOT_FOUND");
  // An operator without the company granted is refused like a stranger to it.
  const ungranted = await actor(f.t, f.scope.organizationId, "operator");
  expect(await ungranted.client.query(api.documents.canReprocess, scope)).toBe(false);
  await expect(
    ungranted.client.mutation(api.documents.reprocess, { ...scope, key: "deny-ungranted" }),
  ).rejects.toThrow("NOT_FOUND");
  // An integration never reserves this task, not even in sandbox.
  await expect(
    f.t.mutation(internal.operations.reserve, {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      projectId: f.scope.projectId,
      environment: "sandbox",
      keyHash: f.keyHash,
      key: "integration",
      task: capturedReprocessTask,
      request: JSON.stringify({ artifactId, processorVersion: PROCESSOR_VERSION }),
    }),
  ).rejects.toThrow("INVALID_REQUEST");
  const versions = await f.t.run((ctx) =>
    ctx.db
      .query("documentVersions")
      .withIndex("by_artifactId", (q) => q.eq("artifactId", artifactId))
      .collect(),
  );
  expect(versions).toHaveLength(1);
  expect((await f.t.run((ctx) => ctx.db.get("fiscalDocuments", documentId)))!.environment).toBe(
    "production",
  );
});

it("keeps a production document closed to reprocessing while the capture was never released (#962)", async () => {
  const { f, scope } = await capturedBefore968();
  const owner = await actor(f.t, f.scope.organizationId, "owner");
  expect(await owner.client.query(api.documents.canReprocess, scope)).toBe(false);
  await expect(
    owner.client.mutation(api.documents.reprocess, { ...scope, key: "closed" }),
  ).rejects.toThrow("NOT_FOUND");
});

it("keeps a person's key on one operation when the document's original changes source (#962)", async () => {
  const { f, documentId, artifactId } = await capturedBefore968();
  // In sandbox, where both tasks are served: the captured original first, then the same NF-e
  // published from an imported original before the person retries.
  await f.t.run(async (ctx) => {
    await ctx.db.patch("fiscalDocuments", documentId, { environment: "sandbox" });
    await ctx.db.patch("documentArtifacts", artifactId, { environment: "sandbox" });
  });
  const scope = { ...f.queryScope, documentId };
  const owner = await actor(f.t, f.scope.organizationId, "owner");
  const first = await owner.client.mutation(api.documents.reprocess, { ...scope, key: "same" });
  await f.t.run((ctx) => ctx.db.patch("documentArtifacts", artifactId, { source: "imported-xml" }));
  expect(await owner.client.mutation(api.documents.reprocess, { ...scope, key: "same" })).toEqual({
    operationId: first.operationId,
    reused: true,
  });
});
