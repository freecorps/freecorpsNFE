/// <reference types="vite/client" />
import { describe, expect, it, vi } from "vite-plus/test";
import { gzipSync } from "node:zlib";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  companyCommand,
  ISSUANCE_SCOPES,
  issuerScope,
  nfseProfile,
  person,
  platformTest,
  syntheticApiKey,
  usePlatformEnvironment,
  type PlatformTest,
} from "../../tests/helpers/platform";
import { claimOperation, installCertificate } from "../../tests/helpers/issuance";
import { controlOperation } from "./operations";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { sha256HexSync } from "./lib/sha256Node";
import { cancelTask } from "./lib/issuanceValues";
import { eventXml } from "../../packages/fiscal-nfse/tests/inputs";
import { routes } from "../../packages/contracts/src/external";
// Same source module the worker resolves under test (vite.config.ts aliases the packages to src).
import { nacional } from "../../packages/fiscal-nfse/src/index";
import type { WebhookEnvelope } from "../../packages/contracts/src/webhooks";

/**
 * The NFS-e the site issues, published in `documents/1` with the national key (ADR 0018, §5;
 * #980). Sandbox with the simulated transport: every company, CNPJ, taker and key is synthetic,
 * and nothing here proves an authorization by the tax authority.
 */
const NOW = Date.UTC(2026, 9, 8, 15);
usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3263",
  secret: "synthetic-issuance-document",
  now: NOW,
});

