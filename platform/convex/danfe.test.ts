import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { internal, api } from "./_generated/api";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { danfe as authorizeDanfe } from "./documentRest";
import { authorize as authorizeTicket } from "./documentDownloads";
import { DANFE_RENDERS_PER_MINUTE, DANFE_VERSION } from "./lib/danfeValues";
import { processNfe } from "../../packages/fiscal-nfe/src/index";
import { errorResponse } from "../../packages/contracts/src/external";
import type { Id } from "./_generated/dataModel";
import { fixture as xmlFixture } from "../../tests/helpers/nfe-corpus";
import {
  companyGrant,
  platformTest,
  type PlatformTest,
  person,
} from "../../tests/helpers/platform";
import { redPixels, solidLogo } from "../../tests/helpers/logo";
import { nfeProfile } from "../../tests/helpers/nfeIssuance";
import {
  downloadPlan,
  downloadQuota,
  losesFileOnceAuthorized,
} from "../../tests/helpers/downloads";
import { readPdfText } from "../../tests/helpers/pdf";
import { modules } from "../../tests/helpers/convex-modules";

/**
 * DANFE delivery (#402): REST, SDK and console ticket over the synthetic corpus. The corpus
 * invoice and cancellation share one key; nothing here was authorized by a tax authority.
 */
const SITE_URL = "http://localhost:5190";
const DAY = 86_400_000;

beforeEach(() => {
  vi.useFakeTimers();
  for (const [key, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL,
    CONVEX_SITE_URL: "http://127.0.0.1:3239",
    BETTER_AUTH_SECRET: "synthetic-danfe-secret",
  }))
    vi.stubEnv(key, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

type Test = PlatformTest;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** An organization with a key reading and importing documents of one company. */
async function organization(t: Test) {
  const secret = `fnfe_${crypto.randomUUID().replaceAll("-", "")}${"d".repeat(11)}`,
    keyHash = await hashApiKey(secret);
  const scope = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash,
    suffix: crypto.randomUUID(),
  });
  const model = processNfe(xmlFixture("invoice-authorized")).normalized!.document;
  if (model.kind !== "invoice") throw new Error("Expected invoice");
  await t.run(async (ctx) => {
    await ctx.db.patch("companies", scope.companyId, { cnpj: model.issuer.document });
    const key = (await ctx.db.get("apiKeys", scope.keyId))!;
    await ctx.db.patch("apiKeys", key._id, { scopes: [...key.scopes, "documents:read"] });
    const grant = (await ctx.db
      .query("projectCompanies")
      .withIndex("by_projectId_and_companyId", (q) =>
        q.eq("projectId", scope.projectId).eq("companyId", scope.companyId),
      )
      .unique())!;
    await ctx.db.patch("projectCompanies", grant._id, {
      scopes: [...grant.scopes, "documents:read"],
    });
  });
  const headers = { Authorization: `Bearer ${secret}`, "X-Environment": "sandbox" };
  async function request(
    path: string,
    init: { method?: string; body?: unknown; key?: string } = {},
  ) {
    return t.fetch(path, {
      method: init.method ?? "GET",
      headers: {
        ...headers,
        "Content-Type": "application/json",
        "Idempotency-Key": init.key ?? crypto.randomUUID(),
      },
      ...(init.method && init.method !== "GET" ? { body: JSON.stringify(init.body ?? {}) } : {}),
    });
  }
  async function importXml(bytes: Uint8Array) {
    const key = crypto.randomUUID();
    const reserved = await request("/v1/imports", {
      method: "POST",
      key,
      body: {
        companyId: scope.companyId,
        files: [{ name: "nota.xml", size: bytes.length, sha256: sha256(bytes) }],
      },
    });
    const batch = (await reserved.json()).data as {
      importId: Id<"imports">;
      fileIds: Id<"importFiles">[];
    };
    const path = `/v1/imports/${batch.importId}/files/${batch.fileIds[0]}`;
    const ticket = (await (await request(`${path}/upload`, { method: "POST", key })).json()).data;
    expect(
      (
        await t.fetch("/v1/import-upload", {
          method: "POST",
          headers: { "X-Upload-Token": ticket.token },
          body: new Uint8Array(bytes),
        })
      ).status,
    ).toBe(200);
    const confirmed = (await (await request(`${path}/confirm`, { method: "POST", key })).json())
      .data as { operationId: Id<"operations"> };
    await t.action(internal.operationWorker.run, {
      operationId: confirmed.operationId,
      generation: 1,
    });
    const file = (await (await request(`/v1/imports/${batch.importId}`)).json()).data.files[0];
    const documentId = file.documentId as Id<"fiscalDocuments">;
    const doc = (await t.run((ctx) => ctx.db.get("fiscalDocuments", documentId)))!;
    await t.action(internal.documentProjectionWorker.rebuild, {
      documentId,
      generation: doc.projectionGeneration!,
    });
    return { documentId, versionId: file.versionId as Id<"documentVersions"> };
  }
  const danfe = (documentId: string, extra = "") =>
    request(`/v1/documents/${documentId}/danfe?companyId=${scope.companyId}${extra}`);
  const rows = () => t.run((ctx) => ctx.db.query("documentDanfes").collect());
  return { t, scope, secret, keyHash, request, importXml, danfe, rows };
}
async function setup(overrides: typeof modules = {}) {
  return organization(platformTest(overrides));
}
async function pdfOf(response: Response) {
  expect(response.status).toBe(200);
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
  return bytes;
}
async function textOf(bytes: Uint8Array) {
  return (await readPdfText(bytes)).map((page) => page.text).join(" ");
}
async function errorOf(response: Response) {
  return { status: response.status, code: errorResponse.parse(await response.json()).error.code };
}
it("marks an XML without authorization and refuses documents that have no DANFE", async () => {
  const f = await setup();
  const unsigned = await f.importXml(xmlFixture("invoice-signed"));
  const text = await textOf(await pdfOf(await f.danfe(unsigned.documentId)));
  expect(text).toContain("SEM VALOR FISCAL");

  const summary = await setup().then(async (g) => ({
    g,
    imported: await g.importXml(xmlFixture("summary-authorized")),
  }));
  expect(await errorOf(await summary.g.danfe(summary.imported.documentId))).toEqual({
    status: 409,
    code: "DANFE_UNAVAILABLE",
  });
  // The rule holds for an NFS-e document too (model patched on a synthetic document).
  await f.t.run((ctx) => ctx.db.patch("fiscalDocuments", unsigned.documentId, { model: "nfse" }));
  expect(await errorOf(await f.danfe(unsigned.documentId))).toEqual({
    status: 409,
    code: "DANFE_UNAVAILABLE",
  });
  expect((await f.danfe(unsigned.documentId, "&extra=1")).status).toBe(400);
});

