/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { eventReplyXml, voidingReplyXml } from "@freecorps/fiscal-nfe/issuance";
import { api, internal } from "./_generated/api";
import { sha256Hex } from "./lib/sha256";
import type { WithoutSystemFields } from "convex/server";
import type { Doc, Id } from "./_generated/dataModel";
import { listConsoleNfeIssuances, listNfeVoidings } from "./nfeIssuanceConsole";
import { person, usePlatformEnvironment } from "../../tests/helpers/platform";
import { tampered } from "../../tests/helpers/pageCursors";
import { nfeFixture } from "../../tests/helpers/nfeIssuance";
import { claimOperation, code, drive } from "../../tests/helpers/issuance";
import { nfeRequest, nfeView, type NfeFixture } from "../../tests/helpers/nfeIssuance";
import {
  NS,
  ORIGIN,
  audits,
  authorized as authorizedReply,
  found,
  homologationFixture,
  operating,
  protocol,
  ret,
  sefaz,
  services,
  soap,
  type Sent,
} from "../../tests/helpers/nfeSefaz";
import { NFE_AUTHORITY_ROOTS } from "./lib/nfeIssuanceTrust";

/**
 * Cancelamento 110111 e inutilização da NF-e 55 na homologação da SEFAZ-SP (#595, ADR 0016 §6 e
 * §7), com transporte controlado (`tests/helpers/nfeSefaz.ts`), A1 sintético e CNPJ fictício.
 * Nada aqui chega ao fisco: nada aqui prova cancelamento ou inutilização em homologação.
 */
const NOW = Date.UTC(2026, 11, 10, 12);
usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3259",
  secret: "synthetic-nfe-events-homologation",
  now: NOW,
});
afterEach(() => vi.restoreAllMocks());

const JUSTIFICATION = "Pedido cancelado pelo comprador";
const EVENT_PROTOCOL = "135260000000009";

const eventOf = (body: string) => /<evento [\s\S]*<\/evento>/.exec(body)![0];
const digestOf = (xml: string) => /<DigestValue>([^<]+)<\/DigestValue>/.exec(xml)![1]!;
const retEvento = (key: string, status: string) =>
  eventReplyXml({
    environment: "2",
    appVersion: "SP_EVENTOS_PL_100",
    accessKey: key,
    type: "110111",
    sequence: 1,
    status,
    reason: `Motivo ${status}`,
    registeredAt: "2026-12-10T09:10:00-03:00",
    protocol: status === "135" ? EVENT_PROTOCOL : null,
  });
const retEnvEvento = (status: string, inner = "") =>
  soap(
    `<retEnvEvento xmlns="${NS}" versao="1.00"><idLote>1</idLote><tpAmb>2</tpAmb><verAplic>SP</verAplic><cOrgao>35</cOrgao><cStat>${status}</cStat><xMotivo>m</xMotivo>${inner}</retEnvEvento>`,
  );
/** `retConsSitNFe` of the key: 101 with the registered event, or 100 with nothing more. */
const consultWith = (key: string, authDigest: string, event: string | null) =>
  event
    ? ret(
        "retConsSitNFe",
        "101",
        `<chNFe>${key}</chNFe>${protocol(key, authDigest)}<procEventoNFe versao="1.00">${event.replace(/ xmlns="[^"]+"/, "")}${retEvento(key, "135").replace(/ xmlns="[^"]+"/, "")}</procEventoNFe>`,
      )
    : found(key, authDigest);
/** `retInutNFe` for the range of the request in `body`. */
const retInut = (body: string, status: string) => {
  const field = (name: string) => new RegExp(`<${name}>([^<]+)</${name}>`).exec(body)![1]!;
  return soap(
    voidingReplyXml({
      environment: "2",
      appVersion: "SP_NFE_PL009_V4",
      status,
      reason: `Motivo ${status}`,
      state: field("cUF"),
      year: field("ano"),
      cnpj: field("CNPJ"),
      series: field("serie"),
      first: Number(field("nNFIni")),
      last: Number(field("nNFFin")),
      receivedAt: "2026-12-10T09:20:00-03:00",
      protocol: status === "102" || status === "563" ? "135260000000077" : null,
    }),
  );
};

type Routes = {
  authorize?: (sent: Sent, digest: string) => string;
  event?: (sent: Sent, n: number) => string | Error;
  consult?: (sent: Sent, n: number) => string | Error;
  voiding?: (sent: Sent, n: number) => string | Error;
};
/** The authority with one handler per service; the status check always answers 107. */
function authority(routes: Routes) {
  const count = { event: 0, consult: 0, voiding: 0 };
  return sefaz((sent, state) => {
    switch (sent.service) {
      case "nfeautorizacao4":
        return (routes.authorize ?? ((s, d) => authorizedReply(s.key!, d)))(sent, state.digest!);
      case "nferecepcaoevento4":
        return routes.event!(sent, ++count.event);
      case "nfeconsultaprotocolo4":
        return routes.consult!(sent, ++count.consult);
      case "nfeinutilizacao4":
        return routes.voiding!(sent, ++count.voiding);
      default:
        return operating(sent)!;
    }
  });
}

async function issued(f: NfeFixture, key: string) {
  const accepted = await nfeRequest(f, key);
  await drive(f.t, accepted.issuance.operationId as Id<"operations">, 6);
  const row = await f.t.run((ctx) =>
    ctx.db.get("nfeIssuances", accepted.issuance.id as Id<"nfeIssuances">),
  );
  if (row?.documentArtifactId) {
    const artifact = await f.t.run((ctx) =>
      ctx.db.get("documentArtifacts", row.documentArtifactId!),
    );
    if (artifact?.processingOperationId) await drive(f.t, artifact.processingOperationId, 6);
  }
  return nfeView(f, accepted.issuance.id);
}
const cancelAsKey = (f: NfeFixture, issuanceId: string, key: string) =>
  f.t.mutation(internal.nfeEvents.cancel, {
    ...f.keyWhere,
    keyHash: f.keyHash,
    idempotencyKey: key,
    issuanceId,
    justification: JUSTIFICATION,
  });
const voidAsKey = (f: NfeFixture, issuanceId: string, key: string) =>
  f.t.mutation(internal.nfeEvents.voidNumbers, {
    ...f.keyWhere,
    keyHash: f.keyHash,
    idempotencyKey: key,
    issuanceId,
    justification: "Numero rejeitado pelo autorizador",
  });