/** A company with an issuing key; the key reads documents only when `read` is true. */
async function issuer(t: PlatformTest, read = true) {
  const secret = syntheticApiKey("d");
  const scope = await issuerScope(t, {
    keyHash: await hashApiKey(secret),
    kind: "declared",
    grantScopes: [...ISSUANCE_SCOPES, "documents:read"],
    keyScopes: read ? [...ISSUANCE_SCOPES, "documents:read"] : ISSUANCE_SCOPES,
  });
  await nfseProfile(t, scope);
  const call = (path: string, init: { method?: string; body?: unknown; key?: string } = {}) =>
    t.fetch(path, {
      method: init.method ?? "GET",
      headers: {
        Authorization: `Bearer ${secret}`,
        "X-Environment": "sandbox",
        "Content-Type": "application/json",
        ...(init.key ? { "Idempotency-Key": init.key } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
  return { t, scope, call };
}
type Issuer = Awaited<ReturnType<typeof issuer>>;

async function drive(t: PlatformTest, operationId: Id<"operations">) {
  for (let i = 0; i < 6; i++) {
    const op = (await t.run((ctx) => ctx.db.get("operations", operationId)))!;
    if (!["queued", "retry_wait", "reconciling"].includes(op.state)) return op;
    vi.setSystemTime(Math.max(Date.now(), op.nextAttemptAt));
    await t.action(internal.operationWorker.run, { operationId, generation: op.generation });
  }
  return (await t.run((ctx) => ctx.db.get("operations", operationId)))!;
}
/** Rebuilds the situation the publication asked for, as its scheduled job would. */
async function project(t: PlatformTest, documentId: Id<"fiscalDocuments">) {
  const doc = (await t.run((ctx) => ctx.db.get("fiscalDocuments", documentId)))!;
  expect(doc.projectionState).toBe("pending");
  await t.action(internal.documentProjectionWorker.rebuild, {
    documentId,
    generation: doc.projectionGeneration!,
  });
}
/** The `issued-xml` originals of a document, in the order they were preserved. */
async function originals(t: PlatformTest, documentId: Id<"fiscalDocuments">) {
  return t.run((ctx) =>
    ctx.db
      .query("documentArtifacts")
      .collect()
      .then((rows) => rows.filter((row) => row.documentId === documentId)),
  );
}
/** Issues one NFS-e and runs its operation and the publication it continues. */
async function issueAndPublish(f: Issuer) {
  const { issuance, artifact } = await issue(f);
  expect((await drive(f.t, artifact.processingOperationId!)).state).toBe("succeeded");
  return { issuance, artifact };
}
/**
 * Issues one NFS-e and runs its operation (`run`), leaving the publication it continues queued.
 */
async function issue(f: Issuer, run = (id: Id<"operations">) => drive(f.t, id)) {
  const asked = await ask(f);
  await run(asked.operationId);
  return authorized(f, asked.issuanceId);
}
/** Asks for one NFS-e, without running its operation. */
async function ask(f: Issuer, mark = "") {
  const response = await f.call("/v1/issuances", {
    method: "POST",
    key: "nfse-documento-1",
    body: {
      companyId: f.scope.companyId,
      activityCode: "licenca",
      competence: "2026-10",
      issuerEmail: "fiscal@prestador.example",
      market: "domestic",
      taker: {
        kind: "national",
        document: "11.444.777/0001-61",
        name: "Tomador Sintético Ltda",
        address: {
          municipalityCode: "3550308",
          postalCode: "01001-000",
          street: "Praça da Sé",
          number: "100",
          district: "Sé",
        },
      },
      description: `Licença de uso de software, outubro de 2026${mark}`,
      amount: { currency: "BRL", value: "1000" },
      issRate: "2.5",
      issWithheld: false,
    },
  });
  expect(response.status).toBe(202);
  const { data } = routes.createIssuance.output.parse(await response.json());
  return {
    issuanceId: data.issuance.id as Id<"issuances">,
    operationId: data.issuance.operationId as Id<"operations">,
  };
}
/** The authorized issuance and the original its operation left queued for publication. */
async function authorized(f: Issuer, issuanceId: Id<"issuances">) {
  const issuance = (await f.t.run((ctx) => ctx.db.get("issuances", issuanceId)))!;
  expect(issuance.state).toBe("authorized");
  const artifact = await f.t.run((ctx) =>
    ctx.db
      .query("documentArtifacts")
      .withIndex("by_storageId")
      .collect()
      .then((rows) =>
        rows.find((row) => row.source === "issued-xml" && row.documentId === issuance.documentId)!,
      ),
  );
  expect(artifact.processingOperationId).toBeDefined();
  return { issuance, artifact };
}
/** Cancels the issuance and runs its latest cancellation, leaving the publication of its event queued. */
async function cancel(
  f: Issuer,
  issuance: { _id: Id<"issuances">; documentId?: unknown },
  reason = "Serviço não prestado ao tomador sintético",
) {
  const response = await f.call(`/v1/issuances/${issuance._id}/cancellation`, {
    method: "POST",
    key: `cancelar-${issuance._id}`,
    body: { companyId: f.scope.companyId, reasonCode: "2", reason },
  });
  expect(response.status).toBe(202);
  const cancellation = await f.t.run((ctx) =>
    ctx.db
      .query("issuanceCancellations")
      .withIndex("by_issuanceId", (q) => q.eq("issuanceId", issuance._id))
      .order("desc")
      .first(),
  );
  expect((await drive(f.t, cancellation!.operationId)).state).toBe("succeeded");
  const documentId = issuance.documentId as Id<"fiscalDocuments">;
  const event = (await originals(f.t, documentId)).at(-1)!;
  expect(event.processingOperationId).toBeDefined();
  return { event, documentId };
}

describe("NFS-e emitida em documents/1", () => {
  it("publica a nota autorizada com a chave nacional, o papel da empresa e o XML da emissão", async () => {
    const t = platformTest();
    const f = await issuer(t);
    const { issuance, artifact } = await issueAndPublish(f);
    const key = issuance.accessKey!;
    expect(key).toMatch(/^\d{50}$/);
    await project(t, issuance.documentId!);

    const list = await f.call(`/v1/documents?companyId=${f.scope.companyId}&key=${key}`);
    expect(list.status).toBe(200);
    const listed = routes.listDocuments.output.parse(await list.json()).data.page;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      id: issuance.documentId,
      model: "nfse",
      key,
      kind: "service-invoice",
      completeness: "full-xml",
      source: "issued-xml",
      companyRole: "issuer",
      fiscalStatus: "authorized",
      projectionState: "ready",
    });
    // The import source filter does not show a note the site issued.
    const imported = await f.call(
      `/v1/documents?companyId=${f.scope.companyId}&key=${key}&source=imported-xml`,
    );
    expect(routes.listDocuments.output.parse(await imported.json()).data.page).toEqual([]);

    const detail = await f.call(
      `/v1/documents/${issuance.documentId}?companyId=${f.scope.companyId}`,
    );
    expect(detail.status).toBe(200);
    const document = routes.getDocument.output.parse(await detail.json()).data;
    expect(document).toMatchObject({
      contractVersion: "documents/1",
      model: "nfse",
      companyRole: "issuer",
      fiscalSituation: {
        ruleVersion: "nfse-status/1",
        key,
        reportedStatus: "authorized",
        evidenceIds: [artifact.sha256],
        conflicts: [],
      },
      payload: {
        kind: "service-invoice",
        key,
        number: issuance.nfseNumber,
        verificationCode: null,
        competence: "2026-10-08",
        total: "1000.00",
        serviceCode: "010501",
      },
      version: { source: "issued-xml", originalAvailable: true },
    });

    const state = await t.run(async (ctx) => ({
      nfse: (await ctx.db.query("issuanceArtifacts").collect()).find((a) => a.kind === "nfse")!,
      artifacts: await ctx.db.query("documentArtifacts").collect(),
      doc: (await ctx.db.get("fiscalDocuments", issuance.documentId!))!,
      usage: await ctx.db.query("usageEvents").collect(),
      events: (await ctx.db.query("outboxEvents").collect()).filter((e) =>
        e.type.startsWith("document."),
      ),
    }));
    // One original, the same file the issuance preserved.
    expect(state.artifacts).toHaveLength(1);
    expect(artifact).toMatchObject({
      storageId: state.nfse.storageId,
      sha256: state.nfse.sha256,
      size: state.nfse.size,
      tpAmb: "2",
    });
    expect(document.version.sha256).toBe(state.nfse.sha256);
    expect(state.doc).toMatchObject({ direction: "emitted", completeness: 2, tpAmb: "2" });
    // The issuance counts once; the issued NFS-e is not a note (USAGE.md).
    expect(state.usage.filter((u) => u.metric === "issuances")).toHaveLength(1);
    expect(state.usage.filter((u) => u.metric === "documents")).toEqual([]);
    // The situation the projection read is the update after the publication.
    expect(state.events.map((e) => `${e.type}:${e.resourceId}`)).toEqual([
      `document.received:${issuance.documentId}`,
      `document.updated:${issuance.documentId}`,
    ]);

    // A repeated checkpoint of the authorized issuance changes nothing.
    await t.mutation(internal.issuanceProcessing.checkpointIssue, {
      operationId: issuance.operationId,
      response: "{}",
    });
    const after = await t.run(async (ctx) => ({
      artifacts: (await ctx.db.query("documentArtifacts").collect()).length,
      operations: (await ctx.db.query("operations").collect()).length,
      versions: (await ctx.db.query("documentVersions").collect()).length,
    }));
    expect(after).toEqual({ artifacts: 1, operations: 2, versions: 1 });
  });

  it("o emitente com letras no CNPJ emite, reconcilia, publica e cancela no sandbox (#1374)", async () => {
    const t = platformTest();
    const f = await issuer(t);
    const cnpj = "12ABC345000188";
    await t.run((ctx) => ctx.db.patch("companies", f.scope.companyId, { cnpj }));
    // The answer is lost and the first consultation misses: the key comes from the reconciliation.
    const asked = await ask(f, " [simular:duplicada]");
    expect((await drive(t, asked.operationId)).state).toBe("succeeded");
    const { issuance, artifact } = await authorized(f, asked.issuanceId);
    const key = issuance.accessKey!;
    expect(issuance.dpsId.slice(11, 25)).toBe(cnpj);
    expect(key).toMatch(/^35478092212ABC345000188\d{27}$/);
    expect((await drive(t, artifact.processingOperationId!)).state).toBe("succeeded");
    await project(t, issuance.documentId!);
    const { event, documentId } = await cancel(f, issuance);
    expect((await drive(t, event.processingOperationId!)).state).toBe("succeeded");
    await project(t, documentId);
    const list = await f.call(`/v1/documents?companyId=${f.scope.companyId}&key=${key}`);
    expect(routes.listDocuments.output.parse(await list.json()).data.page).toMatchObject([
      { id: documentId, key, companyRole: "issuer", fiscalStatus: "cancelled" },
    ]);
    const read = await f.call(`/v1/issuances/${issuance._id}?companyId=${f.scope.companyId}`);
    expect(routes.getIssuance.output.parse(await read.json()).data).toMatchObject({
      state: "cancelled",
      accessKey: key,
    });
  });

  it("a emissão traz documentId na REST e nos webhooks só depois de o documento ser publicado (#1042)", async () => {
    const t = platformTest();
    const f = await issuer(t);
    const company = `companyId=${f.scope.companyId}`;
    const read = async (id: string) =>
      routes.getIssuance.output.parse(await (await f.call(`/v1/issuances/${id}?${company}`)).json())
        .data;
    const listed = async () =>
      routes.listIssuances.output.parse(await (await f.call(`/v1/issuances?${company}`)).json())
        .data.page;
    const webhooks = async () =>
      (await t.run((ctx) => ctx.db.query("outboxEvents").collect())).filter((e) =>
        e.type.startsWith("issuance."),
      );
    const resourceOf = (event: { body: string }) =>
      (JSON.parse(event.body) as WebhookEnvelope).resource;

    // Authorized, with the publication still queued: the document would answer 404.
    const { issuance, artifact } = await issue(f);
    const id = issuance._id;
    expect(await read(id)).toMatchObject({ state: "authorized" });
    expect(await read(id)).not.toHaveProperty("documentId");
    expect((await listed())[0]).not.toHaveProperty("documentId");
    expect((await f.call(`/v1/documents/${issuance.documentId}?${company}`)).status).toBe(404);
    const byKey = await f.call(`/v1/documents?${company}&key=${issuance.accessKey}`);
    expect(routes.listDocuments.output.parse(await byKey.json()).data.page).toEqual([]);
    const [authorized] = await webhooks();
    expect(authorized!.type).toBe("issuance.authorized");
    expect(resourceOf(authorized!)).not.toHaveProperty("documentId");
    // The console's detail links the document by the same rule (#1131).
    const viewer = await person(t, f.scope.organizationId, "viewer", {
      companyId: f.scope.companyId,
    });
    const linked = async () =>
      (
        await viewer.query(api.issuanceConsole.detail, {
          organizationId: f.scope.organizationId,
          companyId: f.scope.companyId,
          environment: "sandbox",
          issuanceId: id,
        })
      ).issuance.documentId;
    expect(await linked()).toBeNull();

    expect((await drive(t, artifact.processingOperationId!)).state).toBe("succeeded");
    const { documentId } = await read(id);
    expect(documentId).toBeDefined();
    expect(await linked()).toBe(documentId);
    expect((await listed())[0]).toMatchObject({ id, documentId });
    const opened = await f.call(`/v1/documents/${documentId}?${company}`);
    expect(opened.status).toBe(200);
    expect(routes.getDocument.output.parse(await opened.json()).data.payload).toMatchObject({
      key: issuance.accessKey,
    });

    // Another organization's key gets neither the issuance nor its document.
    const other = await issuer(t);
    for (const companyId of [f.scope.companyId, other.scope.companyId]) {
      const denied = await other.call(`/v1/issuances/${id}?companyId=${companyId}`);
      expect(denied.status).toBe(404);
      expect(await denied.text()).not.toContain(documentId);
    }

    // The cancellation's answer and both of its events come after the publication.
    const rejected = await f.call(`/v1/issuances/${id}/cancellation`, {
      method: "POST",
      key: "cancelar-rejeitado",
      body: {
        companyId: f.scope.companyId,
        reasonCode: "9",
        reason: "Teste de rejeição sintética [simular:rejeicao]",
      },
    });
    const pending = routes.cancelIssuance.output.parse(await rejected.json()).data.issuance;
    expect(pending.documentId).toBe(documentId);
    await drive(t, pending.cancellation!.operationId as Id<"operations">);
    await cancel(f, issuance);
    expect(await read(id)).toMatchObject({ state: "cancelled", documentId });
    const events = await webhooks();
    expect(events.map((e) => [e.type, resourceOf(e).documentId])).toEqual([
      ["issuance.authorized", undefined],
      ["issuance.cancellation_rejected", documentId],
      ["issuance.cancelled", documentId],
    ]);
    // The body persisted at the authorization, which every delivery and resend sends, is the same.
    expect(events[0]!.body).toBe(authorized!.body);
  });

  it("não aparece para outra organização nem para chave sem documents:read", async () => {
    const t = platformTest();
    const f = await issuer(t);
    const { issuance } = await issueAndPublish(f);
    const other = await issuer(t);
    const foreign = await other.call(
      `/v1/documents/${issuance.documentId}?companyId=${f.scope.companyId}`,
    );
    expect(foreign.status).toBeGreaterThanOrEqual(400);
    const own = await other.call(
      `/v1/documents?companyId=${other.scope.companyId}&key=${issuance.accessKey}`,
    );
    expect(routes.listDocuments.output.parse(await own.json()).data.page).toEqual([]);

    const blind = await issuer(t, false);
    const denied = await blind.call(`/v1/documents?companyId=${blind.scope.companyId}`);
    expect(denied.status).toBe(403);
  });

  it("o cancelamento registrado vira evento do documento e a situação passa a cancelada (#986)", async () => {
    const t = platformTest();
    const f = await issuer(t);
    const { issuance } = await issueAndPublish(f);
    const documentId = issuance.documentId!;
    await project(t, documentId);
    const { event } = await cancel(f, issuance);
    expect(event).toMatchObject({ source: "issued-xml", tpAmb: "2" });
    expect((await drive(t, event.processingOperationId!)).state).toBe("succeeded");
    await project(t, documentId);

    const detail = await f.call(`/v1/documents/${documentId}?companyId=${f.scope.companyId}`);
    const document = routes.getDocument.output.parse(await detail.json()).data;
    // The NFS-e stays the published version; the event joins the evidence.
    expect(document).toMatchObject({
      summary: { kind: "service-invoice", fiscalStatus: "cancelled", companyRole: "issuer" },
      fiscalSituation: { ruleVersion: "nfse-status/1", reportedStatus: "cancelled" },
    });
    expect(document.fiscalSituation!.evidenceIds).toHaveLength(2);

    const events = await f.call(
      `/v1/documents/${documentId}/events?companyId=${f.scope.companyId}`,
    );
    expect(events.status).toBe(200);
    const page = routes.documentEvents.output.parse(await events.json()).data.page;
    expect(page.map(({ payload }) => payload)).toEqual([
      {
        kind: "service-invoice-event",
        key: issuance.accessKey,
        environment: "2",
        author: expect.objectContaining({ kind: "CNPJ", name: null }),
        type: "101101",
        sequence: "1",
        occurredAt: expect.any(String),
        registeredAt: expect.any(String),
        description: "Cancelamento de NFS-e",
        reason: { code: "2", text: "Serviço não prestado ao tomador sintético" },
        replacementKey: null,
      },
    ]);
    expect(page[0]!.version).toMatchObject({ source: "issued-xml", kind: "service-invoice-event" });

    const state = await t.run(async (ctx) => ({
      eventArtifact: (await ctx.db.query("issuanceArtifacts").collect()).find(
        (a) => a.kind === "cancel-event",
      )!,
      usage: await ctx.db.query("usageEvents").collect(),
      webhooks: (await ctx.db.query("outboxEvents").collect())
        .filter((e) => e.type.startsWith("document."))
        .map((e) => e.type),
    }));
    // The original is the file the issuance preserved; the event is not a note either.
    expect(event).toMatchObject({
      storageId: state.eventArtifact.storageId,
      sha256: state.eventArtifact.sha256,
    });
    expect(state.usage.filter((u) => u.metric === "documents")).toEqual([]);
    expect(state.webhooks).toEqual([
      "document.received",
      "document.updated",
      "document.event_received",
      "document.updated",
    ]);
  });

  it("o evento publicado antes da nota cria o documento só por ele, e a nota completa depois", async () => {
    const t = platformTest();
    const f = await issuer(t);
    const { issuance, artifact } = await issue(f);
    const documentId = issuance.documentId!;
    const { event } = await cancel(f, issuance);
    expect((await drive(t, event.processingOperationId!)).state).toBe("succeeded");
    await project(t, documentId);
    const early = await f.call(
      `/v1/documents?companyId=${f.scope.companyId}&key=${issuance.accessKey}`,
    );
    expect(routes.listDocuments.output.parse(await early.json()).data.page[0]).toMatchObject({
      id: documentId,
      kind: "service-invoice-event",
      completeness: "event-only",
      fiscalStatus: "cancelled",
    });
    // The issuance already names the document, whose payload is only the event until the note (#1042).
    const opened = async () => {
      const read = await f.call(`/v1/issuances/${issuance._id}?companyId=${f.scope.companyId}`);
      const id = routes.getIssuance.output.parse(await read.json()).data.documentId;
      const detail = await f.call(`/v1/documents/${id}?companyId=${f.scope.companyId}`);
      return { id, kind: routes.getDocument.output.parse(await detail.json()).data.payload.kind };
    };
    expect(await opened()).toEqual({ id: documentId, kind: "service-invoice-event" });

    expect((await drive(t, artifact.processingOperationId!)).state).toBe("succeeded");
    await project(t, documentId);
    expect(await opened()).toEqual({ id: documentId, kind: "service-invoice" });
    const late = await f.call(
      `/v1/documents?companyId=${f.scope.companyId}&key=${issuance.accessKey}`,
    );
    expect(routes.listDocuments.output.parse(await late.json()).data.page).toEqual([
      expect.objectContaining({
        id: documentId,
        kind: "service-invoice",
        completeness: "full-xml",
        companyRole: "issuer",
        fiscalStatus: "cancelled",
      }),
    ]);
    // Repeating the cancellation's checkpoint publishes nothing again.
    const cancellation = (await t.run((ctx) => ctx.db.query("issuanceCancellations").first()))!;
    const before = (await originals(t, documentId)).length;
    await t.mutation(internal.issuanceProcessing.checkpointCancel, {
      operationId: cancellation.operationId,
      response: "{}",
    });
    expect(await originals(t, documentId)).toHaveLength(before);
  });
  it("cancelamento confirmado por 'evento já registrado' lê o evento do fisco e cancela o documento (#1001)", async () => {
    const t = platformTest();
    const f = await issuer(t);
    // The note's publication waits: the event arrives first, then the note, then both repeat.
    const { issuance, artifact } = await issue(f);
    const documentId = issuance.documentId!;
    const { event } = await cancel(
      f,
      issuance,
      "Pedido sintético [simular:timeout] [simular:eventos-indisponivel]",
    );
    const state = await t.run(async (ctx) => ({
      cancellation: (await ctx.db.query("issuanceCancellations").first())!,
      simulation: (await ctx.db.query("issuanceSimulations").first())!,
      attempts: (await ctx.db.query("operationAttempts").collect()).map((row) => row.code),
      artifacts: (await ctx.db.query("issuanceArtifacts").collect()).map((row) => row.kind),
    }));
    // Lost answer, then "já registrado" with the read unavailable, then "já registrado" and read.
    expect(state.cancellation).toMatchObject({
      state: "registered",
      alreadyRegistered: true,
      submissions: 3,
    });
    expect(state.simulation).toMatchObject({ eventPosts: 1, eventReads: 2 });
    expect(state.attempts).toEqual(expect.arrayContaining(["ADN_UNAVAILABLE"]));
    expect(state.artifacts.filter((kind) => kind === "cancel-event")).toHaveLength(1);

    expect((await drive(t, event.processingOperationId!)).state).toBe("succeeded");
    expect((await drive(t, artifact.processingOperationId!)).state).toBe("succeeded");
    await project(t, documentId);
    const cancellation = state.cancellation;
    await t.mutation(internal.issuanceProcessing.checkpointCancel, {
      operationId: cancellation.operationId,
      response: "{}",
    });
    expect(await originals(t, documentId)).toHaveLength(2);

    const detail = await f.call(`/v1/documents/${documentId}?companyId=${f.scope.companyId}`);
    expect(routes.getDocument.output.parse(await detail.json()).data).toMatchObject({
      summary: { kind: "service-invoice", fiscalStatus: "cancelled" },
      fiscalSituation: { ruleVersion: "nfse-status/1", reportedStatus: "cancelled" },
    });
    const webhooks = await t.run(async (ctx) =>
      (await ctx.db.query("outboxEvents").collect()).map((e) => e.type),
    );
    expect(webhooks.filter((type) => type === "issuance.cancelled")).toHaveLength(1);
    expect(webhooks.filter((type) => type === "document.event_received")).toHaveLength(1);
  });

  it("sem o evento na consulta, o documento avisa do cancelamento, e a nova leitura o cancela (#1001, #1056)", async () => {
    const t = platformTest();
    const f = await issuer(t);
    const { issuance } = await issueAndPublish(f);
    const documentId = issuance.documentId!;
    await project(t, documentId);
    const response = await f.call(`/v1/issuances/${issuance._id}/cancellation`, {
      method: "POST",
      key: "cancelar-sem-evento",
      body: {
        companyId: f.scope.companyId,
        reasonCode: "2",
        reason: "Pedido sintético [simular:timeout]",
      },
    });
    expect(response.status).toBe(202);
    const cancellation = (await t.run((ctx) => ctx.db.query("issuanceCancellations").first()))!;
    await t.action(internal.operationWorker.run, {
      operationId: cancellation.operationId,
      generation: 1,
    });
    const lost = (await t.run((ctx) => ctx.db.get("operations", cancellation.operationId)))!;
    expect(lost).toMatchObject({ state: "reconciling", code: "TRANSPORT_UNCERTAIN" });
    // The authority keeps the registration but no longer serves the event: the read finds none.
    const served = await t.run(async (ctx) => {
      const simulation = (await ctx.db.query("issuanceSimulations").first())!;
      await ctx.db.patch("issuanceSimulations", simulation._id, { eventXml: undefined });
      return { id: simulation._id, eventXml: simulation.eventXml };
    });
    expect((await drive(t, cancellation.operationId)).state).toBe("succeeded");

    const view = await f.call(`/v1/issuances/${issuance._id}?companyId=${f.scope.companyId}`);
    const body = (await view.json()) as {
      data: { state: string; cancellation: unknown; artifacts: Array<{ kind: string }> };
    };
    expect(body.data).toMatchObject({
      state: "cancelled",
      cancellation: { state: "registered", alreadyRegistered: true },
    });
    expect(body.data.artifacts.map((a) => a.kind)).not.toContain("cancel-event");
    const history = await t.run((ctx) => ctx.db.query("issuanceEvents").collect());
    expect(history.filter((e) => e.kind === "cancel_event_unread")).toEqual([
      expect.objectContaining({ code: "NFSE_EVENT_NONE", operationId: cancellation.operationId }),
    ]);
    expect(await originals(t, documentId)).toHaveLength(1);
    const detail = await f.call(`/v1/documents/${documentId}?companyId=${f.scope.companyId}`);
    expect(routes.getDocument.output.parse(await detail.json()).data).toMatchObject({
      summary: { fiscalStatus: "authorized", cancellationUnread: true },
      fiscalSituation: { reportedStatus: "authorized" },
    });
    const listed = async () => {
      const list = await f.call(`/v1/documents?companyId=${f.scope.companyId}`);
      return routes.listDocuments.output.parse(await list.json()).data.page[0]!;
    };
    expect(await listed()).toMatchObject({ cancellationUnread: true });
    const updates = () =>
      t.run(async (ctx) =>
        (await ctx.db.query("outboxEvents").collect()).filter((e) => e.type === "document.updated"),
      );
    const announced = (await updates()).length;
    expect((await updates()).at(-1)!.logicalKey).toContain(
      `cancellation-unread:${cancellation._id}`,
    );

    // Each round is one operation; without the event, the next one is scheduled.
    const read = async (round: number) => {
      await t.mutation(internal.issuanceProcessing.startCancelEventRead, {
        cancellationId: cancellation._id,
        round,
      });
      return t.run(async (ctx) =>
        (await ctx.db.query("operations").collect()).filter(
          (op) => op.task.name === "documents.cancel_event",
        ),
      );
    };
    const rounds = () =>
      t.run(async (ctx) =>
        (await ctx.db.system.query("_scheduled_functions").collect())
          .filter((job) => job.name.includes("startCancelEventRead"))
          .map((job) => (job.args[0] as { round: number }).round),
      );
    expect(await rounds()).toEqual([0]);
    const [first] = await read(0);
    expect((await drive(t, first!._id)).state).toBe("succeeded");
    expect(await rounds()).toEqual([0, 1]);
    expect(await listed()).toMatchObject({ cancellationUnread: true });

    await t.run((ctx) =>
      ctx.db.patch("issuanceSimulations", served.id, { eventXml: served.eventXml }),
    );
    const second = (await read(1)).find((op) => op._id !== first!._id)!;
    expect((await drive(t, second._id)).state).toBe("succeeded");
    expect(await originals(t, documentId)).toHaveLength(2);
    for (const original of await originals(t, documentId))
      await drive(t, original.processingOperationId!);
    await project(t, documentId);
    const after = await listed();
    expect(after.fiscalStatus).toBe("cancelled");
    expect(after).not.toHaveProperty("cancellationUnread");
    expect((await updates()).length).toBeGreaterThan(announced);
    // Nothing was submitted again, and a late round finds the event and does nothing.
    const simulation = (await t.run((ctx) => ctx.db.get("issuanceSimulations", served.id)))!;
    expect(simulation.eventPosts).toBe(1);
    expect(await read(2)).toHaveLength(2);
    expect(await rounds()).toEqual([0, 1]);
  });
  it.each(["na resposta do pedido", "na consulta da mesma tentativa", "numa leitura posterior"])(
    "evento que o leitor recusa, vindo %s, fica guardado e é relido sem novo pedido (#1373)",
    async (when) => {
      const t = platformTest();
      const f = await issuer(t);
      const { issuance } = await issueAndPublish(f);
      const documentId = issuance.documentId!;
      await project(t, documentId);
      const direct = when === "na resposta do pedido";
      const later = when === "numa leitura posterior";
      const spoil = (xml: string) =>
        xml.replace(/<dhProc>[^<]*/, "<dhProc>2026-02-31T10:00:00-03:00");
      let good = "";
      const submit = nacional.submitCancelEvent.bind(nacional);
      const sent = vi.spyOn(nacional, "submitCancelEvent").mockImplementation(async (...args) => {
        const result = await submit(...args);
        if (!direct || result.kind !== "success" || !result.eventXml) return result;
        good = result.eventXml;
        return { ...result, eventXml: spoil(good) };
      });
      const response = await f.call(`/v1/issuances/${issuance._id}/cancellation`, {
        method: "POST",
        key: "cancelar-evento-ilegivel",
        body: {
          companyId: f.scope.companyId,
          reasonCode: "2",
          reason: direct ? "Pedido sintético" : "Pedido sintético [simular:timeout]",
        },
      });
      expect(response.status).toBe(202);
      const cancellation = (await t.run((ctx) => ctx.db.query("issuanceCancellations").first()))!;
      const serve = (eventXml: string | undefined) =>
        t.run(async (ctx) => {
          const simulation = (await ctx.db.query("issuanceSimulations").first())!;
          await ctx.db.patch("issuanceSimulations", simulation._id, { eventXml });
          return simulation.eventXml;
        });
      if (!direct) {
        await t.action(internal.operationWorker.run, {
          operationId: cancellation.operationId,
          generation: 1,
        });
        good = (await serve(undefined))!;
        if (!later) await serve(spoil(good));
      }
      expect((await drive(t, cancellation.operationId)).state).toBe("succeeded");
      expect(sent).toHaveBeenCalledTimes(direct ? 1 : 2);
      const read = async (round: number) => {
        await t.mutation(internal.issuanceProcessing.startCancelEventRead, {
          cancellationId: cancellation._id,
          round,
        });
        const op = await t.run(async (ctx) =>
          (await ctx.db.query("operations").collect())
            .filter((row) => row.task.name === "documents.cancel_event")
            .at(-1),
        );
        expect((await drive(t, op!._id)).state).toBe("succeeded");
      };
      if (later) {
        await serve(spoil(good));
        await read(0);
      }
      const look = () =>
        t.run(async (ctx) => {
          const events = (await ctx.db.query("issuanceArtifacts").collect()).filter(
            (row) => row.kind === "cancel-event",
          );
          return {
            events,
            xml: await (await ctx.storage.get(events[0]!.storageId))!.text(),
            history: (await ctx.db.query("issuanceEvents").collect())
              .filter((row) => row.kind.startsWith("cancel_event_"))
              .map((row) => row.code ?? row.kind),
            document: await ctx.db.get("fiscalDocuments", documentId),
            issuance: await ctx.db.get("issuances", issuance._id),
          };
        });
      const refused = await look();
      expect(refused.events).toHaveLength(1);
      expect(refused.xml).toBe(spoil(good));
      expect(refused.history).toEqual([
        ...(later ? ["NFSE_EVENT_NONE"] : []),
        "NFSE_EVENT_UNREADABLE",
      ]);
      expect(refused.issuance).toMatchObject({ state: "cancelled" });
      expect(refused.document).toMatchObject({ cancellationUnread: true });
      expect(await originals(t, documentId)).toHaveLength(1);
      // The backfill leaves it with the issuance too, and asks for one more read of it.
      expect(
        await t.mutation(internal.issuanceDocumentBackfill.run, {
          cursor: null,
          dryRun: false,
        }),
      ).toMatchObject({ counts: { events: 0, unread: 0, refused: 1 } });
      const asked = await t.run(async (ctx) =>
        (await ctx.db.system.query("_scheduled_functions").collect())
          .filter((job) => job.name.includes("startCancelEventRead"))
          .map((job) => (job.args[0] as { round: number }).round),
      );
      expect(asked.at(-1)).toBe(3);
      expect(await originals(t, documentId)).toHaveLength(1);

      // The same reader refuses it again, from the kept XML: the authority is not asked.
      const consulted = vi.spyOn(nacional, "consultEvents");
      await read(1);
      expect((await look()).history.at(-1)).toBe("NFSE_EVENT_UNREADABLE");
      expect(await originals(t, documentId)).toHaveLength(1);
      // A later reader takes it: here, the kept XML becomes one this reader takes.
      await t.run(async (ctx) => {
        const storageId = await ctx.storage.store(new Blob([good]));
        await ctx.db.patch("issuanceArtifacts", refused.events[0]!._id, {
          storageId,
          sha256: sha256HexSync(good),
        });
      });
      // Two reads at once, as the backfill beside a scheduled one: only one publishes it.
      const start = { cancellationId: cancellation._id, round: 3 };
      await t.mutation(internal.issuanceProcessing.startCancelEventRead, start);
      await read(3);
      const twin = await t.run(async (ctx) =>
        (await ctx.db.query("operations").collect())
          .filter((row) => row.task.name === "documents.cancel_event")
          .at(-2),
      );
      expect((await drive(t, twin!._id)).state).toBe("succeeded");
      expect(consulted).not.toHaveBeenCalled();
      expect(sent).toHaveBeenCalledTimes(direct ? 1 : 2);
      const kept = await originals(t, documentId);
      expect(kept).toHaveLength(2);
      await drive(t, kept.at(-1)!.processingOperationId!);
      await project(t, documentId);
      const detail = await f.call(`/v1/documents/${documentId}?companyId=${f.scope.companyId}`);
      const { summary } = routes.getDocument.output.parse(await detail.json()).data;
      expect(summary.fiscalStatus).toBe("cancelled");
      expect(summary).not.toHaveProperty("cancellationUnread");
      expect((await look()).history.at(-1)).toBe("cancel_event_read");
      sent.mockRestore();
      consulted.mockRestore();
    },
  );
  it("a leitura que não pode sair agora fica para a próxima rodada, até a última (#1056)", async () => {
    const t = platformTest();
    const f = await issuer(t);
    const { issuance } = await issueAndPublish(f);
    await cancel(f, issuance);
    const cancellation = await t.run(async (ctx) => {
      for (const row of await ctx.db.query("issuanceArtifacts").collect())
        if (row.kind === "cancel-event") await ctx.db.delete("issuanceArtifacts", row._id);
      // The key that cancelled was revoked: nothing runs in its name.
      for (const key of await ctx.db.query("apiKeys").collect())
        await ctx.db.patch("apiKeys", key._id, { revokedAt: NOW });
      return (await ctx.db.query("issuanceCancellations").first())!;
    });
    const start = (round: number) =>
      t.mutation(internal.issuanceProcessing.startCancelEventRead, {
        cancellationId: cancellation._id,
        round,
      });
    await start(0);
    await start(3);
    const state = await t.run(async (ctx) => ({
      reads: (await ctx.db.query("operations").collect()).filter(
        (op) => op.task.name === "documents.cancel_event",
      ),
      rounds: (await ctx.db.system.query("_scheduled_functions").collect())
        .filter((job) => job.name.includes("startCancelEventRead"))
        .map((job) => (job.args[0] as { round: number }).round),
    }));
    expect(state).toEqual({ reads: [], rounds: [1] });
  });
  it("leitura que falha até a última tentativa não segura o cancelamento confirmado (#1001)", async () => {
    const t = platformTest();
    const f = await issuer(t);
    const { issuance } = await issueAndPublish(f);
    const response = await f.call(`/v1/issuances/${issuance._id}/cancellation`, {
      method: "POST",
      key: "cancelar-ultima-tentativa",
      body: {
        companyId: f.scope.companyId,
        reasonCode: "2",
        reason: "Pedido sintético [simular:timeout] [simular:eventos-indisponivel]",
      },
    });
    expect(response.status).toBe(202);
    const cancellation = (await t.run((ctx) => ctx.db.query("issuanceCancellations").first()))!;
    await t.action(internal.operationWorker.run, {
      operationId: cancellation.operationId,
      generation: 1,
    });
    // The resend is the last attempt: its read answers 503 and no retry would follow.
    await t.run((ctx) => ctx.db.patch("operations", cancellation.operationId, { maxAttempts: 2 }));
    expect((await drive(t, cancellation.operationId)).state).toBe("succeeded");
    const state = await t.run(async (ctx) => ({
      issuance: (await ctx.db.get("issuances", issuance._id))!,
      history: (await ctx.db.query("issuanceEvents").collect()).filter(
        (e) => e.kind === "cancel_event_unread",
      ),
      artifacts: (await ctx.db.query("issuanceArtifacts").collect()).map((row) => row.kind),
    }));
    expect(state.issuance.state).toBe("cancelled");
    expect(state.history).toEqual([expect.objectContaining({ code: "ADN_UNAVAILABLE" })]);
    expect(state.artifacts).not.toContain("cancel-event");
  });
});

it("empresa arquivada: a nota autorizada antes é publicada e ainda se cancela (#1040)", async () => {
  const t = platformTest();
  const f = await issuer(t);
  const operation = async (id: Id<"operations">) =>
    (await t.run((ctx) => ctx.db.get("operations", id)))!;
  const control = async (id: Id<"operations">, action: "pause" | "retry") => {
    const response = await f.call(`/v1/operations/${id}/${action}`, {
      method: "POST",
      body: { expectedGeneration: (await operation(id)).generation },
    });
    expect(response.status).toBe(200);
  };
  const { issuance, artifact } = await issue(f, async (id) => {
    // The authority answered and the worker stopped before the checkpoint.
    const claim = await claimOperation(t, id);
    const { request } = await operation(id);
    const outcome = await t.action(internal.issuanceWorker.issue, { ...claim, request });
    expect(await t.mutation(internal.operations.recordOutcome, { ...claim, outcome })).toBe(true);
    await control(id, "pause");
    expect(await operation(id)).toMatchObject({ stage: "response", uncertain: false });
    await companyCommand(t, f.scope.companyId, "archive");
    await control(id, "retry");
    return drive(t, id);
  });
  // The publication is an operation of its own, still in `ready`: it resumes too.
  await control(artifact.processingOperationId!, "pause");
  await control(artifact.processingOperationId!, "retry");
  expect((await drive(t, artifact.processingOperationId!)).state).toBe("succeeded");
  expect(await t.run((ctx) => ctx.db.query("issuanceSimulations").collect())).toHaveLength(1);

  await cancel(f, issuance);
  expect(await t.run((ctx) => ctx.db.get("issuances", issuance._id))).toMatchObject({
    state: "cancelled",
  });
});

describe("migração das NFS-e emitidas sem versão (#985)", () => {
  const zero = {
    notes: 0,
    events: 0,
    retried: 0,
    published: 0,
    pending: 0,
    refused: 0,
    unread: 0,
    unavailable: 0,
    closed: 0,
  };
  /** One run to the last page, as the operator starts it. */
  async function backfill(t: PlatformTest, dryRun = false) {
    let args: { cursor: string | null; totals?: typeof zero } = { cursor: null };
    for (;;) {
      const page = await t.mutation(internal.issuanceDocumentBackfill.run, { ...args, dryRun });
      if (page.isDone) return page.counts;
      args = { cursor: page.cursor, totals: page.counts };
    }
  }
  /** What an issuance from before #980 left: the document row, without original nor version. */
  async function undoPublication(t: PlatformTest) {
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("documentArtifacts").collect()) {
        await ctx.db.delete("operations", row.processingOperationId!);
        await ctx.db.delete("documentArtifacts", row._id);
      }
    });
  }
  const revokeKeys = (t: PlatformTest) =>
    t.run(async (ctx) => {
      for (const key of await ctx.db.query("apiKeys").collect())
        await ctx.db.patch("apiKeys", key._id, { revokedAt: NOW });
    });
  const state = (t: PlatformTest, documentId: Id<"fiscalDocuments">) =>
    t.run(async (ctx) => ({
      doc: (await ctx.db.get("fiscalDocuments", documentId))!,
      originals: (await ctx.db.query("documentArtifacts").collect()).length,
      operations: (await ctx.db.query("operations").collect()).length,
      versions: (await ctx.db.query("documentVersions").collect()).length,
      received: (await ctx.db.query("outboxEvents").collect()).filter(
        (e) => e.type === "document.received",
      ).length,
      documentsUsage: (await ctx.db.query("usageEvents").collect()).filter(
        (u) => u.metric === "documents",
      ).length,
    }));
  async function publishAll(t: PlatformTest, documentId: Id<"fiscalDocuments">) {
    for (const row of await originals(t, documentId))
      expect((await drive(t, row.processingOperationId!)).state).toBe("succeeded");
  }

  it("publica uma vez a emissão antiga, sem contar nota, e a chave revogada não impede", async () => {
    const t = platformTest();
    const f = await issuer(t);
    const { issuance } = await issue(f);
    const documentId = issuance.documentId!;
    await undoPublication(t);
    await revokeKeys(t);
    const before = await state(t, documentId);
    expect(before).toMatchObject({ originals: 0, versions: 0, received: 0 });

    // The dry run counts and writes nothing.
    expect(await backfill(t, true)).toEqual({ ...zero, notes: 1 });
    expect(await state(t, documentId)).toEqual(before);

    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    expect(await backfill(t)).toEqual({ ...zero, notes: 1 });
    const report = log.mock.calls
      .map(([line]) => JSON.parse(String(line)) as { type: string })
      .filter((line) => line.type === "issuance_document_backfill");
    log.mockRestore();
    // Counts only: no key, CNPJ or ID.
    expect(report).toEqual([
      {
        type: "issuance_document_backfill",
        dryRun: false,
        isDone: true,
        ...zero,
        notes: 1,
      },
    ]);
    // Still queued: a repetition leaves it alone.
    expect(await backfill(t)).toEqual({ ...zero, pending: 1 });

    await publishAll(t, documentId);
    const after = await state(t, documentId);
    expect(after).toMatchObject({ originals: 1, versions: 1, received: 1, documentsUsage: 0 });
    expect(after.doc.publishedVersionId).toBeDefined();
    expect(after.operations).toBe(before.operations + 1);
    expect(await backfill(t)).toEqual({ ...zero, published: 1 });
    expect(await state(t, documentId)).toEqual(after);
  });

  it("refaz a continuação que parou de vez e deixa a que ainda pode andar", async () => {
    const t = platformTest();
    const f = await issuer(t);
    const { issuance, artifact } = await issue(f);
    const documentId = issuance.documentId!;
    // A person paused it and can resume it: pending, not failed.
    const operationId = artifact.processingOperationId!;
    const paused = await f.call(`/v1/operations/${operationId}/pause`, {
      method: "POST",
      body: { expectedGeneration: 1 },
    });
    expect(paused.status).toBe(200);
    expect(await backfill(t)).toEqual({ ...zero, pending: 1 });

    // Its key is revoked: nobody can resume it any more.
    await revokeKeys(t);
    expect(await backfill(t)).toEqual({ ...zero, notes: 1, retried: 1 });
    await publishAll(t, documentId);
    expect(await state(t, documentId)).toMatchObject({
      originals: 1,
      versions: 1,
      received: 1,
      documentsUsage: 0,
    });
    expect(await backfill(t)).toEqual({ ...zero, published: 1 });
  });

  it("a cancelada sai com o evento e a situação cancelada; sem o evento, o documento avisa", async () => {
    const t = platformTest();
    const f = await issuer(t);
    const { issuance } = await issueAndPublish(f);
    const { documentId } = await cancel(f, issuance);
    await t.run(async (ctx) => {
      for (const version of await ctx.db.query("documentVersions").collect())
        await ctx.db.delete("documentVersions", version._id);
      await ctx.db.patch("fiscalDocuments", documentId, {
        publishedVersionId: undefined,
        completeness: -1,
      });
    });
    await undoPublication(t);
    expect(await backfill(t)).toEqual({ ...zero, notes: 1, events: 1 });
    await publishAll(t, documentId);
    await project(t, documentId);
    expect((await state(t, documentId)).doc.fiscalSituation).toMatchObject({
      reportedStatus: "cancelled",
    });
    expect(await backfill(t)).toEqual({ ...zero, published: 2 });

    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("issuanceArtifacts").collect())
        if (row.kind === "cancel-event") await ctx.db.delete("issuanceArtifacts", row._id);
    });
    expect(await backfill(t)).toEqual({ ...zero, published: 1, unread: 1 });
    expect((await state(t, documentId)).doc.cancellationUnread).toBe(true);
    expect(await backfill(t)).toEqual({ ...zero, published: 1 });
  });

  it("não toca organização em encerramento, e a origem emissão não serve a outra tarefa", async () => {
    const t = platformTest();
    const f = await issuer(t);
    const { issuance } = await issue(f);
    await undoPublication(t);
    const closureId = await t.run((ctx) =>
      ctx.db.insert("organizationClosures", {
        organizationId: issuance.organizationId,
        state: "closing",
        requestedAt: NOW,
        exportUntil: NOW + 1,
        purgeBy: NOW + 2,
        generation: 1,
      }),
    );
    expect(await backfill(t)).toEqual({ ...zero, closed: 1 });
    expect(await originals(t, issuance.documentId!)).toEqual([]);
    await t.run((ctx) => ctx.db.delete("organizationClosures", closureId));
    expect(await backfill(t)).toEqual({ ...zero, notes: 1 });
    const [original] = await originals(t, issuance.documentId!);
    const operationId = original!.processingOperationId!;
    // The source publishes the issuance's XML and nothing else: no transport runs under it.
    const op = (await t.run((ctx) => ctx.db.get("operations", operationId)))!;
    expect(op.sourceIssuanceId).toBe(issuance._id);
    await t.run((ctx) => ctx.db.patch("operations", operationId, { task: cancelTask }));
    expect((await drive(t, operationId)).code).toBe("ACCESS_REVOKED");
    expect(await t.run((ctx) => ctx.db.query("documentVersions").collect())).toEqual([]);
  });
});

