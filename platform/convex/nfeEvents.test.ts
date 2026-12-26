/// <reference types="vite/client" />
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  person,
  platformTest,
  signedIn,
  usePlatformEnvironment,
} from "../../tests/helpers/platform";
import { code, drive } from "../../tests/helpers/issuance";
import { tampered } from "../../tests/helpers/pageCursors";
import {
  nfeFixture,
  nfeInput,
  nfeRequest,
  nfeView,
  type NfeFixture,
} from "../../tests/helpers/nfeIssuance";

/**
 * Cancelamento (110111) e inutilização da NF-e 55 no sandbox com o autorizador simulado (#595;
 * ADR 0016, §6). Empresas, CNPJs e chaves são sintéticos; nada aqui chega ao fisco, então nada
 * aqui prova cancelamento ou inutilização em homologação.
 */
const NOW = Date.UTC(2026, 11, 10, 12);
const HOUR = 60 * 60 * 1000;

usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3259",
  secret: "synthetic-nfe-events",
  now: NOW,
});

const issuanceRow = (f: NfeFixture, id: string) =>
  f.t.run((ctx) => ctx.db.get("nfeIssuances", id as Id<"nfeIssuances">));

/** Runs the operation and, when it leaves an original to process, that processing too. */
async function settle(f: NfeFixture, issuanceId: string, operationId: string, steps = 8) {
  await drive(f.t, operationId as Id<"operations">, steps);
  const originals = await f.t.run(async (ctx) => {
    const issuance = await ctx.db.get("nfeIssuances", issuanceId as Id<"nfeIssuances">);
    const ids = [issuance?.documentArtifactId];
    for (const row of await ctx.db.query("nfeCancellations").collect())
      if (row.nfeIssuanceId === issuanceId) ids.push(row.documentArtifactId);
    const found = [];
    for (const id of ids) if (id) found.push(await ctx.db.get("documentArtifacts", id));
    return found;
  });
  for (const artifact of originals)
    if (artifact?.processingOperationId) await drive(f.t, artifact.processingOperationId, steps);
  // Read through the console: it reaches the issuances of every project of the company.
  return f.owner.query(api.nfeIssuanceConsole.detail, {
    organizationId: f.where.organizationId,
    companyId: f.where.companyId,
    issuanceId,
  });
}
/** The document's situation after its scheduled projection, as the documents suites rebuild it. */
async function situationOf(f: NfeFixture, documentId: string) {
  const id = documentId as Id<"fiscalDocuments">;
  const before = (await f.t.run((ctx) => ctx.db.get("fiscalDocuments", id)))!;
  await f.t.action(internal.documentProjectionWorker.rebuild, {
    documentId: id,
    generation: before.projectionGeneration!,
  });
  const after = await f.t.run((ctx) => ctx.db.get("fiscalDocuments", id));
  return after?.fiscalSituation?.reportedStatus;
}
/** The proof key expires in an hour; the deadline cases move the clock past it. */
const keepKey = (f: NfeFixture) =>
  f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { expiresAt: NOW + 30 * 24 * HOUR }));
const marked = (name: string) => `Cancelamento sintetico [simular:${name}]`;
const JUSTIFICATION = "Pedido cancelado pelo comprador";

async function authorized(f: NfeFixture, key = "nfe-auth") {
  const accepted = await nfeRequest(f, key);
  return settle(f, accepted.issuance.id, accepted.issuance.operationId);
}
async function rejected(f: NfeFixture, key: string) {
  const accepted = await nfeRequest(
    f,
    key,
    nfeInput({ additionalInfo: "Pedido sintetico [simular:rejeicao]" }),
  );
  return settle(f, accepted.issuance.id, accepted.issuance.operationId);
}
const cancelAsKey = (
  f: NfeFixture,
  issuanceId: string,
  key: string,
  justification = JUSTIFICATION,
) =>
  f.t.mutation(internal.nfeEvents.cancel, {
    ...f.keyWhere,
    keyHash: f.keyHash,
    idempotencyKey: key,
    issuanceId,
    justification,
  });
const voidAsKey = (
  f: NfeFixture,
  issuanceId: string,
  key: string,
  justification = "Numero rejeitado pelo autorizador",
) =>
  f.t.mutation(internal.nfeEvents.voidNumbers, {
    ...f.keyWhere,
    keyHash: f.keyHash,
    idempotencyKey: key,
    issuanceId,
    justification,
  });
async function cancelled(
  f: NfeFixture,
  issuanceId: string,
  key: string,
  justification = JUSTIFICATION,
) {
  const accepted = await cancelAsKey(f, issuanceId, key, justification);
  return settle(f, issuanceId, accepted.issuance.cancellations[0]!.operationId);
}
const firstPage = { cursor: null, limit: 20 };
const panelTicket = (f: NfeFixture, issuanceId: string, artifactId: string) =>
  f.owner.mutation(api.nfeIssuanceConsole.artifactTicket, {
    organizationId: f.where.organizationId,
    companyId: f.where.companyId,
    issuanceId,
    artifactId,
  });
const requestDownload = (f: NfeFixture, token: string) =>
  f.t.fetch("/v1/document-download", {
    headers: { Origin: "http://localhost:5199", "X-Download-Token": token },
  });
