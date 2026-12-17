/// <reference types="vite/client" />
import { describe, expect, it } from "vite-plus/test";
import type { Doc } from "./_generated/dataModel";
import { softwareLicense, usePlatformEnvironment } from "../../tests/helpers/platform";
import {
  campinasProfile,
  campinasTaker,
  code,
  domestic,
  fixture,
  request,
  type Fixture,
} from "../../tests/helpers/issuance";
import { readingsOf, ratesByService } from "./lib/municipalParameters";
import { publicError } from "./lib/publicErrors";
import { ConvexError } from "convex/values";

/**
 * #815: the profile and the issuance check against the municipal parameters the probe read. Every
 * reading here is fictitious, written straight to the table; nothing reaches a tax authority.
 */
const NOW = Date.UTC(2026, 9, 8, 15); // Thursday, 08/10/2026 12:00 in Brasília

usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3257",
  secret: "synthetic-municipal-parameters",
  now: NOW,
});

type Reading = Omit<Doc<"nfseMunicipalParameters">, "_id" | "_creationTime">;
/** Fictitious reading of São Paulo (the fixture's municipality) in production. */
const reading = (overrides: Partial<Reading> = {}): Reading => ({
  world: "producao",
  municipalityCode: "3550308",
  serviceCode: "01.05.01.000",
  status: "parametrized",
  rates: [{ rate: "2.0000", from: "2026-01-01", until: null }],
  readAt: Date.UTC(2026, 9, 1, 15),
  sha256: "a".repeat(64),
  readBy: "operador-sintetico",
  ...overrides,
});
const store = (f: Fixture, ...rows: Reading[]) =>
  f.t.run(async (ctx) => {
    for (const row of rows) await ctx.db.insert("nfseMunicipalParameters", row);
  });
/** Nothing reserved: no DPS number, no issuance, no operation. */
const nothingReserved = (f: Fixture) =>
  f.t.run(async (ctx) => ({
    sequences: (await ctx.db.query("dpsSequences").collect()).length,
    issuances: (await ctx.db.query("issuances").collect()).length,
    operations: (await ctx.db.query("operations").collect()).length,
  }));
const snapshotOf = async (f: Fixture, id: string) => {
  const row = await f.t.run((ctx) =>
    ctx.db
      .query("issuances")
      .collect()
      .then((rows) => rows.find((item) => item._id === id)!),
  );
  return JSON.parse(row.snapshot) as { municipalParameters?: unknown };
};