it("isolates the DANFE by key, grant, organization, company and environment", async () => {
  const f = await setup();
  const invoice = await f.importXml(xmlFixture("invoice-authorized"));
  const other = await organization(f.t);
  // Another organization's key, with its own company or the document's company.
  expect(
    (
      await other.request(
        `/v1/documents/${invoice.documentId}/danfe?companyId=${other.scope.companyId}`,
      )
    ).status,
  ).toBe(404);
  expect(
    (
      await other.request(
        `/v1/documents/${invoice.documentId}/danfe?companyId=${f.scope.companyId}`,
      )
    ).status,
  ).toBe(404);
  // Wrong environment header.
  const wrongEnvironment = await f.t.fetch(
    `/v1/documents/${invoice.documentId}/danfe?companyId=${f.scope.companyId}`,
    { headers: { Authorization: `Bearer ${f.secret}`, "X-Environment": "production" } },
  );
  expect((await errorOf(wrongEnvironment)).code).toBe("ENVIRONMENT_DENIED");
  // Grant without documents:read.
  await f.t.run(async (ctx) => {
    const grant = (await ctx.db
      .query("projectCompanies")
      .withIndex("by_projectId_and_companyId", (q) =>
        q.eq("projectId", f.scope.projectId).eq("companyId", f.scope.companyId),
      )
      .unique())!;
    await ctx.db.patch("projectCompanies", grant._id, {
      scopes: grant.scopes.filter((scope) => scope !== "documents:read"),
    });
  });
  expect(await errorOf(await f.danfe(invoice.documentId))).toEqual({
    status: 404,
    code: "NOT_FOUND",
  });
  expect(await f.rows()).toEqual([]);
  // Key without the scope, then revoked.
  const g = await setup();
  const imported = await g.importXml(xmlFixture("invoice-authorized"));
  const key = (await g.t.run((ctx) => ctx.db.get("apiKeys", g.scope.keyId)))!;
  await g.t.run((ctx) =>
    ctx.db.patch("apiKeys", key._id, {
      scopes: key.scopes.filter((scope) => scope !== "documents:read"),
    }),
  );
  expect(await errorOf(await g.danfe(imported.documentId))).toEqual({
    status: 403,
    code: "SCOPE_DENIED",
  });
  await g.t.run((ctx) => ctx.db.patch("apiKeys", key._id, { revokedAt: Date.now() }));
  expect((await g.danfe(imported.documentId)).status).toBe(401);
  expect(await g.rows()).toEqual([]);
});