/** Redeems a ticket at the download route; the SHA-256 of what came. */
async function redeem(f: NfeFixture, token: string) {
  const response = await requestDownload(f, token);
  expect(response.status).toBe(200);
  const bytes = new Uint8Array(await response.arrayBuffer());
  return createHash("sha256").update(bytes).digest("hex");
}
/** Each XML the panel's detail lists, downloaded by ticket, against the preserved SHA-256. */
async function downloadsAll(
  f: NfeFixture,
  view: { id: string; artifacts: { id: string; sha256: string }[] },
) {
  for (const artifact of view.artifacts) {
    const { token } = await panelTicket(f, view.id, artifact.id);
    expect(await redeem(f, token)).toBe(artifact.sha256);
  }
}
async function webhookTypes(f: NfeFixture) {
  return f.t.run(async (ctx) =>
    (await ctx.db.query("outboxEvents").collect())
      .filter((event) => event.type.startsWith("nfe_issuance."))
      .map((event) => `${event.type}@${event.projectId}`),
  );
}
async function simulationOf(f: NfeFixture, id: string) {
  return f.t.run(async (ctx) =>
    (await ctx.db.query("nfeIssuanceSimulations").collect()).find((row) => row.accessKey === id),
  );
}
async function storedXml(f: NfeFixture, kind: "cancel-event" | "void-request" | "void-proc") {
  return f.t.run(async (ctx) => {
    const rows = (await ctx.db.query("nfeIssuanceArtifacts").collect()).filter(
      (r) => r.kind === kind,
    );
    return Promise.all(rows.map(async (row) => (await ctx.storage.get(row.storageId))!.text()));
  });
}

