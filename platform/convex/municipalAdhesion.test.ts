import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  issuerScope,
  person,
  platformTest,
  usePlatformEnvironment,
  type PlatformTest,
} from "../../tests/helpers/platform";
import {
  certificateUses,
  code,
  domestic,
  fakeAuthority,
  fixture,
  installCertificate,
  openRestricted,
  request,
  type Fixture,
} from "../../tests/helpers/issuance";
import * as production from "../../tests/helpers/issuanceProduction";
import { municipalAdhesionRefusal } from "./lib/municipalAdhesion";
import { PRODUCTION_TARGET } from "./lib/issuanceCore";
import { resolveRoute } from "../../packages/fiscal-nfse/src/route";
import { rows as publicRows } from "../../apps/docs/app/lib/coverage.json";

/**
 * #814: the adhesion of the provider's municipality to the Emissor Nacional, read in the ADN,
 * refuses a non-opting provider before the DPS number. The adhesion rows are synthetic (the
 * municipality's real answer is whatever the ADN says), the A1 is synthetic and the ADN is
 * replaced: nothing here reaches a tax authority.
 */
const NOW = Date.UTC(2026, 9, 8, 15); // Thursday, 08/10/2026 12:00 in Brasília
const HOUR = 3_600_000;
const SAO_PAULO = "3550308";
const ADN_RESTRITO = `https://adn.producaorestrita.nfse.gov.br/parametrizacao/${SAO_PAULO}/convenio`;

usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3257",
  secret: "synthetic-adhesion",
  now: NOW,
});
afterEach(() => {
  vi.restoreAllMocks();
});

type Row = Omit<Doc<"municipalAdhesions">, "_id" | "_creationTime">;
const adhesion = (t: PlatformTest, fields: Partial<Row>) =>
  t.run((ctx) =>
    ctx.db.insert("municipalAdhesions", {
      world: "producao",
      municipalityCode: SAO_PAULO,
      emissorNacional: 0,
      ambienteNacional: 1,
      readAt: NOW - HOUR,
      attemptedAt: NOW - HOUR,
      outcome: "200",
      ...fields,
    }),
  );
it("a cobertura pública acompanha a rota e a recusa com leitura recente do ADN", async () => {
  const t = platformTest();
  for (const [municipalityCode, coverage, emissorNacional] of [
    ["2611606", "sefin", 1],
    ["2927408", "simples-only", 0],
    ["3509502", "own-route", 0],
  ] as const) {
    expect(publicRows.find(([code]) => code === municipalityCode)?.[3]).toBe(coverage);
    await adhesion(t, { municipalityCode, emissorNacional });
    for (const simples of [false, true]) {
      const route = resolveRoute({
        municipioIbge: municipalityCode,
        regime: simples ? "simples-nacional" : "nao-optante",
        subitem: "1.01",
        date: "2026-11-24",
      });
      if (route.kind !== "nacional") throw new Error(route.message);
      expect(route.target).toBe(
        coverage === "own-route" && !simples ? "campinas-adn" : "sefin-nacional",
      );
      expect(route.target === PRODUCTION_TARGET).toBe(coverage !== "own-route" || simples);
      const refusal = await t.run((ctx) =>
        municipalAdhesionRefusal(ctx, {
          transport: "producao",
          target: route.target,
          municipalityCode,
          simples,
          now: NOW,
        }),
      );
      expect(refusal).toBe(coverage === "simples-only" && !simples ? NOW - HOUR : null);
    }
  }
});

const left = (t: PlatformTest) =>
  t.run(async (ctx) => ({
    sequences: (await ctx.db.query("dpsSequences").collect()).length,
    issuances: (await ctx.db.query("issuances").collect()).length,
    operations: (await ctx.db.query("operations").collect()).length,
  }));
const scheduledReads = (t: PlatformTest) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect())
      .filter((job) => job.name.startsWith("municipalAdhesionRead"))
      .map((job) => job.args[0] as { environment: string }),
  );
const rows = (t: PlatformTest) => t.run((ctx) => ctx.db.query("municipalAdhesions").collect());
const convenio = (flags: Record<string, number>) => ({
  status: 200,
  body: Buffer.from(JSON.stringify({ parametrosConvenio: flags })),
});
/** An owner or admin saves the company's NFS-e profile again, unchanged. */
async function saveProfile(
  t: PlatformTest,
  organizationId: Id<"organizations">,
  companyId: Id<"companies">,
) {
  const admin = await person(t, organizationId, "admin");
  const profile = (await admin.query(api.nfseProfiles.get, {
    organizationId,
    companyId,
    contextKey: "adesao",
  }))!;
  await admin.mutation(api.nfseProfiles.save, {
    organizationId,
    companyId,
    expectedVersion: profile.version,
    municipalityCode: profile.municipalityCode,
    opSimpNac: profile.opSimpNac,
    regEspTrib: profile.regEspTrib,
    dpsSeries: profile.dpsSeries,
    activities: profile.activities,
  });
}
const readNow = (f: Fixture) =>
  f.t.action(internal.municipalAdhesionRead.read, {
    organizationId: f.where.organizationId,
    companyId: f.where.companyId,
    environment: "sandbox",
  });

