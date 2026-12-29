/// <reference types="vite/client" />
import { describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { createHash } from "node:crypto";
import {
  archiveCompany,
  person,
  platformTest,
  siblingCompany,
  signedIn,
  usePlatformEnvironment,
} from "../../tests/helpers/platform";
import { capacityTotal } from "./lib/capacityCore";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { code, drive } from "../../tests/helpers/issuance";
import { enableColdTier, useBucket } from "../../tests/helpers/coldTier";
import { downloadPlan, downloadQuota } from "../../tests/helpers/downloads";
import { encodeOriginal } from "./lib/documentOriginalRead";
import { redPixels, solidLogo } from "../../tests/helpers/logo";
import { FreecorpsClient } from "../../packages/sdk/src/index";
import { nfeIssuanceStatus } from "../../apps/console/src/issuance/nfe-issuance-status";
import { cursorAnswers, EXPECTED_CURSOR_ANSWERS } from "../../tests/helpers/pageCursors";
import {
  nfeFixture,
  nfeInput,
  nfeProfile,
  nfeRequest,
  nfeSimplesIbsCbsInput,
  nfeSimplesInput,
  nfeView,
  type NfeFixture,
} from "../../tests/helpers/nfeIssuance";

/**
 * NF-e 55 issuance in the sandbox with the simulated authorizer (ADR 0016, slice 3). Every
 * company, CNPJ and key is synthetic; nothing here reaches a tax authority, so nothing here proves
 * an authorization.
 */
const NOW = Date.UTC(2026, 11, 10, 12);

usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3259",
  secret: "synthetic-nfe-issuance",
  now: NOW,
});

const bucket = useBucket();

/** Runs the issuance and, after an authorization, the processing of its `nfeProc`. */
async function settle(f: NfeFixture, issuanceId: string, steps = 6) {
  const first = await nfeView(f, issuanceId);
  await drive(f.t, first.operationId as Id<"operations">, steps);
  const issuance = await f.t.run((ctx) =>
    ctx.db.get("nfeIssuances", issuanceId as Id<"nfeIssuances">),
  );
  if (issuance?.documentArtifactId) {
    const artifact = await f.t.run((ctx) =>
      ctx.db.get("documentArtifacts", issuance.documentArtifactId!),
    );
    if (artifact?.processingOperationId) await drive(f.t, artifact.processingOperationId, steps);
  }
  return nfeView(f, issuanceId);
}
/** Lets the fixture's key read the documents, which its issuance scopes do not. */
async function grantRead(f: NfeFixture) {
  await f.t.run(async (ctx) => {
    const key = (await ctx.db.get("apiKeys", f.scope.keyId))!;
    await ctx.db.patch("apiKeys", key._id, { scopes: [...key.scopes, "documents:read"] });
    const grant = (await ctx.db
      .query("projectCompanies")
      .withIndex("by_projectId_and_companyId", (q) =>
        q.eq("projectId", f.scope.projectId).eq("companyId", f.scope.companyId),
      )
      .unique())!;
    await ctx.db.patch("projectCompanies", grant._id, {
      scopes: [...grant.scopes, "documents:read"],
    });
  });
}
const marker = (name: string) => nfeInput({ additionalInfo: `Pedido sintetico [simular:${name}]` });
async function simulation(f: NfeFixture, accessKey: string) {
  return f.t.run(async (ctx) =>
    (await ctx.db.query("nfeIssuanceSimulations").collect()).find((r) => r.accessKey === accessKey),
  );
}
async function webhookTypes(f: NfeFixture) {
  return f.t.run(async (ctx) =>
    (await ctx.db.query("outboxEvents").collect())
      .filter((event) => event.type.startsWith("nfe_issuance."))
      .map((event) => `${event.type}@${event.projectId}`),
  );
}

describe("emissão de NF-e no sandbox simulado", () => {
  it("autoriza, preserva o NFe e o nfeProc e publica o documento modelo 55", async () => {
    const f = await nfeFixture();
    const accepted = await nfeRequest(f, "nfe-1");
    expect(accepted.reused).toBe(false);
    expect(accepted.issuance).toMatchObject({
      state: "processing",
      transport: "simulated",
      series: "1",
      number: 1,
      accessKey: null,
      protocol: null,
    });
    const done = await settle(f, accepted.issuance.id);
    expect(done.state).toBe("authorized");
    // 12h UTC is 09h in Brasília: the date shown is the one of the XML's `dhEmi`.
    expect(done.issuedAt).toBe("2026-12-10T09:00:00-03:00");
    expect(done.accessKey).toMatch(/^35\d{4}11222333000181550010000000011\d{9}$/);
    expect(done.protocol).toMatchObject({ status: "100", reason: "Autorizado o uso da NF-e" });
    expect(done.recoveredByConsult).toBe(false);
    expect(done.artifacts.map((a) => a.kind).sort()).toEqual(["nfe", "nfe-proc"]);
    expect(done.documentId).not.toBeNull();
    const document = await f.t.run((ctx) =>
      ctx.db.get("fiscalDocuments", done.documentId as Id<"fiscalDocuments">),
    );
    expect(document).toMatchObject({ fiscalKey: done.accessKey, model: "55", tpAmb: "2" });
    expect(await webhookTypes(f)).toEqual([`nfe_issuance.authorized@${f.scope.projectId}`]);
    const usage = await f.t.run((ctx) => ctx.db.query("usageEvents").collect());
    expect(usage.filter((u) => u.key === `nfe-issuance:${done.id}`)).toHaveLength(1);
  });

  it("repete a mesma emissão com a mesma chave e recusa outro corpo", async () => {
    const f = await nfeFixture();
    const first = await nfeRequest(f, "nfe-idem");
    const again = await nfeRequest(f, "nfe-idem");
    expect(again.reused).toBe(true);
    expect(again.issuance.id).toBe(first.issuance.id);
    expect(again.issuance.number).toBe(1);
    expect(
      await code(nfeRequest(f, "nfe-idem", nfeInput({ additionalInfo: "Outro pedido" }))),
    ).toBe("IDEMPOTENCY_CONFLICT");
    const rows = await f.t.run((ctx) => ctx.db.query("nfeIssuances").collect());
    expect(rows).toHaveLength(1);
  });

  it("empresa arquivada recusa pedido novo antes do perfil e responde a repetição (#1040)", async () => {
    const f = await nfeFixture();
    const first = await nfeRequest(f, "nfe-antes");
    await archiveCompany(f.t, f.scope.companyId);
    await f.t.run(async (ctx) => {
      for (const row of await ctx.db.query("nfeProfiles").collect())
        await ctx.db.delete("nfeProfiles", row._id);
    });
    expect(await code(nfeRequest(f, "nfe-depois"))).toBe("COMPANY_ARCHIVED");
    const again = await nfeRequest(f, "nfe-antes");
    expect(again).toMatchObject({ reused: true, issuance: { id: first.issuance.id } });
    expect(await f.t.run((ctx) => ctx.db.query("nfeIssuances").collect())).toHaveLength(1);
  });

  it("empresa arquivada recusa a chave usada por outra empresa como recusa uma nova (#1040)", async () => {
    const f = await nfeFixture();
    await nfeRequest(f, "nfe-compartilhada");
    const companyId = await siblingCompany(f.t, f.scope);
    const sibling = { ...f, keyWhere: { ...f.keyWhere, companyId } };
    expect(await code(nfeRequest(sibling, "nfe-compartilhada"))).toBe("IDEMPOTENCY_CONFLICT");
    await archiveCompany(f.t, companyId);
    expect(await code(nfeRequest(sibling, "nfe-compartilhada"))).toBe("COMPANY_ARCHIVED");
    expect(await code(nfeRequest(sibling, "nfe-nunca-usada"))).toBe("COMPANY_ARCHIVED");
    expect(await f.t.run((ctx) => ctx.db.query("nfeIssuances").collect())).toHaveLength(1);
  });

  it("reserva números distintos em pedidos simultâneos e não devolve o número rejeitado", async () => {
    const f = await nfeFixture();
    const [a, b] = await Promise.all([nfeRequest(f, "nfe-a"), nfeRequest(f, "nfe-b")]);
    expect([a.issuance.number, b.issuance.number].sort((x, y) => x - y)).toEqual([1, 2]);
    const rejected = await nfeRequest(f, "nfe-c", marker("rejeicao"));
    expect(rejected.issuance.number).toBe(3);
    const done = await settle(f, rejected.issuance.id);
    expect(done).toMatchObject({ state: "rejected", code: "NFE_AUTHORITY_REJECTED", number: 3 });
    expect(done.rejections).toEqual([{ code: "SIM100", message: expect.any(String) }]);
    expect((await nfeRequest(f, "nfe-d")).issuance.number).toBe(4);
    expect(await webhookTypes(f)).toEqual([`nfe_issuance.rejected@${f.scope.projectId}`]);
  });

  it("recusa no aceite o pedido que não confere, sem consumir número", async () => {
    const f = await nfeFixture();
    const input = nfeInput();
    const wrong = nfeInput({ totals: { ...input.totals, invoice: "99.00" } });
    expect(await code(nfeRequest(f, "nfe-errado", wrong))).toBe("NFE_ISSUE_TOTAL_MISMATCH");
    expect((await nfeRequest(f, "nfe-certo")).issuance.number).toBe(1);
  });

  it("o regime do perfil decide os grupos: CRT 1 aceita CSOSN e recusa CST e IBSCBS sem consumir número", async () => {
    const f = await nfeFixture();
    // CSOSN no perfil do regime normal (regra 591 do MOC), antes da reserva.
    expect(await code(nfeRequest(f, "nfe-sn-errado", nfeSimplesInput()))).toBe(
      "NFE_ISSUE_GROUP_UNSUPPORTED",
    );
    await f.t.run(async (ctx) => {
      const profile = await ctx.db.query("nfeProfiles").first();
      await ctx.db.patch("nfeProfiles", profile!._id, { taxRegime: "1" });
    });
    // CST e grupo IBSCBS no Simples (regra 590; IBSCBS só a partir de 01/03/2027).
    expect(await code(nfeRequest(f, "nfe-cst", nfeInput()))).toBe("NFE_ISSUE_GROUP_UNSUPPORTED");
    const accepted = await nfeRequest(f, "nfe-sn", nfeSimplesInput());
    expect(accepted.issuance.number).toBe(1);
    const done = await settle(f, accepted.issuance.id);
    expect(done.state).toBe("authorized");
    const document = await f.t.run((ctx) =>
      ctx.db.get("fiscalDocuments", done.documentId as Id<"fiscalDocuments">),
    );
    expect(document).toMatchObject({ fiscalKey: done.accessKey, model: "55", tpAmb: "2" });
  });

  it("registra a denegação com o nfeProc e mantém o número", async () => {
    const f = await nfeFixture();
    const accepted = await nfeRequest(f, "nfe-denegada", marker("denegacao"));
    const done = await settle(f, accepted.issuance.id);
    expect(done).toMatchObject({ state: "denied", number: 1, documentId: null });
    expect(done.protocol?.status).toBe("302");
    expect(done.artifacts.map((a) => a.kind).sort()).toEqual(["nfe", "nfe-proc"]);
    expect(await webhookTypes(f)).toEqual([`nfe_issuance.denied@${f.scope.projectId}`]);
  });
});

