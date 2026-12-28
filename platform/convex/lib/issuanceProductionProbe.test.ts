import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import * as certificateTransport from "./certificateTransport";
// Same source module the platform resolves under test, so the XSD catalog is registered once.
import * as fiscalNfse from "../../../packages/fiscal-nfse/src/index";
import { gzipB64 } from "../../../packages/fiscal-nfse/src/index";
import { archiveCompany, usePlatformEnvironment } from "../../../tests/helpers/platform";
import {
  target50,
  stub,
  NOW,
  SEFIN,
  SEFIN_V2,
  KEY,
  json,
  nfseOf,
  fixture,
  type Fixture,
  code,
  authorized,
} from "../../../tests/helpers/issuanceProduction";

/**
 * Real issuance on the site (ADR 0013): the operator probe and the read-only verification.
 * Every company, key and certificate is synthetic, and the mTLS call is replaced: nothing here
 * reaches a tax authority.
 */

// ---------------------------------------------------------------------------------------------
// Issuance in `production`. The data is prepared on the loopback stack, then the deployment
// profile is switched; the requests come from an API key, which needs no session.

describe("emissão em production", () => {
  usePlatformEnvironment({
    siteUrl: "http://localhost:5199",
    convexSiteUrl: "http://127.0.0.1:3258",
    secret: "synthetic-issuance-production",
    now: NOW,
  });
  afterEach(() => vi.restoreAllMocks());

  // -------------------------------------------------------------------------------------------
  // Operator probe and read-only verification of production on the site.

  const ADN = "https://adn.nfse.gov.br";
  const probeArgs = (f: Fixture, extra: Record<string, unknown> = {}) => ({
    organizationId: f.scope.organizationId,
    companyId: f.scope.companyId,
    operator: "operador-freecorps",
    reason: "Fase 4 (#198): prova de mTLS e adesão em produção",
    ...extra,
  });
  const probe = (f: Fixture, extra: Record<string, unknown> = {}) =>
    f.t.action(internal.issuanceProbe.verify, probeArgs(f, { environment: "producao", ...extra }));
  const verifyIssued = (f: Fixture, issuanceId: string, extra: Record<string, unknown> = {}) =>
    f.t.action(internal.issuanceProbe.verifyIssued, {
      ...probeArgs(f, { reason: "Fase 4 (#198): conferência da nota autorizada", ...extra }),
      issuanceId: issuanceId as Id<"issuances">,
    });
  const history = (f: Fixture) => f.t.run((ctx) => ctx.db.query("issuanceProbeEvents").collect());
  const certificateActors = (f: Fixture) =>
    f.t.run(async (ctx) =>
      (await ctx.db.query("certificateAudit").collect())
        .filter((row) => row.action.startsWith("nfse-probe"))
        .map((row) => `${row.action}:${row.result}:${row.actor}`),
    );
  /** The authorities of production, replaced; every call is recorded. */
  function productionAuthority(
    answers: { dpsKey?: string | null; nfse?: string | null; events?: string[] } = {},
  ) {
    return vi
      .spyOn(certificateTransport, "certificateRequest")
      .mockImplementation(async (target) => {
        if (target.url.startsWith(`${SEFIN}/dps/`))
          return answers.dpsKey
            ? json(200, { tipoAmbiente: 1, chaveAcesso: answers.dpsKey })
            : json(404, {
                tipoAmbiente: 1,
                erros: [{ Codigo: "E2220", Descricao: "Não encontrada" }],
              });
        if (target.url.startsWith(`${SEFIN}/nfse/`) && target.url.endsWith("/eventos"))
          return answers.events
            ? json(200, {
                eventos: answers.events.map((xml) => ({ eventoXmlGZipB64: gzipB64(xml) })),
              })
            : json(404, { tipoAmbiente: 1, erros: [{ Codigo: "E2404", Descricao: "Nenhum" }] });
        if (target.url.startsWith(`${SEFIN}/nfse/`) && answers.nfse)
          return json(200, { nfseXmlGZipB64: gzipB64(answers.nfse) });
        if (target.url.endsWith("/convenio"))
          return json(200, {
            parametrosConvenio: { aderenteAmbienteNacional: 1, aderenteEmissorNacional: 1 },
          });
        if (target.url.startsWith(`${ADN}/parametrizacao/`)) return json(200, { Aliq: 2 });
        return json(404, { erros: [{ Codigo: "E2220", Descricao: "Não encontrado" }] });
      });
  }

  it("o probe de produção recusa empresa sem liberação e registra a recusa só no histórico", async () => {
    const f = await fixture();
    const fake = productionAuthority();
    f.onProduction();
    expect(await code(probe(f))).toBe("ISSUANCE_PROBE_DISABLED");
    expect(fake).not.toHaveBeenCalled();
    expect(await certificateActors(f)).toEqual(["nfse-probe-production:denied:operator:freecorps"]);
    expect(await history(f)).toEqual([
      expect.objectContaining({
        kind: "probe",
        environment: "producao",
        result: "denied",
        code: "ISSUANCE_PROBE_DISABLED",
        operator: "operador-freecorps",
      }),
    ]);
  });

  it("fora do site não há probe de produção nem verificação", async () => {
    const f = await fixture();
    const issuance = await authorized(f);
    const fake = productionAuthority({ dpsKey: KEY });
    stub({ ...target50, FNFE_ISSUANCE_FISCAL: undefined });
    expect(await code(probe(f))).toBe("ISSUANCE_PROBE_DISABLED");
    expect(await code(verifyIssued(f, issuance.id))).toBe("ISSUANCE_PROBE_DISABLED");
    expect(fake).not.toHaveBeenCalled();
    expect((await history(f)).map((row) => `${row.kind}:${row.environment}:${row.result}`)).toEqual(
      ["probe:producao:denied", "verify-issued:producao:denied"],
    );
  });

  it("recusa operador ou motivo inválido e empresa de demonstração, sem histórico", async () => {
    const f = await fixture();
    f.onProduction();
    await f.gate(true);
    const fake = productionAuthority();
    for (const extra of [
      { operator: "operador@freecorps" },
      { reason: "Motivo sintético ‮ invertido" },
    ])
      expect(await code(probe(f, extra))).toBe("INVALID_REQUEST");
    expect(await history(f)).toEqual([]);
    expect(fake).not.toHaveBeenCalled();
  });

  it("verifica só emissão autorizada em production, da própria empresa", async () => {
    const f = await fixture();
    const issuance = await authorized(f);
    f.onProduction();
    await f.gate(true);
    const fake = productionAuthority({ dpsKey: KEY });
    // Still processing: nothing to verify.
    const processing = await f.request("ainda-processando");
    expect(await code(verifyIssued(f, processing.issuance.id))).toBe("ISSUANCE_NOT_AUTHORIZED");
    // An issuance of another company is never found, nor read.
    const other = await f.t.run(async (ctx) => {
      const company = (await ctx.db.get("companies", f.scope.companyId))!;
      const { _id, _creationTime, ...rest } = company;
      return ctx.db.insert("companies", { ...rest, cnpj: "11444777000161" });
    });
    expect(
      await code(
        f.t.action(internal.issuanceProbe.verifyIssued, {
          ...probeArgs(f, { companyId: other }),
          issuanceId: issuance.id as Id<"issuances">,
        }),
      ),
    ).toBe("NOT_FOUND");
    expect(fake).not.toHaveBeenCalled();
  });

  it("probe de produção: só GET, só Sefin e ADN de produção, histórico com o login", async () => {
    const f = await fixture();
    f.onProduction();
    await f.gate(true);
    const fake = productionAuthority();
    const result = await probe(f, {
      municipalityCode: "3550308",
      productionAdhesion: true,
      parameters: { serviceCode: "010501", competence: "2026-10", production: true },
    });
    expect(result.consultations).toEqual([
      expect.objectContaining({
        target: "sefin-nacional",
        host: "sefin.nfse.gov.br",
        outcome: "not-found",
        httpStatus: 404,
      }),
      expect.objectContaining({
        target: "sefin-nacional-v2",
        host: "sefin.nfse.gov.br",
        outcome: "not-found",
        httpStatus: 404,
      }),
    ]);
    const consulted = fake.mock.calls
      .map(([target]) => target.url)
      .filter((url) => /dps/.test(url));
    expect(consulted.map((url) => url.replace(/\d{42}$/, "{id}"))).toEqual([
      `${SEFIN}/dps/{id}`,
      `${SEFIN_V2}/dps/{id}`,
    ]);
    expect(result.adhesion).toEqual([
      expect.objectContaining({
        source: "adn-producao",
        host: "adn.nfse.gov.br",
        aderenteEmissorNacional: 1,
      }),
    ]);
    expect(new Set(result.parameters.map((row) => row.host))).toEqual(new Set(["adn.nfse.gov.br"]));
    for (const [target] of fake.mock.calls) {
      expect(target.body).toBeUndefined();
      expect(["https://sefin.nfse.gov.br", "https://adn.nfse.gov.br"]).toContain(
        new URL(target.url).origin,
      );
      expect(target.allowedOrigins).toEqual([new URL(target.url).origin]);
    }
    const rows = await history(f);
    expect(rows.map((row) => row.result)).toEqual(["authorized", "success"]);
    expect(rows[1]).toMatchObject({
      kind: "probe",
      environment: "producao",
      operator: "operador-freecorps",
      startedId: rows[0]!._id,
    });
    expect(rows[1]!.reads!.length).toBe(fake.mock.calls.length);
    // The customer's certificate audit carries the generic operator only.
    // The customer sees that the A1 was used against the production, never by whom.
    expect(await certificateActors(f)).toEqual([
      "nfse-probe-production:authorized:operator:freecorps",
      "nfse-probe-production:success:operator:freecorps",
    ]);
    expect((await f.rows()).numbers).toEqual([]);
  });

  it("verifica a nota autorizada: uma única NFS-e para o Id, só com GET, sem mudar nada", async () => {
    const f = await fixture();
    const issuance = await authorized(f);
    const before = await f.issuanceRow(issuance.id);
    f.onProduction();
    await f.gate(true);
    const dps = await f.dpsOf(issuance.id);
    const fake = productionAuthority({ dpsKey: KEY, nfse: nfseOf(dps) });
    const result = await verifyIssued(f, issuance.id);
    expect(result).toMatchObject({
      dpsId: issuance.dpsId,
      accessKey: KEY,
      dps: { outcome: "found", accessKey: KEY },
      nfse: { outcome: "found", dpsMatches: true },
      single: true,
    });
    expect(fake.mock.calls.map(([target]) => [target.body, target.url])).toEqual([
      [undefined, `${SEFIN}/dps/${issuance.dpsId.slice(3)}`],
      [undefined, `${SEFIN}/nfse/${KEY}`],
      [undefined, `${SEFIN}/nfse/${KEY}/eventos`],
    ]);
    expect(result.events).toMatchObject({ outcome: "none", cancelled: false, matches: true });
    expect(await f.issuanceRow(issuance.id)).toEqual(before);
    const rows = await history(f);
    expect(rows[1]).toMatchObject({
      kind: "verify-issued",
      result: "success",
      issuanceId: issuance.id,
      single: true,
    });
  });

  it("verificação aponta quando a Sefin responde outra nota para o Id", async () => {
    const f = await fixture();
    const issuance = await authorized(f);
    f.onProduction();
    await f.gate(true);
    const otherKey = `3550308${"5".repeat(43)}`;
    const foreign = nfseOf('<DPS><infDPS Id="DPS-outra"></infDPS></DPS>');
    productionAuthority({ dpsKey: otherKey, nfse: foreign });
    const result = await verifyIssued(f, issuance.id);
    expect(result).toMatchObject({
      dps: { outcome: "found", accessKey: otherKey },
      nfse: { dpsMatches: false },
      single: false,
    });
    expect((await history(f)).at(-1)).toMatchObject({ result: "success", single: false });
  });

  it("verifica só nota autorizada ou cancelada, em production", async () => {
    const f = await fixture();
    const issuance = await authorized(f);
    f.onProduction();
    await f.gate(true);
    const fake = productionAuthority({ dpsKey: KEY });
    const id = issuance.id as Id<"issuances">;
    for (const change of [{ state: "rejected" as const }, { environment: "sandbox" as const }]) {
      const before = (await f.issuanceRow(issuance.id))!;
      await f.t.run((ctx) => ctx.db.patch("issuances", id, change));
      expect(await code(verifyIssued(f, issuance.id))).toBe("ISSUANCE_NOT_AUTHORIZED");
      await f.t.run((ctx) =>
        ctx.db.patch("issuances", id, { state: before.state, environment: before.environment }),
      );
    }
    expect(fake).not.toHaveBeenCalled();
  });

  it("o probe de produção recusa um host fora da lista fixa, sem chamada", async () => {
    const f = await fixture();
    f.onProduction();
    await f.gate(true);
    const fake = productionAuthority();
    const real = fiscalNfse.resolveEndpoint;
    vi.spyOn(fiscalNfse, "resolveEndpoint").mockImplementation((target) => ({
      ...real(target),
      host: "sefin.nfse.example",
    }));
    expect(await code(probe(f))).toBe("PROBE_HOST_DENIED");
    expect(fake).not.toHaveBeenCalled();
    expect((await history(f)).map((row) => row.result)).toEqual(["authorized", "failed"]);
  });

  it("o transporte do probe só faz GET sem corpo", async () => {
    const f = await fixture();
    f.onProduction();
    await f.gate(true);
    const fake = productionAuthority();
    vi.spyOn(fiscalNfse.nacional, "consultByDps").mockImplementation(async (_, io) => {
      await io.transport({ method: "POST", url: `${SEFIN}/nfse`, headers: {}, body: "{}" });
      throw new Error("unreachable");
    });
    expect(await code(probe(f))).toBe("PROBE_GET_ONLY");
    expect(fake).not.toHaveBeenCalled();
  });

  it("falha de transporte na verificação grava failed, sem single", async () => {
    const f = await fixture();
    const issuance = await authorized(f);
    f.onProduction();
    await f.gate(true);
    vi.spyOn(certificateTransport, "certificateRequest").mockImplementation(async () => {
      throw new Error("CERTIFICATE_TIMEOUT");
    });
    const result = await verifyIssued(f, issuance.id);
    expect(result).toMatchObject({ single: null, dps: { transportError: "CERTIFICATE_TIMEOUT" } });
    const last = (await history(f)).at(-1)!;
    expect(last).toMatchObject({ kind: "verify-issued", result: "failed" });
    expect(last).not.toHaveProperty("single");
  });

  it("toda recusa depois do operador válido fica no histórico, com o código", async () => {
    const f = await fixture();
    const issuance = await authorized(f);
    f.onProduction();
    await f.gate(true);
    const fake = productionAuthority({ dpsKey: KEY });
    const other = await f.t.run((ctx) =>
      ctx.db.insert("organizations", {
        name: "Outra organização sintética",
        slug: `outra-${crypto.randomUUID()}`,
        ownerCount: 1,
        memberCount: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
    const processing = await f.request("ainda-processando-historico");
    expect(await code(probe(f, { organizationId: other }))).toBe("NOT_FOUND");
    expect(
      await code(
        f.t.action(internal.issuanceProbe.verifyIssued, {
          ...probeArgs(f, { organizationId: other }),
          issuanceId: issuance.id as Id<"issuances">,
        }),
      ),
    ).toBe("NOT_FOUND");
    expect(await code(verifyIssued(f, processing.issuance.id))).toBe("ISSUANCE_NOT_AUTHORIZED");
    // Without a usable certificate.
    await f.t.run(async (ctx) => {
      const head = (await ctx.db.query("certificateHeads").first())!;
      await ctx.db.patch("certificateHeads", head._id, { activeId: undefined });
    });
    expect(await code(probe(f))).toBe("CERTIFICATE_UNAVAILABLE");
    f.onProduction();
    expect(await code(probe(f))).toBe("CERTIFICATE_UNAVAILABLE");
    expect(fake).not.toHaveBeenCalled();
    const rows = await history(f);
    expect(rows.map((row) => `${row.kind}:${row.result}:${row.code}`)).toEqual([
      "probe:denied:NOT_FOUND",
      "verify-issued:denied:NOT_FOUND",
      "verify-issued:denied:ISSUANCE_NOT_AUTHORIZED",
      "probe:denied:CERTIFICATE_UNAVAILABLE",
      "probe:denied:CERTIFICATE_UNAVAILABLE",
    ]);
    expect(rows.every((row) => row.operator === "operador-freecorps")).toBe(true);
  });

  it("empresa de demonstração: recusa com histórico", async () => {
    const f = await fixture({ kind: "demonstration" });
    f.onProduction();
    await f.gate(true);
    expect(await code(probe(f))).toBe("ISSUANCE_DEMONSTRATION_DENIED");
    expect((await history(f)).map((row) => `${row.result}:${row.code}`)).toEqual([
      "denied:ISSUANCE_DEMONSTRATION_DENIED",
    ]);
  });

  it("verificação recusa com a emissão cortada no site, com histórico", async () => {
    const f = await fixture();
    const issuance = await authorized(f);
    const fake = productionAuthority({ dpsKey: KEY });
    f.onProduction(null);
    expect(await code(verifyIssued(f, issuance.id))).toBe("ISSUANCE_PROBE_DISABLED");
    expect(fake).not.toHaveBeenCalled();
    expect((await history(f)).at(-1)).toMatchObject({
      kind: "verify-issued",
      result: "denied",
      code: "ISSUANCE_PROBE_DISABLED",
      issuanceId: issuance.id,
    });
  });

  it("verifica só emissão para producao e sefin-nacional, com chave", async () => {
    const f = await fixture();
    const issuance = await authorized(f);
    f.onProduction();
    await f.gate(true);
    const fake = productionAuthority({ dpsKey: KEY });
    const id = issuance.id as Id<"issuances">;
    const before = (await f.issuanceRow(issuance.id))!;
    for (const change of [
      { transport: "producao-restrita" as const },
      { target: "campinas-adn" },
      { accessKey: undefined },
    ]) {
      await f.t.run((ctx) => ctx.db.patch("issuances", id, change));
      expect(await code(verifyIssued(f, issuance.id))).toBe("ISSUANCE_NOT_AUTHORIZED");
      await f.t.run((ctx) =>
        ctx.db.patch("issuances", id, {
          transport: before.transport,
          target: before.target,
          accessKey: before.accessKey,
        }),
      );
    }
    expect(fake).not.toHaveBeenCalled();
  });

  it("verifica nota cancelada", async () => {
    const f = await fixture();
    const issuance = await authorized(f);
    f.onProduction();
    await f.gate(true);
    await f.t.run((ctx) =>
      ctx.db.patch("issuances", issuance.id as Id<"issuances">, { state: "cancelled" }),
    );
    const fake = productionAuthority({
      dpsKey: KEY,
      nfse: nfseOf(await f.dpsOf(issuance.id)),
      events: [
        `<evento xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01"><infEvento Id="EVT${KEY}101101001">` +
          `<verAplic>SefinNac</verAplic><ambGer>2</ambGer><nSeqEvento>1</nSeqEvento>` +
          `<dhProc>2026-12-08T14:05:00-03:00</dhProc><nDFSe>1</nDFSe><pedRegEvento versao="1.01">` +
          `<infPedReg Id="PRE${KEY}101101"><tpAmb>1</tpAmb><chNFSe>${KEY}</chNFSe>` +
          `<e101101><cMotivo>1</cMotivo></e101101></infPedReg></pedRegEvento></infEvento></evento>`,
      ],
    });
    expect(await verifyIssued(f, issuance.id)).toMatchObject({
      single: true,
      events: {
        outcome: "found",
        items: [{ type: "101101", sequence: 1, processedAt: "2026-12-08T14:05:00-03:00" }],
        cancelled: true,
        siteCancelled: true,
        matches: true,
      },
    });
    // Only the Sefin of production, by GET.
    expect(fake.mock.calls.map(([t]) => [t.body, t.allowedOrigins?.join()]).at(-1)).toEqual([
      undefined,
      "https://sefin.nfse.gov.br",
    ]);
  });

  it.each([
    ["a mesma chave, mas a NFS-e de outra DPS", { sameKey: true, sameDps: false }],
    ["outra chave, com a NFS-e da mesma DPS", { sameKey: false, sameDps: true }],
  ])("single é falso com %s", async (_, answer) => {
    const f = await fixture();
    const issuance = await authorized(f);
    f.onProduction();
    await f.gate(true);
    const dps = await f.dpsOf(issuance.id);
    productionAuthority({
      dpsKey: answer.sameKey ? KEY : `3550308${"6".repeat(43)}`,
      nfse: nfseOf(answer.sameDps ? dps : '<DPS><infDPS Id="DPS-outra"></infDPS></DPS>'),
    });
    expect(await verifyIssued(f, issuance.id)).toMatchObject({ single: false });
    expect((await history(f)).at(-1)).toMatchObject({ result: "success", single: false });
  });

  it("DPS sem resposta conclusiva deixa single nulo", async () => {
    const f = await fixture();
    const issuance = await authorized(f);
    f.onProduction();
    await f.gate(true);
    productionAuthority({ dpsKey: null, nfse: null });
    expect(await verifyIssued(f, issuance.id)).toMatchObject({
      dps: { outcome: "not-found" },
      single: null,
    });
    expect((await history(f)).at(-1)).toMatchObject({ result: "success", single: null });
  });

  it("o fechamento só vale para uma linha autorizada da mesma empresa, uma vez", async () => {
    const f = await fixture();
    f.onProduction();
    await f.gate(true);
    productionAuthority();
    await probe(f);
    const rows = await history(f);
    const started = rows[0]!;
    const certificate = (await f.t.run((ctx) => ctx.db.query("certificates").first()))!;
    const close = (
      eventId: Id<"issuanceProbeEvents">,
      companyId = f.scope.companyId,
      certificateId = certificate._id,
    ) =>
      f.t.mutation(internal.certificateUse.completeProbe, {
        organizationId: f.scope.organizationId,
        companyId,
        eventId,
        certificateId,
        version: certificate.version,
        result: "success",
        reads: [],
      });
    // A second closing, a closing of the closing row itself, or by another company, adds nothing.
    const other = await f.t.run(async (ctx) => {
      const company = (await ctx.db.get("companies", f.scope.companyId))!;
      const { _id, _creationTime, ...rest } = company;
      return ctx.db.insert("companies", { ...rest, cnpj: "11444777000161" });
    });
    // Another company with its own certificate cannot close a run still open of this company.
    const otherCertificate = await f.t.run(async (ctx) => {
      const { _id, _creationTime, ...rest } = certificate;
      return ctx.db.insert("certificates", { ...rest, companyId: other });
    });
    const open = await f.t.mutation(internal.certificateUse.authorizeProbe, {
      ...probeArgs(f),
      kind: "probe",
      environment: "producao",
    });
    if ("denied" in open) throw new Error("expected an authorized run");
    await close(open.eventId, other, otherCertificate);
    expect((await history(f)).filter((row) => row.startedId === open.eventId)).toEqual([]);
    await close(started._id);
    await close(rows[1]!._id);
    // A denied row is never closed.
    f.onProduction(null);
    await code(probe(f));
    const denied = (await history(f)).at(-1)!;
    await close(denied._id);
    expect((await history(f)).length).toBe(4);
  });
  // -------------------------------------------------------------------------------------------
  // Distribution of the ADN (#16): synthetic queue, the ADN of production replaced.

  describe("distribuição do ADN (issuanceProbe.distribution)", () => {
    const distribution = (f: Fixture, extra: Record<string, unknown> = {}) =>
      f.t.action(
        internal.issuanceProbe.distribution,
        probeArgs(f, { reason: "Prova da distribuição do ADN (#16)", ...extra }),
      );
    const dfe = (path: string) => /\/contribuintes\/DFe\/(\d+)/.exec(path);
    const lot = (docs: { nsu: number; xml: string; type?: string; key?: string }[]) =>
      json(200, {
        StatusProcessamento: "DOCUMENTOS_LOCALIZADOS",
        LoteDFe: docs.map((doc) => ({
          NSU: doc.nsu,
          ChaveAcesso: doc.key ?? KEY,
          TipoDocumento: doc.type ?? "NFSE",
          ArquivoXml: gzipB64(doc.xml),
          DataHoraGeracao: "2026-10-08T12:00:00-03:00",
        })),
      });
    const empty = json(404, {
      StatusProcessamento: "NENHUM_DOCUMENTO_LOCALIZADO",
      LoteDFe: [],
      Erros: [{ Codigo: "E2220", Descricao: "Nenhum documento localizado" }],
    });
    /** The ADN of production with a queue; `answer` maps an NSU asked to the response. */
    function adn(answer: (nsu: number, lote: boolean) => ReturnType<typeof json>) {
      return vi
        .spyOn(certificateTransport, "certificateRequest")
        .mockImplementation(async (target) => {
          const url = new URL(target.url);
          if (url.pathname === "/contribuintes/swagger/v1/swagger.json")
            return json(200, {
              openapi: "3.0.1",
              info: { title: "API Contribuintes", version: "v1" },
              servers: [{ url: "/contribuintes" }],
              paths: {
                "/contribuintes/DFe/{NSU}": {
                  parameters: [{ $ref: "#/components/parameters/Nsu" }],
                  get: {
                    parameters: [
                      { name: "cnpjConsulta", in: "query" },
                      { name: "lote", in: "query", required: false },
                      { name: "texto livre com espaço", in: "query" },
                    ],
                  },
                },
              },
              components: {
                parameters: { Nsu: { name: "NSU", in: "path", required: true } },
              },
            });
          const match = dfe(url.pathname);
          if (match) return answer(Number(match[1]), url.searchParams.get("lote") === "true");
          return json(404, {});
        });
    }

    it("lê a fila só com GET no ADN de produção, sem XML no resultado, e diz o que saiu do site", async () => {
      const f = await fixture();
      const issuance = await authorized(f);
      const here = nfseOf(await f.dpsOf(issuance.id));
      const cnpj = (await f.t.run((ctx) => ctx.db.get("companies", f.scope.companyId)))!.cnpj;
      const outsideKey = `3550308${"6".repeat(43)}`;
      // Issued elsewhere (Emissor Nacional) to the company as the taker.
      const outside =
        `<NFSe><infNFSe Id="NFS${outsideKey}"><emit><CNPJ>11444777000161</CNPJ></emit>` +
        `<DPS><infDPS Id="DPS355030821144477700016100001000000000000099">` +
        `<prest><CNPJ>11444777000161</CNPJ></prest><toma><CNPJ>${cnpj}</CNPJ></toma>` +
        `</infDPS></DPS></infNFSe></NFSe>`;
      const queue = [
        { nsu: 1, xml: here },
        { nsu: 2, xml: outside, key: outsideKey },
        { nsu: 3, xml: "<evento>sintético</evento>", type: "EVENTO" },
      ];
      const fake = adn((nsu) => {
        const docs = queue.filter((doc) => doc.nsu >= Math.max(nsu, 1));
        return docs.length ? lot(docs) : empty;
      });
      const result = await distribution(f, { nsu: 0 });
      expect(fake.mock.calls.map(([target]) => new URL(target.url).pathname)).toEqual([
        "/contribuintes/swagger/v1/swagger.json",
        "/contribuintes/DFe/0",
        "/contribuintes/DFe/3",
        "/contribuintes/DFe/4",
        "/contribuintes/DFe/0",
        "/contribuintes/DFe/1",
      ]);
      for (const [target] of fake.mock.calls) {
        expect(target.body).toBeUndefined();
        expect(target.allowedOrigins).toEqual(["https://adn.nfse.gov.br"]);
      }
      expect(result.openapi).toMatchObject({
        httpStatus: 200,
        title: "API Contribuintes",
        servers: ["/contribuintes"],
        paths: [
          {
            path: "/contribuintes/DFe/{NSU}",
            methods: ["GET"],
            parameters: ["path:NSU*", "query:cnpjConsulta", "query:lote"],
          },
        ],
      });
      expect(result.openapi.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(result.reads.map((r) => `${r.purpose}:${r.nsu}:${r.outcome}`)).toEqual([
        "page:0:documents",
        "page:3:documents",
        "page:4:empty",
        "repeat:0:documents",
        "cursor-one:1:documents",
      ]);
      expect(result.reads[0]!.documents.map((d) => [d.nsu, d.roles, d.issuedHere])).toEqual([
        [1, ["emit", "prest"], true],
        [2, ["toma"], false],
        [3, [], null],
      ]);
      // This queue includes the NSU asked: asking at the last one read shows it again.
      expect(result).toMatchObject({
        inclusive: true,
        repeatMatches: true,
        zeroEqualsOne: true,
        lastNsu: 3,
        ended: true,
      });
      expect(JSON.stringify(result)).not.toContain("<NFSe");
      const rows = await history(f);
      expect(rows.slice(-2).map((row) => `${row.kind}:${row.environment}:${row.result}`)).toEqual([
        "probe:producao:authorized",
        "probe:producao:success",
      ]);
      expect(rows.at(-1)!.reads!.length).toBe(fake.mock.calls.length);
    });

    it("fica dentro do orçamento numa fila longa e tenta os parâmetros de lote uma vez", async () => {
      const f = await fixture();
      f.onProduction();
      await f.gate(true);
      // The plain path answers another shape; with the lote parameters, an endless queue.
      const fake = adn((nsu, lote) =>
        lote
          ? lot([
              { nsu: nsu + 1, xml: "<NFSe/>" },
              { nsu: nsu + 2, xml: "<NFSe/>" },
            ])
          : json(200, { mensagem: "parâmetros ausentes" }),
      );
      const result = await distribution(f, { nsu: 0 });
      const reads = fake.mock.calls.filter(([target]) => dfe(target.url));
      expect(reads.length).toBeLessThanOrEqual(6);
      expect(result.reads.map((r) => `${r.purpose}:${r.nsu}:${r.lote}:${r.outcome}`)).toEqual([
        "page:0:false:uncertain",
        "page:0:true:documents",
        "page:2:true:documents",
        "page:4:true:documents",
        "repeat:0:true:documents",
        "cursor-one:1:true:documents",
      ]);
      expect(result.reads[0]!.diagnostic).toMatchObject({ keys: ["mensagem"] });
      // An exclusive queue: asking at the last NSU read gives the next one, none skipped.
      expect(result.reads[2]!.documents[0]!.nsu).toBe(3);
      expect(result).toMatchObject({
        inclusive: false,
        zeroEqualsOne: false,
        lastNsu: 6,
        ended: false,
      });
    });

    it("começa no NSU 0 e mostra os códigos e campos da recusa, nunca os textos", async () => {
      const f = await fixture();
      f.onProduction();
      await f.gate(true);
      const fake = adn((nsu, lote) =>
        lote
          ? lot([{ nsu, xml: "<NFSe/>" }])
          : json(400, {
              StatusProcessamento: "REJEICAO",
              LoteDFe: null,
              Erros: [{ Codigo: "E2225", Descricao: "Parâmetro sintético inválido" }],
            }),
      );
      const result = await distribution(f, { pages: 1 });
      const cnpj = (await f.t.run((ctx) => ctx.db.get("companies", f.scope.companyId)))!.cnpj;
      // Every query carries the company's own CNPJ; `lote` only after a refusal.
      expect(fake.mock.calls.map(([target]) => target.url.split("/DFe/")[1])).toEqual([
        undefined,
        `0?cnpjConsulta=${cnpj}`,
        `0?cnpjConsulta=${cnpj}&lote=true`,
        `0?cnpjConsulta=${cnpj}&lote=true`,
        `1?cnpjConsulta=${cnpj}&lote=true`,
      ]);
      expect(result.reads[0]).toMatchObject({
        nsu: 0,
        outcome: "rejected",
        httpStatus: 400,
        status: "REJEICAO",
        codes: ["E2225"],
        itemKeys: ["Codigo", "Descricao"],
      });
      expect(JSON.stringify(result)).not.toContain("sintético inválido");
      expect(result.reads.map((r) => r.purpose)).toEqual(["page", "page", "repeat", "cursor-one"]);
    });

    it("recusa empresa sem liberação e pedido inválido sem tocar o ADN", async () => {
      const f = await fixture();
      const fake = adn(() => empty);
      f.onProduction();
      expect(await code(distribution(f))).toBe("ISSUANCE_PROBE_DISABLED");
      await f.gate(true);
      for (const extra of [{ pages: 4 }, { pages: 0 }, { nsu: -1 }, { nsu: 1.5 }])
        expect(await code(distribution(f, extra))).toBe("INVALID_REQUEST");
      expect(fake).not.toHaveBeenCalled();
      expect((await history(f)).map((row) => `${row.result}:${row.code ?? ""}`)).toEqual([
        "denied:ISSUANCE_PROBE_DISABLED",
      ]);
    });

    it("empresa arquivada: a fila é recusada e registrada; conexão e nota emitida ainda se conferem (#1040)", async () => {
      const f = await fixture();
      const issuance = await authorized(f);
      await archiveCompany(f.t, f.scope.companyId);
      const fake = adn(() => empty);
      const past = (await history(f)).length;
      expect(await code(distribution(f))).toBe("COMPANY_ARCHIVED");
      expect(fake).not.toHaveBeenCalled();
      expect(
        (await history(f)).slice(past).map((row) => `${row.kind}:${row.result}:${row.code}`),
      ).toEqual(["probe:denied:COMPANY_ARCHIVED"]);
      productionAuthority();
      expect(await code(probe(f))).toBe("OK");
      expect(await code(verifyIssued(f, issuance.id))).toBe("OK");
    });

    it("acesso negado e falha de rede ficam no resultado e no histórico", async () => {
      const f = await fixture();
      f.onProduction();
      await f.gate(true);
      vi.spyOn(certificateTransport, "certificateRequest").mockImplementation(async (target) => {
        if (target.url.includes("swagger")) throw new Error("CERTIFICATE_TIMEOUT");
        return json(403, {});
      });
      const result = await distribution(f);
      expect(result.openapi).toMatchObject({
        httpStatus: null,
        transportError: "CERTIFICATE_TIMEOUT",
      });
      expect(result.reads.map((r) => `${r.outcome}:${r.code}`)).toEqual([
        "transient:ADN_ACCESS_DENIED",
      ]);
      expect((await history(f)).at(-1)!.reads!.map((r) => r.outcome)).toEqual([
        "CERTIFICATE_TIMEOUT",
        "transient",
      ]);
    });
  });
});
