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
  fakeAuthority,
  fixture,
  installCertificate,
  openRestricted,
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
const SANTO_ANDRE = "3547809";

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
      municipalityCode: SANTO_ANDRE,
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
    // Adherent in the ADN, but the route refuses the non-opting provider (#963).
    ["3550308", "simples-only", 1],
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
      if (municipalityCode === "3550308" && !simples) {
        expect(route).toMatchObject({ kind: "unsupported", ruleId: "sao-paulo-nao-optante" });
        continue;
      }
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

describe("leitura automática no ADN", () => {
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
});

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
      `https://adn.nfse.gov.br/parametrizacao/${SANTO_ANDRE}/convenio`,
    ]);
    expect((await f.rows()).uses).toEqual([
      "nfse-adhesion-production:authorized",
      "nfse-adhesion-production:success",
    ]);
    expect(await production.code(f.request("producao-sem-adesao"))).toBe("NFSE_ROUTE_UNSUPPORTED");
    expect((await f.rows()).numbers).toEqual([]);
  });
});
