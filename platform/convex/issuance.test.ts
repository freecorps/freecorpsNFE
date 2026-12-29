/// <reference types="vite/client" />
import { describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  SYNTHETIC_ISSUER_CNPJ as ISSUER_CNPJ,
  platformTest,
  usePlatformEnvironment,
} from "../../tests/helpers/platform";
import { type IssuanceInput, VER_APLIC } from "./lib/issuanceValues";
import { createHash } from "node:crypto";
import { inspectPdf } from "../../tests/helpers/pdf";
// Same source module the platform resolves under test (vite.config.ts aliases the
// workspace packages to src), so the XSD catalog is registered once.
import { VER_APLIC_MAX, validateDpsXml } from "../../packages/fiscal-nfse/src/index";
import {
  PRODREST,
  fixture,
  nationalTaker,
  domestic,
  exported,
  code,
  request,
  view,
  drive,
  xmlOf,
  simulation,
  campinasProfile,
  campinasTaker,
} from "../../tests/helpers/issuance";

/**
 * NFS-e issuance in the sandbox with the simulated transport (ADR 0004, phase 2). Every company,
 * CNPJ, CPF and taker is synthetic; nothing here reaches a tax authority, so nothing here proves
 * an authorization.
 */
/** Lets one test make the PDF renderer fail, to prove the authorization does not wait on it. */
const danfseFault = vi.hoisted(() => ({ fail: false }));
// Under test the subpath resolves to the source file; the mock targets that same module.
vi.mock("../../packages/fiscal-nfse/src/danfse", async (original) => {
  const actual = await original<typeof import("../../packages/fiscal-nfse/src/danfse")>();
  return {
    ...actual,
    renderDanfse: (...args: Parameters<typeof actual.renderDanfse>) =>
      danfseFault.fail ? Promise.reject(new Error("synthetic")) : actual.renderDanfse(...args),
  };
});
const NOW = Date.UTC(2026, 9, 8, 15); // Thursday, 08/10/2026 12:00 in Brasília

usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3257",
  secret: "synthetic-issuance",
  now: NOW,
});