describe("conferência pelos parâmetros municipais no aceite", () => {
  it("recusa a alíquota divergente antes de reservar número e aceita a que confere", async () => {
    const f = await fixture();
    await store(f, reading());
    // The fixture's provider does not opt for the Simples: the municipal rate applies.
    const refused = await request(f, "aliquota-divergente", domestic({ issRate: "2.5" })).then(
      () => null,
      (error: ConvexError<{ code: string; field: string; message: string }>) => error.data,
    );
    expect(refused).toMatchObject({
      code: "ISSUANCE_ISS_RATE_MUNICIPAL_MISMATCH",
      field: "issRate",
    });
    expect(refused!.message).toContain("2,5%");
    expect(refused!.message).toContain("2%");
    expect(refused!.message).toContain("01.05.01.000");
    expect(refused!.message).toContain("01/10/2026");
    expect(await nothingReserved(f)).toEqual({ sequences: 0, issuances: 0, operations: 0 });

    const accepted = await request(f, "aliquota-confere", domestic({ issRate: "2.00" }));
    expect(accepted.issuance.number).toBe(1);
    expect((await snapshotOf(f, accepted.issuance.id)).municipalParameters).toEqual({
      world: "producao",
      serviceCode: "01.05.01.000",
      status: "parametrized",
      readAt: Date.UTC(2026, 9, 1, 15),
      sha256: "a".repeat(64),
      rate: "2.0000",
    });
  });

  it("recusa o cTribMun que o município não parametrizou quando a DPS o declara", async () => {
    const withCode = { ...softwareLicense, cTribMun: "009", cTribMunAtSefin: true };
    const f = await fixture(undefined, { profile: { activities: [withCode] } });
    await store(f, reading({ serviceCode: "01.05.01.009", status: "absent", rates: [] }));
    const refused = await request(f, "codigo-inexistente", domestic({ issRate: "2" })).then(
      () => null,
      (error: ConvexError<{ code: string; missing: string[]; message: string }>) => error.data,
    );
    expect(refused).toMatchObject({ code: "NFSE_MUNICIPAL_CODE_UNKNOWN", missing: ["cTribMun"] });
    expect(refused!.message).toContain("01.05.01.009");
    expect(await nothingReserved(f)).toEqual({ sequences: 0, issuances: 0, operations: 0 });
  });

  it("não recusa pelo complemento 000 a DPS que não declara cTribMun", async () => {
    // The Sefin authorized notes without `cTribMun` for codes parametrized only with one.
    const f = await fixture(undefined, {
      profile: { activities: [{ ...softwareLicense, cTribMun: "001" }] },
    });
    await store(f, reading({ status: "absent", rates: [] }));
    const accepted = await request(f, "sem-ctribmun", domestic({ issRate: "2.5" }));
    expect((await snapshotOf(f, accepted.issuance.id)).municipalParameters).toMatchObject({
      serviceCode: "01.05.01.000",
      status: "absent",
      rate: null,
    });
  });

  it("segue sem conferir sem leitura, com leitura de outro mundo ou sem período na competência", async () => {
    const f = await fixture();
    const first = await request(f, "sem-leitura", domestic({ issRate: "2.5" }));
    expect((await snapshotOf(f, first.issuance.id)).municipalParameters).toBeUndefined();
    // The simulated sandbox checks against production; the restricted production's data are
    // test data and do not apply to it.
    await store(f, reading({ world: "producao-restrita" }));
    expect(await code(request(f, "outro-mundo", domestic({ issRate: "2.5" })))).toBe("OK");

    const g = await fixture();
    await store(g, reading({ rates: [{ rate: "2.0000", from: "2027-01-01", until: null }] }));
    const later = await request(g, "fora-do-periodo", domestic({ issRate: "2.5" }));
    expect((await snapshotOf(g, later.issuance.id)).municipalParameters).toMatchObject({
      rate: null,
    });
  });

  it("usa o período vigente em dCompet e não confere a alíquota própria do Simples", async () => {
    const f = await fixture();
    await store(
      f,
      reading({
        rates: [
          { rate: "3.0000", from: "2025-01-01", until: "2026-09-30" },
          { rate: "2.0000", from: "2026-10-01", until: null },
        ],
      }),
    );
    expect(
      await code(request(f, "setembro", domestic({ competence: "2026-09", issRate: "2" }))),
    ).toBe("ISSUANCE_ISS_RATE_MUNICIPAL_MISMATCH");
    expect(
      await code(request(f, "setembro-certo", domestic({ competence: "2026-09", issRate: "3" }))),
    ).toBe("OK");

    // ME/EPP with the ISSQN in the Simples states its own rate when the ISS is withheld.
    const g = await fixture(undefined, { profile: { opSimpNac: 3, regApTribSN: 1 } });
    await store(g, reading());
    const withheld = domestic({ issRate: "3.5", issWithheld: true });
    expect(await code(request(g, "simples-retido", withheld))).toBe("OK");
    // With the ISSQN outside the Simples, the municipal rate applies again.
    const h = await fixture(undefined, { profile: { opSimpNac: 3, regApTribSN: 2 } });
    await store(h, reading());
    expect(await code(request(h, "simples-fora", withheld))).toBe(
      "ISSUANCE_ISS_RATE_MUNICIPAL_MISMATCH",
    );
  });

  it("leitura de um ano anterior só conclui pelo período fechado", async () => {
    // Read on 10/12/2025: the open rate and the absent code said nothing past 31/12/2025.
    const lastYear = Date.UTC(2025, 11, 10, 15);
    const f = await fixture(undefined, {
      profile: { activities: [{ ...softwareLicense, cTribMun: "009", cTribMunAtSefin: true }] },
    });
    await store(
      f,
      reading({ serviceCode: "01.05.01.009", status: "absent", rates: [], readAt: lastYear }),
    );
    const open = await request(f, "ausente-ano-passado", domestic({ issRate: "2.5" }));
    expect((await snapshotOf(f, open.issuance.id)).municipalParameters).toMatchObject({
      status: "absent",
      rate: null,
    });

    const g = await fixture();
    await store(g, reading({ readAt: lastYear }));
    const later = await request(g, "aberto-ano-passado", domestic({ issRate: "2.5" }));
    expect((await snapshotOf(g, later.issuance.id)).municipalParameters).toMatchObject({
      rate: null,
    });

    const h = await fixture();
    await store(
      h,
      reading({
        readAt: lastYear,
        rates: [{ rate: "2.0000", from: "2025-01-01", until: "2026-12-31" }],
      }),
    );
    expect(await code(request(h, "fechado-ano-passado", domestic({ issRate: "2.5" })))).toBe(
      "ISSUANCE_ISS_RATE_MUNICIPAL_MISMATCH",
    );
  });

  it.each([true, false])(
    "Sefin recusa alíquota e retenção de regime especial antes do número (leitura %s)",
    async (hasReading) => {
      const f = await fixture(undefined, { profile: { regEspTrib: 6 } });
      if (hasReading) await store(f, reading());
      for (const issRate of ["2.5", "2"]) {
        expect(await code(request(f, "com-aliquota", domestic({ issRate })))).toBe(
          "ISSUANCE_ISS_RATE_NOT_ALLOWED",
        );
      }
      expect(
        await code(request(f, "com-retencao", domestic({ issWithheld: true, issRate: "2" }))),
      ).toBe("ISSUANCE_WITHHOLDING_INVALID");
      expect(await nothingReserved(f)).toEqual({ sequences: 0, issuances: 0, operations: 0 });
      const accepted = await request(
        f,
        "sociedade-profissionais",
        domestic({ issRate: undefined }),
      );
      expect(accepted.issuance.number).toBe(1);
    },
  );

  it("vale também no canal de Campinas, que declara o cTribMun", async () => {
    // Non-opting provider in Campinas since 01/10/2026: route `campinas-adn` (ADR 0004, C2).
    const f = await fixture(undefined, { profile: campinasProfile() });
    await store(f, reading({ municipalityCode: "3509502", serviceCode: "01.05.01.001" }));
    const campinas = domestic({ taker: campinasTaker, issRate: "2.5" });
    expect(await code(request(f, "campinas-divergente", campinas))).toBe(
      "ISSUANCE_ISS_RATE_MUNICIPAL_MISMATCH",
    );
    const accepted = await request(f, "campinas-confere", { ...campinas, issRate: "2" });
    expect(accepted.issuance.target).toBe("campinas-adn");

    const g = await fixture(undefined, { profile: campinasProfile() });
    await store(
      g,
      reading({
        municipalityCode: "3509502",
        serviceCode: "01.05.01.001",
        status: "absent",
        rates: [],
      }),
    );
    expect(await code(request(g, "campinas-sem-codigo", campinas))).toBe(
      "NFSE_MUNICIPAL_CODE_UNKNOWN",
    );
  });

  it("responde na REST com os códigos que o contrato já documenta", () => {
    expect(
      publicError(
        new ConvexError({
          code: "ISSUANCE_ISS_RATE_MUNICIPAL_MISMATCH",
          field: "issRate",
          message: "detalhe interno",
        }),
      ),
    ).toMatchObject({
      status: 400,
      error: { code: "ISSUANCE_ISS_RATE_INVALID", field: "issRate", retryable: false },
    });
    const unknown = publicError(
      new ConvexError({ code: "NFSE_MUNICIPAL_CODE_UNKNOWN", missing: ["cTribMun"] }),
    );
    expect(unknown).toMatchObject({
      status: 409,
      error: { code: "NFSE_ROUTE_PROFILE_INCOMPLETE", missing: ["cTribMun"] },
    });
    expect(unknown.error.message).not.toContain("detalhe");
  });
});