/** Reads `entries` from the simulated ADN; returns the operations that process each envelope. */
async function readAdn(f: Issuer, entries: Array<{ xml: string; type?: string }>) {
  const { t } = f;
  const { organizationId, companyId } = f.scope;
  await installCertificate({ t, where: { organizationId, companyId } } as never);
  const owner = await person(t, organizationId, "owner");
  const scope = { organizationId, companyId, environment: "sandbox" as const };
  await owner.mutation(api.captures.activate, { ...scope, service: "nfse-distribution" });
  const stream = (await t.run((ctx) => ctx.db.query("captureStreams").first()))!;
  await t.mutation(internal.testing.captureProof.set, {
    streamId: stream._id,
    xml: JSON.stringify({
      status: 200,
      body: JSON.stringify({
        LoteDFe: entries.map((entry, index) => ({
          NSU: index + 1,
          TipoDocumento: entry.type ?? "NFSE",
          ArquivoXml: gzipSync(Buffer.from(entry.xml)).toString("base64"),
        })),
      }),
    }),
  });
  expect((await drive(t, stream.operationId!)).state).toBe("succeeded");
  const envelopes = await t.run((ctx) => ctx.db.query("captureEnvelopes").collect());
  return envelopes.map((envelope) => envelope.operationId!);
}
/** `readAdn`, with every envelope processed; the code of each. */
async function capture(f: Issuer, entries: Array<{ xml: string; type?: string }>) {
  const codes: unknown[] = [];
  for (const id of await readAdn(f, entries))
    codes.push(JSON.parse((await drive(f.t, id)).response!).code);
  return codes;
}
/** The same note in other bytes, as the ADN may hand it back. */
const reserialized = (xml: string) => xml.replace(/<\/NFSe>\s*$/, "\n</NFSe>");

