/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { Id } from "./_generated/dataModel";
import { usePlatformEnvironment } from "../../tests/helpers/platform";
import { internal } from "./_generated/api";
import { claimOperation, code, drive, installCertificate } from "../../tests/helpers/issuance";
import {
  nfeFixture,
  nfeInput,
  nfeRequest,
  nfeView,
  type NfeFixture,
} from "../../tests/helpers/nfeIssuance";
import {
  ORIGIN,
  absent,
  audits,
  authorized,
  found,
  homologationFixture,
  openList,
  operating,
  protocol,
  ret,
  sefaz,
  services,
} from "../../tests/helpers/nfeSefaz";
import { controlOperation } from "./operations";
import { LEASE_MS } from "./lib/operationValues";
import { RESEND_REJECTION_CONFIRM_MS, NFE_SEFAZ_TIMEOUTS } from "./lib/nfeIssuanceValues";
import { NFE_AUTHORITY_ROOTS } from "./lib/nfeIssuanceTrust";
import { X509Certificate } from "node:crypto";

/**
 * NF-e 55 in the SEFAZ homologation (#594, ADR 0016 §7), with a controlled transport
 * (`tests/helpers/nfeSefaz.ts`): every mTLS call is answered by the test, the A1 is synthetic and
 * every CNPJ is fictitious. Nothing here reaches a tax authority, so nothing here proves an
 * authorization in the fiscal world.
 */
const NOW = Date.UTC(2026, 11, 10, 12);
usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3259",
  secret: "synthetic-nfe-homologation",
  now: NOW,
});
afterEach(() => vi.restoreAllMocks());

async function settle(f: NfeFixture, issuanceId: string, steps = 6) {
  const first = await nfeView(f, issuanceId);
  await drive(f.t, first.operationId as Id<"operations">, steps);
  const row = await f.t.run((ctx) => ctx.db.get("nfeIssuances", issuanceId as Id<"nfeIssuances">));
  if (row?.documentArtifactId) {
    const artifact = await f.t.run((ctx) =>
      ctx.db.get("documentArtifacts", row.documentArtifactId!),
    );
    if (artifact?.processingOperationId) await drive(f.t, artifact.processingOperationId, steps);
  }
  return nfeView(f, issuanceId);
}
const sequences = (f: NfeFixture) => f.t.run((ctx) => ctx.db.query("nfeSequences").collect());