describe("emissão em sandbox", () => {
  it("autoriza uma NFS-e nacional e registra o documento emitido", async () => {
    const f = await fixture();
    const accepted = await request(f, "pedido-1", domestic());
    expect(accepted.reused).toBe(false);
    expect(accepted.issuance).toMatchObject({
      state: "processing",
      transport: "simulated",
      target: "sefin-nacional",
      series: "1",
      number: 1,
      issueDate: "2026-10-08",
      serviceBrl: "1000.00",
    });
    expect(accepted.issuance.dpsId).toBe(`DPS35478092${ISSUER_CNPJ}00001${"1".padStart(15, "0")}`);
    const op = await drive(f.t, accepted.issuance.operationId);
    expect(op.state).toBe("succeeded");
    const done = await view(f, accepted.issuance.id);
    expect(done.state).toBe("authorized");
    expect(done.accessKey).toMatch(/^\d{50}$/);
    expect(done.nfseNumber).toBe("1");
    const artifacts = done.artifacts.map((a) => `${a.kind}:${a.signed}`);
    expect(artifacts.sort((a, b) => a.localeCompare(b))).toEqual([
      "danfse:false",
      "dps:false",
      "nfse:true",
    ]);
    const [dps] = await xmlOf(f.t, done.id, "dps");
    expect(dps).toContain(`Id="${done.dpsId}"`);
    expect(dps).toContain("<tpAmb>2</tpAmb>");
    expect(dps).toContain("<vServ>1000.00</vServ>");
    expect(dps).toContain("<tpRetISSQN>1</tpRetISSQN><pAliq>2.50</pAliq>");
    expect(dps).toContain(`<verAplic>${VER_APLIC}</verAplic>`);
    expect(validateDpsXml(dps!, PRODREST)).toEqual({ valid: true });
    expect(dps).toContain("<vTotTribMun>25.00</vTotTribMun>");
    expect(dps).toContain("<dCompet>2026-10-08</dCompet>");
    const [nfse] = await xmlOf(f.t, done.id, "nfse");
    expect(nfse).toContain(`Id="NFS${done.accessKey}"`);
    expect(nfse).toContain("sem validade fiscal");
    // A nota simulada segue o leiaute da DPS que recebeu.
    expect(nfse).toMatch(/^<NFSe [^>]*versao="1\.02">.*<DPS [^>]*versao="1\.02">/s);
    const state = await f.t.run(async (ctx) => ({
      document: await ctx.db.get("fiscalDocuments", done.documentId!),
      usage: await ctx.db.query("usageEvents").collect(),
      events: await ctx.db.query("issuanceEvents").collect(),
      audit: await ctx.db.query("operationalAudit").collect(),
      listings: await ctx.db.query("documentListings").collect(),
    }));
    // The authorization only queues the publication in `documents/1`, a continuation this test
    // does not run; `issuanceDocument.test.ts` runs it.
    expect(state.document).toMatchObject({
      model: "nfse",
      direction: "emitted",
      fiscalKey: done.accessKey,
      completeness: -1,
    });
    expect(state.document?.publishedVersionId).toBeUndefined();
    expect(state.listings).toEqual([]);
    expect(state.usage.filter((u) => u.metric === "issuances")).toMatchObject([
      { key: `issuance:${done.id}`, quantity: 1, state: "committed" },
    ]);
    expect(state.events.map((e) => e.kind)).toEqual([
      "accepted",
      "dps_saved",
      "submitted",
      "danfse_saved",
      "authorized",
    ]);
    expect(state.audit.map((a) => a.action)).toEqual(
      expect.arrayContaining(["issuance.accepted", "issuance.authorized"]),
    );
  });

  it("a emissão de hoje sai com `dhEmi` um minuto antes do aceite, sem mudar de dia (E0008)", async () => {
    const emittedAt = async (at: number, key: string, input: IssuanceInput) => {
      vi.setSystemTime(at);
      const f = await fixture();
      const { issuance } = await request(f, key, input);
      await drive(f.t, issuance.operationId);
      const [dps] = await xmlOf(f.t, issuance.id, "dps");
      return [issuance.issueDate, /<dhEmi>([^<]+)</.exec(dps!)?.[1]];
    };
    const today = domestic({ issueDate: undefined });
    expect(await emittedAt(NOW, "meio-dia", today)).toEqual([
      "2026-10-08",
      "2026-10-08T11:59:00-03:00",
    ]);
    // 00:00:20 in Brasília on the first day of a month: the day and the competence stay.
    const november = domestic({ issueDate: undefined, competence: "2026-11" });
    expect(await emittedAt(Date.UTC(2026, 10, 1, 3, 0, 20), "virada", november)).toEqual([
      "2026-11-01",
      "2026-11-01T00:00:00-03:00",
    ]);
    const past = domestic({ issueDate: "2026-10-31" });
    expect(await emittedAt(Date.UTC(2026, 10, 1, 15), "passada", past)).toEqual([
      "2026-10-31",
      "2026-10-31T12:00:00-03:00",
    ]);
  });

  it("gera o DANFSe do XML autorizado, com a marca do simulador", async () => {
    const f = await fixture();
    const accepted = await request(f, "danfse-1", domestic());
    await drive(f.t, accepted.issuance.operationId);
    const done = await view(f, accepted.issuance.id);
    const danfse = done.artifacts.find((a) => a.kind === "danfse")!;
    const bytes = new Uint8Array(
      await f.t.run(async (ctx) => {
        const row = (await ctx.db.get("issuanceArtifacts", danfse.id))!;
        return (await ctx.storage.get(row.storageId))!.arrayBuffer();
      }),
    );
    expect(bytes.byteLength).toBe(danfse.size);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(danfse.sha256);
    const [page] = await inspectPdf(bytes);
    for (const piece of [
      "NFS-e SEM VALIDADE JURÍDICA",
      "SIMULADA",
      done.accessKey!,
      "11.222.333/0001-81",
      "Tomador Sintético Ltda",
      "R$ 1.000,00",
      "2,50%",
      "Inf. A. T. Mun.: NFS-e simulada pelo sandbox da freecorpsNFE, sem validade fiscal.",
    ])
      expect(page!.text).toContain(piece);
    expect(page!.qr).toContain(done.accessKey!);
    // The provider's name comes from the `emit` group the simulator writes, like the real one.
    const company = await f.t.run((ctx) => ctx.db.get("companies", f.scope.companyId));
    expect(page!.text).toContain(company!.name);
  });

  it("falha do PDF não segura a autorização e fica registrada", async () => {
    const f = await fixture();
    danfseFault.fail = true;
    try {
      const accepted = await request(f, "danfse-falha", domestic());
      expect((await drive(f.t, accepted.issuance.operationId)).state).toBe("succeeded");
      const done = await view(f, accepted.issuance.id);
      expect(done.state).toBe("authorized");
      expect(done.artifacts.map((a) => a.kind)).not.toContain("danfse");
      const events = await f.t.run((ctx) => ctx.db.query("issuanceEvents").collect());
      expect(events.find((e) => e.kind === "danfse_failed")).toMatchObject({
        code: "DANFSE_RENDER_FAILED",
      });
    } finally {
      danfseFault.fail = false;
    }
  });

  it("exporta em USD com a PTAX simulada do dia útil anterior, congelada na emissão", async () => {
    const f = await fixture();
    const accepted = await request(f, "export-1", exported());
    await drive(f.t, accepted.issuance.operationId);
    const done = await view(f, accepted.issuance.id);
    expect(done.state).toBe("authorized");
    // 05/10/2026 is a Monday: the previous business day is Friday, 02/10.
    expect(done.exchange).toMatchObject({
      currency: "USD",
      amount: "1000.00",
      rate: "5.432100",
      quoteDate: "2026-10-02",
      brlAmount: "5432.10",
      source: "simulated",
    });
    expect(done.serviceBrl).toBe("5432.10");
    const [dps] = await xmlOf(f.t, done.id, "dps");
    for (const piece of [
      "<NIF>98-7654321</NIF>",
      "<cPais>US</cPais>",
      "<tpMoeda>220</tpMoeda>",
      "<vFatura>1000.00</vFatura>",
      "<vServ>5432.10</vServ>",
      "<tribISSQN>3</tribISSQN>",
      "<cPaisResult>US</cPaisResult>",
      "</endExt><xLgr>Market St</xLgr><nro>548</nro><xBairro>SoMa</xBairro></end>",
    ])
      expect(dps).toContain(piece);
    expect(dps).not.toContain("<pAliq>");
    expect(validateDpsXml(dps!, PRODREST)).toEqual({ valid: true });
  });

  it("venda com half-up é o padrão; snapshot de antes da regra converte do mesmo jeito", async () => {
    const f = await fixture();
    const amount = { currency: "USD", value: "1000.09" };
    // 1000.09 × 5.432100 (venda) = 5432.588889: half-up, 5432.59 (truncado seria 5432.58).
    const current = await request(f, "export-padrao", exported({ amount }));
    const before = await request(f, "export-antigo", exported({ amount }));
    expect(current.issuance.exchangeRule).toEqual({
      quote: "sale",
      rounding: "half-up",
      reference: "issue",
    });
    // A snapshot frozen before #369 has no rule at all.
    await f.t.run(async (ctx) => {
      const row = (await ctx.db.get("issuances", before.issuance.id))!;
      const { exchangeRule: _rule, ...old } = JSON.parse(row.snapshot) as Record<string, unknown>;
      await ctx.db.patch("issuances", row._id, { snapshot: JSON.stringify(old) });
    });
    const vServ = [];
    for (const accepted of [current, before]) {
      await drive(f.t, accepted.issuance.operationId);
      const done = await view(f, accepted.issuance.id);
      expect(done.exchangeRule).toEqual({ quote: "sale", rounding: "half-up", reference: "issue" });
      expect(done.exchange).toMatchObject({ rate: "5.432100", quoteDate: "2026-10-02" });
      const [dps] = await xmlOf(f.t, done.id, "dps");
      vServ.push(/<vServ>([^<]+)<\/vServ>/.exec(dps!)?.[1]);
    }
    expect(vServ).toEqual(["5432.59", "5432.59"]);
    // A service in reais has no rule.
    const brl = await request(f, "nacional-sem-regra", domestic());
    expect(brl.issuance.exchangeRule).toBeNull();
  });

  it("converte pela PTAX da data da fatura congelada no aceite e recusa a data fora da regra", async () => {
    const rule = { quote: "sale", rounding: "half-up", reference: "invoice" } as const;
    const f = await fixture(undefined, { profile: { exchangeRule: rule } });
    const amount = { currency: "USD", value: "1000.09" };
    // The rule takes the invoice date: without it, or with an invalid or future one, no number.
    expect(await code(request(f, "sem-fatura", exported({ amount })))).toBe(
      "ISSUANCE_INVOICE_DATE_REQUIRED",
    );
    expect(
      await code(request(f, "fatura-futura", exported({ amount, invoiceDate: "2026-10-09" }))),
    ).toBe("ISSUANCE_DATE_FUTURE");
    expect(
      await code(request(f, "fatura-invalida", exported({ amount, invoiceDate: "2026-02-30" }))),
    ).toBe("ISSUANCE_DATE_INVALID");
    // A service in reais never converts: the date is refused whatever the rule.
    expect(await code(request(f, "nacional-fatura", domestic({ invoiceDate: "2026-09-30" })))).toBe(
      "ISSUANCE_INVOICE_DATE_NOT_ALLOWED",
    );
    expect(await f.t.run((ctx) => ctx.db.query("dpsSequences").collect())).toEqual([]);

    // Wednesday 30/09/2026: the bulletin of Tuesday, 29/09, not the one before the issue date.
    const accepted = await request(
      f,
      "export-fatura",
      exported({ amount, invoiceDate: "2026-09-30" }),
    );
    expect(accepted.issuance).toMatchObject({ exchangeRule: rule, invoiceDate: "2026-09-30" });
    // The profile goes back to the issue date after the acceptance: the frozen rule still decides.
    await f.t.run(async (ctx) => {
      const row = await ctx.db.query("nfseProfiles").first();
      await ctx.db.patch("nfseProfiles", row!._id, { exchangeRule: undefined });
    });
    await drive(f.t, accepted.issuance.operationId);
    const done = await view(f, accepted.issuance.id);
    expect(done).toMatchObject({
      state: "authorized",
      exchangeRule: rule,
      invoiceDate: "2026-09-30",
    });
    expect(done.exchange).toMatchObject({ quoteDate: "2026-09-29", brlAmount: "5432.59" });
    // Under the issue-date rule now in force, the same date is refused.
    expect(
      await code(request(f, "fatura-recusada", exported({ amount, invoiceDate: "2026-09-30" }))),
    ).toBe("ISSUANCE_INVOICE_DATE_NOT_ALLOWED");
  });

  it("valida o pedido no servidor antes de reservar número", async () => {
    const f = await fixture();
    const cases: Array<[IssuanceInput, string]> = [
      [domestic({ issRate: undefined }), "ISSUANCE_ISS_RATE_REQUIRED"],
      [domestic({ issRate: "5.01" }), "ISSUANCE_ISS_RATE_INVALID"],
      // The DPS carries 2 places (TSDec1V2): a third significant place would need rounding.
      [domestic({ issRate: "2.015" }), "ISSUANCE_ISS_RATE_INVALID"],
      [domestic({ amount: { currency: "BRL", value: "10.001" } }), "ISSUANCE_AMOUNT_INVALID"],
      [domestic({ amount: { currency: "BRL", value: "1e3" } }), "ISSUANCE_AMOUNT_INVALID"],
      [domestic({ amount: { currency: "USD", value: "10" } }), "ISSUANCE_CURRENCY_INVALID"],
      [domestic({ competence: "2026-11" }), "ISSUANCE_COMPETENCE_FUTURE"],
      [domestic({ issueDate: "2026-10-09" }), "ISSUANCE_DATE_FUTURE"],
      [exported({ issRate: "2" }), "ISSUANCE_ISS_NOT_LEVIED"],
      [exported({ amount: { currency: "BRL", value: "10" } }), "ISSUANCE_EXPORT_CURRENCY_REQUIRED"],
      [domestic({ market: "export" }), "ISSUANCE_EXPORT_TAKER_REQUIRED"],
      [
        domestic({ taker: { ...nationalTaker, document: "11444777000162" } }),
        "ISSUANCE_TAKER_DOCUMENT_INVALID",
      ],
      [domestic({ activityCode: "inexistente" }), "NFSE_ACTIVITY_NOT_FOUND"],
      [domestic({ issuerEmail: "fiscal\u0000@prestador.example" }), "ISSUANCE_FIELD_INVALID"],
    ];
    for (const [input, expected] of cases)
      expect(await code(request(f, crypto.randomUUID(), input))).toBe(expected);
    const left = await f.t.run(async (ctx) => ({
      sequences: await ctx.db.query("dpsSequences").collect(),
      issuances: await ctx.db.query("issuances").collect(),
      operations: await ctx.db.query("operations").collect(),
    }));
    expect(left).toEqual({ sequences: [], issuances: [], operations: [] });
  });

  it("o último número da série é reservado, o Painel não mostra próximo e o pedido seguinte é recusado (#1284)", async () => {
    const f = await fixture();
    const last = 999_999_999_999_999;
    const where = { organizationId: f.scope.organizationId, companyId: f.scope.companyId };
    await f.t.run((ctx) =>
      ctx.db.insert("dpsSequences", {
        ...where,
        environment: "sandbox",
        series: "1",
        last: last - 1,
        start: last,
        updatedAt: NOW,
      }),
    );
    const shown = async () =>
      (await f.owner.query(api.nfseProfiles.sequences, { ...where, contextKey: "k" }))[0];
    expect(await shown()).toMatchObject({ next: last, locked: false });
    expect((await request(f, "ultimo", domestic())).issuance.number).toBe(last);
    expect(await shown()).toMatchObject({ next: null, locked: true });
    expect(await code(request(f, "esgotada", domestic()))).toBe("DPS_NUMBER_EXHAUSTED");
  });

  it("recusa empresa sem perfil, empresa de demonstração e rota sem canal suportado", async () => {
    const none = await fixture(platformTest(), { profile: null });
    expect(await code(request(none, "a", domestic()))).toBe("NFSE_PROFILE_REQUIRED");
    const demo = await fixture(platformTest(), { demonstration: true });
    expect(await code(request(demo, "a", domestic()))).toBe("ISSUANCE_DEMONSTRATION_DENIED");
    // Campinas before 21/09/2026 only had the municipal ABRASF issuer (rule C1).
    const campinas = await fixture(platformTest(), { profile: { municipalityCode: "3509502" } });
    const old = domestic({ issueDate: "2026-09-15", competence: "2026-09" });
    await expect(request(campinas, "a", old)).rejects.toMatchObject({
      data: { code: "NFSE_ROUTE_UNSUPPORTED", reason: "ROUTE_ABRASF" },
    });
    // From 01/10/2026 the route is the Campinas ADN, which needs fields the profile lacks.
    expect(await code(request(campinas, "b", domestic()))).toBe("NFSE_ROUTE_PROFILE_INCOMPLETE");
    expect(await campinas.t.run((ctx) => ctx.db.query("dpsSequences").collect())).toEqual([]);
  });
});

