import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { platformTest, usePlatformEnvironment } from "../../tests/helpers/platform";
import https from "node:https";
import * as certificateRuntime from "./lib/certificateRuntime";
import { restrictedTransportAllowed, transportModeFor } from "./lib/issuanceCore";
import { requirePlatformEnvironment } from "./environment";
// Same source module the platform resolves under test (vite.config.ts aliases the
// workspace packages to src), so the XSD catalog is registered once.
import { gzipB64 } from "../../packages/fiscal-nfse/src/index";
import {
  fixture,
  type Fixture,
  domestic,
  exported,
  request,
  cancel,
  view,
  drive,
  xmlOf,
  campinasProfile,
  campinasTaker,
  installCertificate,
  openRestricted,
  certificateUses,
  claimOperation,
  fakeAuthority,
} from "../../tests/helpers/issuance";

/**
 * Phase 3: real transport to the restricted production, with a synthetic A1 made in memory.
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

describe("produção restrita (fase 3)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("só sai do simulador com a variável e a empresa na lista; produção nunca é restrita", () => {
    const company = "jd7abc" as Id<"companies">;
    const sandbox = { environment: "sandbox" as const, companyId: company };
    expect(transportModeFor(sandbox)).toBe("simulated");
    vi.stubEnv("FNFE_NFSE_SANDBOX_TRANSPORT", "producao-restrita");
    expect(transportModeFor(sandbox)).toBe("simulated");
    vi.stubEnv("FNFE_NFSE_RESTRICTED_COMPANIES", "outra1, jd7abc");
    expect([...requirePlatformEnvironment().restrictedCompanies]).toEqual(["outra1", "jd7abc"]);
    expect(transportModeFor(sandbox)).toBe("producao-restrita");
    expect(transportModeFor({ ...sandbox, companyId: "outra2" as Id<"companies"> })).toBe(
      "simulated",
    );
    // A malformed list fails closed for everyone.
    vi.stubEnv("FNFE_NFSE_RESTRICTED_COMPANIES", "jd7abc,../x");
    expect(transportModeFor(sandbox)).toBe("simulated");
    vi.stubEnv("FNFE_NFSE_RESTRICTED_COMPANIES", company);
    vi.stubEnv("FNFE_NFSE_SANDBOX_TRANSPORT", "producao");
    expect(transportModeFor(sandbox)).toBe("simulated");
    vi.stubEnv("FNFE_NFSE_SANDBOX_TRANSPORT", "producao-restrita");
    // PRODUCT_ENV=production does not match the local profile: it is refused before the list is
    // read, instead of a loose `false`. The production transport is chosen without the profile.
    vi.stubEnv("PRODUCT_ENV", "production");
    expect(() => restrictedTransportAllowed(company)).toThrow(
      "Invalid platform configuration: PRODUCT_ENV",
    );
    expect(transportModeFor({ environment: "production", companyId: company })).toBe("producao");
  });

  it("emite pela Sefin de produção restrita com o A1 do cofre, assinado e só para a origem do alvo", async () => {
    const f = await fixture();
    const certificateId = await installCertificate(f);
    openRestricted(f.where.companyId);
    const authority = fakeAuthority();
    const accepted = await request(f, "restrita-sefin", domestic());
    expect(accepted.issuance).toMatchObject({
      transport: "producao-restrita",
      target: "sefin-nacional",
    });
    const op = await f.t.run((ctx) => ctx.db.get("operations", accepted.issuance.operationId));
    expect(op?.certificate).toEqual({ id: certificateId, version: 1 });
    expect((await drive(f.t, accepted.issuance.operationId)).state).toBe("retry_wait");
    expect(authority).toHaveBeenCalledTimes(1);
    const [target] = authority.mock.calls[0]!;
    expect(target.url).toBe("https://sefin.producaorestrita.nfse.gov.br/SefinNacional/nfse");
    expect(target.allowedOrigins).toEqual(["https://sefin.producaorestrita.nfse.gov.br"]);
    expect(JSON.parse(target.body!)).toHaveProperty("dpsXmlGZipB64");
    const done = await view(f, accepted.issuance.id);
    expect(done.artifacts.find((a) => a.kind === "dps")?.signed).toBe(true);
    const [dps] = await xmlOf(f.t, done.id, "dps");
    expect(dps).toContain("<tpAmb>2</tpAmb>");
    expect(dps).toContain("http://www.w3.org/2001/04/xmldsig-more#rsa-sha256");
    // Its own audited purpose: the capture proof budget (`transport`) is never spent.
    expect(await certificateUses(f)).toEqual([
      "nfse-transport:authorized",
      "nfse-transport:success",
    ]);
  });

  /**
   * Prova de 09/10/2026 (#197): o envio à IMA voltou 2xx fora do formato da Sefin e a consulta
   * ia a `/notafiscal-ws/dps/{id}`, rota inexistente; o 404 liberou o reenvio. Agora a consulta
   * vai a `{base}/dps/{id}`, baixa a NFS-e em `{base}/{chave}` e autoriza sem reenviar.
   */
  describe("reconciliação na IMA (#197)", () => {
    const BASE = "https://preprod-nfseapi.ima.sp.gov.br/notafiscal-ws/nfse";
    const KEY = `3509502${"2".repeat(43)}`;
    const json = (status: number, body: unknown) => ({
      status,
      body: Buffer.from(JSON.stringify(body)),
      contentType: "application/json",
    });
    const nfseOf = (dps: string) =>
      `<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01"><infNFSe Id="NFS${KEY}">` +
      `<nNFSe>7</nNFSe>${dps.replace(/^<\?xml[^>]*\?>/, "")}</infNFSe></NFSe>`;
    async function campinasIssue(idempotencyKey: string) {
      const f = await fixture(platformTest(), { profile: campinasProfile() });
      await installCertificate(f);
      openRestricted(f.where.companyId);
      const accepted = await request(
        f,
        idempotencyKey,
        domestic({ taker: campinasTaker, issRate: "2" }),
      );
      return { f, accepted, id: accepted.issuance.id as Id<"issuances"> };
    }
    async function attemptsOf(f: Fixture, operationId: Id<"operations">) {
      return f.t.run((ctx) =>
        ctx.db
          .query("operationAttempts")
          .withIndex("by_operationId_and_generation_and_fence", (q) =>
            q.eq("operationId", operationId),
          )
          .collect(),
      );
    }

    it("envio ilegível guarda o diagnóstico; a consulta encontra, baixa e autoriza sem reenviar", async () => {
      const { f, accepted, id } = await campinasIssue("ima-reconcilia");
      let dps = "";
      const authority = fakeAuthority().mockImplementation(async (target) => {
        if (target.url === BASE && target.body !== undefined) {
          dps = (await xmlOf(f.t, id, "dps"))[0]!;
          return json(201, { tipoAmbiente: 2, idDps: accepted.issuance.dpsId, numero: "7" });
        }
        if (target.url === `${BASE}/dps/${accepted.issuance.dpsId}`)
          return json(200, { tipoAmbiente: 2, chaveAcesso: KEY });
        if (target.url === `${BASE}/${KEY}`)
          return json(200, { nfseXmlGZipB64: gzipB64(nfseOf(dps)) });
        return { status: 404, body: Buffer.from("<html>Not Found</html>") };
      });
      const first = await drive(f.t, accepted.issuance.operationId);
      expect(first).toMatchObject({ state: "reconciling", code: "RESPONSE_UNREADABLE" });
      const [attempt] = await attemptsOf(f, accepted.issuance.operationId);
      expect(attempt).toMatchObject({
        mode: "execute",
        code: "RESPONSE_UNREADABLE",
        diagnostic: {
          httpStatus: 201,
          contentType: "application/json",
          body: "json-object",
          keys: ["tipoAmbiente", "idDps", "numero"],
        },
      });
      // Names only: neither the DPS Id nor the number reach the attempt.
      expect(JSON.stringify(attempt)).not.toContain(accepted.issuance.dpsId);
      const done = await drive(f.t, accepted.issuance.operationId);
      expect(done.state).toBe("succeeded");
      expect(await f.t.run((ctx) => ctx.db.get("issuances", id))).toMatchObject({
        state: "authorized",
        accessKey: KEY,
        recoveredByConsult: true,
        submissions: 1,
      });
      expect(authority.mock.calls.map(([target]) => target.url)).toEqual([
        BASE,
        `${BASE}/dps/${accepted.issuance.dpsId}`,
        `${BASE}/${KEY}`,
      ]);
    });

    it("chave de NFS-e de outra DPS não autoriza nem reenvia", async () => {
      const { f, accepted, id } = await campinasIssue("ima-outra-dps");
      let dps = "";
      const authority = fakeAuthority().mockImplementation(async (target) => {
        if (target.body !== undefined) {
          dps = (await xmlOf(f.t, id, "dps"))[0]!;
          return json(201, {});
        }
        if (target.url.includes("/dps/")) return json(200, { chaveAcesso: KEY });
        const other = dps.replaceAll(
          accepted.issuance.dpsId,
          `${accepted.issuance.dpsId.slice(0, -1)}9`,
        );
        return json(200, { nfseXmlGZipB64: gzipB64(nfseOf(other)) });
      });
      await drive(f.t, accepted.issuance.operationId);
      const op = await drive(f.t, accepted.issuance.operationId);
      expect(op).toMatchObject({ state: "reconciling", code: "NFSE_DPS_MISMATCH" });
      expect(await f.t.run((ctx) => ctx.db.get("issuances", id))).toMatchObject({
        state: "processing",
        submissions: 1,
      });
      expect(authority.mock.calls.filter(([target]) => target.body !== undefined)).toHaveLength(1);
    });
  });

  it("o simulado nunca abre rede nem o cofre, da PTAX ao cancelamento", async () => {
    const f = await fixture();
    await installCertificate(f);
    const authority = fakeAuthority();
    const vault = vi.spyOn(certificateRuntime, "withCertificate");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const socket = vi.spyOn(https, "request");
    const accepted = await request(f, "simulado", exported());
    expect(accepted.issuance.transport).toBe("simulated");
    await drive(f.t, accepted.issuance.operationId);
    expect((await view(f, accepted.issuance.id)).state).toBe("authorized");
    await cancel(f, "simulado-cancelar", accepted.issuance.id, "Teste do simulado sem rede");
    const cancellation = await f.t.run((ctx) => ctx.db.query("issuanceCancellations").first());
    await drive(f.t, cancellation!.operationId);
    expect((await view(f, accepted.issuance.id)).state).toBe("cancelled");
    for (const spy of [authority, vault, fetchSpy, socket]) expect(spy).not.toHaveBeenCalled();
    expect(await certificateUses(f)).toEqual([]);
  });

  it("o cofre nega a emissão fora da política, inclusive produção, e audita a recusa", async () => {
    const f = await fixture();
    await installCertificate(f);
    openRestricted(f.where.companyId);
    const accepted = await request(f, "cofre", domestic());
    const token = await claimOperation(f.t, accepted.issuance.operationId);
    expect(await f.t.mutation(internal.certificateUse.authorize, token)).not.toBeNull();
    // The company left the list while the operation waited.
    vi.stubEnv("FNFE_NFSE_RESTRICTED_COMPANIES", "");
    expect(await f.t.mutation(internal.certificateUse.authorize, token)).toBeNull();
    // The capture homologation variables do not open the NFS-e purpose.
    vi.stubEnv("FNFE_NFSE_SANDBOX_TRANSPORT", "");
    vi.stubEnv("FISCAL_ENV", "homologation");
    vi.stubEnv("FNFE_CAPTURE_TRANSPORT", "sefaz");
    expect(await f.t.mutation(internal.certificateUse.authorize, token)).toBeNull();
    vi.stubEnv("FISCAL_ENV", "disabled");
    vi.stubEnv("FNFE_CAPTURE_TRANSPORT", "");
    // Real production is refused by the vault even with the restricted transport open.
    openRestricted(f.where.companyId);
    await f.t.run((ctx) =>
      ctx.db.patch("issuances", accepted.issuance.id as Id<"issuances">, { transport: "producao" }),
    );
    expect(await f.t.mutation(internal.certificateUse.authorize, token)).toBeNull();
    expect(await certificateUses(f)).toEqual([
      "nfse-transport:authorized",
      "nfse-transport:denied",
      "nfse-transport:denied",
      "nfse-transport:denied",
    ]);
  });

  it("o alvo da #50 nunca recebe o A1 da emissão, nem com o marcador de produção e o gate", async () => {
    const f = await fixture();
    await installCertificate(f);
    openRestricted(f.where.companyId);
    const accepted = await request(f, "alvo-50", domestic());
    const token = await claimOperation(f.t, accepted.issuance.operationId);
    // The gate as if open: no deployment but the fiscal production one can change it.
    await f.t.run((ctx) =>
      ctx.db.insert("issuanceGates", {
        organizationId: f.where.organizationId,
        companyId: f.where.companyId,
        production: true,
        actor: "operador-freecorps",
        reason: "Prova sintética: o alvo da #50 não emite",
        version: 1,
        updatedAt: Date.now(),
      }),
    );
    // The issuance and its operation as if accepted in production on that target.
    await f.t.run(async (ctx) => {
      await ctx.db.patch("operations", token.operationId, { environment: "production" });
      await ctx.db.patch("issuances", accepted.issuance.id as Id<"issuances">, {
        environment: "production",
        transport: "producao",
      });
    });
    // The #50 capture target: validation profile, production data, capture transport open.
    for (const [name, value] of Object.entries({
      APP_ENV: "validation",
      PRODUCT_ENV: "production",
      FNFE_PROOF_FISCAL_ENV: "production",
      FISCAL_ENV: "production",
      FNFE_CAPTURE_TRANSPORT: "sefaz",
      EMAIL_MODE: "disabled",
      SITE_URL: "https://freecorpsnfe-validation.freecorps.workers.dev",
      CONVEX_CLOUD_URL: "https://modest-seal-118.convex.cloud",
      FNFE_NFSE_SANDBOX_TRANSPORT: "",
      FNFE_NFSE_RESTRICTED_COMPANIES: "",
    }))
      vi.stubEnv(name, value);
    // Without the mark the target runs, and the vault refuses and audits the refusal.
    expect(await f.t.mutation(internal.certificateUse.authorize, token)).toBeNull();
    expect(await certificateUses(f)).toEqual(["nfse-production:denied"]);
    // With the mark the target does not even run: the profile refuses it before the vault.
    vi.stubEnv("FNFE_ISSUANCE_ENV", "production");
    await expect(f.t.mutation(internal.certificateUse.authorize, token)).rejects.toThrow(
      "FNFE_ISSUANCE_ENV",
    );
    expect(await certificateUses(f)).toEqual(["nfse-production:denied"]);
  });

  /** The next vault use closes the restricted policy and refuses, as if both raced the attempt. */
  function closeOnNextVaultUse() {
    vi.spyOn(certificateRuntime, "withCertificate").mockImplementationOnce(async () => {
      vi.stubEnv("FNFE_NFSE_RESTRICTED_COMPANIES", "");
      throw new Error("CERTIFICATE_UNAVAILABLE");
    });
  }

  it("cancelamento: sem envio, política fechada falha de vez e a nota segue autorizada; com envio, reconcilia", async () => {
    const f = await fixture();
    await installCertificate(f);
    openRestricted(f.where.companyId);
    const authority = fakeAuthority();
    const accepted = await request(f, "para-cancelar", domestic());
    const issuanceId = accepted.issuance.id as Id<"issuances">;
    // Authorized as if the restricted authority had answered.
    await f.t.run(async (ctx) => {
      await ctx.db.patch("issuances", issuanceId, {
        state: "authorized",
        accessKey: "3".repeat(50),
      });
      await ctx.db.patch("operations", accepted.issuance.operationId as Id<"operations">, {
        state: "succeeded",
      });
    });
    const cancellationOf = async (key: string) => {
      await cancel(f, key, issuanceId, "Prova sintética do cancelamento restrito");
      const rows = await f.t.run((ctx) => ctx.db.query("issuanceCancellations").collect());
      return rows.at(-1)!;
    };

    const unsent = await cancellationOf("cancelar-sem-envio");
    closeOnNextVaultUse();
    expect(await drive(f.t, unsent.operationId)).toMatchObject({
      state: "failed",
      code: "ISSUANCE_TRANSPORT_DISABLED",
    });
    expect(await f.t.run((ctx) => ctx.db.get("issuanceCancellations", unsent._id))).toMatchObject({
      state: "rejected",
      submissions: 0,
    });
    expect(await view(f, issuanceId)).toMatchObject({ state: "authorized" });
    expect(authority).not.toHaveBeenCalled();

    openRestricted(f.where.companyId);
    const sent = await cancellationOf("cancelar-com-envio");
    expect(await drive(f.t, sent.operationId)).toMatchObject({ state: "retry_wait" });
    expect(authority).toHaveBeenCalled();
    expect(
      (await f.t.run((ctx) => ctx.db.get("issuanceCancellations", sent._id)))!.submissions,
    ).toBe(1);
    closeOnNextVaultUse();
    expect(await drive(f.t, sent.operationId)).toMatchObject({
      state: "reconciling",
      code: "CERTIFICATE_UNAVAILABLE",
    });
    expect(await f.t.run((ctx) => ctx.db.get("issuanceCancellations", sent._id))).toMatchObject({
      state: "processing",
    });
    expect(await view(f, issuanceId)).toMatchObject({ state: "authorized" });
  });
});