describe("gate da homologação da SEFAZ", () => {
  it("só as duas variáveis com a empresa na lista abrem; qualquer combinação parcial fica no simulado", async () => {
    const f = await nfeFixture();
    await installCertificate(f as never);
    const company = f.scope.companyId;
    const transportOf = async (key: string) => (await nfeRequest(f, key)).issuance.transport;
    vi.stubEnv("FNFE_NFE_HOMOLOGATION_COMPANIES", company);
    expect(await transportOf("so-lista")).toBe("simulated");
    vi.stubEnv("FNFE_NFE_SANDBOX_TRANSPORT", "homologacao");
    expect(await transportOf("valor-errado")).toBe("simulated");
    vi.stubEnv("FNFE_NFE_SANDBOX_TRANSPORT", "sefaz-homologacao");
    vi.stubEnv("FNFE_NFE_HOMOLOGATION_COMPANIES", "");
    expect(await transportOf("so-transporte")).toBe("simulated");
    vi.stubEnv("FNFE_NFE_HOMOLOGATION_COMPANIES", `${company},../x`);
    expect(await transportOf("lista-malformada")).toBe("simulated");
    vi.stubEnv("FNFE_NFE_HOMOLOGATION_COMPANIES", "outra1");
    expect(await transportOf("outra-empresa")).toBe("simulated");
    // As variáveis da NFS-e não abrem a NF-e.
    vi.stubEnv("FNFE_NFE_SANDBOX_TRANSPORT", "");
    vi.stubEnv("FNFE_NFSE_SANDBOX_TRANSPORT", "producao-restrita");
    vi.stubEnv("FNFE_NFSE_RESTRICTED_COMPANIES", company);
    expect(await transportOf("variaveis-nfse")).toBe("simulated");
    openList(company);
    expect(await transportOf("aberta")).toBe("sefaz-homologacao");
  });

  it("recusa antes do número a UF sem autorizador e a empresa sem A1", async () => {
    const noCert = await homologationFixture({ certificate: false });
    expect(await code(nfeRequest(noCert, "sem-a1"))).toBe("CERTIFICATE_UNAVAILABLE");
    expect(await sequences(noCert)).toEqual([]);

    const f = await homologationFixture();
    await f.t.run(async (ctx) => {
      const company = (await ctx.db.get("companies", f.scope.companyId))!;
      await ctx.db.patch("companies", company._id, {
        address: { ...company.address, state: "RJ" },
      });
      const profile = (await ctx.db.query("nfeProfiles").first())!;
      await ctx.db.patch("nfeProfiles", profile._id, { cityCode: "3304557" });
    });
    const input = nfeInput();
    const rio = nfeInput({
      recipient: {
        ...input.recipient,
        address: {
          ...input.recipient.address,
          cityCode: "3304557",
          cityName: "Rio de Janeiro",
          state: "RJ",
        },
      },
    });
    const network = sefaz(() => new Error("nenhuma chamada"));
    expect(await code(nfeRequest(f, "rj", rio))).toBe("NFE_AUTHORIZER_UF_UNSUPPORTED");
    expect(await sequences(f)).toEqual([]);
    expect(network.sent).toEqual([]);
  });

  it("emissão simulada em andamento continua quando a empresa entra na lista", async () => {
    const f = await nfeFixture();
    const accepted = await nfeRequest(f, "simulada");
    openList(f.scope.companyId);
    const network = sefaz(() => new Error("nenhuma chamada"));
    const done = await settle(f, accepted.issuance.id);
    expect(done).toMatchObject({ state: "authorized", transport: "simulated" });
    expect(network.sent).toEqual([]);
  });

  it("a raiz TLS fixada é a Raiz Brasileira v10", () => {
    const root = new X509Certificate(NFE_AUTHORITY_ROOTS["icp-brasil-v10"]);
    expect(root.fingerprint256.replace(/:/g, "")).toBe(
      "6E0BFF069A26994C15DE2C4888CC54AF84882E5495B7FBF66BE9CCFFEC7489F6",
    );
  });

  it("os limites de cada chamada, com a margem, cabem no lease da operação", () => {
    const total = Object.values(NFE_SEFAZ_TIMEOUTS).reduce((a, b) => a + b, 0);
    expect(total).toBeLessThanOrEqual(LEASE_MS);
  });

  it("repetir o pedido devolve a mesma emissão sem reservar outro número", async () => {
    const f = await homologationFixture();
    sefaz(() => new Error("nenhuma chamada"));
    const first = await nfeRequest(f, "repetido");
    const reserved = await sequences(f);
    const again = await nfeRequest(f, "repetido");
    expect(again.issuance.id).toBe(first.issuance.id);
    expect(again.issuance.transport).toBe("sefaz-homologacao");
    expect(await sequences(f)).toEqual(reserved);
  });
});