describe("desfechos incertos do autorizador simulado", () => {
  it("timeout: consulta pela chave e encontra a nota, sem reenviar", async () => {
    const f = await nfeFixture();
    const accepted = await nfeRequest(f, "nfe-timeout", marker("timeout"));
    const done = await settle(f, accepted.issuance.id);
    expect(done).toMatchObject({ state: "authorized", recoveredByConsult: true });
    expect((await simulation(f, done.accessKey!))?.posts).toBe(1);
    const issuance = await f.t.run((ctx) =>
      ctx.db.get("nfeIssuances", done.id as Id<"nfeIssuances">),
    );
    expect(issuance?.submissions).toBe(1);
  });

  it("perda: a consulta não acha a nota e os mesmos bytes saem de novo", async () => {
    const f = await nfeFixture();
    const accepted = await nfeRequest(f, "nfe-perda", marker("perda"));
    const before = await f.t.run(async (ctx) => ctx.db.query("nfeIssuanceArtifacts").collect());
    const done = await settle(f, accepted.issuance.id);
    expect(done).toMatchObject({ state: "authorized", recoveredByConsult: false });
    expect((await simulation(f, done.accessKey!))?.posts).toBe(2);
    // One signed NFe, built once: the resend reused it.
    const after = await f.t.run(async (ctx) => ctx.db.query("nfeIssuanceArtifacts").collect());
    expect(before).toHaveLength(0);
    expect(after.filter((row) => row.kind === "nfe")).toHaveLength(1);
  });

  it("duplicidade: o reenvio vira consulta e acha a única nota", async () => {
    const f = await nfeFixture();
    const accepted = await nfeRequest(f, "nfe-dup", marker("duplicidade"));
    const done = await settle(f, accepted.issuance.id, 8);
    expect(done).toMatchObject({ state: "authorized", recoveredByConsult: true });
    expect((await simulation(f, done.accessKey!))?.posts).toBe(2);
    const documents = await f.t.run((ctx) => ctx.db.query("fiscalDocuments").collect());
    expect(documents).toHaveLength(1);
  });

  it("indisponível: tenta de novo e autoriza", async () => {
    const f = await nfeFixture();
    const accepted = await nfeRequest(f, "nfe-indisp", marker("indisponivel"));
    const done = await settle(f, accepted.issuance.id);
    expect(done.state).toBe("authorized");
  });

  it("um XML guardado alterado nunca sai nem é refeito", async () => {
    const f = await nfeFixture();
    const accepted = await nfeRequest(f, "nfe-alterado", marker("perda"));
    // First attempt: built, stored and lost on the way.
    await drive(f.t, accepted.issuance.operationId as Id<"operations">, 1);
    await f.t.run(async (ctx) => {
      const row = (await ctx.db.query("nfeIssuanceArtifacts").first())!;
      const other = await ctx.storage.store(new Blob(["<NFe/>"]));
      await ctx.db.patch("nfeIssuanceArtifacts", row._id, { storageId: other });
    });
    const op = await drive(f.t, accepted.issuance.operationId as Id<"operations">, 3);
    expect(op.state).toBe("reconciling");
    const view = await nfeView(f, accepted.issuance.id);
    expect(view.state).toBe("processing");
    expect((await simulation(f, view.accessKey!))?.posts).toBe(1);
  });
});