it("serves Production on the hosted sandbox only where documents:read is served", async () => {
  const f = await setup();
  const invoice = await f.importXml(xmlFixture("invoice-authorized"));
  await f.t.run(async (ctx) => {
    await ctx.db.patch("apiKeys", f.scope.keyId, { environment: "production" });
    await ctx.db.patch("fiscalDocuments", invoice.documentId, { environment: "production" });
  });
  // No capture release for the company: Production does not serve its documents here.
  const response = await f.t.fetch(
    `/v1/documents/${invoice.documentId}/danfe?companyId=${f.scope.companyId}`,
    { headers: { Authorization: `Bearer ${f.secret}`, "X-Environment": "production" } },
  );
  expect(response.status).toBe(404);
  expect(await f.rows()).toEqual([]);
});

it("limits renderings per organization; a cached DANFE is not counted", async () => {
  const f = await setup();
  const invoice = await f.importXml(xmlFixture("invoice-authorized"));
  await pdfOf(await f.danfe(invoice.documentId));
  const args = {
    keyHash: f.keyHash,
    environment: "sandbox",
    company: f.scope.companyId,
    documentId: invoice.documentId,
  };
  // Cached answers do not take from the budget.
  for (let i = 0; i < DANFE_RENDERS_PER_MINUTE + 5; i++)
    expect((await f.t.mutation(internal.documentRest.danfe, args)).state).toBe("ready");
  await f.t.run(async (ctx) => {
    const [row] = await ctx.db.query("documentDanfes").collect();
    await ctx.db.patch("documentDanfes", row!._id, { generatorVersion: "0" });
  });
  // The first render of the minute was the download above.
  for (let i = 1; i < DANFE_RENDERS_PER_MINUTE; i++)
    expect((await f.t.mutation(internal.documentRest.danfe, args)).state).toBe("render");
  await expect(f.t.mutation(internal.documentRest.danfe, args)).rejects.toThrow("RATE_LIMITED");
  expect(await errorOf(await f.danfe(invoice.documentId))).toEqual({
    status: 429,
    code: "RATE_LIMITED",
  });
});

it("removes the DANFE cache with the organization's closure", async () => {
  const f = await setup();
  const invoice = await f.importXml(xmlFixture("invoice-authorized"));
  await pdfOf(await f.danfe(invoice.documentId));
  const [row] = await f.rows();
  // A remembered refusal has no file: the purge must drop that row too.
  await f.t.run((ctx) =>
    ctx.db.insert("documentDanfes", {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      environment: "sandbox",
      documentId: invoice.documentId,
      generatorVersion: DANFE_VERSION,
      sourceSha256: "0".repeat(64),
      evidenceSha256: "0".repeat(64),
      eventCount: 0,
      origin: null,
      refusal: "DANFE_XML_INVALID",
      generatedAt: Date.now(),
    }),
  );
  expect(await f.rows()).toHaveLength(2);
  await f.t.mutation(internal.organizationClosure.reapply, {
    organizationId: f.scope.organizationId,
    requestedAt: Date.now() - 40 * DAY,
  });
  for (let i = 0; i < 40; i++) {
    vi.advanceTimersByTime(1);
    await f.t.finishInProgressScheduledFunctions();
  }
  expect(await f.rows()).toEqual([]);
  expect(await f.t.run((ctx) => ctx.db.system.get("_storage", row!.storageId!))).toBeNull();
});

