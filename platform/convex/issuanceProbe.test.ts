import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
// Same source module the platform resolves under test, so the XSD catalog is registered once.
import { gzipB64 } from "../../packages/fiscal-nfse/src/index";
import {
  SYNTHETIC_ISSUER_CNPJ as ISSUER_CNPJ,
  usePlatformEnvironment,
} from "../../tests/helpers/platform";
import {
  PARAMETER_BODY_LIMIT,
  boundedBody,
  parameterCompetence,
  parameterServiceCode,
} from "./issuanceProbe";
import {
  fixture,
  type Fixture,
  code,
  installCertificate,
  openRestricted,
  certificateUses,
  fakeAuthority,
  domestic,
  drive,
  request,
  view,
  xmlOf,
  GENERATED,
} from "../../tests/helpers/issuance";

/**
 * issuanceProbe.verify: mTLS and adhesion, and the municipal parameters.
 * Every company, CNPJ, CPF and taker is synthetic; nothing here reaches a tax authority, so
 * nothing here proves an authorization.
 */
const NOW = Date.UTC(2026, 9, 8, 15); // Thursday, 08/10/2026 12:00 in Brasília

usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3257",
  secret: "synthetic-issuance",
  now: NOW,
});

describe("verificação de mTLS e adesão (issuanceProbe.verify)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const probe = (
    f: Fixture,
    extra: { productionAdhesion?: boolean; operator?: string; reason?: string } = {},
  ) =>
    f.t.action(internal.issuanceProbe.verify, {
      organizationId: f.where.organizationId,
      companyId: f.where.companyId,
      operator: extra.operator ?? "operador-freecorps",
      reason: extra.reason ?? "Fase 3: prova de mTLS antes da primeira emissão",
      ...(extra.productionAdhesion ? { productionAdhesion: true } : {}),
    });
  const answers = () =>
    fakeAuthority().mockImplementation(async (target) => {
      // Sefin: 404 with the national envelope. IMA: a route 404 in HTML, which is inconclusive.
      if (target.url.includes("/SefinNacional/dps/"))
        return {
          status: 404,
          body: Buffer.from(JSON.stringify({ tipoAmbiente: 2, versaoAplicativo: "1.0" })),
          contentType: "application/json",
        };
      if (target.url.includes("/dps/"))
        return {
          status: 404,
          body: Buffer.from("<html><body>Not Found</body></html>"),
          contentType: "text/html",
        };
      if (target.url.startsWith("https://sefin."))
        return {
          status: 200,
          body: Buffer.from(
            JSON.stringify({
              parametrosConvenio: { aderenteAmbienteNacional: 1, aderenteEmissorNacional: 0 },
            }),
          ),
        };
      throw new Error("CERTIFICATE_NETWORK_ERROR");
    });

  it("fica fechada sem a política do deployment e audita a recusa", async () => {
    const f = await fixture();
    await installCertificate(f);
    const authority = answers();
    expect(await code(probe(f))).toBe("ISSUANCE_PROBE_DISABLED");
    openRestricted("outraempresa");
    expect(await code(probe(f))).toBe("ISSUANCE_PROBE_DISABLED");
    expect(authority).not.toHaveBeenCalled();
    expect(await certificateUses(f)).toEqual(["nfse-probe:denied", "nfse-probe:denied"]);
    openRestricted(f.where.companyId);
    // The certificate audit, which the customer may see, never carries the login.
    const actors = await f.t.run(async (ctx) =>
      (await ctx.db.query("certificateAudit").collect()).map((row) => row.actor),
    );
    expect(actors.length).toBeGreaterThan(0);
    expect(actors.every((actor) => actor === "operator:freecorps")).toBe(true);
    // Same person and reason rules as the gate: a GitHub login and safe text.
    for (const operator of ["operador@freecorps", "", "-x"])
      expect(await code(probe(f, { operator }))).toBe("INVALID_REQUEST");
    for (const reason of [
      "curto",
      "Motivo sintético \u202e invertido",
      "Motivo sintético \u0085 C1",
      "Motivo sintético \u200f marcado",
    ])
      expect(await code(probe(f, { reason }))).toBe("INVALID_REQUEST");
  });

  it("consulta uma DPS inexistente e a adesão, só com GET e só na produção restrita", async () => {
    const f = await fixture();
    const certificateId = await installCertificate(f);
    openRestricted(f.where.companyId);
    const authority = answers();
    const result = await probe(f);
    const dpsId = `DPS35095022${ISSUER_CNPJ}49999${"9".repeat(15)}`;
    expect(result).toEqual({
      certificate: { id: certificateId, version: 1 },
      dpsId,
      consultations: [
        {
          target: "sefin-nacional",
          host: "sefin.producaorestrita.nfse.gov.br",
          outcome: "not-found",
          code: null,
          httpStatus: 404,
          transportError: null,
          diagnostic: null,
        },
        {
          target: "campinas-adn",
          host: "preprod-nfseapi.ima.sp.gov.br",
          outcome: "uncertain",
          code: "CONSULT_INCONCLUSIVE",
          httpStatus: 404,
          transportError: null,
          diagnostic: { httpStatus: 404, contentType: "text/html", body: "html", keys: [] },
        },
      ],
      adhesion: [
        {
          source: "sefin-producao-restrita",
          host: "sefin.producaorestrita.nfse.gov.br",
          httpStatus: 200,
          aderenteAmbienteNacional: 1,
          aderenteEmissorNacional: 0,
          code: null,
        },
        {
          source: "adn-producao-restrita",
          host: "adn.producaorestrita.nfse.gov.br",
          httpStatus: null,
          aderenteAmbienteNacional: null,
          aderenteEmissorNacional: null,
          code: "CERTIFICATE_NETWORK_ERROR",
        },
      ],
      parameters: [],
    });
    const urls = authority.mock.calls.map(([target]) => target.url);
    expect(urls).toEqual([
      `https://sefin.producaorestrita.nfse.gov.br/SefinNacional/dps/${dpsId.slice(3)}`,
      `https://preprod-nfseapi.ima.sp.gov.br/notafiscal-ws/nfse/dps/${dpsId}`,
      "https://sefin.producaorestrita.nfse.gov.br/SefinNacional/parametros_municipais/3509502/convenio",
      "https://adn.producaorestrita.nfse.gov.br/parametrizacao/3509502/convenio",
    ]);
    for (const [target] of authority.mock.calls) {
      expect(target.body).toBeUndefined();
      expect(target.allowedOrigins).toEqual([new URL(target.url).origin]);
    }
    // Nothing reserved, created or persisted besides the audit of the use.
    const state = await f.t.run(async (ctx) => ({
      operations: await ctx.db.query("operations").collect(),
      sequences: await ctx.db.query("dpsSequences").collect(),
    }));
    expect(state).toEqual({ operations: [], sequences: [] });
    expect(await certificateUses(f)).toEqual(["nfse-probe:authorized", "nfse-probe:success"]);
  });

  it("lê a adesão no ADN de produção só quando o operador pede, e nunca toca a Sefin de produção", async () => {
    const f = await fixture();
    await installCertificate(f);
    openRestricted(f.where.companyId);
    const authority = answers();
    const restricted = authority.getMockImplementation()!;
    authority.mockImplementation(async (target, material) =>
      target.url.startsWith("https://adn.nfse.gov.br/")
        ? {
            status: 200,
            body: Buffer.from(JSON.stringify({ aderenteEmissorNacional: 1 })),
          }
        : restricted(target, material),
    );
    const result = await probe(f, { productionAdhesion: true });
    expect(result.adhesion.map((a) => a.source)).toEqual([
      "sefin-producao-restrita",
      "adn-producao-restrita",
      "adn-producao",
    ]);
    const hosts = authority.mock.calls.map(([target]) => new URL(target.url).host);
    expect(hosts).toContain("adn.nfse.gov.br");
    expect(hosts).not.toContain("sefin.nfse.gov.br");
    expect(hosts).not.toContain("nfseapi.campinas.sp.gov.br");
    expect(authority.mock.calls.at(-1)![0].url).toBe(
      "https://adn.nfse.gov.br/parametrizacao/3509502/convenio",
    );
    // The ADN answers feed the acceptance gate (#814); the restricted one failed, and a failure
    // records only the attempt. The Sefin's reading of the agreement is not recorded.
    const rows = await f.t.run((ctx) => ctx.db.query("municipalAdhesions").collect());
    expect(
      rows.map(({ world, municipalityCode, emissorNacional, readAt, outcome }) => ({
        world,
        municipalityCode,
        emissorNacional,
        read: readAt !== undefined,
        outcome,
      })),
    ).toEqual([
      {
        world: "producao-restrita",
        municipalityCode: "3509502",
        emissorNacional: undefined,
        read: false,
        outcome: "CERTIFICATE_NETWORK_ERROR",
      },
      {
        world: "producao",
        municipalityCode: "3509502",
        emissorNacional: 1,
        read: true,
        outcome: "200",
      },
    ]);
  });
});