it("a nota emitida e depois capturada do ADN é o mesmo documento, com mais um original", async () => {
  const t = platformTest();
  const f = await issuer(t);
  const { issuance, artifact } = await issueAndPublish(f);
  const xml = await t.run(async (ctx) => (await ctx.storage.get(artifact.storageId!))!.text());
  // The ADN hands the note back in other bytes, and then exactly as issued.
  expect(reserialized(xml)).not.toBe(xml);
  const codes = await capture(f, [{ xml: reserialized(xml) }, { xml }]);
  expect(codes).toEqual(["DUPLICATE", "DUPLICATE"]);
  const documents = await t.run((ctx) => ctx.db.query("fiscalDocuments").collect());
  expect(documents.map((doc) => doc._id)).toEqual([issuance.documentId]);
  const preserved = await originals(t, documents[0]!._id);
  expect(preserved.map((row) => row.source).sort()).toEqual([
    "distribution-xml",
    "distribution-xml",
    "issued-xml",
  ]);
});

describe("nota capturada do ADN antes de a emissão publicar o documento (#1346)", () => {
  type Asked = Awaited<ReturnType<typeof ask>>;
  const op = async (f: Issuer, id: Id<"operations">) =>
    (await f.t.run((ctx) => ctx.db.get("operations", id)))!;
  const control = async (f: Issuer, id: Id<"operations">, action: "pause" | "retry") => {
    const current = await op(f, id);
    await f.t.run((ctx) =>
      controlOperation(ctx, current, action, current.generation, "synthetic-operator"),
    );
  };
  /** One attempt whose answer is lost: the authority has the note and the platform does not know. */
  const lost = async (f: Issuer, { operationId }: Asked) => {
    const { generation } = await op(f, operationId);
    await f.t.action(internal.operationWorker.run, { operationId, generation });
    expect(await op(f, operationId)).toMatchObject({ state: "reconciling", uncertain: true });
  };
  /** The answer is stored and the attempt stops before the checkpoint; a person pauses it. */
  const pausedAfterAnswer = async (f: Issuer, { operationId }: Asked) => {
    const { generation, request } = await op(f, operationId);
    const { fence } = (await f.t.mutation(internal.operations.claim, { operationId, generation }))!;
    const claim = { operationId, generation, fence };
    await f.t.mutation(internal.operations.beginEffect, claim);
    const outcome = await f.t.action(internal.issuanceWorker.issue, { ...claim, request });
    await f.t.mutation(internal.operations.recordOutcome, { ...claim, outcome });
    await control(f, operationId, "pause");
    expect(await op(f, operationId)).toMatchObject({ state: "paused", stage: "response" });
  };
  const authorityXml = (f: Issuer) =>
    f.t.run(async (ctx) => (await ctx.db.query("issuanceSimulations").first())!.nfseXml!);
  const state = (f: Issuer) =>
    f.t.run(async (ctx) => ({
      documents: await ctx.db.query("fiscalDocuments").collect(),
      originals: await ctx.db.query("documentArtifacts").collect(),
      versions: await ctx.db.query("documentVersions").collect(),
      usage: (await ctx.db.query("usageEvents").collect())
        .filter((row) => ["issuances", "documents"].includes(row.metric))
        .map((row) => `${row.metric}:${row.quantity}`)
        .sort(),
      authorizations: (await ctx.db.query("issuanceEvents").collect()).filter(
        (row) => row.kind === "authorized",
      ).length,
      webhooks: (await ctx.db.query("outboxEvents").collect()).map((row) => row.type).sort(),
    }));

  it.each([
    ["timeout de transporte", " [simular:timeout]", lost],
    [
      "timeout e pausa",
      " [simular:timeout]",
      async (f: Issuer, asked: Asked) => {
        await lost(f, asked);
        await control(f, asked.operationId, "pause");
      },
    ],
    ["pausa com a autorização guardada", "", pausedAfterAnswer],
  ])("%s: a emissão converge para o documento capturado", async (_, mark, stop) => {
    const t = platformTest();
    const f = await issuer(t);
    const asked = await ask(f, mark);
    await stop(f, asked);
    const xml = reserialized(await authorityXml(f));
    expect(await capture(f, [{ xml }])).toEqual(["IMPORTED"]);
    const before = await state(f);
    expect(before.documents).toHaveLength(1);
    expect(before.documents[0]!.direction).toBeUndefined();
    expect(before.webhooks).toEqual(["document.received"]);

    if ((await op(f, asked.operationId)).state === "paused")
      await control(f, asked.operationId, "retry");
    expect((await drive(t, asked.operationId)).state).toBe("succeeded");
    const { issuance, artifact } = await authorized(f, asked.issuanceId);
    const publication = await drive(t, artifact.processingOperationId!);
    const { code, versionId } = JSON.parse(publication.response!);
    expect(code).toBe("IMPORTED");
    // A replay of the checkpoint writes nothing else.
    await t.mutation(internal.issuanceProcessing.checkpointIssue, {
      operationId: asked.operationId,
      response: "{}",
    });

    const after = await state(f);
    expect(issuance.documentId).toBe(before.documents[0]!._id);
    expect(after.documents).toEqual([
      expect.objectContaining({
        _id: before.documents[0]!._id,
        direction: "emitted",
        publishedVersionId: versionId,
        completeness: 2,
      }),
    ]);
    expect(after.originals.map((row) => row.source)).toEqual(["distribution-xml", "issued-xml"]);
    expect(after.originals[0]).toEqual(before.originals[0]);
    expect(
      await t.run(async (ctx) => (await ctx.storage.get(after.originals[0]!.storageId!))!.text()),
    ).toBe(xml);
    expect(after.versions[0]).toEqual(before.versions[0]);
    expect(after.authorizations).toBe(1);
    // The capture counted the note once; the issuance counts only its own unit.
    expect(after.usage).toEqual(["documents:1", "issuances:1"]);
    // `document.updated`: what the API says of the note changed, now of the platform's issuance.
    expect(after.webhooks).toEqual([
      "document.received",
      "document.updated",
      "issuance.authorized",
    ]);
    const listed = async (source: string) => {
      const { companyId } = f.scope;
      const page = await f.call(`/v1/documents?companyId=${companyId}&source=${source}`);
      return routes.listDocuments.output.parse(await page.json()).data.page.map((row) => row.id);
    };
    await project(t, issuance.documentId!);
    expect(await listed("issued-xml")).toEqual([issuance.documentId]);
    expect(await listed("distribution-xml")).toEqual([]);
  });

  it("a mesma nota com leitura diferente converge sem esconder a divergência", async () => {
    const t = platformTest();
    const f = await issuer(t);
    const asked = await ask(f, " [simular:timeout]");
    await lost(f, asked);
    const xml = (await authorityXml(f)).replace("Licença de uso", "Licenca de uso");
    expect(await capture(f, [{ xml }])).toEqual(["IMPORTED"]);
    const before = await state(f);
    expect((await drive(t, asked.operationId)).state).toBe("succeeded");
    const { artifact } = await authorized(f, asked.issuanceId);
    const publication = await drive(t, artifact.processingOperationId!);
    expect(JSON.parse(publication.response!).code).toBe("ARTIFACT_CONFLICT");
    const after = await state(f);
    expect(after.documents).toEqual([
      expect.objectContaining({
        direction: "emitted",
        publishedVersionId: before.documents[0]!.publishedVersionId,
      }),
    ]);
    expect(after.usage).toEqual(["documents:1", "issuances:1"]);
  });

  it("captura ainda sem publicar, ou só o evento da nota: um documento, contado e avisado uma vez", async () => {
    const t = platformTest();
    const f = await issuer(t);
    const asked = await ask(f, " [simular:timeout]");
    await lost(f, asked);
    const xml = await authorityXml(f);
    const key = /<infNFSe Id="NFS(\d{50})"/.exec(xml)![1]!;
    const [event, note] = await readAdn(f, [
      { xml: eventXml({ key }), type: "EVENTO" },
      { xml: reserialized(xml) },
    ]);
    expect(JSON.parse((await drive(t, event!)).response!).code).toBe("IMPORTED");
    expect((await state(f)).documents).toEqual([expect.objectContaining({ completeness: 0 })]);

    expect((await drive(t, asked.operationId)).state).toBe("succeeded");
    const { artifact } = await authorized(f, asked.issuanceId);
    expect((await drive(t, artifact.processingOperationId!)).state).toBe("succeeded");
    expect(JSON.parse((await drive(t, note!)).response!).code).toBe("DUPLICATE");
    const after = await state(f);
    expect(after.documents).toEqual([
      expect.objectContaining({ direction: "emitted", completeness: 2 }),
    ]);
    expect(after.authorizations).toBe(1);
    expect(after.usage).toEqual(["documents:1", "issuances:1"]);
    expect(after.webhooks).toEqual([
      "document.event_received",
      "document.received",
      "document.updated",
      "issuance.authorized",
    ]);
  });

  it.each([
    [
      "outra DPS",
      (f: Issuer, xml: string) =>
        capture(f, [
          {
            xml: xml.replace(
              /(<infDPS Id="DPS\d{41})(\d)/,
              (_, id, last) => id + ((Number(last) + 1) % 10),
            ),
          },
        ]),
    ],
    [
      "outra DPS, com a enviada num comentário",
      (f: Issuer, xml: string) => {
        const id = /<infDPS Id="(DPS\d{42})"/.exec(xml)![1]!;
        const other = id.slice(0, -1) + ((Number(id.at(-1)) + 1) % 10);
        const forged = xml
          .replace(`<infDPS Id="${id}"`, `<infDPS Id="${other}"`)
          .replace("<infNFSe", `<!--<infDPS Id="${id}">--><infNFSe`);
        expect(forged).toContain(other);
        return capture(f, [{ xml: forged }]);
      },
    ],
    [
      "original que não veio da fila do ADN",
      async (f: Issuer, xml: string) => {
        await capture(f, [{ xml }]);
        await f.t.run(async (ctx) => {
          const original = (await ctx.db.query("documentArtifacts").first())!;
          await ctx.db.patch("documentArtifacts", original._id, { source: "imported-xml" });
        });
      },
    ],
    [
      "original guardado que não confere com o hash",
      async (f: Issuer, xml: string) => {
        await capture(f, [{ xml }]);
        await f.t.run(async (ctx) => {
          const original = (await ctx.db.query("documentArtifacts").first())!;
          await ctx.db.patch("documentArtifacts", original._id, { sha256: "0".repeat(64) });
        });
      },
    ],
  ])("%s: recusa com DOCUMENT_CONFLICT e não muda nada", async (_, arrive) => {
    const t = platformTest();
    const f = await issuer(t);
    const asked = await ask(f);
    await pausedAfterAnswer(f, asked);
    await arrive(f, await authorityXml(f));
    const before = await state(f);
    expect(before.documents).toHaveLength(1);
    await control(f, asked.operationId, "retry");
    await expect(drive(t, asked.operationId)).rejects.toThrow("DOCUMENT_CONFLICT");
    expect(await state(f)).toEqual(before);
    expect(await t.run((ctx) => ctx.db.get("issuances", asked.issuanceId))).toMatchObject({
      state: "processing",
    });
  });

  it("original capturado depois da leitura não é adotado sem ser lido", async () => {
    const t = platformTest();
    const f = await issuer(t);
    const asked = await ask(f);
    await pausedAfterAnswer(f, asked);
    await capture(f, [{ xml: await authorityXml(f) }]);
    await control(f, asked.operationId, "retry");
    const { generation, nextAttemptAt } = await op(f, asked.operationId);
    vi.setSystemTime(Math.max(Date.now(), nextAttemptAt));
    const { fence } = (await t.mutation(internal.operations.claim, {
      operationId: asked.operationId,
      generation,
    }))!;
    const claim = { operationId: asked.operationId, generation, fence };
    const adopt = (artifactIds: Id<"documentArtifacts">[], as = claim) =>
      t.mutation(internal.issuanceProcessing.adoptCaptured, { ...as, artifactIds });
    const [original] = (await state(f)).originals;
    expect(await adopt([])).toBe(false);
    // Nor under a claim that is no longer the current one.
    expect(await adopt([original!._id], { ...claim, fence: fence - 1 })).toBe(false);
    // Nor once the key that asked was revoked: no half of the change stays.
    const key = (await t.run((ctx) => ctx.db.query("apiKeys").first()))!;
    await t.run((ctx) => ctx.db.patch("apiKeys", key._id, { revokedAt: Date.now() }));
    expect(await adopt([original!._id])).toBe(false);
    expect(await state(f)).toMatchObject({ authorizations: 0 });
    expect((await state(f)).documents[0]!.direction).toBeUndefined();
    await t.run((ctx) => ctx.db.patch("apiKeys", key._id, { revokedAt: null }));
    expect(await adopt([original!._id])).toBe(true);
    expect(await state(f)).toMatchObject({
      authorizations: 1,
      documents: [{ direction: "emitted" }],
    });
  });

  it("a nota de outra empresa com a mesma chave não é tocada", async () => {
    const t = platformTest();
    const f = await issuer(t);
    const asked = await ask(f);
    await pausedAfterAnswer(f, asked);
    await capture(f, [{ xml: await authorityXml(f) }]);
    const other = await t.run(async (ctx) => {
      const document = (await ctx.db.query("fiscalDocuments").first())!;
      const { _id, _creationTime, ...company } = (await ctx.db.get(
        "companies",
        f.scope.companyId,
      ))!;
      void [_id, _creationTime];
      const companyId = await ctx.db.insert("companies", company);
      await ctx.db.patch("fiscalDocuments", document._id, { companyId });
      return document._id;
    });
    await control(f, asked.operationId, "retry");
    expect((await drive(t, asked.operationId)).state).toBe("succeeded");
    const { issuance } = await authorized(f, asked.issuanceId);
    expect(issuance.documentId).not.toBe(other);
    const untouched = await t.run((ctx) => ctx.db.get("fiscalDocuments", other));
    expect(untouched!.direction).toBeUndefined();
  });
});