describe("leitura das respostas do ADN", () => {
  const body = (aliquotas: unknown) => JSON.stringify({ aliquotas, mensagem: "ok" });
  it("lê alíquotas exatas por código completo e ignora entradas ilegíveis", () => {
    const rates = ratesByService(
      body({
        "01.05.01.001": [
          {
            Incidencia: "SIM",
            Aliq: 2.5,
            DtIni: "2026-01-01T00:00:00",
            DtFim: "2026-12-31T00:00:00",
          },
          { Aliq: "x", DtIni: "2026-01-01T00:00:00", DtFim: null },
          { Aliq: 1e-7, DtIni: "2026-01-01T00:00:00", DtFim: null },
          { Aliq: 2, DtIni: null, DtFim: null },
          { Aliq: 3, DtIni: "2027-01-01T00:00:00-03:00", DtFim: null },
        ],
        "../convenio": [{ Aliq: 2, DtIni: "2026-01-01", DtFim: null }],
      }),
    );
    expect([...rates]).toEqual([
      [
        "01.05.01.001",
        [
          { rate: "2.5000", from: "2026-01-01", until: "2026-12-31" },
          { rate: "3.0000", from: "2027-01-01", until: null },
        ],
      ],
    ]);
    expect(ratesByService("<html>").size).toBe(0);
    expect(ratesByService(JSON.stringify([1, 2])).size).toBe(0);
  });

  it("só marca o código sem dados pelo 404 do próprio serviço no histórico", () => {
    const noData = JSON.stringify({ mensagem: "Nenhum registro encontrado." });
    const absent = [{ serviceCode: "01.05.01.001", status: "absent", rates: [] }];
    expect(
      readingsOf("01.05.01.001", [
        { query: "aliquota", status: 404, body: noData },
        { query: "historicoaliquotas", status: 404, body: noData },
      ]),
    ).toEqual(absent);
    // A 404 of `aliquota` speaks of one competence; a 404 without the service's JSON, of nothing.
    expect(readingsOf("01.05.01.001", [{ query: "aliquota", status: 404, body: noData }])).toEqual(
      [],
    );
    expect(
      readingsOf("01.05.01.001", [{ query: "historicoaliquotas", status: 404, body: "<html>" }]),
    ).toEqual([]);
    expect(
      readingsOf("01.05.01.001", [{ query: "historicoaliquotas", status: null, body: null }]),
    ).toEqual([]);
    // Rates of any 2xx answer win over the history's 404, and the asked code comes first.
    expect(
      readingsOf("01.05.01.001", [
        {
          query: "aliquota",
          status: 200,
          body: body({
            "01.05.01.000": [{ Aliq: 3, DtIni: "2026-01-01T00:00:00", DtFim: null }],
            "01.05.01.001": [{ Aliq: 2, DtIni: "2026-01-01T00:00:00", DtFim: null }],
          }),
        },
        { query: "historicoaliquotas", status: 404, body: noData },
      ]).map((item) => `${item.serviceCode}:${item.status}`),
    ).toEqual(["01.05.01.001:parametrized", "01.05.01.000:parametrized"]);
  });
});