describe("permissões e isolamento", () => {
  it("produção recusa com erro próprio, para chave e membro", async () => {
    const f = await nfeFixture();
    await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { environment: "production" }));
    const input = nfeInput();
    const asKey = f.t.mutation(internal.nfeIssuance.request, {
      ...f.keyWhere,
      environment: "production",
      keyHash: f.keyHash,
      idempotencyKey: "nfe-prod",
      input,
    });
    expect(await code(asKey)).toBe("NFE_ISSUANCE_PRODUCTION_UNAVAILABLE");
    const asMember = f.owner.mutation(internal.nfeIssuance.request, {
      ...f.where,
      environment: "production",
      idempotencyKey: "nfe-prod",
      input,
    });
    expect(await code(asMember)).toBe("NFE_ISSUANCE_PRODUCTION_UNAVAILABLE");
    expect(await f.t.run((ctx) => ctx.db.query("nfeSequences").collect())).toEqual([]);
  });

  it("escopos da NFS-e não emitem NF-e; chave revogada não emite", async () => {
    const nfse = await nfeFixture(platformTest(), {
      scopes: ["documents:issue", "documents:cancel"],
    });
    // Without the grant of the scope the company is out of reach; with the grant but not in the
    // key, the scope is denied (the same answers as the NFS-e).
    expect(await code(nfeRequest(nfse, "nfe-escopo"))).toBe("NOT_FOUND");
    const reader = await nfeFixture(platformTest(), { scopes: ["nfe:cancel"] });
    expect(await code(nfeRequest(reader, "nfe-leitor"))).toBe("NOT_FOUND");
    const f = await nfeFixture();
    const scopes = (await f.t.run((ctx) => ctx.db.get("apiKeys", f.scope.keyId)))!.scopes;
    await f.t.run((ctx) =>
      ctx.db.patch("apiKeys", f.scope.keyId, { scopes: scopes.filter((s) => s !== "nfe:issue") }),
    );
    expect(await code(nfeRequest(f, "nfe-sem-escopo"))).toBe("SCOPE_DENIED");
    const accepted = await f.t.run((ctx) => ctx.db.query("nfeIssuances").collect());
    expect(accepted).toEqual([]);
    await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { scopes }));
    await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { revokedAt: Date.now() }));
    expect(await code(nfeRequest(f, "nfe-revogada"))).toBe("INVALID_API_KEY");
  });

  it("papel sem escrita, login sem membership e empresa demonstrativa ou sem perfil", async () => {
    const f = await nfeFixture();
    const input = nfeInput();
    const viewer = await person(f.t, f.where.organizationId, "viewer", {
      companyId: f.where.companyId,
    });
    expect(
      await code(
        viewer.mutation(internal.nfeIssuance.request, { ...f.where, idempotencyKey: "v", input }),
      ),
    ).toBe("SCOPE_DENIED");
    const { client: stranger } = await signedIn(f.t);
    expect(
      await code(
        stranger.mutation(internal.nfeIssuance.request, { ...f.where, idempotencyKey: "s", input }),
      ),
    ).toBe("ACCESS_DENIED");
    expect(await f.t.run((ctx) => ctx.db.query("nfeIssuances").collect())).toEqual([]);
    const owner = await f.owner.mutation(internal.nfeIssuance.request, {
      ...f.where,
      idempotencyKey: "o",
      input,
    });
    expect(owner.issuance.state).toBe("processing");
    const demo = await nfeFixture(platformTest(), { demonstration: true });
    expect(await code(nfeRequest(demo, "nfe-demo"))).toBe("ISSUANCE_DEMONSTRATION_DENIED");
    const noProfile = await nfeFixture(platformTest(), { profile: false });
    expect(await code(nfeRequest(noProfile, "nfe-perfil"))).toBe("NFE_PROFILE_REQUIRED");
  });

  it("outra organização e outro projeto não leem a emissão", async () => {
    const t = platformTest();
    const f = await nfeFixture(t);
    const other = await nfeFixture(t);
    const accepted = await nfeRequest(f, "nfe-isolada");
    expect(await code(nfeView(other, accepted.issuance.id))).toBe("NOT_FOUND");
    const list = await other.t.query(internal.nfeIssuance.list, {
      ...other.keyWhere,
      keyHash: other.keyHash,
      cursor: null,
      limit: 20,
    });
    expect(list.page).toEqual([]);
    // The console project of the same organization is another project: the key's issuance does
    // not answer under it.
    const asConsoleProject = f.owner.query(internal.nfeIssuance.get, {
      ...f.where,
      issuanceId: accepted.issuance.id,
    });
    expect(await code(asConsoleProject)).toBe("NOT_FOUND");
  });
});

/** An authorized issuance requested by the integration, and the panel's selectors of its company. */
async function issuedForPanel() {
  const f = await nfeFixture();
  const done = await settle(f, (await nfeRequest(f, "nfe-xml")).issuance.id);
  const mine = { organizationId: f.where.organizationId, companyId: f.where.companyId };
  return { f, done, mine };
}
const redeem = (f: NfeFixture, token: string) =>
  f.t.fetch("/v1/document-download", {
    headers: { Origin: "http://localhost:5199", "X-Download-Token": token },
  });