/** Requests the cancellation and runs it, and the document's processing of the event. */
async function cancelled(f: NfeFixture, issuanceId: string, key = "cancel", steps = 6) {
  const accepted = await cancelAsKey(f, issuanceId, key);
  const operationId = accepted.issuance.cancellations[0]!.operationId as Id<"operations">;
  const op = await drive(f.t, operationId, steps);
  const row = await f.t.run(async (ctx) =>
    (await ctx.db.query("nfeCancellations").collect()).find((c) => c.operationId === operationId),
  );
  if (row?.documentArtifactId) {
    const artifact = await f.t.run((ctx) =>
      ctx.db.get("documentArtifacts", row.documentArtifactId!),
    );
    if (artifact?.processingOperationId) await drive(f.t, artifact.processingOperationId, 6);
  }
  return { op, view: await nfeView(f, issuanceId), cancellation: row! };
}
const eventSends = (sent: Sent[]) => sent.filter((s) => s.service === "nferecepcaoevento4");
const after = (sent: Sent[], from: number) => services(sent.slice(from));

describe("cancelamento na homologação da SEFAZ", () => {
  it("assina com o A1, envia só à origem fixa, guarda o procEventoNFe e cancela o documento", async () => {
    const f = await homologationFixture();
    const network = authority({
      event: (sent) => retEnvEvento("128", retEvento(sent.key!, "135")),
    });
    const done = await issued(f, "autorizada");
    expect(done).toMatchObject({ state: "authorized", transport: "sefaz-homologacao" });
    const sentBefore = network.sent.length;
    const { view, cancellation } = await cancelled(f, done.id);
    expect(view.state).toBe("cancelled");
    expect(cancellation).toMatchObject({
      state: "registered",
      recoveredByConsult: false,
      protocol: { status: "135", number: EVENT_PROTOCOL },
    });
    expect(after(network.sent, sentBefore)).toEqual(["statusservico", "recepcaoevento"]);
    for (const call of network.spy.mock.calls) {
      expect(call[0].allowedOrigins).toEqual([ORIGIN]);
      expect(call[0].url.startsWith(`${ORIGIN}/ws/`)).toBe(true);
      expect(call[0].ca).toBe(NFE_AUTHORITY_ROOTS["icp-brasil-v10"]);
    }
    const sent = eventSends(network.sent)[0]!.body;
    expect(sent).toContain("<tpAmb>2</tpAmb>");
    expect(sent).toContain(`<chNFe>${done.accessKey}</chNFe>`);
    // O procEventoNFe é evidência restrita guardada com a emissão e original do acervo.
    const original = await f.t.run(async (ctx) => {
      const artifact = (await ctx.db.get("documentArtifacts", cancellation.documentArtifactId!))!;
      return (await ctx.storage.get(artifact.storageId!))!.text();
    });
    expect(original).toContain(eventOf(sent).replace(/ xmlns="[^"]+"/, ""));
    expect(original).toContain(`<nProt>${EVENT_PROTOCOL}</nProt>`);
    // O documento publicado passa a cancelado pelo mesmo redutor de um evento importado.
    const id = done.documentId as Id<"fiscalDocuments">;
    const before = (await f.t.run((ctx) => ctx.db.get("fiscalDocuments", id)))!;
    await f.t.action(internal.documentProjectionWorker.rebuild, {
      documentId: id,
      generation: before.projectionGeneration!,
    });
    const document = await f.t.run((ctx) => ctx.db.get("fiscalDocuments", id));
    expect(document?.fiscalSituation?.reportedStatus).toBe("cancelled");
    // O cofre abriu o A1 para a emissão e para o cancelamento, e auditou cada um.
    expect(await audits(f)).toEqual(["authorized", "success", "authorized", "success"]);
  });

  it("resposta perdida: a consulta acha o evento com o digest guardado e nada sai de novo", async () => {
    const f = await homologationFixture();
    let auth = "";
    const network = authority({
      authorize: (s, d) => ((auth = d), authorizedReply(s.key!, d)),
      event: () => new Error("CERTIFICATE_TIMEOUT"),
      consult: (s) => consultWith(s.key!, auth, eventOf(eventSends(network.sent)[0]!.body)),
    });
    const done = await issued(f, "perdida");
    const before = network.sent.length;
    const { view, cancellation } = await cancelled(f, done.id);
    expect(view.state).toBe("cancelled");
    expect(cancellation).toMatchObject({ state: "registered", recoveredByConsult: true });
    expect(after(network.sent, before)).toEqual([
      "statusservico",
      "recepcaoevento",
      "consultaprotocolo",
    ]);
  });

  it("envio perdido: a nota ainda autorizada na consulta libera o reenvio dos mesmos bytes", async () => {
    const f = await homologationFixture();
    let auth = "";
    const network = authority({
      authorize: (s, d) => ((auth = d), authorizedReply(s.key!, d)),
      event: (sent, n) =>
        n === 1
          ? new Error("CERTIFICATE_NETWORK_ERROR")
          : retEnvEvento("128", retEvento(sent.key!, "135")),
      consult: (s) => consultWith(s.key!, auth, null),
    });
    const done = await issued(f, "reenvio");
    const { view } = await cancelled(f, done.id);
    expect(view.state).toBe("cancelled");
    const bodies = eventSends(network.sent).map((s) => eventOf(s.body));
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toBe(bodies[0]);
  });

  it("evento de outro digest na consulta nunca registra nem libera reenvio", async () => {
    const f = await homologationFixture();
    let auth = "";
    const network = authority({
      authorize: (s, d) => ((auth = d), authorizedReply(s.key!, d)),
      event: () => new Error("CERTIFICATE_TIMEOUT"),
      consult: (s) => {
        const event = eventOf(eventSends(network.sent)[0]!.body);
        return consultWith(s.key!, auth, event.replace(digestOf(event), "b3V0cm8gZXZlbnRv"));
      },
    });
    const done = await issued(f, "outro-digest");
    const { op, view, cancellation } = await cancelled(f, done.id, "cancel", 4);
    expect(view.state).toBe("authorized");
    expect(cancellation.state).toBe("processing");
    expect(op.code).toBe("NFE_EVENT_MISMATCH");
    expect(eventSends(network.sent)).toHaveLength(1);
  });

  it("rejeição num reenvio reconsulta: o evento achado registra; ausente, a rejeição vale", async () => {
    // O primeiro envio chegou e registrou; o reenvio volta 580 porque a nota já está cancelada.
    const f = await homologationFixture();
    let auth = "";
    let registered = false;
    const network = authority({
      authorize: (s, d) => ((auth = d), authorizedReply(s.key!, d)),
      event: (sent, n) =>
        n === 1
          ? new Error("CERTIFICATE_TIMEOUT")
          : retEnvEvento("128", retEvento(sent.key!, "580")),
      consult: (s, n) => {
        if (n === 1) return consultWith(s.key!, auth, null);
        registered = true;
        return consultWith(s.key!, auth, eventOf(eventSends(network.sent)[0]!.body));
      },
    });
    const done = await issued(f, "rejeicao-achada");
    const first = await cancelled(f, done.id);
    expect(registered).toBe(true);
    expect(first.view.state).toBe("cancelled");
    expect(first.cancellation.recoveredByConsult).toBe(true);

    // Sem nada registrado, a rejeição do reenvio é definitiva e a nota segue autorizada.
    vi.restoreAllMocks();
    const g = await homologationFixture();
    let gAuth = "";
    authority({
      authorize: (s, d) => ((gAuth = d), authorizedReply(s.key!, d)),
      event: (sent, n) =>
        n === 1
          ? new Error("CERTIFICATE_TIMEOUT")
          : retEnvEvento("128", retEvento(sent.key!, "501")),
      consult: (s) => consultWith(s.key!, gAuth, null),
    });
    const other = await issued(g, "rejeicao-ausente");
    const second = await cancelled(g, other.id);
    expect(second.view.state).toBe("authorized");
    expect(second.cancellation).toMatchObject({
      state: "rejected",
      code: "NFE_AUTHORITY_REJECTED",
      rejections: [{ code: "501", message: "Motivo 501" }],
    });
  });

  it("lote recusado no primeiro envio rejeita; 136 e 999 não decidem nada", async () => {
    const f = await homologationFixture();
    authority({ event: () => retEnvEvento("215") });
    const done = await issued(f, "lote");
    const { view, cancellation } = await cancelled(f, done.id);
    expect(view.state).toBe("authorized");
    expect(cancellation).toMatchObject({ state: "rejected", rejections: [{ code: "215" }] });

    vi.restoreAllMocks();
    const g = await homologationFixture();
    let auth = "";
    const network = authority({
      authorize: (s, d) => ((auth = d), authorizedReply(s.key!, d)),
      event: (sent) => retEnvEvento("128", retEvento(sent.key!, "136")),
      consult: (s) => consultWith(s.key!, auth, null),
    });
    const other = await issued(g, "inconclusivo");
    const stuck = await cancelled(g, other.id, "cancel", 1);
    expect(stuck.cancellation.state).toBe("processing");
    expect(stuck.op.code).toBe("NFE_EVENT_INCONCLUSIVE");
    // A próxima tentativa consulta antes de reenviar.
    await drive(g.t, stuck.op._id, 1);
    expect(services(network.sent).slice(-3)).toEqual([
      "consultaprotocolo",
      "statusservico",
      "recepcaoevento",
    ]);
  });

  it("sem lease para o reenvio e a consulta que o segue, a tentativa não reenvia", async () => {
    const f = await homologationFixture();
    let auth = "";
    let consults = 0;
    const network = authority({
      authorize: (s, d) => ((auth = d), authorizedReply(s.key!, d)),
      event: (sent, n) =>
        n === 1
          ? new Error("CERTIFICATE_TIMEOUT")
          : retEnvEvento("128", retEvento(sent.key!, "135")),
      consult: (s) => {
        // A primeira consulta come o lease: o reenvio (status, envio e consulta) já não cabe.
        if (++consults === 1) vi.setSystemTime(Date.now() + 20_000);
        return consultWith(s.key!, auth, null);
      },
    });
    const done = await issued(f, "lease-curto");
    const before = network.sent.length;
    const { view } = await cancelled(f, done.id);
    expect(view.state).toBe("cancelled");
    expect(after(network.sent, before)).toEqual([
      "statusservico",
      "recepcaoevento",
      "consultaprotocolo",
      "consultaprotocolo",
      "statusservico",
      "recepcaoevento",
    ]);
  });

  it("serviço fora de operação: nada é enviado e a espera não gasta tentativa", async () => {
    const f = await homologationFixture();
    let open = true;
    const network = sefaz((sent, state) => {
      if (sent.service === "nfestatusservico4") return ret("retConsStatServ", open ? "107" : "109");
      if (sent.service === "nfeautorizacao4") return authorizedReply(sent.key!, state.digest!);
      return retEnvEvento("128", retEvento(sent.key!, "135"));
    });
    const done = await issued(f, "parado");
    open = false;
    const accepted = await cancelAsKey(f, done.id, "cancel");
    const operationId = accepted.issuance.cancellations[0]!.operationId as Id<"operations">;
    const waiting = await drive(f.t, operationId, 10);
    expect(waiting).toMatchObject({
      state: "retry_wait",
      attempts: 0,
      code: "NFE_AUTHORITY_UNAVAILABLE",
    });
    expect(eventSends(network.sent)).toHaveLength(0);
    open = true;
    await drive(f.t, operationId, 3);
    expect((await nfeView(f, done.id)).state).toBe("cancelled");
  });

  it("empresa retirada da lista: nada sai, nem a consulta, e o cofre nega o A1", async () => {
    const f = await homologationFixture();
    const network = authority({ event: () => new Error("CERTIFICATE_TIMEOUT") });
    const done = await issued(f, "retirada");
    const accepted = await cancelAsKey(f, done.id, "cancel");
    const operationId = accepted.issuance.cancellations[0]!.operationId as Id<"operations">;
    await drive(f.t, operationId, 1);
    const sentBefore = services(network.sent);
    expect(sentBefore.slice(-1)).toEqual(["recepcaoevento"]);
    vi.stubEnv("FNFE_NFE_HOMOLOGATION_COMPANIES", "");
    await drive(f.t, operationId, 3);
    expect(services(network.sent)).toEqual(sentBefore);
    expect((await nfeView(f, done.id)).state).toBe("authorized");
    const token = await claimOperation(f.t, operationId);
    expect(await f.t.mutation(internal.certificateUse.authorize, token)).toBeNull();
    expect((await audits(f)).slice(-1)).toEqual(["denied"]);
  });
});

describe("inutilização na homologação da SEFAZ", () => {
  const rejectedAuthorization = (status: string) => (s: Sent, d: string) =>
    ret("retEnviNFe", "104", protocol(s.key!, d, status));

  it("inutiliza o número rejeitado; guarda o ProcInutNFe e a emissão vira voided", async () => {
    const f = await homologationFixture();
    const network = authority({
      authorize: rejectedAuthorization("225"),
      voiding: (sent) => retInut(sent.body, "102"),
    });
    const refused = await issued(f, "rejeitada");
    expect(refused).toMatchObject({ state: "rejected", transport: "sefaz-homologacao" });
    const before = network.sent.length;
    const accepted = await voidAsKey(f, refused.id, "void");
    await drive(f.t, accepted.voiding.operationId as Id<"operations">, 6);
    const view = await nfeView(f, refused.id);
    expect(view.state).toBe("voided");
    expect(view.voiding).toMatchObject({ state: "registered", protocol: { status: "102" } });
    expect(view.artifacts.map((a) => a.kind).sort()).toEqual(["nfe", "void-proc", "void-request"]);
    expect(after(network.sent, before)).toEqual(["statusservico", "inutilizacao"]);
    const body = network.sent.at(-1)!.body;
    expect(body).toContain("<tpAmb>2</tpAmb><xServ>INUTILIZAR</xServ><cUF>35</cUF>");
    expect(body).toContain("<Signature");
  });

  it("timeout: o reenvio dos mesmos bytes recebe 563 e conclui sem outro efeito", async () => {
    const f = await homologationFixture();
    const network = authority({
      authorize: rejectedAuthorization("225"),
      voiding: (sent, n) =>
        n === 1 ? new Error("CERTIFICATE_TIMEOUT") : retInut(sent.body, "563"),
    });
    const refused = await issued(f, "rejeitada");
    const accepted = await voidAsKey(f, refused.id, "void");
    await drive(f.t, accepted.voiding.operationId as Id<"operations">, 6);
    const view = await nfeView(f, refused.id);
    expect(view.state).toBe("voided");
    const { page: voidings } = await f.owner.query(api.nfeIssuanceConsole.voidings, {
      cursor: null,
      limit: 20,
      organizationId: f.where.organizationId,
      companyId: f.where.companyId,
    });
    expect(voidings[0]).toMatchObject({ duplicate: true, protocol: { status: "563" } });
    const bodies = network.sent.filter((s) => s.service === "nfeinutilizacao4").map((s) => s.body);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toBe(bodies[0]);
  });

  it("rejeição depois de um reenvio e 241 retêm o número; só a rejeição do primeiro envio libera", async () => {
    const held = async (answer: (sent: Sent, n: number) => string | Error, key: string) => {
      vi.restoreAllMocks();
      const f = await homologationFixture();
      authority({ authorize: rejectedAuthorization("225"), voiding: answer });
      const refused = await issued(f, key);
      const accepted = await voidAsKey(f, refused.id, "void");
      const op = await drive(f.t, accepted.voiding.operationId as Id<"operations">, 3);
      const row = await f.t.run((ctx) =>
        ctx.db.get("nfeIssuances", refused.id as Id<"nfeIssuances">),
      );
      return { op, row, view: await nfeView(f, refused.id) };
    };
    const resent = await held(
      (sent, n) => (n === 1 ? new Error("CERTIFICATE_TIMEOUT") : retInut(sent.body, "252")),
      "reenvio",
    );
    expect(resent.op.code).toBe("NFE_VOIDING_REJECTED_AFTER_RESEND");
    expect(resent.view).toMatchObject({ state: "rejected", voiding: { state: "processing" } });
    expect(resent.row?.voidingId).toBeDefined();

    const conflict = await held((sent) => retInut(sent.body, "241"), "conflito");
    expect(conflict.op.code).toBe("NFE_VOIDING_CONFLICT");
    expect(conflict.row?.voidingId).toBeDefined();

    // cStat fora do leiaute no primeiro envio não é rejeição: o número continua retido.
    const malformed = await held((sent) => retInut(sent.body, "102 "), "malformado");
    expect(malformed.op.code).toBe("NFE_VOIDING_REPLY_INVALID");
    expect(malformed.row?.voidingId).toBeDefined();

    const first = await held((sent) => retInut(sent.body, "252"), "primeiro");
    expect(first.op).toMatchObject({ state: "failed", code: "NFE_AUTHORITY_REJECTED" });
    expect(first.view).toMatchObject({ state: "rejected", voiding: null });
    expect(first.row?.voidingId).toBeUndefined();
  });

  it("número que outra NF-e ocupa (539) nunca é inutilizado", async () => {
    const f = await homologationFixture();
    const network = authority({ authorize: rejectedAuthorization("539") });
    const refused = await issued(f, "539");
    expect(refused.rejections).toEqual([{ code: "539", message: "Motivo 539" }]);
    expect(await code(voidAsKey(f, refused.id, "void"))).toBe("NFE_VOIDING_NUMBER_NOT_VOIDABLE");
    expect(network.sent.filter((s) => s.service === "nfeinutilizacao4")).toHaveLength(0);
  });
});

describe("cofre do A1 nos eventos", () => {
  it("abre só para o pedido da operação com a faixa inteira, e nunca para um evento simulado", async () => {
    const f = await homologationFixture();
    authority({
      authorize: (s, d) => ret("retEnviNFe", "104", protocol(s.key!, d, "225")),
      voiding: () => new Error("CERTIFICATE_TIMEOUT"),
    });
    const refused = await issued(f, "rejeitada");
    const accepted = await voidAsKey(f, refused.id, "void");
    const operationId = accepted.voiding.operationId as Id<"operations">;
    // A faixa deixou de cobrir o número: o cofre recusa mesmo com a empresa na lista.
    await f.t.run((ctx) =>
      ctx.db.patch("nfeIssuances", refused.id as Id<"nfeIssuances">, { voidingId: undefined }),
    );
    const token = await claimOperation(f.t, operationId);
    expect(await f.t.mutation(internal.certificateUse.authorize, token)).toBeNull();
    expect((await audits(f)).slice(-1)).toEqual(["denied"]);

    // Um cancelamento do simulado não fixa A1 e o cofre não o abre.
    vi.stubEnv("FNFE_NFE_HOMOLOGATION_COMPANIES", "");
    const simulated = await issued(f, "simulada");
    expect(simulated.transport).toBe("simulated");
    const cancel = await cancelAsKey(f, simulated.id, "cancel-simulado");
    const cancelOp = cancel.issuance.cancellations[0]!.operationId as Id<"operations">;
    const pinned = await f.t.run((ctx) => ctx.db.get("operations", cancelOp));
    expect(pinned?.certificate).toBeUndefined();
    const simulatedToken = await claimOperation(f.t, cancelOp);
    expect(await f.t.mutation(internal.certificateUse.authorize, simulatedToken)).toBeNull();
  });
});

describe("encerramento da retenção por decisão (#919)", () => {
  const rejectedAuthorization = (s: Sent, d: string) =>
    ret("retEnviNFe", "104", protocol(s.key!, d, "225"));
  const EVIDENCE = "Consulta da faixa no portal da SEFAZ-SP em 20/12: nada inutilizado";
  const release = (
    client: NfeFixture["owner"],
    where: { organizationId: Id<"organizations">; companyId: Id<"companies"> },
    target: { voidingId: string } | { cancellationId: string },
    evidence = EVIDENCE,
  ) => client.mutation(api.nfeIssuanceConsole.releaseHold, { ...where, target, evidence });
  const panel = (f: NfeFixture) => ({
    organizationId: f.where.organizationId,
    companyId: f.where.companyId,
  });
  const voidingPage = (f: NfeFixture, cursor: string | null = null, limit = 20) =>
    f.owner.query(api.nfeIssuanceConsole.voidings, { ...panel(f), cursor, limit });
  const voidingsOf = async (f: NfeFixture) => (await voidingPage(f)).page;
  const heldPage = (
    f: NfeFixture,
    cursor: string | null = null,
    limit = 20,
    companyId = f.where.companyId,
  ) =>
    f.owner.query(api.nfeIssuanceConsole.voidings, {
      ...panel(f),
      companyId,
      cursor,
      limit,
      held: true,
    });
  /** `count` copies of a stored voiding, numbered from 501, each as `change` makes it. */
  const copies = (
    f: NfeFixture,
    voidingId: Id<"nfeVoidings">,
    count: number,
    change: (
      row: WithoutSystemFields<Doc<"nfeVoidings">>,
      n: number,
    ) => WithoutSystemFields<Doc<"nfeVoidings">>,
  ) =>
    f.t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db.get("nfeVoidings", voidingId))!;
      for (let n = 1; n <= count; n++)
        await ctx.db.insert("nfeVoidings", change({ ...row, first: 500 + n, last: 500 + n }, n));
    });
  const rowsOf = (f: NfeFixture) =>
    f.t.run(async (ctx) => ({
      audit: (await ctx.db.query("operationalAudit").collect()).filter((r) =>
        r.action.endsWith("released"),
      ),
      webhooks: (await ctx.db.query("outboxEvents").collect()).map((r) => r.type),
      attempts: (await ctx.db.query("operationAttempts").collect()).length,
    }));

  it("241 retido: só proprietário ou administrador encerra, com evidência, uma vez, e o número volta a ser inutilizável", async () => {
    const f = await homologationFixture();
    const network = authority({
      authorize: rejectedAuthorization,
      voiding: (sent) => retInut(sent.body, "241"),
    });
    const refused = await issued(f, "conflito");
    const accepted = await voidAsKey(f, refused.id, "void");
    const operationId = accepted.voiding.operationId as Id<"operations">;
    const voidingId = accepted.voiding.id;

    // Retido e ainda reconciliando: o painel mostra o motivo, mas não encerra.
    const reconciling = await drive(f.t, operationId, 1);
    expect(reconciling.state).toBe("reconciling");
    const [held] = await voidingsOf(f);
    expect(held!.decision).toMatchObject({
      hold: { code: "NFE_VOIDING_CONFLICT", rejections: [{ code: "241", message: "Motivo 241" }] },
      release: null,
      paused: false,
      current: true,
    });
    expect(await code(release(f.owner, panel(f), { voidingId }))).toBe("NFE_HOLD_NOT_PAUSED");

    const paused = await drive(f.t, operationId, 20);
    expect(paused.state).toBe("paused");
    const sends = network.sent.length;
    const earlier = await rowsOf(f);

    // Negados: operador, desenvolvedor e leitor da empresa, outra organização, evidência curta.
    const member = (role: "operator" | "developer" | "viewer" | "admin") =>
      person(f.t, f.where.organizationId, role, { companyId: f.where.companyId });
    for (const role of ["operator", "developer", "viewer"] as const)
      expect(await code(release(await member(role), panel(f), { voidingId })), role).toBe(
        "SCOPE_DENIED",
      );
    const other = await nfeFixture(f.t);
    expect(await code(release(other.owner, panel(other), { voidingId }))).toBe("NOT_FOUND");
    expect(await code(release(other.owner, panel(f), { voidingId }))).toBe("ACCESS_DENIED");
    expect(await code(release(f.owner, panel(f), { voidingId }, "curta"))).toBe(
      "NFE_RELEASE_EVIDENCE_INVALID",
    );
    expect((await f.t.run((ctx) => ctx.db.get("operations", operationId)))!.state).toBe("paused");

    // O administrador encerra; o proprietário repetindo a decisão não gera outro efeito.
    expect(await release(await member("admin"), panel(f), { voidingId })).toEqual({
      reused: false,
    });
    expect(await release(f.owner, panel(f), { voidingId })).toEqual({ reused: true });

    const [closed] = await voidingsOf(f);
    expect(closed).toMatchObject({ state: "rejected", code: "NFE_HOLD_RELEASED" });
    expect(closed!.decision.release).toMatchObject({
      evidence: EVIDENCE,
      heldCode: "NFE_VOIDING_CONFLICT",
    });
    expect(closed!.decision.release!.decidedBy).toEqual(expect.any(String));
    // O XML assinado e as tentativas ficam; nada foi enviado ao autorizador.
    expect(closed!.artifacts.map((a) => a.kind)).toEqual(["void-request"]);
    expect(network.sent.length).toBe(sends);
    const later = await rowsOf(f);
    expect(later.attempts).toBe(earlier.attempts);
    expect(later.audit).toHaveLength(1);
    expect(later.audit[0]).toMatchObject({
      action: "nfe_voiding.released",
      code: "NFE_VOIDING_CONFLICT",
    });
    expect(later.audit[0]!.actor).toMatch(/^user:/);
    expect(later.webhooks.filter((t) => t === "nfe_issuance.voiding_rejected")).toHaveLength(1);
    const op = (await f.t.run((ctx) => ctx.db.get("operations", operationId)))!;
    expect(op).toMatchObject({ state: "failed", code: "NFE_HOLD_RELEASED", uncertain: false });

    // O número está livre: um novo pedido é aceito.
    expect((await nfeView(f, refused.id)).voiding).toBeNull();
    const again = await voidAsKey(f, refused.id, "void-2");
    expect(again.reused).toBe(false);
  });

  it("retida com mais de 50 pedidos mais novos: a lista chega nela, encerra, e o XML baixa antes e depois (#1255)", async () => {
    const f = await homologationFixture();
    authority({
      authorize: rejectedAuthorization,
      voiding: (sent) => retInut(sent.body, "241"),
    });
    const refused = await issued(f, "antiga");
    const { voiding } = await voidAsKey(f, refused.id, "void");
    const paused = await drive(f.t, voiding.operationId as Id<"operations">, 20);
    expect(paused.state).toBe("paused");
    // 59 mais novas: com a retida, três páginas cheias de 20.
    await f.t.run(async (ctx) => {
      const {
        _id,
        _creationTime,
        hold: _hold,
        ...row
      } = (await ctx.db.get("nfeVoidings", voiding.id))!;
      for (let n = 1; n <= 59; n++)
        await ctx.db.insert("nfeVoidings", {
          ...row,
          first: 100 + n,
          last: 100 + n,
          state: "registered",
          createdAt: row.createdAt + n,
        });
    });
    const seen = [];
    let cursor: string | null = null;
    do {
      const batch: Awaited<ReturnType<typeof voidingPage>> = await voidingPage(f, cursor);
      expect(batch.page.length).toBeLessThanOrEqual(20);
      seen.push(...batch.page);
      cursor = batch.nextCursor;
    } while (cursor);
    // Cada uma uma vez, da mais nova à mais antiga, que é a retida.
    expect(seen.map((row) => row.first)).toEqual([
      ...Array.from({ length: 59 }, (_, index) => 159 - index),
      voiding.first,
    ]);
    const held = seen.at(-1)!;
    expect(held.decision).toMatchObject({ hold: { code: "NFE_VOIDING_CONFLICT" }, current: true });
    const [xml] = held.artifacts;
    const download = async () => {
      const { token } = await f.owner.mutation(api.nfeIssuanceConsole.voidingTicket, {
        ...panel(f),
        voidingId: held.id,
        artifactId: xml!.id,
      });
      const response = await f.t.fetch("/v1/document-download", {
        headers: { Origin: "http://localhost:5199", "X-Download-Token": token },
      });
      expect(response.status).toBe(200);
      return sha256Hex(await response.text());
    };
    expect(await download()).toBe(xml!.sha256);
    expect(await release(f.owner, panel(f), { voidingId: held.id })).toEqual({ reused: false });
    // Encerrada, nenhuma emissão aponta mais para ela: o XML só baixa por aqui.
    expect((await nfeView(f, refused.id)).voiding).toBeNull();
    expect(await download()).toBe(xml!.sha256);
  });

  it("retida atrás de mais de uma página: a consulta das retidas a acha, o detalhe a diz, e ela sai depois da decisão (#1281)", async () => {
    const f = await homologationFixture();
    authority({
      authorize: rejectedAuthorization,
      voiding: (sent) => retInut(sent.body, "241"),
    });
    const refused = await issued(f, "antiga");
    const { voiding } = await voidAsKey(f, refused.id, "void");
    const detail = () =>
      f.owner.query(api.nfeIssuanceConsole.detail, { ...panel(f), issuanceId: refused.id });
    // Aceita e ainda sem resposta do autorizador: em andamento, não retida.
    expect((await heldPage(f)).page).toEqual([]);
    expect(await detail()).toMatchObject({
      voiding: { state: "processing", operationState: "queued" },
      voidingHeld: false,
    });

    await drive(f.t, voiding.operationId as Id<"operations">, 20);
    await copies(f, voiding.id, 25, (row, n) => ({
      ...row,
      hold: undefined,
      state: "registered",
      createdAt: row.createdAt + n,
    }));
    expect((await voidingsOf(f)).map((row) => row.id)).not.toContain(voiding.id);
    const held = await heldPage(f);
    expect(held).toMatchObject({ page: [{ id: voiding.id }], nextCursor: null });
    expect(await detail()).toMatchObject({ voidingHeld: true });
    // A REST continua com a mesma forma: a retenção é só do painel.
    const shown = await nfeView(f, refused.id);
    expect(Object.keys(shown)).not.toContain("voidingHeld");
    expect(Object.keys(shown.voiding!)).not.toContain("operationState");

    await release(f.owner, panel(f), { voidingId: voiding.id });
    expect(await heldPage(f)).toEqual({ page: [], nextCursor: null });
    expect(await detail()).toMatchObject({ voiding: null, voidingHeld: false });
  });

  it("só as retidas da própria empresa e do sandbox, por páginas, para quem lê a lista (#1281)", async () => {
    const f = await homologationFixture();
    authority({
      authorize: rejectedAuthorization,
      voiding: (sent) => retInut(sent.body, "241"),
    });
    const refused = await issued(f, "modelo");
    const { voiding } = await voidAsKey(f, refused.id, "void");
    await drive(f.t, voiding.operationId as Id<"operations">, 20);
    // Mais duas retidas desta empresa.
    await copies(f, voiding.id, 2, (row, n) => ({
      ...row,
      hold: { ...row.hold!, at: row.hold!.at + n },
    }));
    // Fora: outra organização, outra empresa, produção, homologada à espera de publicar, encerrada.
    const other = await nfeFixture(f.t);
    const sibling = await f.t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db.get("companies", f.where.companyId))!;
      return ctx.db.insert("companies", { ...row, cnpj: "11444777000161" });
    });
    const outside: Array<Partial<Doc<"nfeVoidings">>> = [
      { organizationId: other.where.organizationId, companyId: other.where.companyId },
      { companyId: sibling },
      { environment: "production" },
      { protocol: { status: "102", number: "1", receivedAt: null, reason: null } },
      { state: "rejected" },
    ];
    await copies(f, voiding.id, outside.length, (row, n) => ({ ...row, ...outside[n - 1] }));

    const first = await heldPage(f, null, 2);
    const last = await heldPage(f, first.nextCursor, 2);
    // A mais recente retenção primeiro.
    expect([...first.page, ...last.page].map((row) => row.first)).toEqual([
      502,
      501,
      voiding.first,
    ]);
    expect(last.nextCursor).toBeNull();
    // O cursor das retidas não continua a lista inteira.
    expect(await code(voidingPage(f, first.nextCursor))).toBe("INVALID_CURSOR");
    expect((await heldPage(other)).page).toHaveLength(1);
    expect((await heldPage(f, null, 20, sibling)).page).toHaveLength(1);

    // O operador lê, mas não decide; sem papel de leitura, sem concessão ou de fora, nada.
    const member = (role: "operator" | "developer") =>
      person(f.t, f.where.organizationId, role, { companyId: f.where.companyId });
    const read = (client: NfeFixture["owner"]) =>
      client.query(api.nfeIssuanceConsole.voidings, {
        ...panel(f),
        cursor: null,
        limit: 20,
        held: true,
      });
    const operator = await member("operator");
    expect((await read(operator)).page).toHaveLength(3);
    expect(await code(release(operator, panel(f), { voidingId: voiding.id }))).toBe("SCOPE_DENIED");
    expect(await code(read(await member("developer")))).toBe("SCOPE_DENIED");
    expect(await code(read(await person(f.t, f.where.organizationId, "operator")))).toBe(
      "NOT_FOUND",
    );
    expect(await code(read(other.owner))).toBe("ACCESS_DENIED");
  });

  it("a consulta das retidas não lê o histórico: 200 pedidos a mais não mudam o que ela lê (#1281)", async () => {
    const f = await homologationFixture();
    authority({
      authorize: rejectedAuthorization,
      voiding: (sent) => retInut(sent.body, "241"),
    });
    const refused = await issued(f, "leituras");
    const { voiding } = await voidAsKey(f, refused.id, "void");
    await drive(f.t, voiding.operationId as Id<"operations">, 20);
    const reads = () =>
      f.owner.run(async (ctx) => {
        const { page } = await listNfeVoidings(ctx, {
          ...panel(f),
          cursor: null,
          limit: 20,
          held: true,
        });
        expect(page).toHaveLength(1);
        return (await ctx.meta.getTransactionMetrics()).documentsRead.used;
      });
    const alone = await reads();
    await copies(f, voiding.id, 200, (row, n) => ({
      ...row,
      // Metade registrada, metade em andamento sem retenção.
      state: n % 2 ? "registered" : "processing",
      hold: undefined,
    }));
    expect(await reads()).toBe(alone);
  });

  it("cancelamento de outro digest: encerrado, a NF-e segue autorizada e aceita um novo pedido", async () => {
    const f = await homologationFixture();
    let auth = "";
    const network = authority({
      authorize: (s, d) => ((auth = d), authorizedReply(s.key!, d)),
      event: () => new Error("CERTIFICATE_TIMEOUT"),
      consult: (s) => {
        const event = eventOf(eventSends(network.sent)[0]!.body);
        return consultWith(s.key!, auth, event.replace(digestOf(event), "b3V0cm8gZXZlbnRv"));
      },
    });
    const done = await issued(f, "outro-digest");
    const { op } = await cancelled(f, done.id, "cancel", 30);
    expect(op).toMatchObject({ state: "paused" });
    const detail = () =>
      f.owner.query(api.nfeIssuanceConsole.detail, { ...panel(f), issuanceId: done.id });
    const held = await detail();
    const cancellationId = held.cancellations[0]!.id;
    expect(held.cancellations[0]).toMatchObject({ operationState: "paused" });
    expect(held.cancellationDecisions).toEqual([
      {
        cancellationId,
        hold: { code: "NFE_EVENT_MISMATCH", rejections: [], at: expect.any(Number) },
        release: null,
        paused: true,
        current: true,
      },
    ]);
    // A REST continua com a mesma forma: a decisão e o estado da operação são só do painel.
    const shown = await nfeView(f, done.id);
    expect(Object.keys(shown)).not.toContain("cancellationDecisions");
    expect(Object.keys(shown.cancellations[0]!)).not.toContain("operationState");

    expect(await release(f.owner, panel(f), { cancellationId })).toEqual({ reused: false });
    expect(await release(f.owner, panel(f), { cancellationId })).toEqual({ reused: true });
    const closed = await detail();
    expect(closed).toMatchObject({ state: "authorized" });
    expect(closed.cancellations[0]).toMatchObject({
      state: "rejected",
      code: "NFE_HOLD_RELEASED",
      operationState: null,
    });
    expect(closed.cancellationDecisions[0]!.release).toMatchObject({
      heldCode: "NFE_EVENT_MISMATCH",
    });
    expect(closed.artifacts.some((a) => a.kind === "cancel-event")).toBe(true);
    const again = await cancelAsKey(f, done.id, "cancel-2");
    expect(again.issuance.cancellations[0]).toMatchObject({ sequence: 2, state: "processing" });
  });

  /** An issuance whose cancellation is held: the consultation found an event of another digest. */
  async function heldCancellation(f: NfeFixture, key: string) {
    let auth = "";
    const network = authority({
      authorize: (s, d) => ((auth = d), authorizedReply(s.key!, d)),
      event: () => new Error("CERTIFICATE_TIMEOUT"),
      consult: (s) => {
        const event = eventOf(eventSends(network.sent)[0]!.body);
        return consultWith(s.key!, auth, event.replace(digestOf(event), "b3V0cm8gZXZlbnRv"));
      },
    });
    const done = await issued(f, key);
    const { op, cancellation } = await cancelled(f, done.id, "cancel", 30);
    expect(op.state).toBe("paused");
    expect(cancellation.hold?.code).toBe("NFE_EVENT_MISMATCH");
    return { issuanceId: done.id as Id<"nfeIssuances">, cancellation };
  }
  type Change<T extends "nfeIssuances" | "nfeCancellations"> = Partial<WithoutSystemFields<Doc<T>>>;
  /** `count` copies of a stored issuance and its cancellation, numbered from 501. */
  const cancellationCopies = (
    f: NfeFixture,
    { issuanceId, cancellation }: Awaited<ReturnType<typeof heldCancellation>>,
    count: number,
    change: (n: number) => {
      issuance?: Change<"nfeIssuances">;
      cancellation?: Change<"nfeCancellations">;
    },
  ) =>
    f.t.run(async (ctx) => {
      const { _id, _creationTime, ...issuance } = (await ctx.db.get("nfeIssuances", issuanceId))!;
      const { _id: _held, _creationTime: _at, ...row } = cancellation;
      for (let n = 1; n <= count; n++) {
        const next = change(n);
        const nfeIssuanceId = await ctx.db.insert("nfeIssuances", {
          ...issuance,
          number: 500 + n,
          ...next.issuance,
        });
        await ctx.db.insert("nfeCancellations", { ...row, nfeIssuanceId, ...next.cancellation });
      }
    });
  const issuancePage = (
    f: NfeFixture,
    state?: "cancellation_held",
    { cursor = null, limit = 20, companyId = f.where.companyId } = {} as {
      cursor?: string | null;
      limit?: number;
      companyId?: Id<"companies">;
    },
  ) =>
    f.owner.query(api.nfeIssuanceConsole.list, {
      ...panel(f),
      companyId,
      cursor,
      limit,
      ...(state ? { state } : {}),
    });

  it("cancelamento retido numa nota fora da primeira página: a consulta dos retidos a acha, e ela sai depois da decisão (#1307)", async () => {
    const f = await homologationFixture();
    const held = await heldCancellation(f, "antiga");
    await cancellationCopies(f, held, 25, (n) => ({
      issuance: { createdAt: Date.now() + n },
      cancellation: { state: "registered", hold: undefined },
    }));
    expect((await issuancePage(f)).page.map((row) => row.id)).not.toContain(held.issuanceId);
    // A nota segue autorizada: o retido é o pedido.
    expect(await issuancePage(f, "cancellation_held")).toMatchObject({
      page: [{ id: held.issuanceId, state: "authorized" }],
      nextCursor: null,
    });

    await release(f.owner, panel(f), { cancellationId: held.cancellation._id });
    expect(await issuancePage(f, "cancellation_held")).toEqual({ page: [], nextCursor: null });
  });

  it("só os cancelamentos retidos da própria empresa e do sandbox, por páginas, para quem lê a lista (#1307)", async () => {
    const f = await homologationFixture();
    const held = await heldCancellation(f, "modelo");
    const hold = held.cancellation.hold!;
    await cancellationCopies(f, held, 2, (n) => ({
      cancellation: { hold: { ...hold, at: hold.at + n } },
    }));
    // Fora: outra organização, outra empresa, produção, registrado à espera de publicar, encerrado,
    // e o que ainda está em andamento.
    const other = await nfeFixture(f.t);
    const sibling = await f.t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db.get("companies", f.where.companyId))!;
      return ctx.db.insert("companies", { ...row, cnpj: "11444777000161" });
    });
    const elsewhere = [
      { organizationId: other.where.organizationId, companyId: other.where.companyId },
      { companyId: sibling },
      { environment: "production" as const },
    ];
    const settled: Array<Change<"nfeCancellations">> = [
      { protocol: { status: "135", number: "1", receivedAt: null, reason: null } },
      { state: "rejected" },
      { hold: undefined },
    ];
    await cancellationCopies(f, held, elsewhere.length + settled.length, (n) => {
      const where = elsewhere[n - 1];
      return where
        ? { issuance: where, cancellation: where }
        : { cancellation: settled[n - 1 - elsewhere.length]! };
    });

    const first = await issuancePage(f, "cancellation_held", { limit: 2 });
    const last = await issuancePage(f, "cancellation_held", { limit: 2, cursor: first.nextCursor });
    // A mais recente retenção primeiro.
    const original = await f.t.run((ctx) => ctx.db.get("nfeIssuances", held.issuanceId));
    expect([...first.page, ...last.page].map((row) => row.number)).toEqual([
      502,
      501,
      original!.number,
    ]);
    expect(last.nextCursor).toBeNull();
    // O cursor dos retidos não continua a lista inteira.
    expect(await code(issuancePage(f, undefined, { cursor: first.nextCursor }))).toBe(
      "INVALID_CURSOR",
    );
    const corrupted = tampered(first.nextCursor!);
    expect(await code(issuancePage(f, "cancellation_held", { cursor: corrupted }))).toBe(
      "INVALID_CURSOR",
    );
    expect(await code(issuancePage(f, "cancellation_held", { limit: 51 }))).toBe(
      "INVALID_PAGINATION",
    );
    expect((await issuancePage(other, "cancellation_held")).page).toHaveLength(1);
    expect((await issuancePage(f, "cancellation_held", { companyId: sibling })).page).toHaveLength(
      1,
    );

    // O operador lê, mas não decide; sem papel de leitura, sem concessão ou de fora, nada.
    const read = (client: NfeFixture["owner"]) =>
      client.query(api.nfeIssuanceConsole.list, {
        ...panel(f),
        cursor: null,
        limit: 20,
        state: "cancellation_held",
      });
    const member = (role: "operator" | "developer") =>
      person(f.t, f.where.organizationId, role, { companyId: f.where.companyId });
    const operator = await member("operator");
    expect((await read(operator)).page).toHaveLength(3);
    expect(await code(release(operator, panel(f), { cancellationId: held.cancellation._id }))).toBe(
      "SCOPE_DENIED",
    );
    expect(await code(read(await member("developer")))).toBe("SCOPE_DENIED");
    expect(await code(read(await person(f.t, f.where.organizationId, "operator")))).toBe(
      "NOT_FOUND",
    );
    expect(await code(read(other.owner))).toBe("ACCESS_DENIED");
  });

  it("a consulta dos cancelamentos retidos não lê o histórico (#1307)", async () => {
    const f = await homologationFixture();
    const held = await heldCancellation(f, "leituras");
    const reads = () =>
      f.owner.run(async (ctx) => {
        const { page } = await listConsoleNfeIssuances(ctx, {
          ...panel(f),
          cursor: null,
          limit: 20,
          state: "cancellation_held",
        });
        expect(page).toHaveLength(1);
        return (await ctx.meta.getTransactionMetrics()).documentsRead.used;
      });
    const alone = await reads();
    await cancellationCopies(f, held, 200, (n) => ({
      // Metade registrada, metade em andamento sem retenção.
      cancellation: { state: n % 2 ? "registered" : "processing", hold: undefined },
    }));
    expect(await reads()).toBe(alone);
  });

  it("retenção que a última tentativa não repetiu não se encerra até reconciliar de novo", async () => {
    // 241 na primeira; depois o envio fica sem resposta até a operação pausar.
    const f = await homologationFixture();
    authority({
      authorize: rejectedAuthorization,
      voiding: (sent, n) =>
        n === 1 ? retInut(sent.body, "241") : new Error("CERTIFICATE_TIMEOUT"),
    });
    const refused = await issued(f, "vencida");
    const accepted = await voidAsKey(f, refused.id, "void");
    const paused = await drive(f.t, accepted.voiding.operationId as Id<"operations">, 20);
    expect(paused.state).toBe("paused");
    const [held] = await voidingsOf(f);
    expect(held!.decision).toMatchObject({
      hold: { code: "NFE_VOIDING_CONFLICT" },
      paused: true,
      current: false,
    });
    expect(await code(release(f.owner, panel(f), { voidingId: accepted.voiding.id }))).toBe(
      "NFE_HOLD_STALE",
    );
    expect((await nfeView(f, refused.id)).voiding).toMatchObject({ state: "processing" });
  });

  it("rejeição depois do reenvio guarda a resposta e se encerra; pedido sem retenção não", async () => {
    const f = await homologationFixture();
    authority({
      authorize: rejectedAuthorization,
      voiding: (sent, n) =>
        n === 1 ? new Error("CERTIFICATE_TIMEOUT") : retInut(sent.body, "252"),
    });
    const refused = await issued(f, "reenvio");
    const accepted = await voidAsKey(f, refused.id, "void");
    await drive(f.t, accepted.voiding.operationId as Id<"operations">, 2);
    const [held] = await voidingsOf(f);
    expect(held!.decision.hold).toMatchObject({
      code: "NFE_VOIDING_REJECTED_AFTER_RESEND",
      rejections: [{ code: "252", message: "Motivo 252" }],
    });
    await drive(f.t, accepted.voiding.operationId as Id<"operations">, 20);
    expect(await release(f.owner, panel(f), { voidingId: accepted.voiding.id })).toEqual({
      reused: false,
    });
    expect((await nfeView(f, refused.id)).voiding).toBeNull();

    vi.restoreAllMocks();
    const g = await homologationFixture();
    authority({ authorize: rejectedAuthorization, voiding: (sent) => retInut(sent.body, "102") });
    const other = await issued(g, "homologada");
    const voided = await voidAsKey(g, other.id, "void");
    await drive(g.t, voided.voiding.operationId as Id<"operations">, 6);
    expect(await code(release(g.owner, panel(g), { voidingId: voided.voiding.id }))).toBe(
      "NFE_EVENT_NOT_HELD",
    );
  });
});