/** The XML original's artifact of the document's published version. */
async function originalOf(f: Awaited<ReturnType<typeof setup>>, documentId: Id<"fiscalDocuments">) {
  return f.t.run(async (ctx) => {
    const doc = (await ctx.db.get("fiscalDocuments", documentId))!;
    const version = (await ctx.db.get("documentVersions", doc.publishedVersionId!))!;
    return (await ctx.db.get("documentArtifacts", version.artifactId))!;
  });
}

it("records a refusal of the generator and answers it again without rendering", async () => {
  const f = await setup();
  const invoice = await f.importXml(xmlFixture("invoice-authorized"));
  // The stored original swapped for bytes the generator refuses (an event, not an NF-e).
  const refused = xmlFixture("event-110111");
  const original = await originalOf(f, invoice.documentId);
  await f.t.run(async (ctx) => {
    const storageId = await ctx.storage.store(new Blob([new Uint8Array(refused)]));
    await ctx.db.patch("documentArtifacts", original._id, { storageId, sha256: sha256(refused) });
  });
  expect(await errorOf(await f.danfe(invoice.documentId))).toEqual({
    status: 409,
    code: "DANFE_UNAVAILABLE",
  });
  const [row] = await f.rows();
  expect(row).toMatchObject({ refusal: "DANFE_XML_INVALID", generatorVersion: DANFE_VERSION });
  expect(row!.storageId).toBeUndefined();
  // The retry answers from the record: no render token is taken.
  const args = {
    keyHash: f.keyHash,
    environment: "sandbox",
    company: f.scope.companyId,
    documentId: invoice.documentId,
  };
  for (let i = 0; i < DANFE_RENDERS_PER_MINUTE + 2; i++)
    await expect(f.t.mutation(internal.documentRest.danfe, args)).rejects.toThrow(
      "DANFE_UNAVAILABLE",
    );
});

it("never prints the keeper's logo on an imported NF-e (#1129)", async () => {
  const f = await setup();
  const invoice = await f.importXml(xmlFixture("invoice-authorized"));
  const before = await pdfOf(await f.danfe(invoice.documentId));
  const logo = solidLogo("png", 120, 40);
  await nfeProfile(f.t, f.scope);
  await f.t.run(async (ctx) => {
    await ctx.db.insert("nfeLogos", {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      bytes: logo.slice().buffer,
      sha256: sha256(logo),
      format: "png",
      width: 120,
      height: 40,
      size: logo.byteLength,
      updatedBy: "synthetic",
      updatedAt: Date.now(),
    });
  });
  // The company now has a logo; the supplier's note keeps the same key and the same PDF.
  const after = await pdfOf(await f.danfe(invoice.documentId));
  expect(sha256(after)).toBe(sha256(before));
  expect((await redPixels(after)).every((count) => count === 0)).toBe(true);
  expect(await f.rows()).toHaveLength(1);
});

it("charges the DANFE once when served, and nothing when the PDF is replaced before the read (#1410)", async () => {
  const f = await setup();
  const { documentId } = await f.importXml(xmlFixture("invoice-authorized"));
  const quota = () => downloadQuota(f.t, f.scope.organizationId);
  const owner = await person(f.t, f.scope.organizationId, "owner");
  const byTicket = async () => {
    const { token } = await owner.mutation(api.documentDownloads.danfeTicket, {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      environment: "sandbox",
      documentId,
    });
    return f.t.fetch("/v1/document-download", {
      headers: { "X-Download-Token": token, Origin: SITE_URL },
    });
  };
  for (const [authorize, download] of [
    [authorizeDanfe, () => f.danfe(documentId)],
    [authorizeTicket, byTicket],
  ] as const) {
    const restore = losesFileOnceAuthorized(authorize);
    expect(await errorOf(await download())).toEqual({ status: 503, code: "UNAVAILABLE" });
    restore();
    expect(await quota()).toEqual({ charges: [], committed: 0, reserved: 0 });
  }
  const pdf = await pdfOf(await f.danfe(documentId));
  expect(await quota()).toEqual({
    charges: [[pdf.length, "committed"]],
    committed: pdf.length,
    reserved: 0,
  });
  // The plan has room for exactly one more: the console takes it, and then both are refused.
  await downloadPlan(f.t, f.scope.organizationId, pdf.length * 2);
  await pdfOf(await byTicket());
  expect((await f.danfe(documentId)).status).toBe(429);
  expect((await byTicket()).status).toBe(429);
  expect(await quota()).toMatchObject({ committed: pdf.length * 2, reserved: 0 });
});