describe("painel", () => {
  it("o painel isola organizações e empresas", async () => {
    const t = platformTest();
    const f = await nfeFixture(t);
    const other = await nfeFixture(t);
    const accepted = await nfeRequest(f, "nfe-painel");
    const done = await settle(f, accepted.issuance.id);
    const mine = { organizationId: f.where.organizationId, companyId: f.where.companyId };
    const list = await f.owner.query(api.nfeIssuanceConsole.list, {
      ...mine,
      cursor: null,
      limit: 20,
    });
    expect(list.page.map((row) => row.id)).toEqual([done.id]);
    expect(
      await f.owner.query(api.nfeIssuanceConsole.detail, { ...mine, issuanceId: done.id }),
    ).toMatchObject({ state: "authorized", documentId: done.documentId });
    // Another organization's owner: neither the list of A nor the issuance of A, even under the
    // ids of its own organization.
    expect(
      await code(
        other.owner.query(api.nfeIssuanceConsole.list, { ...mine, cursor: null, limit: 20 }),
      ),
    ).not.toBe("OK");
    const theirs = { organizationId: other.where.organizationId, companyId: other.where.companyId };
    expect(
      await code(
        other.owner.query(api.nfeIssuanceConsole.detail, { ...theirs, issuanceId: done.id }),
      ),
    ).toBe("NOT_FOUND");
    expect(
      (await other.owner.query(api.nfeIssuanceConsole.list, { ...theirs, cursor: null, limit: 20 }))
        .page,
    ).toEqual([]);
    // An operator without the company's grant reads nothing of it.
    const operator = await person(t, f.where.organizationId, "operator");
    expect(
      await code(operator.query(api.nfeIssuanceConsole.list, { ...mine, cursor: null, limit: 20 })),
    ).not.toBe("OK");
  });

  it("baixa cada XML preservado da emissão, byte a byte, cobrado e auditado", async () => {
    const { f, mine, done } = await issuedForPanel();
    // The viewer of the company reads an issuance that an integration requested.
    const viewer = await person(f.t, mine.organizationId, "viewer", { companyId: mine.companyId });
    expect(done.artifacts.map((a) => a.kind).sort()).toEqual(["nfe", "nfe-proc"]);
    for (const artifact of done.artifacts) {
      const { token } = await viewer.mutation(api.nfeIssuanceConsole.artifactTicket, {
        ...mine,
        issuanceId: done.id,
        artifactId: artifact.id,
      });
      const response = await redeem(f, token);
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      const bytes = new Uint8Array(await response.arrayBuffer());
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(artifact.sha256);
      expect(bytes.byteLength).toBe(artifact.size);
    }
    const { downloads, audits } = await f.t.run(async (ctx) => ({
      downloads: await capacityTotal(ctx, mine.organizationId, "downloadsBytes", Date.now()),
      audits: (await ctx.db.query("operationalAudit").collect()).filter(
        (row) => row.action === "http.documentDownload",
      ),
    }));
    expect(downloads).toMatchObject({
      committed: done.artifacts.reduce((sum, artifact) => sum + artifact.size, 0),
      reserved: 0,
    });
    expect(audits.map((row) => row.target).sort()).toEqual(done.artifacts.map((a) => a.id).sort());
  });

  it("recusa o ticket do XML sem acesso ou de outra emissão, empresa ou organização", async () => {
    const { f, mine, done } = await issuedForPanel();
    const other = await nfeFixture(f.t);
    const foreign = await settle(other, (await nfeRequest(other, "nfe-outra")).issuance.id);
    const sibling = await settle(f, (await nfeRequest(f, "nfe-irma")).issuance.id);
    const ticket = (
      client: NfeFixture["owner"] | Awaited<ReturnType<typeof signedIn>>["client"],
      where: typeof mine,
      issuanceId: string,
      artifactId: string,
    ) =>
      code(
        client.mutation(api.nfeIssuanceConsole.artifactTicket, {
          ...where,
          issuanceId,
          artifactId,
        }),
      );
    const theirs = { organizationId: other.where.organizationId, companyId: other.where.companyId };
    for (const { id } of done.artifacts) {
      expect(await ticket(f.owner, mine, done.id, id)).toBe("OK");
      // The XML is the issuance's: another issuance, of the same company or not, never serves it.
      expect(await ticket(f.owner, mine, sibling.id, id)).toBe("NOT_FOUND");
      expect(await ticket(other.owner, theirs, foreign.id, id)).toBe("NOT_FOUND");
      expect(await ticket(other.owner, theirs, done.id, id)).toBe("NOT_FOUND");
      expect(await ticket(other.owner, mine, done.id, id)).toBe("ACCESS_DENIED");
    }
    const xml = done.artifacts[0]!.id;
    // Another company of the same organization does not reach the issuance.
    const secondCompany = await f.t.run(async (ctx) => {
      const { _id, _creationTime, ...company } = (await ctx.db.get("companies", mine.companyId))!;
      return ctx.db.insert("companies", { ...company, cnpj: "11444777000161" });
    });
    expect(await ticket(f.owner, { ...mine, companyId: secondCompany }, done.id, xml)).toBe(
      "NOT_FOUND",
    );
    const developer = await person(f.t, mine.organizationId, "developer", {
      companyId: mine.companyId,
    });
    expect(await ticket(developer, mine, done.id, xml)).toBe("SCOPE_DENIED");
    const ungranted = await person(f.t, mine.organizationId, "operator");
    expect(await ticket(ungranted, mine, done.id, xml)).toBe("NOT_FOUND");
    const { client: stranger } = await signedIn(f.t);
    expect(await ticket(stranger, mine, done.id, xml)).toBe("ACCESS_DENIED");
  });

  it("o acesso retirado depois do ticket recusa o download, antes e depois de ler o arquivo", async () => {
    const { f, mine, done } = await issuedForPanel();
    const operator = await person(f.t, mine.organizationId, "operator", {
      companyId: mine.companyId,
    });
    const { token } = await operator.mutation(api.nfeIssuanceConsole.artifactTicket, {
      ...mine,
      issuanceId: done.id,
      artifactId: done.artifacts[0]!.id,
    });
    const authorize = async (requestId?: string) =>
      code(
        f.t.mutation(internal.documentDownloads.authorize, {
          tokenHash: await hashApiKey(token),
          ...(requestId ? { requestId } : {}),
        }),
      );
    expect(await authorize()).toBe("OK");
    await f.t.run(async (ctx) => {
      const grant = (await ctx.db
        .query("companyGrants")
        .withIndex("by_companyId_and_membershipId", (q) =>
          q.eq("companyId", mine.companyId).eq("membershipId", operator.membershipId),
        )
        .unique())!;
      await ctx.db.patch("companyGrants", grant._id, { active: false, version: 2 });
    });
    // The route's second check, after the bytes were read, and a new request.
    expect(await authorize("req-depois-da-leitura")).toBe("NOT_FOUND");
    expect((await redeem(f, token)).status).toBe(404);
  });

  it("cada linha da lista diz o que o detalhe diz da emissão", async () => {
    const f = await nfeFixture();
    const mine = { organizationId: f.where.organizationId, companyId: f.where.companyId };
    const justification = "Pedido cancelado pelo comprador";
    const issued = async (key: string, input = nfeInput()) =>
      (await settle(f, (await nfeRequest(f, key, input)).issuance.id)).id;
    const queued = (await nfeRequest(f, "linha-fila")).issuance.id;
    const authorized = await issued("linha-autorizada");
    const rejected = await issued("linha-rejeitada", marker("rejeicao"));
    const denied = await issued("linha-denegada", marker("denegacao"));
    const cancelled = await issued("linha-cancelada");
    await f.owner.mutation(api.nfeIssuanceConsole.cancel, {
      ...mine,
      idempotencyKey: "c-linha",
      issuanceId: cancelled,
      justification,
    });
    await drive(
      f.t,
      (await nfeView(f, cancelled)).cancellations[0]!.operationId as Id<"operations">,
      8,
    );
    const voided = await issued("linha-inutilizada", marker("rejeicao"));
    const { voidingId } = await f.owner.mutation(api.nfeIssuanceConsole.voidNumbers, {
      ...mine,
      idempotencyKey: "v-linha",
      justification,
      target: { issuanceId: voided },
    });
    const voiding = (await f.t.run((ctx) => ctx.db.get("nfeVoidings", voidingId)))!;
    await drive(f.t, voiding.operationId, 8);

    const rows = (
      await f.owner.query(api.nfeIssuanceConsole.list, { ...mine, cursor: null, limit: 20 })
    ).page;
    const labels = new Map<string, string>();
    for (const row of rows) {
      const view = await f.owner.query(api.nfeIssuanceConsole.detail, {
        ...mine,
        issuanceId: row.id,
      });
      // The label the table shows is the detail's, and so is every field the row copies.
      // Label and tone, not the note: the row carries no `transport`, which only the note reads.
      const { label, tone } = nfeIssuanceStatus(view);
      expect(nfeIssuanceStatus(row)).toMatchObject({ label, tone });
      expect(row).toMatchObject({
        id: view.id,
        state: view.state,
        series: view.series,
        number: view.number,
        issuedAt: view.issuedAt,
        recipient: view.recipient,
        invoiceAmount: view.invoiceAmount,
        rejections: view.rejections,
      });
      labels.set(row.id, nfeIssuanceStatus(row).label);
    }
    const ids = { queued, authorized, rejected, denied, cancelled, voided };
    expect(
      Object.fromEntries(Object.entries(ids).map(([name, id]) => [name, labels.get(id)])),
    ).toEqual({
      queued: "Na fila",
      authorized: "Autorizada",
      rejected: "Rejeitada",
      denied: "Denegada",
      cancelled: "Cancelada",
      voided: "Inutilizada",
    });
    // The console of before this row reads the rejection code the same way, in every state.
    const shown = new Map(rows.map((row) => [row.id, row.rejections[0]?.code ?? null]));
    expect(shown.get(rejected)).toBe("SIM100");
    expect(shown.get(voided)).toBe("SIM100");
    // Filtered by state, the page reads that state's index and returns the same rows.
    for (const state of ["processing", "rejected", "voided"] as const) {
      const filtered = await f.owner.query(api.nfeIssuanceConsole.list, {
        ...mine,
        cursor: null,
        limit: 20,
        state,
      });
      expect(filtered.page).toEqual(rows.filter((row) => row.state === state));
    }
  });

  it("perfil e número inicial só por owner ou admin, e o número trava na primeira reserva", async () => {
    const f = await nfeFixture(platformTest(), { profile: false });
    const mine = { organizationId: f.where.organizationId, companyId: f.where.companyId };
    const profile = {
      stateRegistration: "110.042.490.114",
      taxRegime: "3",
      series: "002",
      cityCode: "3550308",
    };
    const operator = await person(f.t, f.where.organizationId, "operator", {
      companyId: f.where.companyId,
    });
    expect(
      await code(
        operator.mutation(api.nfeIssuanceConsole.saveProfile, {
          ...mine,
          ...profile,
          expectedVersion: 0,
        }),
      ),
    ).not.toBe("OK");
    expect(
      await code(
        f.owner.mutation(api.nfeIssuanceConsole.saveProfile, {
          ...mine,
          ...profile,
          cityCode: "3304557",
          expectedVersion: 0,
        }),
      ),
    ).toBe("NFE_PROFILE_INVALID");
    // CRT 2 (excesso de sublimite) e 4 (MEI) ainda não emitem.
    for (const taxRegime of ["2", "4"])
      expect(
        await code(
          f.owner.mutation(api.nfeIssuanceConsole.saveProfile, {
            ...mine,
            ...profile,
            taxRegime,
            expectedVersion: 0,
          }),
        ),
      ).toBe("NFE_PROFILE_INVALID");
    expect(
      await f.owner.mutation(api.nfeIssuanceConsole.saveProfile, {
        ...mine,
        ...profile,
        expectedVersion: 0,
      }),
    ).toEqual({ version: 1, changed: true });
    expect(await f.owner.query(api.nfeIssuanceConsole.profile, mine)).toMatchObject({
      stateRegistration: "110042490114",
      series: "2",
    });
    expect(
      await code(
        operator.mutation(api.nfeIssuanceConsole.setStart, { ...mine, series: "2", start: 500 }),
      ),
    ).not.toBe("OK");
    await f.owner.mutation(api.nfeIssuanceConsole.setStart, { ...mine, series: "2", start: 500 });
    expect((await nfeRequest(f, "nfe-inicio")).issuance).toMatchObject({
      series: "2",
      number: 500,
    });
    expect(
      await code(
        f.owner.mutation(api.nfeIssuanceConsole.setStart, { ...mine, series: "2", start: 900 }),
      ),
    ).toBe("NFE_START_LOCKED");
    expect(await f.owner.query(api.nfeIssuanceConsole.sequences, mine)).toEqual([
      expect.objectContaining({ series: "2", start: 500, next: 501, locked: true }),
    ]); // The owner moves the company to the Simples Nacional; the profile keeps the canonical code.
    expect(
      await f.owner.mutation(api.nfeIssuanceConsole.saveProfile, {
        ...mine,
        ...profile,
        taxRegime: " 1 ",
        expectedVersion: 1,
      }),
    ).toEqual({ version: 2, changed: true });
    expect(await f.owner.query(api.nfeIssuanceConsole.profile, mine)).toMatchObject({
      taxRegime: "1",
      regularIbsCbs: false,
    });
    // The regular regime of IBS and CBS belongs to the Simples: it turns on, off, and never in CRT 3.
    const save = (expectedVersion: number, taxRegime: string, regularIbsCbs?: boolean) =>
      f.owner.mutation(api.nfeIssuanceConsole.saveProfile, {
        ...mine,
        ...profile,
        taxRegime,
        ...(regularIbsCbs === undefined ? {} : { regularIbsCbs }),
        expectedVersion,
      });
    expect(await code(save(2, "3", true))).toBe("NFE_PROFILE_INVALID");
    expect(await save(2, "1", true)).toEqual({ version: 3, changed: true });
    expect(await save(3, "1", true)).toEqual({ version: 3, changed: false });
    expect(await f.owner.query(api.nfeIssuanceConsole.profile, mine)).toMatchObject({
      regularIbsCbs: true,
    });
    expect(await save(3, "1", false)).toEqual({ version: 4, changed: true });
    expect(await f.owner.query(api.nfeIssuanceConsole.profile, mine)).toMatchObject({
      regularIbsCbs: false,
    });
  });
});

