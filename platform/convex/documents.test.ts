import { createHash } from "node:crypto";
import { beforeEach, afterEach, it, expect, vi } from "vite-plus/test";
import { internal, api } from "./_generated/api";
import { fixture as xmlFixture } from "../../tests/helpers/nfe-corpus";
import { processNfe, deriveFiscalSituation } from "../../packages/fiscal-nfe/src/index";
import type { Id } from "./_generated/dataModel";
import { routes, errorResponse } from "../../packages/contracts/src/external";
import { actor, documentsFixture } from "../../tests/helpers/documents";
import {
  cte,
  cteKey,
  cteOs,
  event,
  nfeKey,
  processed,
  signedCte,
  takerCnpj,
} from "../../packages/fiscal-nfe/tests/cteFixtures";

/** Fiscal documents: projection, listing, indexing, reprocessing and the public contract. */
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
    CONVEX_SITE_URL: "http://127.0.0.1:3239",
    BETTER_AUTH_SECRET: "synthetic-import-secret",
  }))
    vi.stubEnv(key, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it("projects an exact typed document, paginates items and downloads original bytes with read scope", async () => {
  const f = await documentsFixture(),
    imported = await f.importXml(xmlFixture("invoice-authorized"));
  const listing = await f.get();
  expect(listing.status).toBe(200);
  const list = (await listing.json()).data;
  expect(list.page).toHaveLength(1);
  expect(list.page[0].projectionState).toBe("ready");
  const response = await f.get(`/v1/documents/${imported.file.documentId}`);
  expect(response.status).toBe(200);
  const detail = (await response.json()).data;
  expect(detail.contractVersion).toBe("documents/1");
  expect(detail.payload.kind).toBe("invoice");
  const processed = processNfe(xmlFixture("invoice-authorized"));
  expect(detail.fiscalSituation).toEqual(deriveFiscalSituation([processed]));
  expect(detail.payload.total).toBe(
    (processed.normalized!.document as { total: { declared: string } }).total.declared,
  );
  const itemResponse = await f.get(
    `/v1/documents/${detail.summary.id}/items`,
    `&versionId=${detail.version.id}&limit=1`,
  );
  expect(itemResponse.status).toBe(200);
  const items = (await itemResponse.json()).data;
  expect(items.page).toHaveLength(1);
  expect(typeof items.page[0].unitPrice).toBe("string");
  expect(items.page[0].taxes.every((tax: { basis: string }) => tax.basis === "declared")).toBe(
    true,
  );
  const download = await f.get(`/v1/document-artifacts/${detail.version.artifactId}/original`);
  expect(download.status).toBe(200);
  expect(download.headers.get("cache-control")).toBe("no-store");
  expect(download.headers.get("content-disposition")).toContain("attachment");
  expect(
    createHash("sha256")
      .update(new Uint8Array(await download.arrayBuffer()))
      .digest("hex"),
  ).toBe(detail.version.sha256);
  expect(JSON.stringify(detail)).not.toMatch(
    /storageId|keyHash|sourceKeyId|tokenHash|fiscalEvidence|_creationTime/,
  );
});

it("rejects foreign documents, versions and artifacts without revealing their existence", async () => {
  const f = await documentsFixture(),
    other = await documentsFixture(f.t);
  const original = await f.importXml(),
    foreign = await other.importXml();
  expect((await f.get(`/v1/documents/${foreign.file.documentId}`)).status).toBe(404);
  // Os itens exigem a versão; as outras leituras do documento, não.
  for (const suffix of ["/items", "/json", "/events", "/versions", "/files"]) {
    const version = suffix === "/items" ? `&versionId=${foreign.file.versionId}` : "";
    const response = await f.get(`/v1/documents/${foreign.file.documentId}${suffix}`, version);
    expect(response.status, suffix).toBe(404);
  }
  expect(
    (
      await f.get(
        `/v1/documents/${original.file.documentId}`,
        `&versionId=${foreign.file.versionId}`,
      )
    ).status,
  ).toBe(404);
  expect(
    (await f.get(`/v1/document-artifacts/${foreign.version.artifactId}/original`)).status,
  ).toBe(404);
  expect((await f.request(`/v1/documents?companyId=${other.scope.companyId}`, "GET")).status).toBe(
    404,
  );
  expect(
    (await f.request(`/v1/document-artifacts?companyId=${other.scope.companyId}`, "GET")).status,
  ).toBe(404);
  // A corrupt/forged listing must not turn page-level authorization into cross-tenant access.
  await f.t.run((ctx) =>
    ctx.db.insert("documentListings", {
      documentId: foreign.file.documentId as Id<"fiscalDocuments">,
      companyId: f.scope.companyId,
      environment: "sandbox",
      filterKey: "*:*",
      date: Date.now() + 1,
    }),
  );
  expect((await f.get()).status).toBe(404);
});

it("reindexes existing publications and rebuilds from original bytes without rewriting their versions", async () => {
  const f = await documentsFixture(),
    imported = await f.importXml(xmlFixture("invoice-authorized"));
  await f.t.run(async (ctx) => {
    const rows = await ctx.db
      .query("documentListings")
      .withIndex("by_documentId", (q) =>
        q.eq("documentId", imported.file.documentId as Id<"fiscalDocuments">),
      )
      .collect();
    for (const row of rows) await ctx.db.delete("documentListings", row._id);
    for (const row of await ctx.db.query("documentFiscalEvidence").collect())
      await ctx.db.delete("documentFiscalEvidence", row._id);
    await ctx.db.patch("fiscalDocuments", imported.file.documentId as Id<"fiscalDocuments">, {
      listedAt: undefined,
      projectionGeneration: undefined,
      projectionState: undefined,
      fiscalSituation: undefined,
    });
    await ctx.db.patch("documentVersions", imported.version._id, {
      publishedAt: undefined,
      fiscalEvidence: undefined,
      fiscalFingerprint: undefined,
    });
  });
  expect((await f.get()).status).toBe(200);
  await f.t.mutation(internal.documentProjection.backfillVersions, {
    documentId: imported.file.documentId as Id<"fiscalDocuments">,
    generation: 1,
    cursor: null,
  });
  const backfillDoc = (await f.t.run((ctx) =>
    ctx.db.get("fiscalDocuments", imported.file.documentId as Id<"fiscalDocuments">),
  ))!;
  await f.t.action(internal.documentProjectionWorker.backfill, {
    documentId: backfillDoc._id,
    generation: backfillDoc.projectionGeneration!,
    cursor: null,
  });
  await f.rebuild(imported.file.documentId!);
  const detail = (await (await f.get(`/v1/documents/${imported.file.documentId}`)).json()).data;
  expect(detail.summary.projectionState).toBe("ready");
  expect(detail.summary.fiscalStatus).toBe("authorized");
  const stored = (await f.t.run((ctx) => ctx.db.get("documentVersions", imported.version._id)))!;
  expect(stored.result).toBe(imported.version.result);
  expect(stored.outputHash).toBe(imported.version.outputHash);
});
it("bounded filters and cursors reject changed context and malformed input", async () => {
  const f = await documentsFixture();
  await f.importXml();
  expect((await f.get("/v1/documents", "&limit=10000")).status).toBe(400);
  expect((await f.get("/v1/documents", "&storageId=private")).status).toBe(400);
  const noMatch = (await (await f.get("/v1/documents", "&status=cancelled")).json()).data;
  expect(noMatch.page).toEqual([]);
});
it("unavailable original preserves the completed result and cannot produce a download URL", async () => {
  const f = await documentsFixture(),
    imported = await f.importXml();
  await f.t.run(async (ctx) => {
    const artifact = (await ctx.db.get("documentArtifacts", imported.version.artifactId))!;
    await ctx.storage.delete(artifact.storageId!);
  });
  const detail = (await (await f.get(`/v1/documents/${imported.file.documentId}`)).json()).data;
  expect(detail.payload.kind).toBe("invoice");
  expect(detail.version.originalAvailable).toBe(false);
  expect((await f.get(`/v1/document-artifacts/${detail.version.artifactId}/original`)).status).toBe(
    404,
  );
});
it.each(["missing", "tampered"])(
  "a rebuild from a %s original keeps the last situation and the history (#927)",
  async (damage) => {
    const f = await documentsFixture(),
      imported = await f.importXml(xmlFixture("invoice-authorized"));
    const documentId = imported.file.documentId as Id<"fiscalDocuments">;
    const read = () =>
      f.t.run(async (ctx) => ({
        doc: (await ctx.db.get("fiscalDocuments", documentId))!,
        versions: await ctx.db.query("documentVersions").collect(),
        evidence: await ctx.db.query("documentFiscalEvidence").collect(),
        events: await ctx.db.query("outboxEvents").collect(),
      }));
    const before = await read();
    expect(before.doc.projectionState).toBe("ready");
    expect(before.doc.fiscalSituation?.reportedStatus).toBe("authorized");
    await f.t.run(async (ctx) => {
      const artifact = (await ctx.db.get("documentArtifacts", imported.version.artifactId))!;
      if (damage === "missing") await ctx.storage.delete(artifact.storageId!);
      else
        await ctx.db.patch("documentArtifacts", artifact._id, {
          storageId: await ctx.storage.store(
            new Blob([new Uint8Array(xmlFixture("summary-authorized"))]),
          ),
        });
    });
    await f.t.action(internal.documentProjectionWorker.rebuild, {
      documentId,
      generation: before.doc.projectionGeneration!,
      originals: true,
    });
    const after = await read();
    expect(after.doc.projectionState).toBe("unavailable");
    expect(after.doc.fiscalSituation).toEqual(before.doc.fiscalSituation);
    expect(after.versions).toEqual(before.versions);
    expect(after.evidence).toEqual(before.evidence);
    expect(after.events).toEqual(before.events);
  },
);
it("deduplicates fiscal interpretations independently of history and preserves disagreements", async () => {
  const f = await documentsFixture(),
    imported = await f.importXml(xmlFixture("invoice-authorized"));
  const record = {
    versionId: imported.version._id,
    snapshot: imported.version.fiscalEvidence!,
    fingerprint: imported.version.fiscalFingerprint!,
  };
  for (let i = 0; i < 260; i++) await f.t.mutation(internal.documentProjection.record, record);
  expect(await f.t.run((ctx) => ctx.db.query("documentFiscalEvidence").collect())).toHaveLength(1);
  await f.rebuild(imported.file.documentId!);
  expect(
    (await (await f.get(`/v1/documents/${imported.file.documentId}`)).json()).data.summary
      .fiscalStatus,
  ).toBe("authorized");
  // Even differences outside the compact fiscal snapshot remain a processing disagreement.
  await f.t.mutation(internal.documentProjection.record, {
    ...record,
    fingerprint: "f".repeat(64),
  });
  await f.rebuild(imported.file.documentId!);
  const detail = (await (await f.get(`/v1/documents/${imported.file.documentId}`)).json()).data;
  expect(detail.summary.fiscalStatus).toBe("conflict");
  expect(detail.fiscalSituation.conflicts).toContain(
    `PROCESSING_DISAGREEMENT:${imported.version.fiscalEvidence ? JSON.parse(imported.version.fiscalEvidence).metadata.originalSha256 : ""}`,
  );
  for (let i = 2; i < 257; i++)
    await f.t.mutation(internal.documentProjection.record, {
      ...record,
      fingerprint: i.toString(16).padStart(64, "0"),
    });
  await f.rebuild(imported.file.documentId!);
  const limited = (await (await f.get(`/v1/documents/${imported.file.documentId}`)).json()).data;
  expect(limited.summary.projectionState).toBe("limit-exceeded");
  expect(limited.fiscalSituation).toBeNull();
  expect(limited.previousFiscalSituation.reportedStatus).toBe("conflict");
});
it("reprocesses through HTTP 202 using one operation and keeps old versions and exact items", async () => {
  const f = await documentsFixture(),
    imported = await f.importXml(xmlFixture("invoice-authorized"));
  const path = `/v1/documents/${imported.file.documentId}/reprocess?companyId=${f.scope.companyId}`;
  const first = await f.request(path, "POST", {}, "doc-reprocess");
  expect(first.status).toBe(202);
  const reservation = (await first.json()).data;
  const repeated = await f.request(path, "POST", {}, "doc-reprocess");
  expect(repeated.status).toBe(202);
  expect((await repeated.json()).data).toEqual({ ...reservation, reused: true });
  await f.t.action(internal.operationWorker.run, {
    operationId: reservation.operationId,
    generation: 1,
  });
  const history = (await (await f.get(`/v1/documents/${imported.file.documentId}/versions`)).json())
    .data;
  expect(history.page).toHaveLength(2);
  expect(history.page.map((r: { version: { id: string } }) => r.version.id)).toContain(
    imported.version._id,
  );
  const files = (await (await f.get(`/v1/documents/${imported.file.documentId}/files`)).json())
    .data;
  expect(files.page).toHaveLength(1);
  expect(Object.keys(files.page[0]).sort()).toEqual([
    "id",
    "importedAt",
    "name",
    "originalAvailable",
    "sha256",
    "size",
    "source",
  ]);
  await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { scopes: ["documents:read"] }));
  expect((await f.request(path, "POST", {}, "denied")).status).toBe(403);
});
/** A published document whose content is already only in the blob, as in production. */
async function publishedDocument(bytes: Uint8Array, cnpj?: string) {
  const f = await documentsFixture();
  if (cnpj) await f.t.run((ctx) => ctx.db.patch("companies", f.scope.companyId, { cnpj }));
  const { file, version } = await f.importXml(Buffer.from(bytes));
  const documentId = file.documentId as Id<"fiscalDocuments">;
  await f.t.action(internal.importProcessing.storeContent, { versionId: version._id, attempt: 0 });
  const read = async () => {
    const doc = (await f.t.run((ctx) => ctx.db.get("fiscalDocuments", documentId)))!;
    const events = await f.t.run((ctx) => ctx.db.query("outboxEvents").collect());
    const response = await f.get(`/v1/documents/${documentId}`);
    return {
      publishedVersionId: doc.publishedVersionId!,
      resourceVersion: (await response.json()).data.summary.resourceVersion as number,
      updated: events.filter((event) => event.type === "document.updated").length,
    };
  };
  const reprocess = async () => {
    vi.setSystemTime(Date.now() + 60_000);
    const path = `/v1/documents/${documentId}/reprocess?companyId=${f.scope.companyId}`;
    const response = await f.request(path, "POST", {}, crypto.randomUUID());
    const { operationId } = (await response.json()).data;
    await f.t.action(internal.operationWorker.run, { operationId, generation: 1 });
    await f.t.mutation(internal.importProcessing.published, { operationId });
    await f.rebuild(documentId);
    return read();
  };
  return { f, versionId: version._id, read, reprocess };
}
it.each([
  ["NF-e", () => xmlFixture("invoice-authorized"), undefined],
  ["NF-e summary", () => xmlFixture("summary-authorized"), undefined],
  ["NF-e event", () => xmlFixture("event-110111"), undefined],
  ["NFC-e", () => xmlFixture("nfce-authorized"), undefined],
  ["CT-e", () => Buffer.from(processed(signedCte(cte()))), takerCnpj],
  ["CT-e OS", () => Buffer.from(processed(signedCte(cteOs(), "CTeOS"), "67")), takerCnpj],
])(
  "reprocessing a %s with the same public result sends no document.updated (#943)",
  async (_name, bytes, cnpj) => {
    const note = await publishedDocument(bytes(), cnpj);
    const before = await note.read();
    const first = (await note.f.t.run((ctx) => ctx.db.get("documentVersions", note.versionId)))!;
    expect(first.result).toBeUndefined();
    const after = await note.reprocess();
    expect(after).toEqual({ ...before, publishedVersionId: expect.any(String) });
    // Only the evaluation date moved: another version is published, with another output hash.
    const second = (await note.f.t.run((ctx) =>
      ctx.db.get("documentVersions", after.publishedVersionId),
    ))!;
    expect(second._id).not.toBe(first._id);
    expect(second.outputHash).not.toBe(first.outputHash);
  },
);
it("a reprocessing that changes the public result sends one document.updated (#943)", async () => {
  const note = await publishedDocument(xmlFixture("invoice-authorized"));
  const before = await note.read();
  // The certificate of the note is past its validity at the new evaluation date.
  vi.setSystemTime(Date.UTC(2041, 0, 1));
  await note.f.t.run((ctx) =>
    ctx.db.patch("apiKeys", note.f.scope.keyId, { expiresAt: Date.UTC(2042, 0, 1) }),
  );
  const expired = await note.reprocess();
  expect(expired.updated).toBe(before.updated + 1);
  expect(expired.resourceVersion).toBe(before.resourceVersion + 1);
  expect(await note.reprocess()).toMatchObject({
    updated: expired.updated,
    resourceVersion: expired.resourceVersion,
  });
});
it("a version published before the public hash notifies once, then compares (#943)", async () => {
  const note = await publishedDocument(xmlFixture("invoice-authorized"));
  const before = await note.read();
  await note.f.t.run((ctx) =>
    ctx.db.patch("documentVersions", note.versionId, { publicHash: undefined }),
  );
  const first = await note.reprocess();
  expect(first.updated).toBe(before.updated + 1);
  expect(await note.reprocess()).toMatchObject({
    updated: first.updated,
    resourceVersion: first.resourceVersion,
  });
});
it("preserves and serves unknown-schema originals without inventing a logical NF-e", async () => {
  const f = await documentsFixture(),
    bytes = Buffer.from("<unknown><script>globalThis.compromised=true</script></unknown>");
  await f.importXml(bytes);
  const list = (await (await f.get("/v1/document-artifacts")).json()).data;
  expect(list.page).toHaveLength(1);
  expect(list.page[0].code).toBe("XML_NAMESPACE_UNSUPPORTED");
  const original = await f.get(`/v1/document-artifacts/${list.page[0].id}/original`);
  expect(original.status).toBe(200);
  expect(Buffer.from(await original.arrayBuffer())).toEqual(bytes);
  expect((await (await f.get()).json()).data.page).toEqual([]);
});
it("replays the same logical reprocess intention after a summary evolves to a full XML", async () => {
  const f = await documentsFixture(),
    summary = await f.importXml(xmlFixture("summary-authorized"));
  const path = `/v1/documents/${summary.file.documentId}/reprocess?companyId=${f.scope.companyId}`;
  const first = await f.request(path, "POST", {}, "stable-logical-document");
  expect(first.status).toBe(202);
  const accepted = (await first.json()).data;
  const full = await f.importXml(xmlFixture("invoice-authorized"));
  expect(full.file.documentId).toBe(summary.file.documentId);
  const repeated = await f.request(path, "POST", {}, "stable-logical-document");
  expect(repeated.status).toBe(202);
  expect((await repeated.json()).data).toEqual({ ...accepted, reused: true });
  const op = (await f.t.run((ctx) => ctx.db.get("operations", accepted.operationId)))!;
  expect(JSON.parse(op.request).artifactId).toBe(summary.version.artifactId);
  const next = await f.request(path, "POST", {}, "new-intention");
  expect(next.status).toBe(202);
  const nextOperation = (await next.json()).data;
  expect(
    JSON.parse(
      (await f.t.run((ctx) => ctx.db.get("operations", nextOperation.operationId)))!.request,
    ).artifactId,
  ).toBe(full.version.artifactId);
});