describe("cancelamento 110111 no sandbox simulado", () => {
  it("cancela a nota autorizada, publica o evento no documento e avisa o projeto", async () => {
    const f = await nfeFixture();
    const done = await authorized(f);
    const accepted = await cancelAsKey(f, done.id, "cancel-1");
    expect(accepted.reused).toBe(false);
    expect(accepted.issuance.state).toBe("authorized");
    expect(accepted.issuance.cancellations).toEqual([
      expect.objectContaining({ sequence: 1, state: "processing", protocol: null }),
    ]);
    const view = await settle(f, done.id, accepted.issuance.cancellations[0]!.operationId);
    expect(view.state).toBe("cancelled");
    expect(view.cancellations[0]).toMatchObject({
      state: "registered",
      protocol: { status: "135" },
      recoveredByConsult: false,
    });
    expect(view.artifacts.map((a) => a.kind).sort()).toEqual([
      "cancel-event",
      "cancel-proc",
      "nfe",
      "nfe-proc",
    ]);
    await downloadsAll(f, view);
    // O evento sai com nSeqEvento 1 e o protocolo da autorização (MOC P15-10).
    const [event] = await storedXml(f, "cancel-event");
    expect(event).toContain("<nSeqEvento>1</nSeqEvento>");
    expect(event).toContain(`<nProt>${done.protocol!.number}</nProt>`);
    // O procEventoNFe passou pela importação: o documento da nota fica cancelado.
    expect(await situationOf(f, done.documentId!)).toBe("cancelled");
    expect(await webhookTypes(f)).toEqual([
      `nfe_issuance.authorized@${f.scope.projectId}`,
      `nfe_issuance.cancelled@${f.scope.projectId}`,
    ]);
    // Repetir com a mesma chave, ou pedir de novo, não cria outro efeito.
    expect((await cancelAsKey(f, done.id, "cancel-1")).reused).toBe(true);
    expect((await cancelAsKey(f, done.id, "cancel-2")).reused).toBe(true);
    expect(await f.t.run((ctx) => ctx.db.query("nfeCancellations").collect())).toHaveLength(1);
  });

  it("rejeição deixa a nota autorizada; o pedido seguinte é a sequência 2 e cancela", async () => {
    const f = await nfeFixture();
    const done = await authorized(f);
    const first = await cancelled(f, done.id, "cancel-rej", marked("rejeicao"));
    expect(first.state).toBe("authorized");
    expect(first.cancellations[0]).toMatchObject({
      sequence: 1,
      state: "rejected",
      code: "NFE_AUTHORITY_REJECTED",
      rejections: [{ code: "SIM100", message: expect.any(String) }],
    });
    const again = await cancelled(f, done.id, "cancel-rej-2", marked("rejeicao"));
    expect(again.cancellations.map((c) => [c.sequence, c.state])).toEqual([
      [2, "rejected"],
      [1, "rejected"],
    ]);
    const last = await cancelled(f, done.id, "cancel-ok");
    expect(last.state).toBe("cancelled");
    expect(last.cancellations.map((c) => [c.sequence, c.state])).toEqual([
      [3, "registered"],
      [2, "rejected"],
      [1, "rejected"],
    ]);
    // Cada pedido assinou o seu evento, todos com o mesmo Id e nSeqEvento 1.
    const events = await storedXml(f, "cancel-event");
    expect(events).toHaveLength(3);
    for (const xml of events) expect(xml).toContain(`Id="ID110111${done.accessKey}01"`);
    // Duas rejeições são dois avisos: a chave lógica é a do pedido.
    expect(await webhookTypes(f)).toEqual([
      `nfe_issuance.authorized@${f.scope.projectId}`,
      `nfe_issuance.cancellation_rejected@${f.scope.projectId}`,
      `nfe_issuance.cancellation_rejected@${f.scope.projectId}`,
      `nfe_issuance.cancelled@${f.scope.projectId}`,
    ]);
  });

  it("só nota autorizada, dentro de 24 horas da autorização", async () => {
    const f = await nfeFixture();
    const pending = await nfeRequest(f, "nfe-pendente");
    expect(await code(cancelAsKey(f, pending.issuance.id, "c-pendente"))).toBe(
      "NFE_ISSUANCE_NOT_CANCELLABLE",
    );
    const refused = await rejected(f, "nfe-rejeitada");
    expect(await code(cancelAsKey(f, refused.id, "c-rejeitada"))).toBe(
      "NFE_ISSUANCE_NOT_CANCELLABLE",
    );
    await keepKey(f);
    const done = await authorized(f, "nfe-prazo");
    const authorizedAt = Date.parse(done.protocol!.receivedAt!);
    vi.setSystemTime(authorizedAt + 24 * HOUR + 1000);
    expect(await code(cancelAsKey(f, done.id, "c-prazo"))).toBe("NFE_CANCEL_DEADLINE_EXPIRED");
    expect(await code(cancelAsKey(f, done.id, "c-curta", "curta"))).toBe(
      "NFE_JUSTIFICATION_INVALID",
    );
    vi.setSystemTime(authorizedAt + 24 * HOUR - 1000);
    expect((await cancelled(f, done.id, "c-no-limite")).state).toBe("cancelled");
    expect(await f.t.run((ctx) => ctx.db.query("nfeCancellations").collect())).toHaveLength(1);
  });

  it("aceito antes do prazo e enviado depois: o autorizador rejeita com 501", async () => {
    const f = await nfeFixture();
    await keepKey(f);
    const done = await authorized(f);
    const authorizedAt = Date.parse(done.protocol!.receivedAt!);
    vi.setSystemTime(authorizedAt + 24 * HOUR - 1000);
    const accepted = await cancelAsKey(f, done.id, "c-tarde");
    vi.setSystemTime(authorizedAt + 25 * HOUR);
    const view = await settle(f, done.id, accepted.issuance.cancellations[0]!.operationId);
    expect(view.state).toBe("authorized");
    expect(view.cancellations[0]?.rejections).toEqual([
      { code: "501", message: expect.stringContaining("Prazo") },
    ]);
  });

  it("timeout: consulta pela chave e acha o evento, sem reenviar", async () => {
    const f = await nfeFixture();
    const done = await authorized(f);
    const view = await cancelled(f, done.id, "c-timeout", marked("timeout"));
    expect(view.state).toBe("cancelled");
    expect(view.cancellations[0]).toMatchObject({ recoveredByConsult: true, state: "registered" });
    expect((await simulationOf(f, `ID110111${done.accessKey}01`))?.posts).toBe(1);
  });

  it("perda: a consulta não acha o evento e os mesmos bytes saem de novo", async () => {
    const f = await nfeFixture();
    const done = await authorized(f);
    const view = await cancelled(f, done.id, "c-perda", marked("perda"));
    expect(view).toMatchObject({ state: "cancelled" });
    expect((await simulationOf(f, `ID110111${done.accessKey}01`))?.posts).toBe(2);
    expect(await storedXml(f, "cancel-event")).toHaveLength(1);
  });

  it("com mais de 100 pedidos rejeitados, a perda reenvia o mesmo evento e a NF-e segue com os arquivos (#1350)", async () => {
    const f = await nfeFixture();
    const done = await authorized(f);
    const first = await cancelled(f, done.id, "c-1", marked("rejeicao"));
    expect(first).not.toHaveProperty("historyTruncated");
    const issuanceId = done.id as Id<"nfeIssuances">;
    await f.t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db.query("nfeCancellations").first())!;
      const event = (await ctx.db.query("nfeIssuanceArtifacts").collect()).find(
        (item) => item.kind === "cancel-event",
      )!;
      const { _id: _artifact, _creationTime: _created, ...file } = event;
      for (let sequence = 2; sequence <= 101; sequence++) {
        const cancellationId = await ctx.db.insert("nfeCancellations", { ...row, sequence });
        await ctx.db.insert("nfeIssuanceArtifacts", { ...file, cancellationId });
        await ctx.db.patch("nfeIssuances", issuanceId, { cancellationId });
      }
    });
    const view = await cancelled(f, done.id, "c-102", marked("perda"));
    expect(view).toMatchObject({ state: "cancelled", historyTruncated: true });
    expect(view.cancellations[0]).toMatchObject({ sequence: 102, state: "registered" });
    expect(await storedXml(f, "cancel-event")).toHaveLength(102);
    const kinds = view.artifacts.map((item) => item.kind);
    expect(kinds).toEqual(
      expect.arrayContaining(["nfe", "nfe-proc", "cancel-event", "cancel-proc"]),
    );
    expect(view.artifacts.find((item) => item.kind === "cancel-event")!.cancellationId).toBe(
      view.cancellations[0]!.id,
    );
  });

  it("indisponível: tenta de novo e cancela", async () => {
    const f = await nfeFixture();
    const done = await authorized(f);
    expect((await cancelled(f, done.id, "c-indisp", marked("indisponivel"))).state).toBe(
      "cancelled",
    );
  });
});