describe("numeração no painel (#1254)", () => {
  const seed = (f: NfeFixture, rows: Array<{ series: string; last: number; start?: number }>) =>
    f.t.run(async (ctx) => {
      for (const row of rows)
        await ctx.db.insert("nfeSequences", {
          organizationId: f.where.organizationId,
          companyId: f.where.companyId,
          environment: "sandbox",
          updatedAt: NOW,
          ...row,
        });
    });
  const numbering = (f: NfeFixture) =>
    f.owner.query(api.nfeIssuanceConsole.sequences, {
      organizationId: f.where.organizationId,
      companyId: f.where.companyId,
    });

  it("traz toda série com sequência, e a do perfil sai com a numeração gravada", async () => {
    const f = await nfeFixture();
    // A série do perfil é a última do índice, que ordena como texto, com todas as outras antes.
    await f.t.run(async (ctx) => {
      const profile = (await ctx.db.query("nfeProfiles").first())!;
      await ctx.db.patch("nfeProfiles", profile._id, { series: "99" });
    });
    await seed(
      f,
      Array.from({ length: 890 }, (_, series) => ({ series: String(series), last: series + 1 })),
    );
    const rows = await numbering(f);
    expect(rows.find((row) => row.series === "99")).toMatchObject({ next: 101, locked: true });
    expect(rows.map((row) => row.series)).toEqual(
      Array.from({ length: 890 }, (_, series) => String(series)),
    );
  });

  it("a série esgotada não tem próximo número, e a reserva seguinte é recusada", async () => {
    const f = await nfeFixture();
    await seed(f, [{ series: "1", last: 999_999_998, start: 999_999_999 }]);
    expect(await numbering(f)).toMatchObject([{ next: 999_999_999, locked: false }]);
    expect((await nfeRequest(f, "nfe-ultimo")).issuance.number).toBe(999_999_999);
    expect(await numbering(f)).toMatchObject([{ next: null, locked: true }]);
    expect(await code(nfeRequest(f, "nfe-esgotada"))).toBe("NFE_NUMBER_EXHAUSTED");
  });
});