it("an exhausted quota refuses the DANFE before the original is read or anything is rendered (#1410)", async () => {
  const f = await setup();
  const { documentId } = await f.importXml(xmlFixture("invoice-authorized"));
  await downloadPlan(f.t, f.scope.organizationId, 0);
  expect((await f.danfe(documentId)).status).toBe(429);
  const owner = await person(f.t, f.scope.organizationId, "owner");
  const { token } = await owner.mutation(api.documentDownloads.danfeTicket, {
    organizationId: f.scope.organizationId,
    companyId: f.scope.companyId,
    environment: "sandbox",
    documentId,
  });
  const byTicket = await f.t.fetch("/v1/document-download", {
    headers: { "X-Download-Token": token, Origin: SITE_URL },
  });
  expect(byTicket.status).toBe(429);
  // The renderer records what it makes: no row, so it never ran.
  expect(await f.rows()).toEqual([]);
});

it("audits each DANFE download with its own action and the document as target", async () => {
  const f = await setup();
  const invoice = await f.importXml(xmlFixture("invoice-authorized"));
  await pdfOf(await f.danfe(invoice.documentId));
  const owner = await person(f.t, f.scope.organizationId, "owner");
  const { token } = await owner.mutation(api.documentDownloads.danfeTicket, {
    organizationId: f.scope.organizationId,
    companyId: f.scope.companyId,
    environment: "sandbox",
    documentId: invoice.documentId,
  });
  await pdfOf(
    await f.t.fetch("/v1/document-download", {
      headers: { "X-Download-Token": token, Origin: SITE_URL },
    }),
  );
  const audit = await f.t.run((ctx) =>
    ctx.db
      .query("operationalAudit")
      .filter((q) => q.eq(q.field("action"), "http.danfeDownload"))
      .collect(),
  );
  expect(audit.map((entry) => [entry.actor, entry.target])).toEqual([
    [`key:${f.scope.keyId}`, invoice.documentId],
    [owner.membershipId, invoice.documentId],
  ]);
  const downloads = await f.t.run((ctx) =>
    ctx.db
      .query("operationalAudit")
      .filter((q) => q.eq(q.field("action"), "http.documentDownload"))
      .collect(),
  );
  expect(downloads).toEqual([]);
});

it("gives a viewer the original and the DANFE only through a company grant", async () => {
  const f = await setup();
  const invoice = await f.importXml(xmlFixture("invoice-authorized"));
  const original = await originalOf(f, invoice.documentId);
  const scope = {
    organizationId: f.scope.organizationId,
    companyId: f.scope.companyId,
    environment: "sandbox" as const,
  };
  const viewer = await person(f.t, f.scope.organizationId, "viewer");
  await expect(
    viewer.mutation(api.documentDownloads.ticket, { ...scope, artifactId: original._id }),
  ).rejects.toThrow("NOT_FOUND");
  await expect(
    viewer.mutation(api.documentDownloads.danfeTicket, {
      ...scope,
      documentId: invoice.documentId,
    }),
  ).rejects.toThrow("NOT_FOUND");
  await companyGrant(f.t, {
    organizationId: f.scope.organizationId,
    companyId: f.scope.companyId,
    membershipId: viewer.membershipId,
  });
  const download = (token: string) =>
    f.t.fetch("/v1/document-download", {
      headers: { "X-Download-Token": token, Origin: SITE_URL },
    });
  const xml = await viewer.mutation(api.documentDownloads.ticket, {
    ...scope,
    artifactId: original._id,
  });
  expect((await download(xml.token)).status).toBe(200);
  const danfe = await viewer.mutation(api.documentDownloads.danfeTicket, {
    ...scope,
    documentId: invoice.documentId,
  });
  await pdfOf(await download(danfe.token));
});