describe("inutilização no sandbox simulado", () => {
  it("inutiliza o número da emissão rejeitada; ela vira voided depois do protocolo", async () => {
    const f = await nfeFixture();
    const refused = await rejected(f, "nfe-rej");
    const accepted = await voidAsKey(f, refused.id, "void-1");
    expect(accepted.voiding).toMatchObject({ first: 1, last: 1, state: "processing" });
    expect((await nfeView(f, refused.id)).voiding).toEqual({
      state: "processing",
      protocol: null,
      code: null,
    });
    await drive(f.t, accepted.voiding.operationId as Id<"operations">, 8);
    const view = await nfeView(f, refused.id);
    expect(view.state).toBe("voided");
    expect(view.voiding).toMatchObject({ state: "registered", protocol: { status: "102" } });
    // A inutilização cobre só o número deste projeto: os XML dela são da emissão.
    expect(view.artifacts.map((a) => a.kind).sort()).toEqual(["nfe", "void-proc", "void-request"]);
    await downloadsAll(f, view);
    const [request] = await storedXml(f, "void-request");
    expect(request).toContain("<nNFIni>1</nNFIni><nNFFin>1</nNFFin>");
    expect(await storedXml(f, "void-proc")).toHaveLength(1);
    expect(await webhookTypes(f)).toEqual([
      `nfe_issuance.rejected@${f.scope.projectId}`,
      `nfe_issuance.voided@${f.scope.projectId}`,
    ]);
    // Repetir com a mesma chave devolve a mesma; outra chave sobre o número inutilizado, não.
    expect((await voidAsKey(f, refused.id, "void-1")).reused).toBe(true);
    expect(await code(voidAsKey(f, refused.id, "void-2"))).toBe("NFE_VOIDING_NUMBER_NOT_VOIDABLE");
  });

  it("número denegado, autorizado ou em processamento nunca é inutilizado", async () => {
    const f = await nfeFixture();
    const denied = await nfeRequest(
      f,
      "nfe-den",
      nfeInput({ additionalInfo: "[simular:denegacao]" }),
    );
    const deniedView = await settle(f, denied.issuance.id, denied.issuance.operationId);
    expect(deniedView.state).toBe("denied");
    expect(await code(voidAsKey(f, deniedView.id, "v-den"))).toBe(
      "NFE_VOIDING_NUMBER_NOT_VOIDABLE",
    );
    const done = await authorized(f, "nfe-aut");
    expect(await code(voidAsKey(f, done.id, "v-aut"))).toBe("NFE_VOIDING_NUMBER_NOT_VOIDABLE");
    const pending = await nfeRequest(f, "nfe-proc");
    expect(await code(voidAsKey(f, pending.issuance.id, "v-proc"))).toBe(
      "NFE_VOIDING_NUMBER_NOT_VOIDABLE",
    );
    expect(await f.t.run((ctx) => ctx.db.query("nfeVoidings").collect())).toEqual([]);
  });

  it("timeout: o reenvio da mesma faixa recebe 563 com o protocolo e não cria outro efeito", async () => {
    const f = await nfeFixture();
    const refused = await rejected(f, "nfe-rej");
    const accepted = await voidAsKey(
      f,
      refused.id,
      "void-t",
      "Inutilizacao sintetica [simular:timeout]",
    );
    await drive(f.t, accepted.voiding.operationId as Id<"operations">, 8);
    const view = await nfeView(f, refused.id);
    expect(view.state).toBe("voided");
    const [voiding] = await f.t.run((ctx) => ctx.db.query("nfeVoidings").collect());
    expect(voiding).toMatchObject({ duplicate: true, submissions: 2, state: "registered" });
    expect((await simulationOf(f, voiding!.rangeId!))?.posts).toBe(2);
    expect(await storedXml(f, "void-request")).toHaveLength(1);
  });

  it("rejeição libera o número para outro pedido", async () => {
    const f = await nfeFixture();
    const refused = await rejected(f, "nfe-rej");
    const first = await voidAsKey(
      f,
      refused.id,
      "void-r",
      "Inutilizacao sintetica [simular:rejeicao]",
    );
    expect(await code(voidAsKey(f, refused.id, "void-dupla"))).toBe("NFE_VOIDING_NUMBER_PENDING");
    await drive(f.t, first.voiding.operationId as Id<"operations">, 8);
    const view = await nfeView(f, refused.id);
    expect(view).toMatchObject({ state: "rejected", voiding: null });
    const second = await voidAsKey(f, refused.id, "void-ok");
    await drive(f.t, second.voiding.operationId as Id<"operations">, 8);
    expect((await nfeView(f, refused.id)).state).toBe("voided");
    expect(await webhookTypes(f)).toEqual([
      `nfe_issuance.rejected@${f.scope.projectId}`,
      `nfe_issuance.voiding_rejected@${f.scope.projectId}`,
      `nfe_issuance.voided@${f.scope.projectId}`,
    ]);
  });

  it("faixa: série fora de 0 a 889 é recusada pela série, sem pedido novo; pedido antigo segue legível (#1334)", async () => {
    const f = await nfeFixture();
    const refused = await rejected(f, "nfe-rej");
    const mine = { organizationId: f.where.organizationId, companyId: f.where.companyId };
    const ask = (series: string) =>
      f.owner
        .mutation(api.nfeIssuanceConsole.voidNumbers, {
          ...mine,
          idempotencyKey: `serie-${series}`,
          justification: "Faixa rejeitada pelo autorizador",
          target: { series, first: 1, last: 1 },
        })
        .then(
          () => null,
          (error: { data?: unknown }) => error.data,
        );
    const persisted = () =>
      f.t.run(async (ctx) => ({
        voidings: (await ctx.db.query("nfeVoidings").collect()).length,
        operations: (await ctx.db.query("operations").collect()).length,
        simulations: (await ctx.db.query("nfeIssuanceSimulations").collect()).length,
      }));
    const before = await persisted();
    for (const series of ["890", "999", "1000", "", " ", "001", "0890", "-1", "1.0"])
      expect([series, await ask(series)]).toEqual([
        series,
        expect.objectContaining({ code: "NFE_VOIDING_INVALID", field: "series" }),
      ]);
    // Dentro do limite, o motivo continua a ser o número que a plataforma não reservou.
    for (const series of ["0", "889"])
      expect([series, await ask(series)]).toEqual([
        series,
        expect.objectContaining({ code: "NFE_VOIDING_NUMBER_UNKNOWN", field: "number:1" }),
      ]);
    expect(await persisted()).toEqual(before);
    expect(await ask("1")).toBeNull();
    const [accepted] = await f.t.run((ctx) => ctx.db.query("nfeVoidings").collect());
    expect(accepted).toMatchObject({ series: "1", first: 1, last: 1 });
    // O limite é do pedido: um registro com a série antiga continua na lista.
    await f.t.run((ctx) => ctx.db.patch("nfeVoidings", accepted!._id, { series: "890" }));
    const { page } = await f.owner.query(api.nfeIssuanceConsole.voidings, {
      ...mine,
      ...firstPage,
    });
    expect(page).toEqual([expect.objectContaining({ id: accepted!._id, series: "890" })]);
    expect((await issuanceRow(f, refused.id))?.voidingId).toBe(accepted!._id);
  });

  it("faixa: só owner ou admin, só números rejeitados, e cada projeto recebe a sua emissão", async () => {
    const f = await nfeFixture();
    const byKey = await rejected(f, "nfe-r1");
    // O número 2 é de outro projeto (o do painel), pedido por um membro.
    const byConsole = await f.owner.mutation(internal.nfeIssuance.request, {
      ...f.where,
      idempotencyKey: "nfe-r2",
      input: nfeInput({ additionalInfo: "[simular:rejeicao]" }),
    });
    await settle(f, byConsole.issuance.id, byConsole.issuance.operationId);
    const mine = { organizationId: f.where.organizationId, companyId: f.where.companyId };
    const range = { series: "1", first: 1, last: 2 };
    const operator = await person(f.t, f.where.organizationId, "operator", {
      companyId: f.where.companyId,
    });
    const asOperator = operator.mutation(api.nfeIssuanceConsole.voidNumbers, {
      ...mine,
      idempotencyKey: "faixa-op",
      justification: "Faixa rejeitada pelo autorizador",
      target: range,
    });
    expect(await code(asOperator)).toBe("SCOPE_DENIED");
    expect(
      await code(
        f.owner.mutation(api.nfeIssuanceConsole.voidNumbers, {
          ...mine,
          idempotencyKey: "faixa-3",
          justification: "Faixa rejeitada pelo autorizador",
          target: { series: "1", first: 1, last: 3 },
        }),
      ),
    ).toBe("NFE_VOIDING_NUMBER_UNKNOWN");
    expect(
      await code(
        f.owner.mutation(api.nfeIssuanceConsole.voidNumbers, {
          ...mine,
          idempotencyKey: "faixa-grande",
          justification: "Faixa rejeitada pelo autorizador",
          target: { series: "1", first: 1, last: 21 },
        }),
      ),
    ).toBe("NFE_VOIDING_RANGE_TOO_LARGE");
    const accepted = await f.owner.mutation(api.nfeIssuanceConsole.voidNumbers, {
      ...mine,
      idempotencyKey: "faixa-ok",
      justification: "Faixa rejeitada pelo autorizador",
      target: range,
    });
    const {
      page: [listed],
    } = await f.owner.query(api.nfeIssuanceConsole.voidings, { ...mine, ...firstPage });
    expect(listed).toMatchObject({
      id: accepted.voidingId,
      first: 1,
      last: 2,
      state: "processing",
    });
    await drive(f.t, listed!.operationId as Id<"operations">, 8);
    const {
      page: [registered],
    } = await f.owner.query(api.nfeIssuanceConsole.voidings, { ...mine, ...firstPage });
    expect(registered).toMatchObject({ state: "registered", protocol: { status: "102" } });
    expect(registered!.artifacts.map((a) => a.kind).sort()).toEqual(["void-proc", "void-request"]);
    // A faixa cobre outro projeto: a emissão da chave não lista nem baixa os XML dela.
    const keyView = await nfeView(f, byKey.id);
    expect(keyView.state).toBe("voided");
    expect(keyView.artifacts.map((a) => a.kind)).toEqual(["nfe"]);
    for (const artifact of registered!.artifacts)
      expect(
        await code(
          f.t.mutation(internal.nfeIssuanceRest.artifact, {
            keyHash: f.keyHash,
            environment: "sandbox",
            company: f.scope.companyId,
            issuanceId: byKey.id,
            artifactId: artifact.id,
          }),
        ),
      ).toBe("NOT_FOUND");
    expect(
      (
        await f.owner.query(api.nfeIssuanceConsole.detail, {
          ...mine,
          issuanceId: byConsole.issuance.id,
        })
      ).state,
    ).toBe("voided");
    // Nem o painel baixa os XML da faixa pela emissão, de um projeto ou do outro.
    for (const artifact of registered!.artifacts)
      for (const issuanceId of [byKey.id, byConsole.issuance.id])
        expect(await code(panelTicket(f, issuanceId, artifact.id))).toBe("NOT_FOUND");
    // Pela inutilização, o painel baixa cada um (#1255).
    for (const artifact of registered!.artifacts) {
      const { token } = await f.owner.mutation(api.nfeIssuanceConsole.voidingTicket, {
        ...mine,
        voidingId: registered!.id,
        artifactId: artifact.id,
      });
      expect(await redeem(f, token)).toBe(artifact.sha256);
    }
    // Cada projeto recebe só o aviso da própria emissão.
    const voided = (await webhookTypes(f)).filter((type) => type.startsWith("nfe_issuance.voided"));
    expect(voided.sort()).toEqual(
      [
        `nfe_issuance.voided@${f.scope.projectId}`,
        `nfe_issuance.voided@${f.where.projectId}`,
      ].sort(),
    );
    // A chave não pede faixa, nem inutiliza a emissão de outro projeto.
    const other = await rejected(f, "nfe-r3");
    expect(
      await code(
        f.t.mutation(internal.nfeEvents.voidNumbers, {
          ...f.keyWhere,
          keyHash: f.keyHash,
          idempotencyKey: "faixa-chave",
          series: "1",
          first: 3,
          last: 3,
          justification: "Faixa rejeitada pelo autorizador",
        }),
      ),
    ).toBe("SCOPE_DENIED");
    expect(await code(voidAsKey(f, byConsole.issuance.id, "v-outro"))).toBe("NOT_FOUND");
    expect(await code(cancelAsKey(f, byConsole.issuance.id, "c-outro"))).toBe("NOT_FOUND");
    expect((await voidAsKey(f, other.id, "v-proprio")).voiding.first).toBe(3);
  });
});