describe("logomarca do DANFE (#1129)", () => {
  const png = () => solidLogo("png", 120, 40);
  const bytesOf = (logo: Uint8Array) => logo.slice().buffer;

  it("só owner ou admin com perfil envia e retira; recusa formato, tamanho e outra organização", async () => {
    const t = platformTest();
    const f = await nfeFixture(t, { profile: false });
    const other = await nfeFixture(t);
    const mine = { organizationId: f.where.organizationId, companyId: f.where.companyId };
    const send = (who: typeof f.owner, logo: Uint8Array, where = mine) =>
      code(who.action(api.nfeLogoWorker.setLogo, { ...where, bytes: bytesOf(logo) }));
    // Sem perfil NF-e não há onde a logo entrar.
    expect(await send(f.owner, png())).toBe("NFE_PROFILE_REQUIRED");
    await nfeProfile(t, mine);
    for (const role of ["operator", "developer", "viewer"] as const) {
      const member = await person(t, mine.organizationId, role, { companyId: mine.companyId });
      expect(await send(member, png())).not.toBe("OK");
    }
    const admin = await person(t, mine.organizationId, "admin");
    expect(await send(f.owner, new TextEncoder().encode("<svg/>"))).toBe("NFE_LOGO_INVALID");
    expect(await send(f.owner, solidLogo("png", 2001, 1))).toBe("NFE_LOGO_INVALID");
    // More pixels than the PDF can hold, and a PNG whose header is right but has no image: both
    // are refused here, before they could take down the DANFE of every issued NF-e.
    expect(await send(f.owner, solidLogo("png", 1001, 1000))).toBe("NFE_LOGO_INVALID");
    expect(await send(f.owner, png().slice(0, 33))).toBe("NFE_LOGO_INCOMPLETE");
    // A JPEG cut after its header (#1257): the generator embeds it without decoding it.
    const jpeg = solidLogo("jpeg", 120, 40);
    expect(await send(f.owner, jpeg.slice(0, -20))).toBe("NFE_LOGO_INCOMPLETE");
    const big = new Uint8Array(128 * 1024 + 1);
    big.set(png());
    expect(await send(f.owner, big)).toBe("NFE_LOGO_TOO_LARGE");
    // The owner of another organization, under its own ids or under ours.
    expect(await send(other.owner, png())).not.toBe("OK");
    const theirs = { organizationId: other.where.organizationId, companyId: mine.companyId };
    expect(await send(other.owner, png(), theirs)).not.toBe("OK");
    expect(await t.run((ctx) => ctx.db.query("nfeLogos").collect())).toEqual([]);

    expect(await send(admin, png())).toBe("OK");
    expect(
      await f.owner.action(api.nfeLogoWorker.setLogo, { ...mine, bytes: bytesOf(png()) }),
    ).toEqual({ changed: false });
    const viewer = await person(t, mine.organizationId, "viewer", { companyId: mine.companyId });
    expect(await viewer.query(api.nfeIssuanceConsole.logo, mine)).toMatchObject({
      format: "png",
      width: 120,
      height: 40,
    });
    expect(await code(other.owner.query(api.nfeIssuanceConsole.logo, mine))).not.toBe("OK");
    expect(await code(viewer.mutation(api.nfeIssuanceConsole.removeLogo, mine))).not.toBe("OK");
    expect(await f.owner.mutation(api.nfeIssuanceConsole.removeLogo, mine)).toEqual({
      changed: true,
    });
    expect(await f.owner.query(api.nfeIssuanceConsole.logo, mine)).toBeNull();
    const audit = await t.run((ctx) => ctx.db.query("companyAudit").collect());
    expect(audit.map((row) => row.action).filter((a) => a.startsWith("company.nfe_logo"))).toEqual([
      "company.nfe_logo_updated",
      "company.nfe_logo_removed",
    ]);
    // Archived (#1040): the logo is only read, as the profile.
    await f.owner.action(api.nfeLogoWorker.setLogo, { ...mine, bytes: bytesOf(png()) });
    await archiveCompany(t, mine.companyId);
    expect(await send(f.owner, solidLogo("jpeg", 30, 30))).toBe("COMPANY_ARCHIVED");
    expect(await code(f.owner.mutation(api.nfeIssuanceConsole.removeLogo, mine))).toBe(
      "COMPANY_ARCHIVED",
    );
  });

  it("a logo cortada gravada antes da conferência não impede emitir nem baixar o DANFE (#1257)", async () => {
    const f = await nfeFixture();
    const mine = { organizationId: f.where.organizationId, companyId: f.where.companyId };
    await f.owner.action(api.nfeLogoWorker.setLogo, {
      ...mine,
      bytes: bytesOf(solidLogo("jpeg", 120, 40)),
    });
    await f.t.run(async (ctx) => {
      const row = (await ctx.db.query("nfeLogos").first())!;
      const cut = new Uint8Array(row.bytes).slice(0, -20);
      await ctx.db.patch("nfeLogos", row._id, {
        bytes: bytesOf(cut),
        size: cut.byteLength,
        sha256: createHash("sha256").update(cut).digest("hex"),
      });
    });
    const done = await settle(f, (await nfeRequest(f, "nfe-logo-cortada")).issuance.id);
    expect(done.state).toBe("authorized");
    const { token } = await f.owner.mutation(api.documentDownloads.danfeTicket, {
      ...mine,
      environment: "sandbox",
      documentId: done.documentId!,
    });
    const response = await redeem(f, token);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
  });

  it("o DANFE da NF-e emitida leva a logo; trocar ou retirar refaz o PDF, sem servir o antigo", async () => {
    const { f, done, mine } = await issuedForPanel();
    const danfe = async () => {
      const { token } = await f.owner.mutation(api.documentDownloads.danfeTicket, {
        ...mine,
        environment: "sandbox",
        documentId: done.documentId!,
      });
      const response = await redeem(f, token);
      expect(response.status).toBe(200);
      return new Uint8Array(await response.arrayBuffer());
    };
    const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
    const plain = await danfe();
    expect((await redPixels(plain)).every((count) => count === 0)).toBe(true);
    await f.owner.action(api.nfeLogoWorker.setLogo, { ...mine, bytes: bytesOf(png()) });
    const first = await danfe();
    expect((await redPixels(first)).every((count) => count > 100)).toBe(true);
    // Served again from the cache while the logo stays, by the console and by the REST.
    expect(hash(await danfe())).toBe(hash(first));
    await grantRead(f);
    const rest = await f.t.fetch(
      `/v1/documents/${done.documentId}/danfe?companyId=${mine.companyId}`,
      { headers: { Authorization: `Bearer ${f.secret}`, "X-Environment": "sandbox" } },
    );
    expect(rest.status).toBe(200);
    expect(hash(new Uint8Array(await rest.arrayBuffer()))).toBe(hash(first));
    await f.owner.action(api.nfeLogoWorker.setLogo, {
      ...mine,
      bytes: bytesOf(solidLogo("jpeg", 40, 120)),
    });
    const second = await danfe();
    expect(hash(second)).not.toBe(hash(first));
    expect((await redPixels(second)).every((count) => count > 100)).toBe(true);
    await f.owner.mutation(api.nfeIssuanceConsole.removeLogo, mine);
    // Without the logo the key is the one before any logo: the same bytes come back.
    expect(hash(await danfe())).toBe(hash(plain));
    expect(await f.t.run((ctx) => ctx.db.query("documentDanfes").collect())).toHaveLength(1);
  });
});