describe("transporte de homologação", () => {
  it("autoriza com o A1 da empresa, só na origem fixa, e publica o nfeProc com o protocolo recebido", async () => {
    const f = await homologationFixture();
    const network = sefaz((sent, state) =>
      sent.service === "nfeautorizacao4" ? authorized(sent.key!, state.digest!) : operating(sent)!,
    );
    const accepted = await nfeRequest(f, "autoriza");
    expect(accepted.issuance.transport).toBe("sefaz-homologacao");
    const done = await settle(f, accepted.issuance.id);
    expect(done).toMatchObject({ state: "authorized", recoveredByConsult: false });
    expect(done.protocol).toMatchObject({ status: "100", number: "135260000000001" });
    expect(services(network.sent)).toEqual(["statusservico", "autorizacao"]);
    for (const call of network.spy.mock.calls) {
      expect(call[0].allowedOrigins).toEqual([ORIGIN]);
      expect(call[0].url.startsWith(`${ORIGIN}/ws/`)).toBe(true);
      expect(call[0].ca).toBe(NFE_AUTHORITY_ROOTS["icp-brasil-v10"]);
      expect(call[0].body).toContain("<tpAmb>2</tpAmb>");
    }
    const document = await f.t.run((ctx) =>
      ctx.db.get("fiscalDocuments", done.documentId as Id<"fiscalDocuments">),
    );
    expect(document).toMatchObject({ fiscalKey: done.accessKey, model: "55", tpAmb: "2" });
    // The signature is the company's A1 (the synthetic one in the vault), not the sandbox's.
    expect(network.sent[1]!.body).not.toContain("sem validade fiscal");
    expect(await audits(f)).toContain("authorized");
  });

  it("A1 vencido com a resposta guardada: a retomada publica o documento sem novo envio (#1066)", async () => {
    const f = await homologationFixture();
    const network = sefaz((sent, state) =>
      sent.service === "nfeautorizacao4" ? authorized(sent.key!, state.digest!) : operating(sent)!,
    );
    const { issuance } = await nfeRequest(f, "a1-vencido");
    const operationId = issuance.operationId as Id<"operations">;
    const op = () => f.t.run(async (ctx) => (await ctx.db.get("operations", operationId))!);
    const token = await claimOperation(f.t, operationId);
    const outcome = await f.t.action(internal.nfeIssuanceWorker.issue, {
      ...token,
      request: (await op()).request,
    });
    expect(outcome.kind).toBe("success");
    await f.t.mutation(internal.operations.recordOutcome, { ...token, outcome });
    const control = async (action: "pause" | "retry") => {
      const row = await op();
      return code(
        f.t.run((ctx) => controlOperation(ctx, row, action, row.generation, "synthetic")),
      );
    };
    expect(await control("pause")).toBe("OK");
    expect(await op()).toMatchObject({ state: "paused", stage: "response" });
    await f.t.run(async (ctx) => {
      const { _id, metadata } = (await ctx.db.query("certificates").first())!;
      await ctx.db.patch("certificates", _id, {
        metadata: { ...metadata!, notAfter: Date.now() - 1 },
      });
    });
    expect(await control("retry")).toBe("OK");
    const done = await settle(f, issuance.id);
    expect(done.state).toBe("authorized");
    expect(done.documentId).toBeTruthy();
    expect(services(network.sent)).toEqual(["statusservico", "autorizacao"]);
  });

  it("resposta perdida: a consulta acha a nota e nada sai de novo", async () => {
    const f = await homologationFixture();
    const network = sefaz((sent, state) => {
      if (sent.service === "nfeautorizacao4") return new Error("CERTIFICATE_TIMEOUT");
      if (sent.service === "nfeconsultaprotocolo4") return found(sent.key!, state.digest!);
      return operating(sent)!;
    });
    const accepted = await nfeRequest(f, "perdida");
    const done = await settle(f, accepted.issuance.id);
    expect(done).toMatchObject({ state: "authorized", recoveredByConsult: true });
    expect(services(network.sent)).toEqual(["statusservico", "autorizacao", "consultaprotocolo"]);
  });

  it("duplicidade 204 se resolve pela consulta só com o digest do XML guardado", async () => {
    const f = await homologationFixture();
    const network = sefaz((sent, state) => {
      if (sent.service === "nfeautorizacao4")
        return ret("retEnviNFe", "104", protocol(sent.key!, state.digest!, "204"));
      if (sent.service === "nfeconsultaprotocolo4") return found(sent.key!, state.digest!);
      return operating(sent)!;
    });
    const ok = await settle(f, (await nfeRequest(f, "duplicada")).issuance.id);
    expect(ok.state).toBe("authorized");

    // Same key, another XML at the authority: never authorized here, never sent again.
    network.spy.mockRestore();
    const other = sefaz((sent, state) => {
      if (sent.service === "nfeautorizacao4")
        return ret("retEnviNFe", "104", protocol(sent.key!, state.digest!, "204"));
      if (sent.service === "nfeconsultaprotocolo4") return found(sent.key!, "outroDigest=");
      return operating(sent)!;
    });
    const stuck = await settle(f, (await nfeRequest(f, "duplicada-outra")).issuance.id, 4);
    expect(stuck.state).toBe("processing");
    expect(services(other.sent).filter((s) => s === "autorizacao")).toHaveLength(1);
  });

  it("539 é rejeição definitiva e não reenvia", async () => {
    const f = await homologationFixture();
    const network = sefaz((sent, state) =>
      sent.service === "nfeautorizacao4"
        ? ret("retEnviNFe", "104", protocol(sent.key!, state.digest!, "539"))
        : operating(sent)!,
    );
    const done = await settle(f, (await nfeRequest(f, "539")).issuance.id);
    expect(done).toMatchObject({ state: "rejected", code: "NFE_AUTHORITY_REJECTED" });
    expect(done.rejections).toEqual([{ code: "539", message: "Motivo 539" }]);
    expect(services(network.sent).filter((s) => s === "autorizacao")).toHaveLength(1);
  });

  it("só a 217 libera o reenvio, com os mesmos bytes", async () => {
    const f = await homologationFixture();
    let submits = 0;
    const network = sefaz((sent, state) => {
      if (sent.service === "nfeautorizacao4")
        return ++submits === 1
          ? new Error("CERTIFICATE_NETWORK_ERROR")
          : authorized(sent.key!, state.digest!);
      if (sent.service === "nfeconsultaprotocolo4") return absent(sent.key!);
      return operating(sent)!;
    });
    const done = await settle(f, (await nfeRequest(f, "reenvio")).issuance.id);
    expect(done.state).toBe("authorized");
    const bodies = network.sent.filter((s) => s.service === "nfeautorizacao4").map((s) => s.body);
    expect(bodies).toHaveLength(2);
    const nfeOf = (body: string) => /<NFe [\s\S]*<\/NFe>/.exec(body)![0];
    expect(nfeOf(bodies[1]!)).toBe(nfeOf(bodies[0]!));
  });

  it("consulta incerta (656, cancelada, outra chave) nunca libera reenvio", async () => {
    const f = await homologationFixture();
    const network = sefaz((sent) => {
      if (sent.service === "nfeautorizacao4") return new Error("CERTIFICATE_TIMEOUT");
      if (sent.service === "nfeconsultaprotocolo4")
        return ret("retConsSitNFe", "656", `<chNFe>${sent.key}</chNFe>`);
      return operating(sent)!;
    });
    const done = await settle(f, (await nfeRequest(f, "incerta")).issuance.id, 4);
    expect(done.state).toBe("processing");
    expect(services(network.sent).filter((s) => s === "autorizacao")).toHaveLength(1);
  });

  it("recibo 103: a tentativa seguinte pergunta o recibo antes da chave", async () => {
    const f = await homologationFixture();
    let receipts = 0;
    let key = "";
    const network = sefaz((sent, state) => {
      if (sent.service === "nfeautorizacao4") {
        key = sent.key!;
        return ret(
          "retEnviNFe",
          "103",
          "<infRec><nRec>351000000000001</nRec><tMed>1</tMed></infRec>",
        );
      }
      if (sent.service === "nferetautorizacao4")
        return ++receipts === 1
          ? ret("retConsReciNFe", "105", "<nRec>351000000000001</nRec>")
          : ret(
              "retConsReciNFe",
              "104",
              `<nRec>351000000000001</nRec>${protocol(key, state.digest!)}`,
            );
      return operating(sent)!;
    });
    const done = await settle(f, (await nfeRequest(f, "recibo")).issuance.id);
    expect(done).toMatchObject({ state: "authorized", recoveredByConsult: true });
    expect(services(network.sent)).toEqual([
      "statusservico",
      "autorizacao",
      "retautorizacao",
      "retautorizacao",
    ]);
  });

  it("serviço fora de operação: nada é enviado e a espera não esgota a operação", async () => {
    const f = await homologationFixture();
    let open = false;
    const network = sefaz((sent, state) => {
      if (sent.service === "nfestatusservico4") return ret("retConsStatServ", open ? "107" : "109");
      return authorized(sent.key!, state.digest!);
    });
    const accepted = await nfeRequest(f, "paralisado");
    const operationId = accepted.issuance.operationId as Id<"operations">;
    // More attempts than the operation's budget: a maintenance window only waits.
    const waiting = await drive(f.t, operationId, 10);
    expect(waiting).toMatchObject({
      state: "retry_wait",
      attempts: 0,
      code: "NFE_AUTHORITY_UNAVAILABLE",
    });
    const row = await f.t.run((ctx) =>
      ctx.db.get("nfeIssuances", accepted.issuance.id as Id<"nfeIssuances">),
    );
    expect(row).toMatchObject({ state: "processing", submissions: 0 });
    expect(new Set(services(network.sent))).toEqual(new Set(["statusservico"]));
    open = true;
    expect((await settle(f, accepted.issuance.id)).state).toBe("authorized");
  });

  it("recibo sem resposta: a consulta pela chave ainda reconhece a nota autorizada", async () => {
    const f = await homologationFixture();
    const network = sefaz((sent, state) => {
      if (sent.service === "nfeautorizacao4")
        return ret(
          "retEnviNFe",
          "103",
          "<infRec><nRec>351000000000001</nRec><tMed>1</tMed></infRec>",
        );
      if (sent.service === "nferetautorizacao4") return new Error("CERTIFICATE_TIMEOUT");
      if (sent.service === "nfeconsultaprotocolo4") return found(sent.key!, state.digest!);
      return operating(sent)!;
    });
    const done = await settle(f, (await nfeRequest(f, "recibo-mudo")).issuance.id);
    expect(done).toMatchObject({ state: "authorized", recoveredByConsult: true });
    expect(services(network.sent)).toEqual([
      "statusservico",
      "autorizacao",
      "retautorizacao",
      "consultaprotocolo",
    ]);
  });

  it("recibo sem resposta e chave ausente: nada sai de novo enquanto o lote não se resolve", async () => {
    const f = await homologationFixture();
    const network = sefaz((sent) => {
      if (sent.service === "nfeautorizacao4")
        return ret(
          "retEnviNFe",
          "103",
          "<infRec><nRec>351000000000001</nRec><tMed>1</tMed></infRec>",
        );
      if (sent.service === "nferetautorizacao4") return new Error("CERTIFICATE_TIMEOUT");
      if (sent.service === "nfeconsultaprotocolo4") return absent(sent.key!);
      return operating(sent)!;
    });
    const done = await settle(f, (await nfeRequest(f, "recibo-aberto")).issuance.id, 4);
    expect(done.state).toBe("processing");
    expect(services(network.sent).filter((s) => s === "autorizacao")).toHaveLength(1);
  });

  it("recibo 106 (lote não localizado): a 217 da chave libera o reenvio", async () => {
    const f = await homologationFixture();
    let submits = 0;
    const network = sefaz((sent, state) => {
      if (sent.service === "nfeautorizacao4")
        return ++submits === 1
          ? ret("retEnviNFe", "103", "<infRec><nRec>351000000000001</nRec><tMed>1</tMed></infRec>")
          : authorized(sent.key!, state.digest!);
      if (sent.service === "nferetautorizacao4")
        return ret("retConsReciNFe", "106", "<nRec>351000000000001</nRec>");
      if (sent.service === "nfeconsultaprotocolo4") return absent(sent.key!);
      return operating(sent)!;
    });
    const done = await settle(f, (await nfeRequest(f, "recibo-106")).issuance.id);
    expect(done.state).toBe("authorized");
    expect(services(network.sent).filter((s) => s === "autorizacao")).toHaveLength(2);
  });

  /** A rejection that only the resend receives: the first submission's fate is unknown (#1405). */
  const rejection = (key: string, digest: string) =>
    ret("retEnviNFe", "104", protocol(key, digest, "203"));
  const RECEIPT = "<nRec>351000000000001</nRec>";
  const received = ret("retEnviNFe", "103", `<infRec>${RECEIPT}<tMed>1</tMed></infRec>`);
  const submitsOf = (network: ReturnType<typeof sefaz>) =>
    services(network.sent).filter((s) => s === "autorizacao").length;
  const rejectedWebhooks = async (f: NfeFixture) =>
    (await f.t.run((ctx) => ctx.db.query("outboxEvents").collect())).filter(
      (event) => event.type === "nfe_issuance.rejected",
    ).length;
  const step = async (f: NfeFixture, issuanceId: string) => {
    const { operationId } = await nfeView(f, issuanceId);
    const op = await drive(f.t, operationId as Id<"operations">);
    return { op, issuance: await nfeView(f, issuanceId) };
  };

  it("rejeição no reenvio: a consulta na hora acha a nota do primeiro envio (#1405)", async () => {
    const f = await homologationFixture();
    let submits = 0;
    const network = sefaz((sent, state) => {
      if (sent.service === "nfeautorizacao4")
        return ++submits === 1
          ? new Error("CERTIFICATE_TIMEOUT")
          : rejection(sent.key!, state.digest!);
      if (sent.service === "nfeconsultaprotocolo4")
        return submits === 1 ? absent(sent.key!) : found(sent.key!, state.digest!);
      return operating(sent)!;
    });
    const { issuance } = await nfeRequest(f, "rejeicao-reenvio");
    await step(f, issuance.id);
    await step(f, issuance.id);
    const done = await settle(f, issuance.id);
    expect(done).toMatchObject({ state: "authorized", recoveredByConsult: true });
    expect(await rejectedWebhooks(f)).toBe(0);
    expect(services(network.sent)).toEqual([
      "statusservico",
      "autorizacao",
      "consultaprotocolo",
      "statusservico",
      "autorizacao",
      "consultaprotocolo",
    ]);
  });

  it("rejeição no reenvio com o lote ainda em processamento: nada se rejeita, e a nota autorizada depois é achada (#1405)", async () => {
    const f = await homologationFixture();
    let submits = 0;
    let processed = false;
    const network = sefaz((sent, state) => {
      if (sent.service === "nfeautorizacao4")
        return ++submits === 1
          ? new Error("CERTIFICATE_TIMEOUT")
          : rejection(sent.key!, state.digest!);
      if (sent.service === "nfeconsultaprotocolo4")
        return processed ? found(sent.key!, state.digest!) : absent(sent.key!);
      return operating(sent)!;
    });
    const { issuance } = await nfeRequest(f, "rejeicao-lote-aberto");
    await step(f, issuance.id);
    const held = await step(f, issuance.id);
    expect(held.issuance).toMatchObject({ state: "processing", rejections: [] });
    expect(held.op).toMatchObject({ state: "reconciling", code: "NFE_REJECTION_UNCONFIRMED" });
    processed = true;
    expect(await settle(f, issuance.id)).toMatchObject({
      state: "authorized",
      recoveredByConsult: true,
    });
    expect(await rejectedWebhooks(f)).toBe(0);
    expect(submitsOf(network)).toBe(2);
  });

  it("rejeição no reenvio só vale com a chave ausente de novo depois da espera, sem terceiro envio (#1405)", async () => {
    const f = await homologationFixture();
    let submits = 0;
    const network = sefaz((sent, state) => {
      if (sent.service === "nfeautorizacao4")
        return ++submits === 1
          ? new Error("CERTIFICATE_TIMEOUT")
          : rejection(sent.key!, state.digest!);
      if (sent.service === "nfeconsultaprotocolo4") return absent(sent.key!);
      return operating(sent)!;
    });
    const { issuance } = await nfeRequest(f, "rejeicao-confirmada");
    await step(f, issuance.id);
    const { op } = await step(f, issuance.id);
    expect(op.nextAttemptAt - Date.now()).toBeGreaterThanOrEqual(RESEND_REJECTION_CONFIRM_MS);
    // An attempt whose outcome was lost comes back by the lease's recovery, before the wait ends.
    await f.t.run((ctx) =>
      ctx.db.patch("operations", op._id, { nextAttemptAt: Date.now() + LEASE_MS }),
    );
    expect((await step(f, issuance.id)).issuance.state).toBe("processing");
    expect(await rejectedWebhooks(f)).toBe(0);
    const done = await step(f, issuance.id);
    expect(done.issuance).toMatchObject({
      state: "rejected",
      code: "NFE_AUTHORITY_REJECTED",
      rejections: [{ code: "203", message: "Motivo 203" }],
    });
    expect(done.op.state).toBe("failed");
    expect(await rejectedWebhooks(f)).toBe(1);
    expect(submitsOf(network)).toBe(2);
  });

  it("consulta incerta depois da rejeição do reenvio não rejeita nem reenvia (#1405)", async () => {
    const f = await homologationFixture();
    let submits = 0;
    const network = sefaz((sent, state) => {
      if (sent.service === "nfeautorizacao4")
        return ++submits === 1
          ? new Error("CERTIFICATE_TIMEOUT")
          : rejection(sent.key!, state.digest!);
      if (sent.service === "nfeconsultaprotocolo4")
        return submits === 1 ? absent(sent.key!) : new Error("CERTIFICATE_TIMEOUT");
      return operating(sent)!;
    });
    const { issuance } = await nfeRequest(f, "rejeicao-incerta");
    expect((await settle(f, issuance.id, 12)).state).toBe("processing");
    expect(await rejectedWebhooks(f)).toBe(0);
    expect(submitsOf(network)).toBe(2);
  });

  it("tentativa interrompida depois de guardar a rejeição do reenvio não envia de novo (#1405)", async () => {
    const f = await homologationFixture();
    const network = sefaz((sent) => {
      if (sent.service === "nfeautorizacao4") return new Error("CERTIFICATE_TIMEOUT");
      if (sent.service === "nfeconsultaprotocolo4") return absent(sent.key!);
      return operating(sent)!;
    });
    const { issuance } = await nfeRequest(f, "rejeicao-interrompida");
    const { op } = await step(f, issuance.id);
    vi.setSystemTime(op.nextAttemptAt);
    const claim = await claimOperation(f.t, op._id);
    expect(await f.t.mutation(internal.nfeIssuanceProcessing.markSubmitted, claim)).toBe("submit");
    const rejected = { code: "203", message: "Motivo 203" };
    await f.t.mutation(internal.nfeIssuanceProcessing.holdResendRejection, {
      ...claim,
      rejection: rejected,
    });
    expect(await f.t.mutation(internal.nfeIssuanceProcessing.markSubmitted, claim)).toBe("blocked");
    // The process dies here; the lease's recovery hands the operation to another attempt.
    vi.setSystemTime(Date.now() + LEASE_MS + 1);
    await f.t.mutation(internal.operations.recoverOne, { operationId: op._id });
    expect(await settle(f, issuance.id)).toMatchObject({
      state: "rejected",
      rejections: [rejected],
    });
    expect(submitsOf(network)).toBe(1);
  });

  it("recibo e chave lentos ainda deixam o reenvio sair, e a rejeição sem lease para a consulta fica guardada (#1405)", async () => {
    const f = await homologationFixture();
    let submits = 0;
    const slow = (ms: number) => vi.setSystemTime(Date.now() + ms);
    const network = sefaz((sent, state) => {
      if (sent.service === "nfeautorizacao4") {
        if (++submits === 1) return received;
        // Past its ceiling, so that no lease is left to consult the key after the rejection.
        slow(30_500);
        return rejection(sent.key!, state.digest!);
      }
      if (sent.service === "nferetautorizacao4") {
        slow(NFE_SEFAZ_TIMEOUTS.receipt);
        return ret("retConsReciNFe", "106", RECEIPT);
      }
      if (sent.service === "nfeconsultaprotocolo4") {
        slow(NFE_SEFAZ_TIMEOUTS.consult);
        return absent(sent.key!);
      }
      slow(4_000);
      return operating(sent)!;
    });
    const { issuance } = await nfeRequest(f, "lento");
    await step(f, issuance.id);
    const { op, issuance: held } = await step(f, issuance.id);
    expect(op).toMatchObject({ state: "reconciling", code: "NFE_CONSULT_TIMEOUT" });
    expect(held.state).toBe("processing");
    expect(services(network.sent).at(-1)).toBe("autorizacao");
    expect(await settle(f, issuance.id)).toMatchObject({
      state: "rejected",
      rejections: [{ code: "203", message: "Motivo 203" }],
    });
    expect(submitsOf(network)).toBe(2);
  });

  it("recibo do reenvio rejeitado: consulta a chave na hora e acha a nota do primeiro envio (#1405)", async () => {
    const f = await homologationFixture();
    let submits = 0;
    let key = "";
    const network = sefaz((sent, state) => {
      if (sent.service === "nfeautorizacao4") {
        key = sent.key!;
        return ++submits === 1 ? new Error("CERTIFICATE_TIMEOUT") : received;
      }
      if (sent.service === "nferetautorizacao4")
        return ret("retConsReciNFe", "104", `${RECEIPT}${protocol(key, state.digest!, "203")}`);
      if (sent.service === "nfeconsultaprotocolo4")
        return submits === 1 ? absent(sent.key!) : found(sent.key!, state.digest!);
      return operating(sent)!;
    });
    const { issuance } = await nfeRequest(f, "recibo-reenvio");
    expect(await settle(f, issuance.id)).toMatchObject({
      state: "authorized",
      recoveredByConsult: true,
    });
    expect(await rejectedWebhooks(f)).toBe(0);
    expect(services(network.sent).slice(-2)).toEqual(["retautorizacao", "consultaprotocolo"]);
  });

  it("recibo do reenvio rejeitado e chave ausente: rejeita só depois da espera (#1405)", async () => {
    const f = await homologationFixture();
    let submits = 0;
    let key = "";
    const network = sefaz((sent, state) => {
      if (sent.service === "nfeautorizacao4") {
        key = sent.key!;
        return ++submits === 1 ? new Error("CERTIFICATE_TIMEOUT") : received;
      }
      if (sent.service === "nferetautorizacao4")
        return ret("retConsReciNFe", "104", `${RECEIPT}${protocol(key, state.digest!, "203")}`);
      if (sent.service === "nfeconsultaprotocolo4") return absent(sent.key!);
      return operating(sent)!;
    });
    const { issuance } = await nfeRequest(f, "recibo-reenvio-ausente");
    await step(f, issuance.id);
    await step(f, issuance.id);
    const held = await step(f, issuance.id);
    expect(held.issuance.state).toBe("processing");
    expect(held.op.code).toBe("NFE_REJECTION_UNCONFIRMED");
    expect((await step(f, issuance.id)).issuance).toMatchObject({
      state: "rejected",
      rejections: [{ code: "203", message: "Motivo 203" }],
    });
    expect(await rejectedWebhooks(f)).toBe(1);
    expect(submitsOf(network)).toBe(2);
  });

  it("recibo do único envio rejeitado continua definitivo, sem consultar a chave (#1405)", async () => {
    const f = await homologationFixture();
    let key = "";
    const network = sefaz((sent, state) => {
      if (sent.service === "nfeautorizacao4") {
        key = sent.key!;
        return received;
      }
      if (sent.service === "nferetautorizacao4")
        return ret("retConsReciNFe", "104", `${RECEIPT}${protocol(key, state.digest!, "203")}`);
      return operating(sent)!;
    });
    const { issuance } = await nfeRequest(f, "recibo-unico");
    expect((await settle(f, issuance.id)).state).toBe("rejected");
    expect(services(network.sent)).toEqual(["statusservico", "autorizacao", "retautorizacao"]);
  });

  it("denegação 302 publica a nota denegada com o protocolo", async () => {
    const f = await homologationFixture();
    sefaz((sent, state) =>
      sent.service === "nfeautorizacao4"
        ? ret("retEnviNFe", "104", protocol(sent.key!, state.digest!, "302"))
        : operating(sent)!,
    );
    const done = await settle(f, (await nfeRequest(f, "denegada")).issuance.id);
    expect(done).toMatchObject({ state: "denied" });
    expect(done.protocol).toMatchObject({ status: "302" });
  });

  it("999 depois do envio: a chave é consultada antes de qualquer reenvio", async () => {
    const f = await homologationFixture();
    let submits = 0;
    const network = sefaz((sent, state) => {
      if (sent.service === "nfeautorizacao4")
        return ++submits === 1 ? ret("retEnviNFe", "999") : authorized(sent.key!, state.digest!);
      if (sent.service === "nfeconsultaprotocolo4") return absent(sent.key!);
      return operating(sent)!;
    });
    const done = await settle(f, (await nfeRequest(f, "999")).issuance.id);
    expect(done.state).toBe("authorized");
    expect(services(network.sent)).toEqual([
      "statusservico",
      "autorizacao",
      "consultaprotocolo",
      "statusservico",
      "autorizacao",
    ]);
  });

  it("sem lease para um envio inteiro, a tentativa não reenvia", async () => {
    const f = await homologationFixture();
    let submits = 0;
    let consults = 0;
    const network = sefaz((sent, state) => {
      if (sent.service === "nfeautorizacao4")
        return ++submits === 1
          ? new Error("CERTIFICATE_TIMEOUT")
          : authorized(sent.key!, state.digest!);
      if (sent.service === "nfeconsultaprotocolo4") {
        // The first consultation eats the lease: what is left no longer fits a submission.
        if (++consults === 1) vi.setSystemTime(Date.now() + 30_000);
        return absent(sent.key!);
      }
      return operating(sent)!;
    });
    const done = await settle(f, (await nfeRequest(f, "lease-curto")).issuance.id);
    expect(done.state).toBe("authorized");
    expect(services(network.sent)).toEqual([
      "statusservico",
      "autorizacao",
      "consultaprotocolo",
      "consultaprotocolo",
      "statusservico",
      "autorizacao",
    ]);
  });

  it("empresa retirada da lista: o cofre recusa o A1 e nada sai, nem a consulta", async () => {
    const f = await homologationFixture();
    const network = sefaz((sent) =>
      sent.service === "nfeautorizacao4" ? new Error("CERTIFICATE_TIMEOUT") : operating(sent)!,
    );
    const accepted = await nfeRequest(f, "retirada");
    const operationId = accepted.issuance.operationId as Id<"operations">;
    await drive(f.t, operationId, 1);
    expect(services(network.sent)).toEqual(["statusservico", "autorizacao"]);
    vi.stubEnv("FNFE_NFE_HOMOLOGATION_COMPANIES", "");
    await drive(f.t, operationId, 3);
    expect(services(network.sent)).toEqual(["statusservico", "autorizacao"]);
    const done = await nfeView(f, accepted.issuance.id);
    expect(done.state).toBe("processing");
    // The worker stops before the vault; the vault refuses by itself too, and audits it.
    expect(await audits(f)).toEqual(["authorized", "success"]);
    const token = await claimOperation(f.t, operationId);
    expect(await f.t.mutation(internal.certificateUse.authorize, token)).toBeNull();
    expect(await audits(f)).toEqual(["authorized", "success", "denied"]);
  });
});
