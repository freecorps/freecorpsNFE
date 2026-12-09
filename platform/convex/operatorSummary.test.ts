import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import { ISSUANCE_TERMS_VERSION } from "./lib/issuanceTerms";
import {
  SYNTHETIC_ISSUER_CNPJ,
  person,
  softwareLicense,
  usePlatformEnvironment,
} from "../../tests/helpers/platform";
import { NOW, fixture, stub } from "../../tests/helpers/issuanceProduction";

/**
 * The operator's read of a company before a fiscal step: codes, states and suffixes, never the
 * A1 envelope, the CNPJ, the address line, the municipal registration or an e-mail. Synthetic
 * company and certificate.
 */
vi.mock("./buildInfo", () => ({ buildSha: "a".repeat(40) }));
const loopbackUrls = { siteUrl: "http://localhost:5211", convexSiteUrl: "http://127.0.0.1:3271" };
usePlatformEnvironment({ ...loopbackUrls, secret: "synthetic-operator-summary", now: NOW });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const loopback = {
  APP_ENV: "development",
  EMAIL_MODE: "local",
  WEBHOOK_MODE: "disabled",
  SITE_URL: loopbackUrls.siteUrl,
  CONVEX_SITE_URL: loopbackUrls.convexSiteUrl,
  CONVEX_CLOUD_URL: undefined,
  API_URL: undefined,
  AUTH_PROXY_MODE: undefined,
  AUTH_PROXY_SECRET: undefined,
  FNFE_ISSUANCE_FISCAL: undefined,
};

async function company() {
  stub(loopback);
  const f = await fixture({
    profile: {
      municipalRegistration: "998877",
      issuerEmail: "fiscal@prestador.example",
      activities: [{ ...softwareLicense, approxTaxRates: { federal: "3.45", state: "0.00" } }],
    },
  });
  const ids = { organizationId: f.scope.organizationId, companyId: f.scope.companyId };
  const summary = (args: Record<string, unknown> = ids) =>
    f.t.query(internal.operatorSummary.companyFiscal, args);
  return { ...f, ids, summary };
}

describe("operatorSummary.companyFiscal", () => {
  it("resume liberação, A1, perfil e numeração da empresa liberada", async () => {
    const f = await company();
    const member = await person(f.t, f.ids.organizationId, "owner", {
      companyId: f.ids.companyId,
    });
    f.onProduction();
    await member.mutation(api.issuanceFiscal.enable, { ...f.ids, terms: ISSUANCE_TERMS_VERSION });

    const result = await f.summary();
    expect(result.company).toMatchObject({
      id: f.ids.companyId,
      organizationId: f.ids.organizationId,
      kind: "declared",
      cnpjSuffix: SYNTHETIC_ISSUER_CNPJ.slice(-4),
    });
    expect(result.release).toMatchObject({ state: "released", blocked: false });
    expect(result.certificate).toMatchObject({
      state: "active",
      version: 1,
      cnpjMatchesCompany: true,
      fingerprintSuffix: "cccc",
    });
    expect(result.profile).toMatchObject({
      hasMunicipalRegistration: true,
      hasIssuerEmail: true,
    });
    // The activity's approximate tax percentages (#476) pass the return validator.
    expect(result.profile!.activities).toEqual([
      expect.objectContaining({ approxTaxRates: { federal: "3.45", state: "0.00" } }),
    ]);
  });

  it("devolve o PIS/COFINS da atividade, que vai ao tribFed da DPS", async () => {
    stub(loopback);
    const pisCofins = { cst: "00", tpRetPisCofins: "2" };
    const f = await fixture({ profile: { activities: [{ ...softwareLicense, pisCofins }] } });
    const result = await f.t.query(internal.operatorSummary.companyFiscal, {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
    });
    expect(result.profile!.activities[0]).toMatchObject({ pisCofins });
  });

  it("acha a empresa pelo CNPJ e nunca devolve envelope, CNPJ, endereço, IM ou e-mail", async () => {
    const f = await company();
    const [byId, byCnpj] = [await f.summary(), await f.summary({ cnpj: SYNTHETIC_ISSUER_CNPJ })];
    expect(byCnpj).toEqual(byId);
    expect(byId.release.state).toBe("none");

    const stored = await f.t.run(async (ctx) => ({
      company: (await ctx.db.get("companies", f.ids.companyId))!,
      cert: (await ctx.db.query("certificates").first())!,
      profile: (await ctx.db.query("nfseProfiles").first())!,
    }));
    const text = JSON.stringify(byId);
    for (const secret of [
      stored.company.cnpj,
      stored.company.address.street,
      stored.company.address.postalCode,
      stored.cert.metadata!.fingerprint,
      stored.profile.municipalRegistration!,
      stored.profile.issuerEmail!,
    ])
      expect(text).not.toContain(secret);
    expect(text).not.toMatch(/envelope|wrappedKey|pfx|password/);
  });

  it("recusa a empresa de outra organização", async () => {
    const f = await company();
    const other = await f.t.mutation(internal.testing.operationProof.prepare, {
      keyHash: "other-organization",
      suffix: crypto.randomUUID(),
    });
    expect(other.organizationId).not.toBe(f.ids.organizationId);
    await expect(
      f.summary({ organizationId: other.organizationId, companyId: f.ids.companyId }),
    ).rejects.toThrow(/NOT_FOUND/);
  });
});