describe("adesão na aceitação, com transporte simulado", () => {
  it("município sem adesão e prestador não optante: recusa antes de reservar número", async () => {
    const f = await fixture();
    await adhesion(f.t, {});
    const refused = request(f, "sem-adesao", domestic());
    await expect(refused).rejects.toMatchObject({
      data: {
        code: "NFSE_ROUTE_UNSUPPORTED",
        reason: "ROUTE_NO_ADHESION",
        message: expect.stringContaining(
          `O município ${SAO_PAULO} não aderiu ao Emissor Nacional (leitura do ADN em 08/10/2026)`,
        ),
      },
    });
    expect(await left(f.t)).toEqual({ sequences: 0, issuances: 0, operations: 0 });
  });

  it("com adesão, o não optante segue para a Sefin Nacional", async () => {
    const f = await fixture();
    await adhesion(f.t, { emissorNacional: 1 });
    const accepted = await request(f, "com-adesao", domestic());
    expect(accepted.issuance).toMatchObject({ target: "sefin-nacional", number: 1 });
  });

  it("o optante do Simples emite pelo Emissor Nacional mesmo sem adesão do município", async () => {
    const f = await fixture(platformTest(), { profile: { opSimpNac: 3, regApTribSN: 1 } });
    await adhesion(f.t, {});
    const accepted = await request(f, "simples", domestic({ issRate: undefined }));
    expect(accepted.issuance).toMatchObject({ target: "sefin-nacional", number: 1 });
    // MEI (opSimpNac 2) is an optante of the Simples (SIMEI) and follows its rule.
    const mei = await fixture(platformTest(), { profile: { opSimpNac: 2 } });
    await adhesion(mei.t, {});
    const meiAccepted = await request(mei, "mei", domestic({ issRate: undefined }));
    expect(meiAccepted.issuance).toMatchObject({ target: "sefin-nacional", number: 1 });
  });

  it("leitura vencida não recusa nem libera: a DPS segue e o fisco decide", async () => {
    const f = await fixture();
    await adhesion(f.t, { readAt: NOW - 25 * HOUR, attemptedAt: NOW - 25 * HOUR });
    expect((await request(f, "vencida", domestic())).issuance.number).toBe(1);
    // The simulator never schedules a read: there is nothing real to read with.
    expect(await scheduledReads(f.t)).toEqual([]);
    // Another municipality's answer, or the restricted production's, says nothing here.
    const other = await fixture();
    await adhesion(other.t, { municipalityCode: "3304557" });
    await adhesion(other.t, { world: "producao-restrita" });
    expect((await request(other, "outra", domestic())).issuance.number).toBe(1);
  });
});