describe("São Paulo capital (#963)", () => {
  it("não optante é recusado antes do número; ex-optante declarado e Simples seguem para a Sefin", async () => {
    const at = Date.UTC(2026, 11, 20, 15);
    const input = domestic({
      competence: "2026-12",
      issueDate: "2026-12-20",
    });
    vi.setSystemTime(at);
    const f = await fixture(platformTest(), { profile: { municipalityCode: "3550308" } });
    await expect(request(f, "a", input)).rejects.toMatchObject({
      data: { code: "NFSE_ROUTE_UNSUPPORTED", reason: "ROUTE_MUNICIPAL_ISSUER" },
    });
    expect(await f.t.run((ctx) => ctx.db.query("dpsSequences").collect())).toEqual([]);
    const declare = (fields: Partial<Doc<"nfseProfiles">>) =>
      f.t.run(async (ctx) => {
        const profile = (await ctx.db.query("nfseProfiles").first())!;
        await ctx.db.patch("nfseProfiles", profile._id, fields);
      });
    await declare({ formerSimples: true });
    expect((await request(f, "b", input)).issuance).toMatchObject({
      target: "sefin-nacional",
      number: 1,
    });
    await declare({ formerSimples: undefined, opSimpNac: 3, regApTribSN: 1 });
    const { issRate: _rate, ...simples } = input;
    expect((await request(f, "c", simples)).issuance).toMatchObject({
      target: "sefin-nacional",
      number: 2,
    });
  });
});