describe("permissões e isolamento", () => {
  it("escopo, papel, membership, chave revogada, outra organização e produção", async () => {
    const t = platformTest();
    const f = await nfeFixture(t);
    const done = await authorized(f);
    const refused = await rejected(f, "nfe-rej");
    const scopes = (await f.t.run((ctx) => ctx.db.get("apiKeys", f.scope.keyId)))!.scopes;
    await f.t.run((ctx) =>
      ctx.db.patch("apiKeys", f.scope.keyId, { scopes: scopes.filter((s) => s !== "nfe:cancel") }),
    );
    expect(await code(cancelAsKey(f, done.id, "c-escopo"))).toBe("SCOPE_DENIED");
    expect(await code(voidAsKey(f, refused.id, "v-escopo"))).toBe("SCOPE_DENIED");
    // Só com nfe:cancel, sem nfe:issue, a chave cancela e o documento recebe o evento.
    await f.t.run((ctx) =>
      ctx.db.patch("apiKeys", f.scope.keyId, {
        scopes: scopes.filter((s) => s !== "nfe:issue"),
      }),
    );
    const view = await cancelled(f, done.id, "c-so-cancel");
    expect(view.state).toBe("cancelled");
    expect(await situationOf(f, done.documentId!)).toBe("cancelled");
    await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { revokedAt: Date.now() }));
    expect(await code(voidAsKey(f, refused.id, "v-revogada"))).toBe("INVALID_API_KEY");

    const mine = { organizationId: f.where.organizationId, companyId: f.where.companyId };
    const viewer = await person(t, f.where.organizationId, "viewer", {
      companyId: f.where.companyId,
    });
    expect(
      await code(
        viewer.mutation(api.nfeIssuanceConsole.voidNumbers, {
          ...mine,
          idempotencyKey: "v-viewer",
          justification: "Numero rejeitado pelo autorizador",
          target: { issuanceId: refused.id },
        }),
      ),
    ).toBe("SCOPE_DENIED");
    const { client: stranger } = await signedIn(t);
    expect(
      await code(
        stranger.mutation(api.nfeIssuanceConsole.voidNumbers, {
          ...mine,
          idempotencyKey: "v-estranho",
          justification: "Numero rejeitado pelo autorizador",
          target: { issuanceId: refused.id },
        }),
      ),
    ).toBe("ACCESS_DENIED");
    // Outra organização não alcança a emissão, nem pelos ids da própria.
    const other = await nfeFixture(t);
    expect(await code(cancelAsKey(other, done.id, "c-outra"))).toBe("NOT_FOUND");
    expect(await code(voidAsKey(other, refused.id, "v-outra"))).toBe("NOT_FOUND");
    const theirs = { organizationId: other.where.organizationId, companyId: other.where.companyId };
    expect(
      await code(
        other.owner.mutation(api.nfeIssuanceConsole.voidNumbers, {
          ...theirs,
          idempotencyKey: "v-outra-faixa",
          justification: "Numero rejeitado pelo autorizador",
          target: { series: "1", first: 2, last: 2 },
        }),
      ),
    ).toBe("NFE_VOIDING_NUMBER_UNKNOWN");
    expect(
      await other.owner.query(api.nfeIssuanceConsole.voidings, { ...theirs, ...firstPage }),
    ).toEqual({ page: [], nextCursor: null });
    // Um operador sem a concessão da empresa não lê nada dela.
    const operator = await person(t, f.where.organizationId, "operator");
    expect(
      await code(operator.query(api.nfeIssuanceConsole.voidings, { ...mine, ...firstPage })),
    ).toBe("NOT_FOUND");
    // Produção recusa antes de olhar a emissão.
    expect(
      await code(
        f.owner.mutation(internal.nfeEvents.cancel, {
          ...f.where,
          environment: "production",
          idempotencyKey: "c-prod",
          issuanceId: done.id,
          justification: JUSTIFICATION,
        }),
      ),
    ).toBe("NFE_ISSUANCE_PRODUCTION_UNAVAILABLE");
    expect((await issuanceRow(f, refused.id))?.voidingId).toBeUndefined();
  });

  it("a lista de inutilizações segue a leitura fiscal das emissões (#1150)", async () => {
    const t = platformTest();
    const f = await nfeFixture(t);
    const refused = await rejected(f, "nfe-lista");
    const { voiding } = await voidAsKey(f, refused.id, "v-lista");
    const mine = { organizationId: f.where.organizationId, companyId: f.where.companyId };
    const other = await nfeFixture(t);
    const theirs = { organizationId: other.where.organizationId, companyId: other.where.companyId };
    const member = (role: "owner" | "admin" | "operator" | "viewer" | "developer") =>
      person(t, mine.organizationId, role, { companyId: mine.companyId });
    const read = (client: Awaited<ReturnType<typeof member>>, scope: typeof mine) =>
      client.query(api.nfeIssuanceConsole.voidings, { ...scope, ...firstPage });
    // O desenvolvedor com a concessão recebe a recusa da lista de emissões.
    const developer = await member("developer");
    const page = { ...mine, cursor: null, limit: 10 };
    expect(await code(developer.query(api.nfeIssuanceConsole.list, page))).toBe("SCOPE_DENIED");
    expect(await code(read(developer, mine))).toBe("SCOPE_DENIED");
    for (const role of ["owner", "admin", "operator", "viewer"] as const) {
      const reader = await member(role);
      expect((await read(reader, mine)).page.map((row) => row.id)).toEqual([voiding.id]);
      // Nem outra organização, nem a empresa dela pela própria.
      expect(await code(read(reader, theirs))).toBe("ACCESS_DENIED");
      expect(await code(read(reader, { ...mine, companyId: theirs.companyId }))).toBe("NOT_FOUND");
    }
    // Sem a concessão da empresa, o papel de leitura não basta.
    const viewer = await person(t, mine.organizationId, "viewer");
    expect(await code(read(viewer, mine))).toBe("NOT_FOUND");
    expect(await code(t.query(api.nfeIssuanceConsole.voidings, { ...mine, ...firstPage }))).toBe(
      "UNAUTHENTICATED",
    );
  });

  it("o XML da inutilização baixa para quem lê a lista, só da própria inutilização e empresa (#1255)", async () => {
    const t = platformTest();
    const f = await nfeFixture(t);
    const mine = { organizationId: f.where.organizationId, companyId: f.where.companyId };
    const voided = async (g: NfeFixture, key: string) => {
      const refused = await rejected(g, key);
      const { voiding } = await voidAsKey(g, refused.id, `v-${key}`);
      await drive(g.t, voiding.operationId as Id<"operations">, 8);
      const { page } = await g.owner.query(api.nfeIssuanceConsole.voidings, {
        organizationId: g.where.organizationId,
        companyId: g.where.companyId,
        ...firstPage,
      });
      return page[0]!;
    };
    const first = await voided(f, "x1");
    const second = await voided(f, "x2");
    const other = await nfeFixture(t);
    const theirs = { organizationId: other.where.organizationId, companyId: other.where.companyId };
    const foreign = await voided(other, "x3");
    type Client = Pick<NfeFixture["owner"], "mutation">;
    const ticket = (client: Client, scope: typeof mine, voidingId: string, artifactId: string) =>
      client.mutation(api.nfeIssuanceConsole.voidingTicket, { ...scope, voidingId, artifactId });
    const xml = first.artifacts[0]!;
    const member = (role: "admin" | "operator" | "viewer" | "developer") =>
      person(t, mine.organizationId, role, { companyId: mine.companyId });
    for (const role of ["admin", "operator", "viewer"] as const) {
      const { token } = await ticket(await member(role), mine, first.id, xml.id);
      expect(await redeem(f, token), role).toBe(xml.sha256);
    }
    expect(await code(ticket(await member("developer"), mine, first.id, xml.id))).toBe(
      "SCOPE_DENIED",
    );
    expect(await code(ticket(t, mine, first.id, xml.id))).toBe("UNAUTHENTICATED");
    const stray = await person(t, mine.organizationId, "viewer");
    expect(await code(ticket(stray, mine, first.id, xml.id))).toBe("NOT_FOUND");
    // O XML de outra inutilização, e os ids de outra organização, pelos dois lados.
    expect(await code(ticket(f.owner, mine, second.id, xml.id))).toBe("NOT_FOUND");
    expect(await code(ticket(f.owner, mine, foreign.id, foreign.artifacts[0]!.id))).toBe(
      "NOT_FOUND",
    );
    expect(await code(ticket(other.owner, theirs, first.id, xml.id))).toBe("NOT_FOUND");
    expect(await code(ticket(other.owner, mine, first.id, xml.id))).toBe("ACCESS_DENIED");
    // O acesso é conferido de novo na entrega: a concessão retirada invalida o ticket.
    const viewer = await member("viewer");
    const { token } = await ticket(viewer, mine, first.id, xml.id);
    await t.run(async (ctx) => {
      const [download] = await ctx.db.query("documentDownloads").order("desc").take(1);
      for (const grant of await ctx.db.query("companyGrants").collect())
        if (grant.membershipId === download!.membershipId)
          await ctx.db.delete("companyGrants", grant._id);
    });
    expect((await requestDownload(f, token)).status).toBe(404);
  });

  it("a página da lista recusa limite fora de 1 a 50 e cursor de outra empresa", async () => {
    const t = platformTest();
    const f = await nfeFixture(t);
    const other = await nfeFixture(t);
    for (const [g, key] of [
      [f, "p1"],
      [f, "p2"],
      [other, "p3"],
    ] as const)
      await voidAsKey(g, (await rejected(g, key)).id, `v-${key}`);
    const read = (g: NfeFixture, cursor: string | null, limit: number) =>
      g.owner.query(api.nfeIssuanceConsole.voidings, {
        organizationId: g.where.organizationId,
        companyId: g.where.companyId,
        cursor,
        limit,
      });
    for (const limit of [0, 51, 1.5])
      expect(await code(read(f, null, limit))).toBe("INVALID_PAGINATION");
    const { nextCursor } = await read(f, null, 1);
    expect((await read(f, nextCursor, 1)).page.map((row) => row.first)).toEqual([1]);
    expect(await code(read(other, nextCursor, 1))).toBe("INVALID_CURSOR");
    expect(await code(read(f, tampered(nextCursor!), 1))).toBe("INVALID_CURSOR");
  });

  it("o membro cancela a emissão de um projeto; o aviso vai ao projeto dela", async () => {
    const f = await nfeFixture();
    const done = await authorized(f);
    const mine = { organizationId: f.where.organizationId, companyId: f.where.companyId };
    const accepted = await f.owner.mutation(api.nfeIssuanceConsole.cancel, {
      ...mine,
      idempotencyKey: "painel-cancel",
      issuanceId: done.id,
      justification: JUSTIFICATION,
    });
    const view = await nfeView(f, accepted.issuanceId);
    await settle(f, done.id, view.cancellations[0]!.operationId);
    expect((await nfeView(f, done.id)).state).toBe("cancelled");
    expect((await webhookTypes(f)).at(-1)).toBe(`nfe_issuance.cancelled@${f.scope.projectId}`);
  });
});