it("answers a stranger and a revoked key with the public error contract", async () => {
  const f = await documentsFixture();
  const imported = await f.importXml(xmlFixture("invoice-authorized"));
  const docId = imported.file.documentId!;
  const stranger = await documentsFixture();
  const denied = await stranger.get(`/v1/documents/${docId}`);
  expect(denied.status).toBe(404);
  expect(errorResponse.parse(await denied.json()).error.code).toBe("NOT_FOUND");
  await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { revokedAt: Date.now() }));
  for (const result of [
    await f.get(`/v1/documents/${docId}`),
    await f.request("/v1/capabilities", "GET"),
  ]) {
    expect(result.status).toBe(401);
    expect(errorResponse.parse(await result.json()).error.code).toBe("INVALID_API_KEY");
  }
});

it("tells the console which tier holds each listed note (ADR 0010, phase C)", async () => {
  const f = await documentsFixture(),
    imported = await f.importXml();
  const viewer = await actor(f.t, f.scope.organizationId, "viewer");
  await f.t.run((ctx) =>
    ctx.db.insert("companyGrants", {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      membershipId: viewer.membershipId,
      membershipEpoch: 0,
      active: true,
      version: 1,
      updatedAt: Date.now(),
    }),
  );
  const documentId = imported.file.documentId! as Id<"fiscalDocuments">;
  const tier = async () =>
    (await viewer.client.query(api.documents.list, { ...f.queryScope, cursor: null, limit: 10 }))
      .page[0]!.storageTier;
  expect(await tier()).toBe("hot");
  await f.t.run((ctx) => ctx.db.patch("fiscalDocuments", documentId, { coldState: "cold" }));
  expect(await tier()).toBe("cold");
  // A note still moving reads as hot: each version is read from wherever it is.
  await f.t.run((ctx) =>
    ctx.db.patch("fiscalDocuments", documentId, { coldState: "moving", coldClaimedAt: 0 }),
  );
  expect(await tier()).toBe("hot");
});