describe("canal de Campinas (campinas-adn)", () => {
  it("emite para não optante com cTribMun e IBS/CBS no XSD oficial, sem dest nem cLocIncid", async () => {
    const f = await fixture(platformTest(), { profile: campinasProfile() });
    const accepted = await request(
      f,
      "campinas-1",
      domestic({ taker: campinasTaker, issRate: "2" }),
    );
    expect(accepted.issuance).toMatchObject({ target: "campinas-adn", series: "10001", number: 1 });
    expect(accepted.issuance.dpsId).toBe(`DPS35095022${ISSUER_CNPJ}10001${"1".padStart(15, "0")}`);
    await drive(f.t, accepted.issuance.operationId);
    const done = await view(f, accepted.issuance.id);
    expect(done.state).toBe("authorized");
    const [dps] = await xmlOf(f.t, done.id, "dps");
    expect(dps).toMatch(
      /<cServ><cTribNac>010501<\/cTribNac><cTribMun>001<\/cTribMun><xDescServ>[^<]+<\/xDescServ><cNBS>111032200<\/cNBS><\/cServ>/,
    );
    // indDest 0: the taker is the recipient, so no <dest> (E0910); the DPS has no cLocIncid.
    expect(dps).toMatch(/<\/toma><serv>/);
    expect(dps).not.toContain("<dest>");
    // The IMA requires the issuer's IM since December 2026 (E0116).
    expect(dps).toContain("<IM>1234567</IM>");
    expect(dps).toContain(
      "<tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>1</tpRetISSQN><pAliq>2.00</pAliq></tribMun>",
    );
    expect(validateDpsXml(dps!)).toEqual({ valid: true });
    expect(dps).toMatch(
      /<IBSCBS><finNFSe>0<\/finNFSe><cIndOp>100501<\/cIndOp><indDest>0<\/indDest><valores><trib><gIBSCBS><CST>000<\/CST><cClassTrib>000001<\/cClassTrib><\/gIBSCBS><\/trib><\/valores><\/IBSCBS><\/infDPS>/,
    );
  });

  it("o simulador atende os caminhos da IMA: a reconciliação encontra a nota sem reenviar", async () => {
    const f = await fixture(platformTest(), { profile: campinasProfile() });
    const accepted = await request(
      f,
      "campinas-timeout",
      domestic({ taker: campinasTaker, issRate: "2", description: "Teste [simular:duplicada]" }),
    );
    expect((await drive(f.t, accepted.issuance.operationId)).state).toBe("reconciling");
    // First consultation: 404 with the national envelope, so the same DPS is resent.
    expect((await drive(f.t, accepted.issuance.operationId)).code).toBe("DPS_ALREADY_EXISTS");
    expect((await drive(f.t, accepted.issuance.operationId)).state).toBe("succeeded");
    expect(await view(f, accepted.issuance.id)).toMatchObject({ state: "authorized" });
    expect((await simulation(f.t, accepted.issuance.dpsId))?.posts).toBe(2);
  });

  it("a IM vem do snapshot congelado: perfil alterado depois do aceite não muda a DPS", async () => {
    const f = await fixture(platformTest(), { profile: campinasProfile() });
    const accepted = await request(f, "im-2", domestic({ taker: campinasTaker, issRate: "2" }));
    await f.t.run(async (ctx) => {
      const profile = await ctx.db.query("nfseProfiles").first();
      await ctx.db.patch("nfseProfiles", profile!._id, { municipalRegistration: "7654321" });
    });
    await drive(f.t, accepted.issuance.operationId);
    const [dps] = await xmlOf(f.t, accepted.issuance.id as Id<"issuances">, "dps");
    expect(dps).toContain("<IM>1234567</IM>");
  });

  it("cancelamento recusa o motivo 1 (L5) sem criar operação e aceita o 2 (#970)", async () => {
    const f = await fixture(platformTest(), { profile: campinasProfile() });
    const { issuance } = await request(
      f,
      "para-cancelar",
      domestic({ taker: campinasTaker, issRate: "2" }),
    );
    await drive(f.t, issuance.operationId);
    const ask = (key: string, reasonCode: "1" | "2") =>
      f.owner.mutation(internal.issuance.cancel, {
        ...f.where,
        idempotencyKey: key,
        issuanceId: issuance.id,
        reasonCode,
        reason: "Serviço não prestado ao tomador",
      });
    expect(await code(ask("c-1", "1"))).toBe("CANCEL_REASON_NOT_ACCEPTED");
    expect(await f.t.run((ctx) => ctx.db.query("issuanceCancellations").collect())).toEqual([]);
    // The refusal reserved nothing: the same key serves the corrected request.
    expect((await ask("c-1", "2")).issuance.cancellation).toMatchObject({ state: "processing" });
    // Nor does a cancellation already on its way turn the refused reason into an accepted request.
    expect(await code(ask("c-2", "1"))).toBe("CANCEL_REASON_NOT_ACCEPTED");
  });

  it("Sefin Nacional não recebe os grupos de Campinas, mesmo com o perfil preenchido", async () => {
    const f = await fixture(platformTest(), {
      profile: campinasProfile({ municipalityCode: "3547809", municipalRegistration: "1234567" }),
    });
    const accepted = await request(f, "sp-1", domestic());
    expect(accepted.issuance).toMatchObject({ target: "sefin-nacional", series: "1" });
    await drive(f.t, accepted.issuance.operationId);
    const [dps] = await xmlOf(f.t, accepted.issuance.id as Id<"issuances">, "dps");
    // No <IM> either: E0120, the issuer has no CNC record at Sefin Nacional.
    for (const piece of ["<dest>", "<cTribMun>", "<cLocIncid>", "<IBSCBS>", "<IM>"])
      expect(dps).not.toContain(piece);
  });

  it("recusa antes de reservar número e diz o que falta no perfil", async () => {
    const bare = await fixture(platformTest(), { profile: { municipalityCode: "3509502" } });
    await expect(request(bare, "a", domestic({ taker: campinasTaker }))).rejects.toMatchObject({
      data: {
        code: "NFSE_ROUTE_PROFILE_INCOMPLETE",
        missing: ["municipalRegistration", "cTribMun", "ibsCbs", "campinasDpsSeries"],
      },
    });
    // Without a Campinas series, the main one serves when it is in the integration range.
    const main = await fixture(platformTest(), {
      profile: campinasProfile({ campinasDpsSeries: undefined, dpsSeries: "20000" }),
    });
    expect((await request(main, "b", domestic({ taker: campinasTaker }))).issuance.series).toBe(
      "20000",
    );
    expect(await bare.t.run((ctx) => ctx.db.query("dpsSequences").collect())).toEqual([]);
  });

  it("Simples sem retenção vai sem alíquota (L0006 em 09/10); retenção e não optante a exigem", async () => {
    const f = await fixture(platformTest(), {
      profile: campinasProfile({ opSimpNac: 3, regApTribSN: 1 }),
    });
    expect(await code(request(f, "a", domestic({ taker: campinasTaker, issRate: "2" })))).toBe(
      "ISSUANCE_ISS_RATE_NOT_ALLOWED",
    );
    const accepted = await request(f, "b", domestic({ taker: campinasTaker, issRate: undefined }));
    expect(accepted.issuance.target).toBe("campinas-adn");
    await drive(f.t, accepted.issuance.operationId);
    const [dps] = await xmlOf(f.t, accepted.issuance.id as Id<"issuances">, "dps");
    expect(dps).toContain("<tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>1</tpRetISSQN></tribMun>");
    expect(dps).not.toContain("<pAliq>");
    expect(dps).toContain("<vTotTribMun>0.00</vTotTribMun>");
    expect(validateDpsXml(dps!)).toEqual({ valid: true });
    // Withholding states the rate, Simples or not.
    expect(
      await code(
        request(f, "c", domestic({ taker: campinasTaker, issRate: undefined, issWithheld: true })),
      ),
    ).toBe("ISSUANCE_ISS_RATE_REQUIRED");
    expect(
      (await request(f, "d", domestic({ taker: campinasTaker, issRate: "2", issWithheld: true })))
        .issuance.target,
    ).toBe("campinas-adn");
    // A non-opting provider in Campinas states the rate.
    const nonOpting = await fixture(platformTest(), { profile: campinasProfile() });
    expect(
      await code(request(nonOpting, "e", domestic({ taker: campinasTaker, issRate: undefined }))),
    ).toBe("ISSUANCE_ISS_RATE_REQUIRED");
  });

  it("exige CEP do tomador no exterior também do optante do Simples", async () => {
    const f = await fixture(platformTest(), {
      profile: campinasProfile({ opSimpNac: 3, regApTribSN: 1 }),
    });
    const foreign = exported();
    const taker = foreign.taker as Extract<IssuanceInput["taker"], { kind: "foreign" }>;
    const { postalCode: _postal, ...address } = taker.address;
    expect(await code(request(f, "f", { ...foreign, taker: { ...taker, address } }))).toBe(
      "ISSUANCE_FIELD_INVALID",
    );
    expect((await request(f, "g", foreign)).issuance.target).toBe("campinas-adn");
    // From 01/11/2026 the Simples goes to the Sefin Nacional (C6), outside this channel.
  });

  it("exportação equivalente à rejeitada com L9999 em 09/10 sai no XSD oficial", async () => {
    const f = await fixture(platformTest(), {
      profile: campinasProfile({ campinasDpsSeries: "20001" }),
    });
    const taker = {
      kind: "foreign" as const,
      nifAbsence: 2 as const,
      name: "Synthetic Buyer Inc.",
      address: {
        country: "US",
        city: "New York",
        postalCode: "10001",
        state: "NY",
        street: "Synthetic Avenue",
        number: "100",
        district: "N/A",
      },
    };
    const accepted = await request(f, "export-l9999", exported({ taker }));
    expect(accepted.issuance).toMatchObject({ target: "campinas-adn", series: "20001" });
    await drive(f.t, accepted.issuance.operationId);
    const done = await view(f, accepted.issuance.id);
    expect(done.state).toBe("authorized");
    const [dps] = await xmlOf(f.t, done.id, "dps");
    for (const piece of [
      "<serie>20001</serie>",
      "<toma><cNaoNIF>2</cNaoNIF>",
      "<endExt><cPais>US</cPais><cEndPost>10001</cEndPost><xCidade>New York</xCidade><xEstProvReg>NY</xEstProvReg></endExt><xLgr>Synthetic Avenue</xLgr><nro>100</nro><xBairro>N/A</xBairro>",
      "<cTribMun>001</cTribMun>",
      "<cNBS>111032200</cNBS>",
      "<tpMoeda>220</tpMoeda>",
      "<indDest>0</indDest>",
    ])
      expect(dps).toContain(piece);
    expect(VER_APLIC.length).toBeLessThanOrEqual(VER_APLIC_MAX);
    expect(validateDpsXml(dps!)).toEqual({ valid: true });
    // The same DPS without xBairro and with the old 25-character verAplic fails the XSD.
    const old = dps!
      .replace("<xBairro>N/A</xBairro>", "")
      .replace(
        `<verAplic>${VER_APLIC}</verAplic>`,
        "<verAplic>freecorpsNFE-plataforma/1</verAplic>",
      );
    const result = validateDpsXml(old);
    expect(result.valid ? [] : result.issues.map((i) => i.element)).toEqual(["verAplic", "end"]);
  });
});