describe("homologação da SEFAZ (#594)", () => {
  it("a emissão simulada segue cancelável com a empresa na lista; a da homologação exige o A1 e a lista", async () => {
    const f = await nfeFixture();
    const done = await authorized(f);
    const refused = await rejected(f, "nfe-rej");
    const other = await authorized(f, "nfe-outra");
    const envBefore = { ...process.env };
    vi.stubEnv("FNFE_NFE_SANDBOX_TRANSPORT", "sefaz-homologacao");
    vi.stubEnv("FNFE_NFE_HOMOLOGATION_COMPANIES", f.scope.companyId);
    try {
      // O simulado nunca sai da plataforma: entrar na lista não trava os pedidos simulados.
      expect((await cancelled(f, done.id, "c-lista")).state).toBe("cancelled");
      // Uma emissão decidida na homologação sai pela homologação, com o A1 da empresa: sem ele,
      // nada é aceito. O envio está em nfeEventsHomologation.test.ts.
      for (const id of [refused.id, other.id])
        await f.t.run((ctx) =>
          ctx.db.patch("nfeIssuances", id as Id<"nfeIssuances">, {
            transport: "sefaz-homologacao",
          }),
        );
      expect(await code(voidAsKey(f, refused.id, "v-homolog"))).toBe("CERTIFICATE_UNAVAILABLE");
      expect(await code(cancelAsKey(f, other.id, "c-homolog"))).toBe("CERTIFICATE_UNAVAILABLE");
      // Fora da lista, o transporte da emissão não é mais servido.
      vi.stubEnv("FNFE_NFE_HOMOLOGATION_COMPANIES", "");
      expect(await code(voidAsKey(f, refused.id, "v-fora"))).toBe(
        "NFE_EVENT_TRANSPORT_UNAVAILABLE",
      );
      expect(await code(cancelAsKey(f, other.id, "c-fora"))).toBe(
        "NFE_EVENT_TRANSPORT_UNAVAILABLE",
      );
    } finally {
      vi.stubEnv("FNFE_NFE_SANDBOX_TRANSPORT", envBefore.FNFE_NFE_SANDBOX_TRANSPORT);
      vi.stubEnv("FNFE_NFE_HOMOLOGATION_COMPANIES", envBefore.FNFE_NFE_HOMOLOGATION_COMPANIES);
    }
  });
});