describe("parâmetros municipais (issuanceProbe.verify com parameters)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  type Parameters = {
    serviceCode: string;
    competence: string;
    benefitNumber?: string;
    production?: boolean;
  };
  const probe = (f: Fixture, parameters: Parameters) =>
    f.t.action(internal.issuanceProbe.verify, {
      organizationId: f.where.organizationId,
      companyId: f.where.companyId,
      operator: "operador-freecorps",
      reason: "Fase 3: alíquota do ISS que o fisco aplica em Campinas",
      parameters,
    });
  const rate = {
    aliquotas: {
      "01.05.01.001": [{ Incidencia: "SIM", Aliq: 2.0, DtIni: "2026-01-01T00:00:00", DtFim: null }],
    },
    mensagem: "Alíquotas recuperadas com sucesso.",
  };
  const bigBody = JSON.stringify({ retencoes: "é".repeat(70_000) });
  const answers = () =>
    fakeAuthority().mockImplementation(async (target) => {
      const url = target.url;
      if (url.includes("/dps/")) return { status: 404, body: Buffer.from("") };
      if (url.endsWith("/convenio")) return { status: 200, body: Buffer.from("{}") };
      if (url.endsWith("/aliquota"))
        return { status: 200, body: Buffer.from(JSON.stringify(rate)) };
      if (url.endsWith("/historicoaliquotas")) return { status: 200, body: Buffer.from("<html>") };
      if (url.endsWith("/regimes_especiais"))
        return { status: 200, body: Buffer.from(JSON.stringify({ $id: "1", regimes: [] })) };
      if (url.endsWith("/retencoes")) return { status: 200, body: Buffer.from(bigBody) };
      throw new Error("CERTIFICATE_TIMEOUT");
    });

  it("normaliza o código do serviço e a competência como o ADN exige", () => {
    expect(parameterServiceCode("010501")).toBe("01.05.01.000");
    expect(parameterServiceCode("010501001")).toBe("01.05.01.001");
    expect(parameterServiceCode("01.05.01.001")).toBe("01.05.01.001");
    for (const bad of ["01050", "0105010010", "01-05-01", "1.05.01", "../convenio"])
      expect(parameterServiceCode(bad)).toBeNull();
    expect(parameterCompetence("2026-10")).toBe("2026-10-01");
    expect(parameterCompetence("2026-10-31")).toBe("2026-10-31");
    for (const bad of ["2026-13", "2026-02-30", "10-01-2026", "2026-10-01T00:00:00", "2026/10"])
      expect(parameterCompetence(bad)).toBeNull();
  });

  it("devolve o corpo parseado só até o limite, sem chaves inválidas no Convex", () => {
    expect(boundedBody('{"a":1}')).toEqual({
      bytes: 7,
      json: { a: 1 },
      text: null,
      truncated: false,
    });
    expect(boundedBody('{"$id":1}')).toMatchObject({
      json: null,
      text: '{"$id":1}',
      truncated: false,
    });
    // At the Convex value limits (8192 values, 1024 entries, 1024-character field names) the body
    // is parsed; one past them comes back as text instead of failing the probe result.
    const list = (n: number) => JSON.stringify({ itens: Array.from({ length: n }, () => 0) });
    const keys = (n: number) =>
      JSON.stringify(Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, i])));
    const named = (n: number) => JSON.stringify({ ["k".repeat(n)]: 1 });
    for (const fits of [list(8192), keys(1024), named(1024)])
      expect(boundedBody(fits)).toMatchObject({ json: JSON.parse(fits), text: null });
    for (const over of [list(8193), keys(1025), named(1025)])
      expect(boundedBody(over)).toMatchObject({ json: null, text: over, truncated: false });
    // The 45.487-byte `retencoes` the ADN of production answered (#830) now fits whole.
    const retencoes = JSON.stringify({ retencoes: "a".repeat(45 * 1024) });
    expect(boundedBody(retencoes)).toMatchObject({ truncated: false, text: null });
    const cut = boundedBody(bigBody);
    expect(cut.truncated).toBe(true);
    expect(cut.json).toBeNull();
    expect(Buffer.byteLength(cut.text!)).toBeLessThanOrEqual(PARAMETER_BODY_LIMIT);
    expect(cut.text!.endsWith("�")).toBe(false);
  });

  it("lê alíquota, histórico, regimes, retenções e benefício só com GET no ADN restrito", async () => {
    const f = await fixture();
    await installCertificate(f);
    openRestricted(f.where.companyId);
    const authority = answers();
    const result = await probe(f, {
      serviceCode: "010501001",
      competence: "2026-10",
      benefitNumber: "35095020100001",
    });
    const base = "/parametrizacao/3509502";
    expect(result.parameters).toEqual([
      {
        source: "adn-producao-restrita",
        query: "aliquota",
        host: "adn.producaorestrita.nfse.gov.br",
        path: `${base}/01.05.01.001/2026-10-01/aliquota`,
        httpStatus: 200,
        bytes: Buffer.byteLength(JSON.stringify(rate)),
        json: rate,
        text: null,
        truncated: false,
        code: null,
      },
      expect.objectContaining({
        query: "historicoaliquotas",
        path: `${base}/01.05.01.001/historicoaliquotas`,
        json: null,
        text: "<html>",
      }),
      expect.objectContaining({
        query: "regimes_especiais",
        path: `${base}/01.05.01.001/2026-10-01/regimes_especiais`,
        json: null,
      }),
      expect.objectContaining({
        query: "retencoes",
        path: `${base}/2026-10-01/retencoes`,
        bytes: Buffer.byteLength(bigBody),
        json: null,
        truncated: true,
      }),
      {
        source: "adn-producao-restrita",
        query: "beneficio",
        host: "adn.producaorestrita.nfse.gov.br",
        path: `${base}/35095020100001/2026-10-01/beneficio`,
        httpStatus: null,
        bytes: null,
        json: null,
        text: null,
        truncated: false,
        code: "CERTIFICATE_TIMEOUT",
      },
    ]);
    for (const [target] of authority.mock.calls) {
      expect(target.body).toBeUndefined();
      expect(target.allowedOrigins).toEqual([new URL(target.url).origin]);
    }
    const hosts = new Set(authority.mock.calls.map(([target]) => new URL(target.url).host));
    expect(hosts).not.toContain("adn.nfse.gov.br");
    expect(hosts).not.toContain("sefin.nfse.gov.br");
    const state = await f.t.run(async (ctx) => ({
      operations: await ctx.db.query("operations").collect(),
      sequences: await ctx.db.query("dpsSequences").collect(),
    }));
    expect(state).toEqual({ operations: [], sequences: [] });
    expect(await certificateUses(f)).toEqual(["nfse-probe:authorized", "nfse-probe:success"]);
  });

  it("lê no ADN de produção só com production, e nunca toca a Sefin nem a IMA de produção", async () => {
    const f = await fixture();
    await installCertificate(f);
    openRestricted(f.where.companyId);
    const authority = answers();
    const result = await probe(f, {
      serviceCode: "010501",
      competence: "2026-10-15",
      production: true,
    });
    expect(result.parameters.map((read) => `${read.source} ${read.query}`)).toEqual([
      "adn-producao-restrita aliquota",
      "adn-producao-restrita historicoaliquotas",
      "adn-producao-restrita regimes_especiais",
      "adn-producao-restrita retencoes",
      "adn-producao aliquota",
      "adn-producao historicoaliquotas",
      "adn-producao regimes_especiais",
      "adn-producao retencoes",
    ]);
    const urls = authority.mock.calls.map(([target]) => target.url);
    expect(urls).toContain(
      "https://adn.nfse.gov.br/parametrizacao/3509502/01.05.01.000/2026-10-15/aliquota",
    );
    const hosts = urls.map((url) => new URL(url).host);
    expect(hosts).not.toContain("sefin.nfse.gov.br");
    expect(hosts).not.toContain("nfseapi.campinas.sp.gov.br");
  });

  it("guarda as alíquotas lidas por mundo e o código que o histórico diz não ter dados (#815)", async () => {
    const f = await fixture();
    await installCertificate(f);
    openRestricted(f.where.companyId);
    const noData = JSON.stringify({ mensagem: "Nenhum registro encontrado." });
    fakeAuthority().mockImplementation(async (target) => {
      const url = target.url;
      const production = new URL(url).host === "adn.nfse.gov.br";
      if (url.includes("/dps/")) return { status: 404, body: Buffer.from("") };
      if (url.endsWith("/convenio")) return { status: 200, body: Buffer.from("{}") };
      // The restricted production has the code at 2%; production has no data for it.
      if (url.endsWith("/aliquota"))
        return production
          ? { status: 404, body: Buffer.from(noData) }
          : { status: 200, body: Buffer.from(JSON.stringify(rate)) };
      if (url.endsWith("/historicoaliquotas"))
        return production
          ? { status: 404, body: Buffer.from(noData) }
          : { status: 404, body: Buffer.from("<html>") };
      return { status: 404, body: Buffer.from(noData) };
    });
    await probe(f, { serviceCode: "010501001", competence: "2026-10", production: true });
    const rows = await f.t.run((ctx) => ctx.db.query("nfseMunicipalParameters").collect());
    expect(
      rows
        .map(({ world, municipalityCode, serviceCode, status, rates, readBy }) => ({
          world,
          municipalityCode,
          serviceCode,
          status,
          rates,
          readBy,
        }))
        .sort((a, b) => a.world.localeCompare(b.world)),
    ).toEqual([
      {
        world: "producao",
        municipalityCode: "3509502",
        serviceCode: "01.05.01.001",
        status: "absent",
        rates: [],
        readBy: "operador-freecorps",
      },
      {
        world: "producao-restrita",
        municipalityCode: "3509502",
        serviceCode: "01.05.01.001",
        status: "parametrized",
        rates: [{ rate: "2.0000", from: "2026-01-01", until: null }],
        readBy: "operador-freecorps",
      },
    ]);
    for (const row of rows) {
      expect(row.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(row.readAt).toBeGreaterThanOrEqual(NOW);
    }
    // A new read replaces the row of the code instead of piling up readings.
    await probe(f, { serviceCode: "010501001", competence: "2026-10", production: true });
    expect(
      await f.t.run(
        async (ctx) => (await ctx.db.query("nfseMunicipalParameters").collect()).length,
      ),
    ).toBe(2);
  });

  it("recusa parâmetros inválidos antes do cofre e fica fechada fora da política", async () => {
    const f = await fixture();
    await installCertificate(f);
    const authority = answers();
    openRestricted(f.where.companyId);
    for (const parameters of [
      { serviceCode: "0105", competence: "2026-10" },
      { serviceCode: "010501", competence: "10/2026" },
      { serviceCode: "010501", competence: "2026-10", benefitNumber: "../convenio" },
    ])
      expect(await code(probe(f, parameters))).toBe("INVALID_REQUEST");
    expect(await certificateUses(f)).toEqual([]);
    openRestricted("outraempresa");
    expect(await code(probe(f, { serviceCode: "010501", competence: "2026-10" }))).toBe(
      "ISSUANCE_PROBE_DISABLED",
    );
    expect(authority).not.toHaveBeenCalled();
    expect(await certificateUses(f)).toEqual(["nfse-probe:denied"]);
  });
});