it("CT-e e CT-e OS do tomador: payload próprio, reenvio, cancelamento do emitente e isolamento (#560)", async () => {
  const f = await documentsFixture();
  // The company is the taker (remetente under toma3 0, and the CT-e OS toma group).
  await f.t.run((ctx) => ctx.db.patch("companies", f.scope.companyId, { cnpj: takerCnpj }));
  const xml = (value: string) => Buffer.from(value);
  const cteXml = xml(processed(signedCte(cte()))),
    cancel = xml(event()),
    os = xml(processed(signedCte(cteOs(), "CTeOS"), "67"));
  // The issuer's cancellation names only the issuer: before the company holds the CT-e, it is not
  // the company's.
  const early = await f.importXml(cancel);
  expect([early.file.code, early.file.documentId]).toEqual(["COMPANY_MISMATCH", null]);
  const first = await f.importXml(cteXml),
    again = await f.importXml(cteXml);
  expect([first.file.code, again.file.code]).toEqual(["IMPORTED", "DUPLICATE"]);
  expect(again.file.documentId).toBe(first.file.documentId);
  const documentId = first.file.documentId!;
  const read = async () =>
    routes.getDocument.output.parse(await (await f.get(`/v1/documents/${documentId}`)).json()).data;
  const authorized = await read();
  expect(authorized).toMatchObject({
    model: "57",
    summary: {
      model: "57",
      key: cteKey("57"),
      kind: "transport",
      number: "69",
      total: "1234.56",
      completeness: "full-xml",
      fiscalStatus: "authorized",
    },
    payload: {
      kind: "transport",
      taker: { role: "0", party: { document: takerCnpj } },
      values: { total: "1234.56", receivable: "1234.56" },
      ibsCbs: { cst: "000", base: "1234.56", ibs: "1.23", cbs: "11.11" },
      documentTotal: "1246.90",
      nfeKeys: [nfeKey],
      protocol: { status: "100" },
    },
    fiscalSituation: { ruleVersion: "cte-status/1", reportedStatus: "authorized" },
  });
  // Held by another company of the organization, or in another environment, the CT-e does not
  // tie the issuer's event to this company.
  const docId = documentId as Id<"fiscalDocuments">;
  const sibling = await f.t.run(async (ctx) => {
    const { _id, _creationTime, ...company } = (await ctx.db.get("companies", f.scope.companyId))!;
    return ctx.db.insert("companies", { ...company, cnpj: "00000000000191" });
  });
  for (const held of [{ companyId: sibling }, { environment: "production" as const }]) {
    await f.t.run((ctx) => ctx.db.patch("fiscalDocuments", docId, held));
    const refused = await f.importXml(cancel);
    expect([refused.file.code, refused.file.documentId]).toEqual(["COMPANY_MISMATCH", null]);
    await f.t.run((ctx) =>
      ctx.db.patch("fiscalDocuments", docId, {
        companyId: f.scope.companyId,
        environment: "sandbox",
      }),
    );
  }
  const cancelled = await f.importXml(cancel);
  expect([cancelled.file.code, cancelled.file.documentId]).toEqual(["IMPORTED", documentId]);
  expect((await read()).summary.fiscalStatus).toBe("cancelled");
  const events = routes.documentEvents.output.parse(
    await (await f.get(`/v1/documents/${documentId}/events`)).json(),
  ).data.page;
  expect(events.map((entry) => [entry.payload.kind, entry.version.kind])).toEqual([
    ["transport-event", "transport-event"],
  ]);
  expect(events[0]!.payload).toMatchObject({
    type: "110111",
    cancellation: { protocolNumber: "135260000000069" },
    receipt: { status: "135" },
  });
  const received = await f.t.run((ctx) =>
    ctx.db
      .query("operationalAudit")
      .withIndex("by_organizationId_and_action_and_createdAt", (q) =>
        q.eq("organizationId", f.scope.organizationId).eq("action", "document.event_received"),
      )
      .collect(),
  );
  expect(received.map((row) => row.operationId)).toEqual([cancelled.version.operationId]);
  const other = await f.importXml(os);
  expect(other.file.code).toBe("IMPORTED");
  const listed = routes.listDocuments.output.parse(await (await f.get()).json()).data.page;
  const rows = listed.map((entry) => [entry.model, entry.kind, entry.fiscalStatus] as const);
  expect(rows.sort(([a], [b]) => a.localeCompare(b))).toEqual([
    ["57", "transport", "cancelled"],
    ["67", "transport", "authorized"],
  ]);
  const byKey = routes.listDocuments.output.parse(
    await (await f.get("/v1/documents", `&key=${cteKey("67")}`)).json(),
  ).data.page;
  expect(byKey.map((entry) => entry.id)).toEqual([other.file.documentId]);
  expect((await f.get(`/v1/documents/${documentId}/danfe`)).status).toBe(409);
  // The console reads the same detail as a member of the company.
  const owner = await actor(f.t, f.scope.organizationId, "owner");
  const consoleDetail = await owner.client.action(api.documentContentNode.documentDetailRead, {
    ...f.queryScope,
    documentId,
  });
  expect(consoleDetail.payload.kind).toBe("transport");
  // Another organization neither reads it nor learns it exists.
  const stranger = await documentsFixture(f.t);
  for (const suffix of ["", "/json", "/events", "/versions", "/files"])
    expect((await stranger.get(`/v1/documents/${documentId}${suffix}`)).status, suffix).toBe(404);
  const outsider = await actor(f.t, stranger.scope.organizationId, "owner");
  await expect(
    outsider.client.action(api.documentContentNode.documentDetailRead, {
      ...stranger.queryScope,
      documentId,
    }),
  ).rejects.toThrow("NOT_FOUND");
});