describe("leitura automática no ADN", () => {
  it("sem leitura, aceita e agenda; a leitura grava a recusa da próxima aceitação", async () => {
    const f = await fixture();
    await installCertificate(f);
    openRestricted(f.where.companyId);
    const authority = fakeAuthority().mockImplementation(async (target) =>
      target.url === ADN_RESTRITO
        ? convenio({ aderenteAmbienteNacional: 1, aderenteEmissorNacional: 0 })
        : { status: 503, body: Buffer.from("") },
    );
    const first = await request(f, "primeira", domestic());
    expect(first.issuance).toMatchObject({ transport: "producao-restrita", number: 1 });
    expect(await scheduledReads(f.t)).toEqual([
      expect.objectContaining({ environment: "sandbox" }),
    ]);
    await readNow(f);
    expect(authority).toHaveBeenCalledTimes(1);
    const [target] = authority.mock.calls[0]!;
    expect(target).toMatchObject({
      url: ADN_RESTRITO,
      allowedOrigins: ["https://adn.producaorestrita.nfse.gov.br"],
    });
    expect(target.body).toBeUndefined();
    expect(await rows(f.t)).toMatchObject([
      {
        world: "producao-restrita",
        municipalityCode: SAO_PAULO,
        emissorNacional: 0,
        ambienteNacional: 1,
        readAt: expect.any(Number),
        outcome: "200",
      },
    ]);
    expect(await certificateUses(f)).toEqual(["nfse-adhesion:authorized", "nfse-adhesion:success"]);
    expect(await code(request(f, "segunda", domestic()))).toBe("NFSE_ROUTE_UNSUPPORTED");
    expect((await left(f.t)).sequences).toBe(1);
  });

  it("falha do ADN não apaga a leitura boa, e uma tentativa por hora", async () => {
    const f = await fixture();
    await installCertificate(f);
    openRestricted(f.where.companyId);
    await adhesion(f.t, {
      world: "producao-restrita",
      emissorNacional: 1,
      readAt: NOW - 2 * DAY_MS,
      attemptedAt: NOW - 2 * DAY_MS,
    });
    const authority = fakeAuthority().mockImplementation(async () => {
      throw new Error("CERTIFICATE_TIMEOUT");
    });
    await readNow(f);
    await readNow(f);
    expect(authority).toHaveBeenCalledTimes(1);
    expect(await rows(f.t)).toMatchObject([
      { emissorNacional: 1, readAt: NOW - 2 * DAY_MS, outcome: "CERTIFICATE_TIMEOUT" },
    ]);
    expect(await certificateUses(f)).toEqual(["nfse-adhesion:authorized", "nfse-adhesion:failed"]);
    // Within the hour, the acceptance does not schedule another one.
    await request(f, "na-hora", domestic());
    expect(await scheduledReads(f.t)).toEqual([]);
    // A body without the flag is not a read either.
    vi.setSystemTime(NOW + 2 * HOUR);
    authority.mockImplementation(async () => convenio({ aderenteAmbienteNacional: 1 }));
    await readNow(f);
    expect(await rows(f.t)).toMatchObject([
      { emissorNacional: 1, readAt: NOW - 2 * DAY_MS, outcome: "200" },
    ]);
  });

  it("não lê no simulador, sem A1 utilizável nem para empresa de outra organização", async () => {
    const f = await fixture();
    const authority = fakeAuthority();
    // Simulator: the deployment does not send this company to a real authority.
    await readNow(f);
    openRestricted(f.where.companyId);
    // No certificate in the vault.
    await readNow(f);
    const other = await issuerScope(f.t, {
      keyHash: "c".repeat(64),
      kind: "declared",
      grantScopes: [],
      keyScopes: [],
    });
    await installCertificate(f);
    await f.t.action(internal.municipalAdhesionRead.read, {
      organizationId: other.organizationId,
      companyId: f.where.companyId,
      environment: "sandbox",
    });
    expect(authority).not.toHaveBeenCalled();
    expect(await rows(f.t)).toEqual([]);
    expect(await certificateUses(f)).toEqual([]);
  });

  it("salvar o perfil agenda a leitura onde a emissão é real", async () => {
    const f = await fixture();
    const save = () => saveProfile(f.t, f.where.organizationId, f.where.companyId);
    await save();
    expect(await scheduledReads(f.t)).toEqual([]);
    openRestricted(f.where.companyId);
    await save();
    expect(await scheduledReads(f.t)).toEqual([
      expect.objectContaining({ environment: "sandbox" }),
    ]);
  });
});

const DAY_MS = 24 * HOUR;

describe("leitura na produção do site", () => {
  it("só para empresa liberada, no ADN de produção, e a recusa vale para a produção", async () => {
    const f = await production.fixture();
    const save = () => saveProfile(f.t, f.scope.organizationId, f.scope.companyId);
    f.onProduction();
    // Saving the profile reads production only for a released company.
    await save();
    expect(await scheduledReads(f.t)).toEqual([]);
    await f.gate(true);
    await save();
    expect(await scheduledReads(f.t)).toEqual([
      expect.objectContaining({ environment: "production" }),
    ]);
    await f.gate(false);
    const authority = vi
      .spyOn(await import("./lib/certificateTransport"), "certificateRequest")
      .mockImplementation(async () =>
        convenio({ aderenteAmbienteNacional: 1, aderenteEmissorNacional: 0 }),
      );
    const read = () =>
      f.t.action(internal.municipalAdhesionRead.read, {
        organizationId: f.scope.organizationId,
        companyId: f.scope.companyId,
        environment: "production",
      });
    await read();
    expect(authority).not.toHaveBeenCalled();
    await f.gate(true);
    await read();
    expect(authority.mock.calls.map(([target]) => target.url)).toEqual([
      `https://adn.nfse.gov.br/parametrizacao/${SAO_PAULO}/convenio`,
    ]);
    expect((await f.rows()).uses).toEqual([
      "nfse-adhesion-production:authorized",
      "nfse-adhesion-production:success",
    ]);
    expect(await production.code(f.request("producao-sem-adesao"))).toBe("NFSE_ROUTE_UNSUPPORTED");
    expect((await f.rows()).numbers).toEqual([]);
  });
});