describe("REST /v1/nfe-issuances", () => {
  const call = (
    f: NfeFixture,
    path: string,
    init: { method?: string; body?: unknown; key?: string } = {},
  ) =>
    f.t.fetch(path, {
      method: init.method ?? "GET",
      headers: {
        Authorization: `Bearer ${f.secret}`,
        "X-Environment": "sandbox",
        "Content-Type": "application/json",
        ...(init.key ? { "Idempotency-Key": init.key } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });

  it("o filtro por estado acha a emissão atrás de mais de cem em outro estado", async () => {
    const f = await nfeFixture();
    const done = await settle(f, (await nfeRequest(f, "nfe-esparsa")).issuance.id);
    // More than one bounded read (100 rows) of newer issuances in another state, written straight
    // to the table: only the index reads them, the page never shows them.
    await f.t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db.get(
        "nfeIssuances",
        done.id as Id<"nfeIssuances">,
      ))!;
      for (let index = 0; index < 120; index++)
        await ctx.db.insert("nfeIssuances", {
          ...row,
          state: "processing",
          createdAt: row.createdAt + 1 + index,
        });
    });
    const rest = await call(f, `/v1/nfe-issuances?companyId=${f.scope.companyId}&state=authorized`);
    const page = ((await rest.json()) as { data: { page: { id: string }[]; nextCursor: unknown } })
      .data;
    expect(page.page.map((row) => row.id)).toEqual([done.id]);
    expect(page.nextCursor).toBeNull();
    const consolePage = await f.owner.query(api.nfeIssuanceConsole.list, {
      organizationId: f.where.organizationId,
      companyId: f.where.companyId,
      cursor: null,
      limit: 20,
      state: "authorized",
    });
    expect(consolePage.page.map((row) => row.id)).toEqual([done.id]);
    expect(consolePage.nextCursor).toBeNull();
  });

  it("cursor adulterado na lista responde 400, e falha interna continua 503 (#1411)", async () => {
    const f = await nfeFixture();
    const other = await nfeFixture(f.t);
    for (const g of [f, other])
      for (const key of ["cursor-a", "cursor-b"]) await nfeRequest(g, key);
    const page = (g: NfeFixture, cursor: string | null, extra = "") =>
      call(
        g,
        `/v1/nfe-issuances?companyId=${g.scope.companyId}&limit=1${extra}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
    expect(await cursorAnswers(f.t, (cursor) => page(f, cursor))).toEqual(EXPECTED_CURSOR_ANSWERS);
    const { data } = (await (await page(other, null)).json()) as { data: { nextCursor: string } };
    expect(data.nextCursor).toBeTruthy();
    // Of another organization, and of the same list without the filter.
    const own = (await (await page(f, null)).json()) as { data: { nextCursor: string } };
    for (const refused of [
      page(f, data.nextCursor),
      page(f, own.data.nextCursor, "&state=authorized"),
    ])
      expect(await (await refused).json()).toMatchObject({ error: { code: "INVALID_CURSOR" } });
  });

  it("aceita, lista, consulta e baixa os XML; reimportar o nfeProc converge ao mesmo documento", async () => {
    const f = await nfeFixture();
    const body = { companyId: f.scope.companyId, ...nfeInput() };
    const created = await call(f, "/v1/nfe-issuances", { method: "POST", body, key: "rest-1" });
    expect(created.status).toBe(202);
    const { data } = (await created.json()) as {
      data: { reused: boolean; issuance: { id: string } };
    };
    expect(created.headers.get("Location")).toBe(`/v1/nfe-issuances/${data.issuance.id}`);
    const replay = await call(f, "/v1/nfe-issuances", { method: "POST", body, key: "rest-1" });
    expect(((await replay.json()) as { data: { reused: boolean } }).data.reused).toBe(true);
    const done = await settle(f, data.issuance.id);
    const read = await call(f, `/v1/nfe-issuances/${done.id}?companyId=${f.scope.companyId}`);
    expect(read.status).toBe(200);
    expect(((await read.json()) as { data: { state: string } }).data.state).toBe("authorized");
    const list = await call(f, `/v1/nfe-issuances?companyId=${f.scope.companyId}&state=authorized`);
    expect(((await list.json()) as { data: { page: unknown[] } }).data.page).toHaveLength(1);
    const proc = done.artifacts.find((a) => a.kind === "nfe-proc")!;
    const download = await call(
      f,
      `/v1/nfe-issuances/${done.id}/artifacts/${proc.id}?companyId=${f.scope.companyId}`,
    );
    expect(download.status).toBe(200);
    const xml = await download.text();
    expect(xml).toContain("<nfeProc");
    expect(xml).toContain(`<chNFe>${done.accessKey}</chNFe>`);
    // A foreign artifact id never resolves inside this issuance.
    const foreign = await call(
      f,
      `/v1/nfe-issuances/${done.id}/artifacts/${done.id}?companyId=${f.scope.companyId}`,
    );
    expect(foreign.status).toBe(404);
    // Importing the issued nfeProc converges to the same document.
    const bytes = new TextEncoder().encode(xml);
    const imported = await reimport(f, bytes);
    expect(imported).toBe(done.documentId);
  });

  it("a NF-e emitida fica fora dos recebidos do Início e continua na lista, antes ou depois de importada (#1524)", async () => {
    const f = await nfeFixture();
    const g = await nfeFixture(f.t);
    const month = async () =>
      (
        await f.owner.query(api.consoleHome.summary, {
          organizationId: f.scope.organizationId,
          contextKey: "inicio",
          monthStart: Date.UTC(2026, 11, 1, 3),
          asOf: NOW,
        })
      ).month!.received;
    await grantRead(f);
    const listed = async () => {
      const list = await call(f, `/v1/documents?companyId=${f.scope.companyId}`);
      const { data } = (await list.json()) as { data: { page: Array<{ id: string }> } };
      return new Set(data.page.map((row) => row.id));
    };
    const procOf = (h: NfeFixture, issuanceId: string) =>
      h.t.run(async (ctx) => {
        const row = (await ctx.db.get("nfeIssuances", issuanceId as Id<"nfeIssuances">))!;
        const original = (await ctx.db.get("documentArtifacts", row.documentArtifactId!))!;
        return (await ctx.storage.get(original.storageId!))!.arrayBuffer();
      });

    // Issued, and only then imported: the note stays issued.
    const first = await settle(f, (await nfeRequest(f, "nfe-emitida")).issuance.id);
    expect(await month()).toBe(0);
    expect(await reimport(f, new Uint8Array(await procOf(f, first.id)), "a")).toBe(
      first.documentId,
    );
    expect(await month()).toBe(0);

    // Authorized and imported before the platform published it: one note, issued here.
    const second = (await nfeRequest(f, "nfe-importada-antes")).issuance;
    await drive(f.t, second.operationId as Id<"operations">, 6);
    const early = await reimport(f, new Uint8Array(await procOf(f, second.id)), "b");
    expect(await month()).toBe(1);
    expect((await settle(f, second.id)).documentId).toBe(early);
    expect(await month()).toBe(0);

    // The same company's note, issued elsewhere and only imported here, is a received one.
    const foreign = await settle(g, (await nfeRequest(g, "nfe-de-fora")).issuance.id);
    const received = await reimport(f, new Uint8Array(await procOf(g, foreign.id)), "c");
    expect(await month()).toBe(1);
    expect(await listed()).toEqual(new Set([first.documentId, early, received]));
  });

  it("o nfeProc no bucket frio só conta na cota quando é entregue, uma vez (#1410)", async () => {
    const f = await nfeFixture();
    const done = await settle(f, (await nfeRequest(f, "nfe-fria")).issuance.id);
    const proc = done.artifacts.find((a) => a.kind === "nfe-proc")!;
    const path = `/v1/nfe-issuances/${done.id}/artifacts/${proc.id}?companyId=${f.scope.companyId}`;
    // The authorized original as the cold tier leaves it.
    const key = `documents/sandbox/${f.scope.organizationId}/${proc.id}/original-${proc.sha256}.gz`;
    const object = new Uint8Array(
      await f.t.run(async (ctx) => {
        const id = proc.id as Id<"documentArtifacts">;
        const row = (await ctx.db.get("documentArtifacts", id))!;
        const file = (await ctx.storage.get(row.storageId!))!;
        const { bytes, objectSha256, objectSize } = await encodeOriginal(
          new Uint8Array(await file.arrayBuffer()),
        );
        await ctx.db.patch("documentArtifacts", id, {
          storageId: undefined,
          objectKey: key,
          objectSha256,
          objectSize,
        });
        return new Uint8Array(bytes).buffer;
      }),
    );
    enableColdTier(bucket);
    await downloadPlan(f.t, f.scope.organizationId, proc.size);
    const quota = () => downloadQuota(f.t, f.scope.organizationId);
    const untouched = { charges: [], committed: 0, reserved: 0 };
    const fails = async () => {
      expect((await call(f, path)).status).toBe(503);
      expect(await quota()).toEqual(untouched);
    };
    await fails();
    bucket.objects.set(key, new Uint8Array(object.slice(0, -1)));
    await fails();
    bucket.objects.set(key, object);
    bucket.stepInto(() => new Response(null, { status: 503 }));
    await fails();
    // The plan holds one copy: of two downloads reading together, only one is served.
    let inner: Response | undefined;
    let during: unknown;
    bucket.stepInto(async () => {
      bucket.stepInto(null);
      during = await quota();
      inner = await call(f, path);
    });
    expect((await call(f, path)).status).toBe(429);
    expect(during).toEqual(untouched);
    expect(inner!.status).toBe(200);
    expect((await inner!.arrayBuffer()).byteLength).toBe(proc.size);
    const once = { charges: [[proc.size, "committed"]], committed: proc.size, reserved: 0 };
    expect(await quota()).toEqual(once);
    // Exhausted: refused before the bucket is read.
    const reads = bucket.calls.length;
    expect((await call(f, path)).status).toBe(429);
    expect(bucket.calls).toHaveLength(reads);
    expect(await quota()).toEqual(once);
  });

  it("aceita pela REST o pedido do Simples Nacional sem o grupo IBSCBS", async () => {
    const f = await nfeFixture();
    await f.t.run(async (ctx) => {
      const profile = await ctx.db.query("nfeProfiles").first();
      await ctx.db.patch("nfeProfiles", profile!._id, { taxRegime: "1" });
    });
    const body = { companyId: f.scope.companyId, ...nfeSimplesInput() };
    const created = await call(f, "/v1/nfe-issuances", { method: "POST", body, key: "rest-sn" });
    expect(created.status).toBe(202);
    const { data } = (await created.json()) as { data: { issuance: { id: string } } };
    expect((await settle(f, data.issuance.id)).state).toBe("authorized");
  });

  it("em 01/03/2027 de Brasília a REST passa a exigir o grupo do Simples, sem consumir número na recusa", async () => {
    vi.setSystemTime(Date.UTC(2027, 2, 1, 2, 59, 59));
    const f = await nfeFixture();
    await f.t.run(async (ctx) => {
      const profile = await ctx.db.query("nfeProfiles").first();
      await ctx.db.patch("nfeProfiles", profile!._id, { taxRegime: "1" });
    });
    const post = (key: string, input: ReturnType<typeof nfeInput>) =>
      call(f, "/v1/nfe-issuances", {
        method: "POST",
        body: { companyId: f.scope.companyId, ...input },
        key,
      });
    expect((await post("sn-vespera", nfeSimplesInput())).status).toBe(202);
    vi.setSystemTime(Date.UTC(2027, 2, 1, 3));
    const refused = await post("sn-sem-grupo", nfeSimplesInput());
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({
      error: { code: "NFE_ISSUE_GROUP_UNSUPPORTED", field: "items.0.simplesActivity" },
    });
    const created = await post("sn-com-grupo", nfeSimplesIbsCbsInput());
    expect(created.status).toBe(202);
    const { data } = (await created.json()) as {
      data: { issuance: { id: string; number: number } };
    };
    expect(data.issuance.number).toBe(2);
    expect((await settle(f, data.issuance.id)).state).toBe("authorized");
  });

  it.each(["freight", "insurance", "discount", "other"] as const)(
    "zero em %s do item é recusado com o campo pela REST, pelo SDK e por membro, sem reservar número (#1253)",
    async (name) => {
      const f = await nfeFixture();
      const sdk = new FreecorpsClient({
        baseUrl: "http://localhost",
        apiKey: f.secret,
        environment: "sandbox",
        maxRetries: 0,
        fetch: (input, init) => {
          const url = new URL(input instanceof Request ? input.url : input);
          return f.t.fetch(url.pathname + url.search, init);
        },
      });
      const refused = { code: "NFE_ISSUE_VALUE_INVALID", field: `items.0.${name}` };
      for (const zero of ["0", "0.00"]) {
        const input = nfeInput();
        input.items[0]![name] = zero;
        const body = { companyId: f.scope.companyId, ...input };
        const rest = await call(f, "/v1/nfe-issuances", { method: "POST", body, key: "zero" });
        expect(rest.status).toBe(400);
        expect(await rest.json()).toMatchObject({ error: refused });
        await expect(
          sdk.nfes.createIssuance(body, { idempotencyKey: "zero" }),
        ).rejects.toMatchObject({ status: 400, ...refused });
        const asMember = f.owner.mutation(internal.nfeIssuance.request, {
          ...f.where,
          idempotencyKey: "zero",
          input,
        });
        await expect(asMember).rejects.toMatchObject({ data: refused });
      }
      const mine = { organizationId: f.where.organizationId, companyId: f.where.companyId };
      expect(await f.t.run((ctx) => ctx.db.query("nfeSequences").collect())).toEqual([]);
      expect(
        (await f.owner.query(api.nfeIssuanceConsole.list, { ...mine, cursor: null, limit: 20 }))
          .page,
      ).toEqual([]);
      expect(await f.t.run((ctx) => ctx.db.query("operations").collect())).toEqual([]);
      // The same key is still free: without the field, the request takes the first number.
      const accepted = await sdk.nfes.createIssuance(
        { companyId: f.scope.companyId, ...nfeInput() },
        { idempotencyKey: "zero" },
      );
      expect(accepted.data.issuance.number).toBe(1);
      expect((await settle(f, accepted.data.issuance.id)).state).toBe("authorized");
    },
  );

  it("forma de pagamento fora do recorte responde 400 com o campo, sem reservar número (#1366)", async () => {
    const f = await nfeFixture();
    // PIX (17) e cartão (03) pedem o grupo `card`, que a montagem não tem.
    for (const method of ["17", "03"]) {
      const body = {
        companyId: f.scope.companyId,
        ...nfeInput({ payments: [{ method, amount: "100.00" }] }),
      };
      const refused = await call(f, "/v1/nfe-issuances", { method: "POST", body, key: "pix" });
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({
        error: {
          code: "NFE_ISSUE_PAYMENT_UNSUPPORTED",
          field: "payments.0.method",
          retryable: false,
        },
      });
    }
    expect(await f.t.run((ctx) => ctx.db.query("nfeSequences").collect())).toEqual([]);
  });

  it("remove a pontuação do CNPJ do destinatário, como o contrato diz, e ainda confere o dígito (#1366)", async () => {
    const f = await nfeFixture();
    const post = (cnpj: string, key: string) => {
      const input = nfeInput();
      const recipient = { ...input.recipient, cnpj };
      const body = { companyId: f.scope.companyId, ...input, recipient };
      return call(f, "/v1/nfe-issuances", { method: "POST", body, key });
    };
    const created = await post("11.444.777/0001-61", "pontuado");
    expect(created.status).toBe(202);
    const { data } = (await created.json()) as {
      data: { issuance: { id: string; recipient: { cnpj: string } } };
    };
    expect(data.issuance.recipient.cnpj).toBe("11444777000161");
    expect((await settle(f, data.issuance.id)).state).toBe("authorized");
    const wrong = await post("11.444.777/0001-62", "digito");
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({
      error: { code: "NFE_ISSUE_CNPJ_INVALID", field: "recipient.cnpj" },
    });
  });

  it("produção responde o erro próprio pela REST", async () => {
    const f = await nfeFixture();
    await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { environment: "production" }));
    const response = await f.t.fetch("/v1/nfe-issuances", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${f.secret}`,
        "X-Environment": "production",
        "Content-Type": "application/json",
        "Idempotency-Key": "rest-prod",
      },
      body: JSON.stringify({ companyId: f.scope.companyId, ...nfeInput() }),
    });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "NFE_ISSUANCE_PRODUCTION_UNAVAILABLE",
    );
  });

  async function reimport(f: NfeFixture, bytes: Uint8Array, key = "reimport") {
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    await f.t.run(async (ctx) => {
      const row = (await ctx.db.get("apiKeys", f.scope.keyId))!;
      await ctx.db.patch("apiKeys", row._id, {
        scopes: [...new Set([...row.scopes, "documents:import" as const])],
      });
    });
    const reserve = await call(f, "/v1/imports", {
      method: "POST",
      key,
      body: {
        companyId: f.scope.companyId,
        files: [{ name: "nota.xml", size: bytes.length, sha256 }],
      },
    });
    expect(reserve.status).toBe(200);
    const batch = ((await reserve.json()) as { data: { importId: string; fileIds: string[] } })
      .data;
    const upload = await call(f, `/v1/imports/${batch.importId}/files/${batch.fileIds[0]}/upload`, {
      method: "POST",
      key: `${key}-upload`,
      body: {},
    });
    const ticket = ((await upload.json()) as { data: { token: string } }).data;
    await f.t.fetch("/v1/import-upload", {
      method: "POST",
      headers: { "X-Upload-Token": ticket.token },
      body: new Blob([new Uint8Array(bytes)]),
    });
    const confirm = await call(
      f,
      `/v1/imports/${batch.importId}/files/${batch.fileIds[0]}/confirm`,
      {
        method: "POST",
        key: `${key}-confirm`,
        body: {},
      },
    );
    const op = ((await confirm.json()) as { data: { operationId: Id<"operations"> } }).data;
    await drive(f.t, op.operationId, 6);
    const result = await call(f, `/v1/imports/${batch.importId}`);
    return ((await result.json()) as { data: { files: Array<{ documentId: string | null }> } }).data
      .files[0]!.documentId;
  }
});