describe("REST", () => {
  const call = (f: NfeFixture, path: string, key: string, body: unknown) =>
    f.t.fetch(path, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${f.secret}`,
        "X-Environment": "sandbox",
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify(body),
    });

  it("POST cancellation e voiding respondem 202 com a emissão", async () => {
    const f = await nfeFixture();
    const done = await authorized(f);
    const cancel = await call(f, `/v1/nfe-issuances/${done.id}/cancellation`, "rest-c", {
      companyId: f.scope.companyId,
      justification: JUSTIFICATION,
    });
    expect(cancel.status).toBe(202);
    const body = (await cancel.json()) as {
      data: { reused: boolean; issuance: { cancellations: Array<{ state: string }> } };
    };
    expect(body.data.issuance.cancellations[0]?.state).toBe("processing");
    const view = await settle(
      f,
      done.id,
      (await nfeView(f, done.id)).cancellations[0]!.operationId,
    );
    // Cada XML listado baixa pela mesma rota, inclusive o procEventoNFe do acervo.
    for (const artifact of view.artifacts) {
      const download = await f.t.fetch(
        `/v1/nfe-issuances/${done.id}/artifacts/${artifact.id}?companyId=${f.scope.companyId}`,
        { headers: { Authorization: `Bearer ${f.secret}`, "X-Environment": "sandbox" } },
      );
      expect(download.status, artifact.kind).toBe(200);
      const xml = await download.text();
      if (artifact.kind === "cancel-proc") expect(xml).toContain("<procEventoNFe");
    }
    const refused = await rejected(f, "nfe-rej");
    const voiding = await call(f, `/v1/nfe-issuances/${refused.id}/voiding`, "rest-v", {
      companyId: f.scope.companyId,
      justification: "Numero rejeitado pelo autorizador",
    });
    expect(voiding.status).toBe(202);
    expect(
      ((await voiding.json()) as { data: { issuance: { voiding: { state: string } } } }).data
        .issuance.voiding.state,
    ).toBe("processing");
    const late = await call(f, `/v1/nfe-issuances/${refused.id}/cancellation`, "rest-c2", {
      companyId: f.scope.companyId,
      justification: JUSTIFICATION,
    });
    expect(late.status).toBe(409);
    expect(((await late.json()) as { error: { code: string } }).error.code).toBe(
      "NFE_ISSUANCE_NOT_CANCELLABLE",
    );
  });
});