describe("verificação da nota autorizada na produção restrita (issuanceProbe.verifyIssued)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const SEFIN = "https://sefin.producaorestrita.nfse.gov.br/SefinNacional";
  const KEY = `3550308${"4".repeat(43)}`;
  const json = (status: number, body: unknown) => ({
    status,
    body: Buffer.from(JSON.stringify(body)),
    contentType: "application/json",
  });
  const verifyIssued = (f: Fixture, issuanceId: string) =>
    f.t.action(internal.issuanceProbe.verifyIssued, {
      organizationId: f.where.organizationId,
      companyId: f.where.companyId,
      issuanceId: issuanceId as Id<"issuances">,
      operator: "operador-freecorps",
      reason: "Rodada da #244: consulta da DPS existente na Sefin restrita",
    });
  const history = (f: Fixture) => f.t.run((ctx) => ctx.db.query("issuanceProbeEvents").collect());
  const row = (f: Fixture, id: string) =>
    f.t.run((ctx) => ctx.db.get("issuances", id as Id<"issuances">));

  /** A sandbox issuance authorized by the (replaced) Sefin of the restricted production. */
  async function authorizedRestricted(f: Fixture) {
    openRestricted(f.where.companyId);
    const accepted = await request(f, "restrita-verificada", domestic());
    expect(accepted.issuance).toMatchObject({
      transport: "producao-restrita",
      target: "sefin-nacional",
    });
    const id = accepted.issuance.id;
    let nfse = "";
    fakeAuthority().mockImplementation(async (target) => {
      if (target.url === `${SEFIN}/nfse` && target.body !== undefined) {
        const sent = (await xmlOf(f.t, id, "dps"))[0]!;
        nfse =
          `<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01"><infNFSe Id="NFS${KEY}">` +
          `<nNFSe>11</nNFSe>${GENERATED}${sent.replace(/^<\?xml[^>]*\?>/, "")}</infNFSe></NFSe>`;
        return json(201, { chaveAcesso: KEY, nfseXmlGZipB64: gzipB64(nfse) });
      }
      return json(404, { erros: [{ Codigo: "E2220", Descricao: "Não encontrado" }] });
    });
    await drive(f.t, accepted.issuance.operationId);
    expect(await view(f, id)).toMatchObject({ state: "authorized", accessKey: KEY });
    // The submission's spy goes away here: a later `fakeAuthority()` would reuse it, and the
    // test's call list would start with this POST.
    vi.restoreAllMocks();
    return { id, dpsId: accepted.issuance.dpsId as string, nfse: () => nfse };
  }

  it("consulta a DPS e a NFS-e na Sefin restrita, só com GET e sem mudar a emissão", async () => {
    const f = await fixture();
    await installCertificate(f);
    const issuance = await authorizedRestricted(f);
    const before = await row(f, issuance.id);
    const uses = (await certificateUses(f)).length;
    const authority = fakeAuthority().mockImplementation(async (target) => {
      if (target.url.startsWith(`${SEFIN}/dps/`))
        return json(200, { tipoAmbiente: 2, chaveAcesso: KEY });
      if (target.url === `${SEFIN}/nfse/${KEY}`)
        return json(200, { nfseXmlGZipB64: gzipB64(issuance.nfse()) });
      return json(404, { erros: [{ Codigo: "E2220", Descricao: "Não encontrado" }] });
    });
    const result = await verifyIssued(f, issuance.id);
    expect(result).toMatchObject({
      dpsId: issuance.dpsId,
      accessKey: KEY,
      dps: { outcome: "found", accessKey: KEY, transportError: null },
      nfse: { outcome: "found", dpsMatches: true, transportError: null },
      // The restricted Sefin answered 404 with its JSON: no event, as the site recorded.
      events: { outcome: "none", items: [], cancelled: false, siteCancelled: false, matches: true },
      single: true,
    });
    expect(
      authority.mock.calls.map(([target]) => [
        target.body,
        target.url,
        target.allowedOrigins?.join(),
      ]),
    ).toEqual([
      [
        undefined,
        `${SEFIN}/dps/${issuance.dpsId.slice(3)}`,
        "https://sefin.producaorestrita.nfse.gov.br",
      ],
      [undefined, `${SEFIN}/nfse/${KEY}`, "https://sefin.producaorestrita.nfse.gov.br"],
      [undefined, `${SEFIN}/nfse/${KEY}/eventos`, "https://sefin.producaorestrita.nfse.gov.br"],
    ]);
    expect(await row(f, issuance.id)).toEqual(before);
    expect((await history(f)).at(-1)).toMatchObject({
      kind: "verify-issued",
      environment: "producao-restrita",
      result: "success",
      issuanceId: issuance.id,
      single: true,
    });
    // The customer sees a probe of the restricted production, never one of production.
    expect((await certificateUses(f)).slice(uses)).toEqual([
      "nfse-probe:authorized",
      "nfse-probe:success",
    ]);
  });

  it("fecha com a janela: fora da lista ou sem a variável, recusa sem chamada e com histórico", async () => {
    const f = await fixture();
    await installCertificate(f);
    const issuance = await authorizedRestricted(f);
    const authority = fakeAuthority();
    openRestricted("outraempresa");
    expect(await code(verifyIssued(f, issuance.id))).toBe("ISSUANCE_PROBE_DISABLED");
    vi.stubEnv("FNFE_NFSE_SANDBOX_TRANSPORT", "");
    vi.stubEnv("FNFE_NFSE_RESTRICTED_COMPANIES", f.where.companyId);
    expect(await code(verifyIssued(f, issuance.id))).toBe("ISSUANCE_PROBE_DISABLED");
    expect(authority).not.toHaveBeenCalled();
    expect((await history(f)).slice(-2)).toEqual([
      expect.objectContaining({
        environment: "producao-restrita",
        result: "denied",
        code: "ISSUANCE_PROBE_DISABLED",
      }),
      expect.objectContaining({
        environment: "producao-restrita",
        result: "denied",
        code: "ISSUANCE_PROBE_DISABLED",
      }),
    ]);
  });

  it("recusa emissão simulada, sem chave ou fora de authorized e cancelled, antes do cofre", async () => {
    const f = await fixture();
    await installCertificate(f);
    const simulated = await request(f, "simulada", domestic());
    expect(simulated.issuance.transport).toBe("simulated");
    await drive(f.t, simulated.issuance.operationId);
    expect((await view(f, simulated.issuance.id)).state).toBe("authorized");
    const issuance = await authorizedRestricted(f);
    const authority = fakeAuthority();
    expect(await code(verifyIssued(f, simulated.issuance.id))).toBe("ISSUANCE_NOT_AUTHORIZED");
    // A refusal of a sandbox issuance is recorded as the restricted production, never production.
    expect((await history(f)).at(-1)).toMatchObject({
      environment: "producao-restrita",
      result: "denied",
      code: "ISSUANCE_NOT_AUTHORIZED",
    });
    for (const patch of [
      { state: "processing" as const },
      { accessKey: undefined },
      { target: "campinas-adn" as const },
    ]) {
      const before = (await row(f, issuance.id))!;
      await f.t.run((ctx) => ctx.db.patch("issuances", issuance.id as Id<"issuances">, patch));
      expect(await code(verifyIssued(f, issuance.id))).toBe("ISSUANCE_NOT_AUTHORIZED");
      await f.t.run((ctx) => ctx.db.replace("issuances", before._id, before));
    }
    expect(authority).not.toHaveBeenCalled();
  });

  /** XML `evento` (TCEvento) of the cancellation of `KEY`, as the Sefin answers it. */
  const cancelEvent =
    `<evento xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01">` +
    `<infEvento Id="EVT${KEY}101101001"><verAplic>SefinNac</verAplic><ambGer>2</ambGer>` +
    `<nSeqEvento>001</nSeqEvento><dhProc>2026-12-08T14:05:00-03:00</dhProc><nDFSe>3</nDFSe>` +
    `<pedRegEvento versao="1.01"><infPedReg Id="PRE${KEY}101101"><tpAmb>2</tpAmb>` +
    `<verAplic>freecorpsNFE</verAplic><dhEvento>2026-12-08T14:04:00-03:00</dhEvento>` +
    `<CNPJAutor>11222333000181</CNPJAutor><chNFSe>${KEY}</chNFSe><e101101>` +
    `<xDesc>Cancelamento de NFS-e</xDesc><cMotivo>1</cMotivo>` +
    `<xMotivo>Erro na emissao da nota fiscal</xMotivo></e101101></infPedReg></pedRegEvento>` +
    `</infEvento></evento>`;

  describe("eventos da nota na Sefin (#387)", () => {
    async function verifyWithEvents(
      f: Fixture,
      issuance: Awaited<ReturnType<typeof authorizedRestricted>>,
      events: () => Promise<ReturnType<typeof json>>,
    ) {
      fakeAuthority().mockImplementation(async (target) => {
        if (target.url.startsWith(`${SEFIN}/dps/`))
          return json(200, { tipoAmbiente: 2, chaveAcesso: KEY });
        if (target.url === `${SEFIN}/nfse/${KEY}`)
          return json(200, { nfseXmlGZipB64: gzipB64(issuance.nfse()) });
        if (target.url === `${SEFIN}/nfse/${KEY}/eventos`) return events();
        throw new Error(`unexpected ${target.url}`);
      });
      return verifyIssued(f, issuance.id);
    }

    it("nota cancelada pelo site aparece cancelada na Sefin, com o evento e a sequência", async () => {
      const f = await fixture();
      await installCertificate(f);
      const issuance = await authorizedRestricted(f);
      await f.t.run((ctx) =>
        ctx.db.patch("issuances", issuance.id as Id<"issuances">, { state: "cancelled" }),
      );
      const result = await verifyWithEvents(f, issuance, async () =>
        json(200, { eventos: [{ eventoXmlGZipB64: gzipB64(cancelEvent) }] }),
      );
      expect(result).toMatchObject({
        single: true,
        events: {
          outcome: "found",
          code: null,
          transportError: null,
          items: [{ type: "101101", sequence: 1, processedAt: "2026-12-08T14:05:00-03:00" }],
          cancelled: true,
          siteCancelled: true,
          matches: true,
        },
      });
      expect(JSON.stringify(result.events)).not.toContain(KEY);
      expect((await history(f)).at(-1)).toMatchObject({
        result: "success",
        single: true,
        reads: expect.arrayContaining([
          expect.objectContaining({ target: "sefin-eventos", outcome: "found", httpStatus: 200 }),
        ]),
      });
    });

    it("cancelada no site sem o evento na Sefin diverge; com o evento e sem registro no site, também", async () => {
      const f = await fixture();
      await installCertificate(f);
      const issuance = await authorizedRestricted(f);
      expect(
        (
          await verifyWithEvents(f, issuance, async () =>
            json(200, { eventos: [{ eventoXmlGZipB64: gzipB64(cancelEvent) }] }),
          )
        ).events,
      ).toMatchObject({ cancelled: true, siteCancelled: false, matches: false });
      await f.t.run((ctx) =>
        ctx.db.patch("issuances", issuance.id as Id<"issuances">, { state: "cancelled" }),
      );
      expect(
        (await verifyWithEvents(f, issuance, async () => json(200, { eventos: [] }))).events,
      ).toMatchObject({ outcome: "none", cancelled: false, siteCancelled: true, matches: false });
    });

    it("cancelamento por outro canal conta, e sem a NFS-e a falta de evento não prova nada", async () => {
      const f = await fixture();
      await installCertificate(f);
      const issuance = await authorizedRestricted(f);
      // Cancelled by substitution elsewhere: the Sefin has it, the site does not.
      const substitution = cancelEvent.replaceAll("101101", "105102");
      expect(
        (
          await verifyWithEvents(f, issuance, async () =>
            json(200, { eventos: [{ eventoXmlGZipB64: gzipB64(substitution) }] }),
          )
        ).events,
      ).toMatchObject({
        items: [{ type: "105102", sequence: 1 }],
        cancelled: true,
        siteCancelled: false,
        matches: false,
      });
      // The NFS-e is not found: the events' 404 may be the same absence, not "no cancellation".
      fakeAuthority().mockImplementation(async (target) => {
        if (target.url.startsWith(`${SEFIN}/dps/`))
          return json(200, { tipoAmbiente: 2, chaveAcesso: KEY });
        return json(404, { erros: [{ Codigo: "E2220", Descricao: "Não encontrado" }] });
      });
      expect((await verifyIssued(f, issuance.id)).events).toMatchObject({
        outcome: "none",
        cancelled: null,
        matches: null,
      });
      // The key serves another note (without this DPS): its "no event" says nothing of this one.
      fakeAuthority().mockImplementation(async (target) => {
        if (target.url.startsWith(`${SEFIN}/dps/`))
          return json(200, { tipoAmbiente: 2, chaveAcesso: KEY });
        if (target.url === `${SEFIN}/nfse/${KEY}`)
          return json(200, {
            nfseXmlGZipB64: gzipB64(
              issuance.nfse().replace(/infDPS Id="[^"]+"/, 'infDPS Id="DPSoutra"'),
            ),
          });
        return json(404, { erros: [{ Codigo: "E2220", Descricao: "Não encontrado" }] });
      });
      expect(await verifyIssued(f, issuance.id)).toMatchObject({
        single: false,
        nfse: { dpsMatches: false },
        events: { outcome: "none", cancelled: null, matches: null },
      });
      // Nor do its events, even a cancellation.
      fakeAuthority().mockImplementation(async (target) => {
        if (target.url.startsWith(`${SEFIN}/dps/`))
          return json(200, { tipoAmbiente: 2, chaveAcesso: KEY });
        if (target.url === `${SEFIN}/nfse/${KEY}/eventos`)
          return json(200, { eventos: [{ eventoXmlGZipB64: gzipB64(cancelEvent) }] });
        return json(200, {
          nfseXmlGZipB64: gzipB64(
            issuance.nfse().replace(/infDPS Id="[^"]+"/, 'infDPS Id="DPSoutra"'),
          ),
        });
      });
      expect((await verifyIssued(f, issuance.id)).events).toMatchObject({
        outcome: "found",
        items: [{ type: "101101" }],
        cancelled: null,
        matches: null,
      });
    });

    it("consulta de eventos com falha tem resultado próprio e não derruba a DPS nem a NFS-e", async () => {
      const f = await fixture();
      await installCertificate(f);
      const issuance = await authorizedRestricted(f);
      const failed = await verifyWithEvents(f, issuance, async () => {
        throw new Error("CERTIFICATE_TIMEOUT");
      });
      expect(failed).toMatchObject({
        dps: { outcome: "found" },
        nfse: { outcome: "found", dpsMatches: true },
        single: true,
        events: {
          outcome: "transient",
          code: "TRANSPORT_FAILED",
          httpStatus: null,
          transportError: "CERTIFICATE_TIMEOUT",
          items: [],
          cancelled: null,
          matches: null,
        },
      });
      expect((await history(f)).at(-1)).toMatchObject({ result: "success", single: true });
      const unreadable = await verifyWithEvents(f, issuance, async () =>
        json(200, { tipoAmbiente: 2, outraLista: [] }),
      );
      expect(unreadable).toMatchObject({
        single: true,
        events: {
          outcome: "uncertain",
          code: "CONSULT_INCONCLUSIVE",
          diagnostic: { keys: ["tipoAmbiente", "outraLista"] },
          cancelled: null,
          matches: null,
        },
      });
    });
  });

  it("verifica a nota cancelada e não lê emissão de outra empresa", async () => {
    const f = await fixture();
    await installCertificate(f);
    const issuance = await authorizedRestricted(f);
    await f.t.run((ctx) =>
      ctx.db.patch("issuances", issuance.id as Id<"issuances">, { state: "cancelled" }),
    );
    fakeAuthority().mockImplementation(async (target) => {
      if (target.url.startsWith(`${SEFIN}/dps/`))
        return json(200, { tipoAmbiente: 2, chaveAcesso: KEY });
      return json(200, { nfseXmlGZipB64: gzipB64(issuance.nfse()) });
    });
    expect(await verifyIssued(f, issuance.id)).toMatchObject({ single: true });
    const other = await fixture(f.t);
    await installCertificate(other);
    openRestricted(f.where.companyId, other.where.companyId);
    expect(await code(verifyIssued(other, issuance.id))).toBe("NOT_FOUND");
  });
});
