import { afterAll, afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import { referenceCorpus } from "../../tests/helpers/reference-corpus";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { canonicalEntries, sha256 } from "./lib/referenceDataset";
import { FreecorpsClient } from "../../packages/sdk/src/index";
import { routes } from "../../packages/contracts/src/external";
import {
  cClassTribReference,
  cCredPresReference,
  cfopReference,
  cstIbsCbsReference,
  municipalityNcmReference,
  referenceLookup,
  referencePage,
} from "../../packages/contracts/src/references";
import { platformTest, signedIn } from "../../tests/helpers/platform";

// Relógio fixo: as fixtures são relativas a este instante, longe de virada de dia e de mês
// (freecorps/no-wall-clock-in-tests).
vi.setSystemTime(new Date("2026-06-15T15:00:00Z"));
afterAll(() => vi.useRealTimers());
beforeEach(() => {
  for (const [key, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5195",
    CONVEX_SITE_URL: "http://127.0.0.1:3249",
    BETTER_AUTH_SECRET: "synthetic-secret-for-reference-tests",
  }))
    vi.stubEnv(key, value);
});
afterEach(() => vi.unstubAllEnvs());
async function fixture() {
  const t = platformTest();
  const secret = `fnfe_${"r".repeat(43)}`;
  const scope = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash: await hashApiKey(secret),
    suffix: crypto.randomUUID(),
  });
  await t.run(async (ctx) => {
    await ctx.db.patch("apiKeys", scope.keyId, { scopes: ["references:read"] });
    const grant = await ctx.db
      .query("projectCompanies")
      .withIndex("by_projectId_and_companyId", (q) =>
        q.eq("projectId", scope.projectId).eq("companyId", scope.companyId),
      )
      .unique();
    await ctx.db.patch("projectCompanies", grant!._id, { scopes: ["references:read"] });
  });
  const args = {
    keyHash: await hashApiKey(secret),
    companyId: scope.companyId,
    environment: "sandbox" as const,
    dataset: "ncm" as const,
    date: "2026-09-22",
  };
  const read = async (extra = {}) => t.query(internal.references.rest, { ...args, ...extra });
  const load = async (corpus: Awaited<ReturnType<typeof referenceCorpus>>) => {
    const storageId = await t.run((ctx) =>
      ctx.storage.store(new Blob([JSON.stringify(corpus)], { type: "application/json" })),
    );
    return t.action(internal.referenceLoad.stage, { storageId });
  };
  const stage = async (version = "v1") => load(await referenceCorpus("ncm", version));
  const publish = (versionId: Awaited<ReturnType<typeof stage>>, expectedGeneration: number) =>
    t.mutation(internal.referenceImport.publish, {
      versionId,
      expectedGeneration,
      reason: "Prova sintética",
    });
  const fetcher: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    return t.fetch(url.pathname + url.search, init);
  };
  const sdk = new FreecorpsClient({
    baseUrl: "http://localhost",
    apiKey: secret,
    environment: "sandbox",
    maxRetries: 0,
    fetch: fetcher,
  });
  return { t, scope, secret, args, read, stage, publish, sdk, load };
}
it("não expõe candidato ou atualização incompleta e conserva a versão publicada", async () => {
  const f = await fixture();
  await expect(f.read()).rejects.toThrow("REFERENCE_UNAVAILABLE");
  const first = await f.stage();
  await expect(f.read({ version: "v1" })).rejects.toThrow("REFERENCE_VERSION_UNAVAILABLE");
  await f.publish(first, 0);
  const corpus = await referenceCorpus("ncm", "interrupted");
  const partial = await f.t.mutation(internal.referenceImport.begin, {
    manifest: JSON.stringify(corpus.manifest),
  });
  await f.t.mutation(internal.referenceImport.append, {
    versionId: partial,
    offset: 0,
    entries: corpus.entries.slice(0, 2),
  });
  await expect(
    f.t.mutation(internal.referenceImport.finish, { versionId: partial }),
  ).rejects.toThrow("REFERENCE_INCOMPLETE");
  await expect(f.publish(partial, 1)).rejects.toThrow("REFERENCE_NOT_READY");
  expect((await f.read()).manifest.version).toBe("v1");
  await expect(f.read({ version: "interrupted" })).rejects.toThrow("REFERENCE_VERSION_UNAVAILABLE");
});
it("publica uma só geração concorrente, fixa páginas e comprova rollback", async () => {
  const f = await fixture(),
    first = await f.stage();
  await f.publish(first, 0);
  const page = referencePage.parse(await f.read({ limit: 2, q: "arvore" }));
  expect(page.page.map((r) => r.code)).toEqual(["99000000", "99000001"]);
  const changed = await referenceCorpus("ncm", "v2");
  const altered = changed.entries[2];
  if (!altered) throw new Error("Corpus without a third entry");
  altered.description = "Descrição alterada na nova versão";
  changed.manifest.contentSha256 = await sha256(canonicalEntries(changed.entries));
  const second = await f.load(changed);
  changed.manifest.version = "v3";
  const third = await f.load(changed);
  const outcomes = await Promise.allSettled([f.publish(second, 1), f.publish(third, 1)]);
  expect(outcomes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect((await f.read()).manifest.version).not.toBe("v1");
  expect(referenceLookup.parse(await f.read({ code: "99000002" })).entry?.description).toBe(
    "Descrição alterada na nova versão",
  );
  const next = referencePage.parse(
    await f.read({ q: "ÁRVORE", limit: 2, cursor: page.nextCursor }),
  );
  expect(next.manifest.version).toBe("v1");
  expect(next.page[0]?.code).toBe("99000002");
  expect(next.page[0]?.description).toBe("Árvore de teste 02");
  await f.publish(first, 2);
  expect((await f.read()).manifest.version).toBe("v1");
  const audit = await f.t.run((ctx) =>
    // A auditoria não tem mais índice por dataset (#630): nenhuma função a lê por ele.
    ctx.db
      .query("referenceAudit")
      .take(10)
      .then((rows) => rows.filter((row) => row.dataset === "ncm")),
  );
  expect(audit).toHaveLength(3);
  expect(audit[2]?.previousVersionId).not.toBe(first);
});
it("distingue inexistente, vigente, expirado, futuro e vigência desconhecida", async () => {
  const f = await fixture();
  await f.publish(await f.stage(), 0);
  for (const [code, date, status] of [
    ["99000000", "2026-09-22", "out_of_validity"],
    ["99000000", "2025-12-31", "valid"],
    ["99000001", "2024-12-31", "out_of_validity"],
    ["99000001", "2026-09-22", "valid"],
    ["99999999", "2026-09-22", "not_found"],
  ])
    expect(referenceLookup.parse(await f.read({ code, date })).status).toBe(status);
  const corpus = await referenceCorpus("municipalities");
  corpus.manifest.coverage = "snapshot";
  const id = await f.load(corpus);
  await f.publish(id, 0);
  expect(
    referenceLookup.parse(
      await f.read({ dataset: "municipalities", code: "9900001", date: "2026-09-23" }),
    ).status,
  ).toBe("validity_unknown");
});
it("rejeita hash, contagem, códigos duplicados, ordem, data inválida e versão repetida", async () => {
  const f = await fixture();
  for (const modify of [
    (c: Awaited<ReturnType<typeof referenceCorpus>>) => {
      c.manifest.contentSha256 = "0".repeat(64);
    },
    (c: Awaited<ReturnType<typeof referenceCorpus>>) => {
      c.entries.pop();
    },
    (c: Awaited<ReturnType<typeof referenceCorpus>>) => {
      const [entry] = c.entries;
      if (!entry) throw new Error("Empty corpus");
      c.entries[1] = entry;
    },
    (c: Awaited<ReturnType<typeof referenceCorpus>>) => {
      c.entries.reverse();
    },
    (c: Awaited<ReturnType<typeof referenceCorpus>>) => {
      const [entry] = c.entries;
      if (!entry) throw new Error("Empty corpus");
      entry.validFrom = "2026-02-30";
    },
  ]) {
    const c = await referenceCorpus();
    modify(c);
    await expect(f.load(c)).rejects.toThrow();
  }
  await f.stage();
  await expect(f.stage()).rejects.toThrow("REFERENCE_VERSION_EXISTS");
});
it("REST e SDK usam o contrato canônico e recusam cursores ou parâmetros inválidos", async () => {
  const f = await fixture();
  await f.publish(await f.stage(), 0);
  const input = {
    path: {},
    query: { companyId: f.scope.companyId, date: f.args.date, limit: 1 },
    body: {},
  };
  const result = await f.sdk.call("listNcm", input);
  expect(result.data.page).toHaveLength(1);
  const lookup = await f.sdk.call("getNcm", {
    ...input,
    path: { code: "99000000" },
    query: { companyId: f.scope.companyId, date: f.args.date },
  });
  expect(lookup.data.status).toBe("out_of_validity");
  for (const [route, path] of [
    [routes.listMunicipalities, {}],
    [routes.getMunicipality, { code: "9900000" }],
    [routes.listNcm, {}],
    [routes.getNcm, { code: "99000000" }],
    [routes.listCfop, {}],
    [routes.getCfop, { code: "9900" }],
    [routes.listCstIbsCbs, {}],
    [routes.getCstIbsCbs, { code: "900" }],
    [routes.listCstIbsCbsClassifications, { code: "900" }],
    [routes.listCClassTrib, {}],
    [routes.getCClassTrib, { code: "900000" }],
    [routes.listCCredPres, {}],
    [routes.getCCredPres, { code: "70" }],
  ] as const) {
    for (const version of ["v1", "2026-09-22.source_1", "", "has space", "a/b", "versão"]) {
      expect(
        route.input.safeParse({
          ...input,
          path,
          query: { companyId: f.scope.companyId, date: f.args.date, version },
        }).success,
      ).toBe(version === "v1" || version === "2026-09-22.source_1");
    }
  }
  for (const extra of [
    { cursor: "malformed" },
    { cursor: result.data.nextCursor!, date: "2026-09-23" },
    { limit: 51 },
    { date: "2026-02-30" },
    { version: "has space" },
    { version: "a/b" },
    { version: "versão" },
  ])
    await expect(f.read(extra)).rejects.toThrow();
  const missing = await f.t.fetch("/v1/references/ncm");
  expect(missing.status).toBe(401);
  const invalid = await f.t.fetch(`/v1/references/ncm?companyId=${f.scope.companyId}&limit=51`, {
    headers: { Authorization: `Bearer ${f.secret}`, "X-Environment": "sandbox" },
  });
  expect(invalid.status).toBe(400);
  const absentVersion = await f.t.fetch(
    `/v1/references/ncm?companyId=${f.scope.companyId}&version=absent`,
    { headers: { Authorization: `Bearer ${f.secret}`, "X-Environment": "sandbox" } },
  );
  expect(absentVersion.status).toBe(404);
  expect((await absentVersion.json()).error).toMatchObject({
    code: "NOT_FOUND",
    message: "Versão de referência não encontrada.",
  });
});
it("revalida chave, escopo, concessão, empresa e ambiente a cada página", async () => {
  const f = await fixture();
  await f.publish(await f.stage(), 0);
  await expect(f.read({ environment: "production" })).rejects.toThrow();
  const other = await f.t.mutation(internal.testing.operationProof.prepare, {
    keyHash: "other",
    suffix: crypto.randomUUID(),
  });
  await expect(f.read({ companyId: other.companyId })).rejects.toThrow();
  const page = referencePage.parse(await f.read({ limit: 1 }));
  await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { scopes: ["companies:read"] }));
  await expect(f.read({ cursor: page.nextCursor! })).rejects.toThrow("SCOPE_DENIED");
  await f.t.run((ctx) =>
    ctx.db.patch("apiKeys", f.scope.keyId, { scopes: ["references:read"], revokedAt: Date.now() }),
  );
  await expect(f.read()).rejects.toThrow("INVALID_API_KEY");
  await f.t.run((ctx) =>
    ctx.db.patch("apiKeys", f.scope.keyId, { revokedAt: null, expiresAt: Date.now() - 1 }),
  );
  // Admission compares the expiry with the action's clock; the query never reads it (#45).
  const expired = await f.t.fetch(`/v1/references/ncm?companyId=${f.scope.companyId}`, {
    headers: { Authorization: `Bearer ${f.secret}`, "X-Environment": "sandbox" },
  });
  expect(expired.status).toBe(401);
  expect((await expired.json()).error.code).toBe("INVALID_API_KEY");
  await f.t.run(async (ctx) => {
    await ctx.db.patch("apiKeys", f.scope.keyId, { expiresAt: Date.now() + 3600000 });
    const grant = await ctx.db
      .query("projectCompanies")
      .withIndex("by_projectId_and_companyId", (q) =>
        q.eq("projectId", f.scope.projectId).eq("companyId", f.scope.companyId),
      )
      .unique();
    await ctx.db.patch("projectCompanies", grant!._id, { accessEpoch: grant!.accessEpoch + 1 });
  });
  await expect(f.read()).rejects.toThrow("NOT_FOUND");
});
it("consulta humana exige sessão e acesso à empresa, inclusive após remoção", async () => {
  const f = await fixture();
  await f.publish(await f.stage(), 0);
  const input = {
    organizationId: f.scope.organizationId,
    companyId: f.scope.companyId,
    dataset: "ncm" as const,
    date: f.args.date,
    contextKey: "test",
  };
  await expect(f.t.query(api.references.search, input)).rejects.toThrow();
  const now = Date.now();
  const { user, client: actor } = await signedIn(f.t, {
    name: "Referências",
    email: "references@development.invalid",
  });
  await expect(actor.query(api.references.search, input)).rejects.toThrow();
  const member = await f.t.run((ctx) =>
    ctx.db.insert("memberships", {
      organizationId: f.scope.organizationId,
      authUserId: user._id,
      name: "Referências",
      email: user.email,
      role: "owner",
      state: "active",
      version: 1,
      joinedAt: now,
      updatedAt: now,
    }),
  );
  expect(referencePage.parse(await actor.query(api.references.search, input)).page).toHaveLength(
    20,
  );
  await f.t.run((ctx) => ctx.db.patch("memberships", member, { state: "removed" }));
  await expect(actor.query(api.references.search, input)).rejects.toThrow();
});
it("no painel, tabela sem versão publicada é um estado, só depois do acesso; a REST mantém o erro", async () => {
  const f = await fixture();
  const input = {
    organizationId: f.scope.organizationId,
    companyId: f.scope.companyId,
    dataset: "ncm" as const,
    date: f.args.date,
    contextKey: "test",
  };
  // Without a session the access check answers first, as before the table exists.
  await expect(f.t.query(api.references.search, input)).rejects.toThrow();
  const { user, client: actor } = await signedIn(f.t, {
    name: "Referências",
    email: "references-unavailable@development.invalid",
  });
  await expect(actor.query(api.references.search, input)).rejects.toThrow();
  const now = Date.now();
  await f.t.run((ctx) =>
    ctx.db.insert("memberships", {
      organizationId: f.scope.organizationId,
      authUserId: user._id,
      name: "Referências",
      email: user.email,
      role: "owner",
      state: "active",
      version: 1,
      joinedAt: now,
      updatedAt: now,
    }),
  );
  expect(await actor.query(api.references.search, input)).toEqual({
    unavailable: true,
    dataset: "ncm",
    date: f.args.date,
  });
  // A malformed query is still refused, not hidden behind the missing table.
  await expect(actor.query(api.references.search, { ...input, date: "ontem" })).rejects.toThrow(
    "INVALID_QUERY",
  );
  await expect(f.read()).rejects.toThrow("REFERENCE_UNAVAILABLE");
});
it("CFOP publica título, nota e indicadores da IT e recusa linha fora do formato", async () => {
  const f = await fixture();
  const corpus = await referenceCorpus("cfop", "cfop-v1");
  await f.publish(await f.load(corpus), 0);
  const query = { companyId: f.scope.companyId, date: f.args.date };
  const lookup = await f.sdk.call("getCfop", { path: { code: "9902" }, query, body: {} });
  expect(lookup.data).toMatchObject({
    status: "valid",
    manifest: { dataset: "cfop", version: "cfop-v1" },
    entry: { code: "9902", state: null, details: { kind: "cfop", indExcIBSCBS: 1, indComb: 2 } },
  });
  const page = await f.sdk.call("listCfop", {
    path: {},
    query: { ...query, q: "990", limit: 2 },
    body: {},
  });
  expect(page.data.page.map((r) => r.code)).toEqual(["9900", "9901"]);
  expect(page.data.page[1]?.details?.note).toBeNull();
  // NCM da mesma base não ganha detalhes nem passa a responder pelo código do CFOP.
  await f.publish(await f.stage(), 0);
  const ncm = referenceLookup.parse(await f.read({ code: "99000002" }));
  expect(ncm.entry).not.toHaveProperty("details");
  // Each route's contract admits only its own table: no 4-digit code or `details` in NCM.
  expect(municipalityNcmReference.lookup.safeParse(ncm).success).toBe(true);
  expect(cfopReference.lookup.safeParse(ncm).success).toBe(false);
  expect(cfopReference.lookup.safeParse(lookup.data).success).toBe(true);
  expect(municipalityNcmReference.lookup.safeParse(lookup.data).success).toBe(false);
  const disguised = { ...lookup.data, manifest: { ...lookup.data.manifest, dataset: "ncm" } };
  expect(municipalityNcmReference.lookup.safeParse(disguised).success).toBe(false);
  await expect(f.read({ code: "9902" })).rejects.toThrow("INVALID_QUERY");
  await expect(f.read({ dataset: "cfop", code: "99000002" })).rejects.toThrow("INVALID_QUERY");
  const http = await f.t.fetch(`/v1/references/cfop/99021?companyId=${f.scope.companyId}`, {
    headers: { Authorization: `Bearer ${f.secret}`, "X-Environment": "sandbox" },
  });
  expect(http.status).toBe(400);
  type Corpus = Awaited<ReturnType<typeof referenceCorpus>>;
  const first = (c: Corpus) => {
    const [entry] = c.entries;
    if (!entry?.details) throw new Error("CFOP corpus without details");
    return entry as typeof entry & { details: NonNullable<typeof entry.details> };
  };
  for (const [dataset, modify] of [
    ["cfop", (c: Corpus) => void delete (c.entries[0] as { details?: unknown }).details],
    ["cfop", (c: Corpus) => void Object.assign(first(c).details, { indExcIBSCBS: 2 })],
    ["cfop", (c: Corpus) => void Object.assign(first(c).details, { indComb: 3 })],
    ["cfop", (c: Corpus) => void Object.assign(first(c), { code: "99000" })],
    ["cfop", (c: Corpus) => void Object.assign(first(c), { state: "SP" })],
    [
      "ncm",
      async (c: Corpus) => {
        const cfop = await referenceCorpus("cfop");
        Object.assign(c.entries[0]!, { details: cfop.entries[0]!.details });
      },
    ],
  ] as const) {
    const c = await referenceCorpus(dataset, `invalid-${crypto.randomUUID()}`);
    await modify(c);
    c.manifest.contentSha256 = await sha256(canonicalEntries(c.entries));
    await expect(f.load(c)).rejects.toThrow();
  }
});
it("tabelas da RTC publicam CST, cClassTrib e cCredPres com a relação declarada na IT", async () => {
  const f = await fixture();
  const query = { companyId: f.scope.companyId, date: f.args.date };
  const http = (path: string) =>
    f.t.fetch(path, {
      headers: { Authorization: `Bearer ${f.secret}`, "X-Environment": "sandbox" },
    });
  // cClassTrib needs its CST version first: same collection, ready, holding every CST used.
  await expect(f.load(await referenceCorpus("cclasstrib", "rtc-v1"))).rejects.toThrow(
    "REFERENCE_PARENT_UNAVAILABLE",
  );
  const cstV1 = await f.load(await referenceCorpus("cst-ibs-cbs", "rtc-v1"));
  const classV1 = await f.load(await referenceCorpus("cclasstrib", "rtc-v1"));
  // Publishing the classifications before their CST would name a table no reader can open.
  await expect(f.publish(classV1, 0)).rejects.toThrow("REFERENCE_PARENT_UNPUBLISHED");
  await f.publish(cstV1, 0);
  await f.publish(classV1, 0);
  await f.publish(await f.load(await referenceCorpus("ccredpres", "rtc-v1")), 0);

  const cst = await f.sdk.call("getCstIbsCbs", { path: { code: "902" }, query, body: {} });
  expect(cstIbsCbsReference.lookup.parse(cst.data)).toMatchObject({
    status: "valid",
    entry: { code: "902", details: { kind: "cst-ibs-cbs", ind_RedutorBC: 1 } },
  });
  const cClass = await f.sdk.call("getCClassTrib", { path: { code: "900004" }, query, body: {} });
  expect(cClassTribReference.lookup.parse(cClass.data)).toMatchObject({
    manifest: { dataset: "cclasstrib", parent: { dataset: "cst-ibs-cbs", version: "rtc-v1" } },
    entry: { details: { cst: "900", pRedIBS: "12.345678", pRedCBS: "12.345678" } },
  });
  const cred = await f.sdk.call("getCCredPres", { path: { code: "71" }, query, body: {} });
  expect(cCredPresReference.lookup.parse(cred.data).entry?.details).toMatchObject({
    pAliqCredPresCBS: null,
    pAliqCredPresCBSText: "pAliqInventada",
    pAliqCredPresIBS: "7.5",
    ind_gIBSCredPres: null,
  });
  // Each route admits only its own table.
  expect(cfopReference.lookup.safeParse(cClass.data).success).toBe(false);
  expect(cClassTribReference.lookup.safeParse(cst.data).success).toBe(false);
  expect(cstIbsCbsReference.lookup.safeParse(cred.data).success).toBe(false);

  // The classifications of a CST: only its codes, paged, with the cClassTrib manifest.
  const first = await f.sdk.call("listCstIbsCbsClassifications", {
    path: { code: "901" },
    query: { ...query, limit: 3 },
    body: {},
  });
  expect(first.data.page.map((r) => r.code)).toEqual(["901000", "901001", "901002"]);
  const rest = await f.sdk.call("listCstIbsCbsClassifications", {
    path: { code: "901" },
    query: { ...query, limit: 3, cursor: first.data.nextCursor! },
    body: {},
  });
  expect(rest.data.page.map((r) => r.code)).toEqual(["901003", "901004"]);
  expect(rest.data.nextCursor).toBeNull();
  const none = await f.sdk.call("listCstIbsCbsClassifications", {
    path: { code: "999" },
    query,
    body: {},
  });
  expect(none.data.page).toEqual([]);
  expect(
    (
      await http(
        `/v1/references/cst-ibs-cbs/901/classifications?companyId=${f.scope.companyId}&q=x`,
      )
    ).status,
  ).toBe(400);
  expect(
    (await http(`/v1/references/cst-ibs-cbs/9010/classifications?companyId=${f.scope.companyId}`))
      .status,
  ).toBe(400);
  await expect(f.read({ dataset: "ncm", cst: "901" })).rejects.toThrow("INVALID_QUERY");
  await expect(f.read({ dataset: "cclasstrib", cst: "901", code: "901000" })).rejects.toThrow(
    "INVALID_QUERY",
  );

  // A later collection does not reinterpret the earlier one: `version` reads it as published.
  await f.publish(await f.load(await referenceCorpus("cst-ibs-cbs", "rtc-v2")), 1);
  const changed = await referenceCorpus("cclasstrib", "rtc-v2");
  Object.assign(changed.entries[4]!.details!, { pRedIBS: "50" });
  changed.manifest.contentSha256 = await sha256(canonicalEntries(changed.entries));
  await f.publish(await f.load(changed), 1);
  const lookup = (version?: string) =>
    f.read({ dataset: "cclasstrib", code: "900004", ...(version ? { version } : {}) });
  expect(referenceLookup.parse(await lookup()).entry?.details).toMatchObject({ pRedIBS: "50" });
  expect(referenceLookup.parse(await lookup("rtc-v1")).entry?.details).toMatchObject({
    pRedIBS: "12.345678",
  });

  // The new tables go through the same key, scope and company checks as the others.
  const rtcPaths = [
    "cst-ibs-cbs",
    "cst-ibs-cbs/901",
    "cst-ibs-cbs/901/classifications",
    "cclasstrib",
    "cclasstrib/900004",
    "ccredpres",
    "ccredpres/70",
  ];
  const other = await f.t.mutation(internal.testing.operationProof.prepare, {
    keyHash: "other",
    suffix: crypto.randomUUID(),
  });
  for (const path of rtcPaths) {
    const foreign = await http(`/v1/references/${path}?companyId=${other.companyId}`);
    expect([path, foreign.status, (await foreign.json()).error.code]).toEqual([
      path,
      404,
      "NOT_FOUND",
    ]);
  }
  await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { scopes: ["companies:read"] }));
  for (const path of rtcPaths) {
    const denied = await http(`/v1/references/${path}?companyId=${f.scope.companyId}`);
    expect([path, denied.status, (await denied.json()).error.code]).toEqual([
      path,
      403,
      "SCOPE_DENIED",
    ]);
  }
});
it("tabelas da RTC recusam relação quebrada, duplicidade, vigência invertida e percentual não decimal", async () => {
  const f = await fixture();
  type Corpus = Awaited<ReturnType<typeof referenceCorpus>>;
  const rehash = async (c: Corpus) => {
    c.manifest.count = c.entries.length;
    c.manifest.contentSha256 = await sha256(canonicalEntries(c.entries));
  };
  // A CST version without 902, and one from another collection (other source bytes).
  const partial = await referenceCorpus("cst-ibs-cbs", "partial");
  partial.entries.splice(2, 1);
  await rehash(partial);
  await f.load(partial);
  const foreign = await referenceCorpus("cst-ibs-cbs", "foreign");
  foreign.manifest.sourceSha256 = "f".repeat(64);
  await f.load(foreign);
  await f.load(await referenceCorpus("cst-ibs-cbs", "rtc-v1"));
  await expect(f.load(await referenceCorpus("cclasstrib", "orphan", "partial"))).rejects.toThrow(
    "REFERENCE_RELATION_MISSING",
  );
  await expect(f.load(await referenceCorpus("cclasstrib", "alien", "foreign"))).rejects.toThrow(
    "REFERENCE_PARENT_UNAVAILABLE",
  );
  // The relation is checked before the candidate exists: a refused version leaves nothing behind.
  const refused = await f.t.run((ctx) =>
    ctx.db
      .query("referenceVersions")
      .withIndex("by_dataset_and_version", (q) => q.eq("dataset", "cclasstrib"))
      .take(10),
  );
  expect(refused).toEqual([]);

  const detailsOf = (c: Corpus, index = 0) => c.entries[index]!.details as Record<string, unknown>;
  const entry = "INVALID_REFERENCE_ENTRY",
    parent = "INVALID_REFERENCE_PARENT";
  // Each case names the refusal it expects, so a different failure cannot stand in for the rule.
  for (const [dataset, expected, modify] of [
    // cClassTrib whose code does not start with its CST.
    ["cclasstrib", entry, (c: Corpus) => void Object.assign(detailsOf(c), { cst: "901" })],
    // Duplicated code and inverted validity.
    ["cclasstrib", entry, (c: Corpus) => void (c.entries[1] = c.entries[0]!)],
    ["cst-ibs-cbs", entry, (c: Corpus) => void (c.entries[1] = c.entries[0]!)],
    ["ccredpres", entry, (c: Corpus) => void (c.entries[1] = c.entries[0]!)],
    [
      "cclasstrib",
      entry,
      (c: Corpus) => void Object.assign(c.entries[1]!, { validTo: "2024-12-31" }),
    ],
    [
      "ccredpres",
      entry,
      (c: Corpus) => void Object.assign(detailsOf(c, 1), { dFimVigCBS: "2024-01-01" }),
    ],
    // cCredPres: a rate is a percentage or text, and the row's validity spans CBS and IBS.
    [
      "ccredpres",
      entry,
      (c: Corpus) => void Object.assign(detailsOf(c), { pAliqCredPresCBSText: "regra" }),
    ],
    [
      "ccredpres",
      entry,
      (c: Corpus) => void Object.assign(c.entries[1]!, { validFrom: "2024-01-01" }),
    ],
    // Percentages are canonical decimal text from 0 to 100.
    ...["60%", "60,5", "1e2", "100.5", "-1", "1.1234567", "", " 60", "05", "00.5"].map(
      (pRed) =>
        [
          "cclasstrib",
          "pRedIBS",
          (c: Corpus) => void Object.assign(detailsOf(c), { pRedIBS: pRed }),
        ] as const,
    ),
    [
      "ccredpres",
      "pAliqCredPresCBS",
      (c: Corpus) => void Object.assign(detailsOf(c), { pAliqCredPresCBS: "0.07%" }),
    ],
    // Columns of another table, a missing parent or a parent where there is none.
    [
      "cst-ibs-cbs",
      "details",
      (c: Corpus) => void Object.assign(c.entries[0]!, { details: { kind: "cfop" } }),
    ],
    [
      "cst-ibs-cbs",
      entry,
      (c: Corpus) => void delete (c.entries[0] as { details?: unknown }).details,
    ],
    ["cclasstrib", parent, (c: Corpus) => void delete c.manifest.parent],
    [
      "ncm",
      parent,
      (c: Corpus) =>
        void Object.assign(c.manifest, { parent: { dataset: "cst-ibs-cbs", version: "rtc-v1" } }),
    ],
    ["cst-ibs-cbs", entry, (c: Corpus) => void Object.assign(c.entries[0]!, { code: "9000" })],
    ["ccredpres", entry, (c: Corpus) => void Object.assign(c.entries[0]!, { code: "700" })],
  ] as const) {
    const c = await referenceCorpus(dataset, `invalid-${crypto.randomUUID()}`, "rtc-v1");
    modify(c);
    await rehash(c);
    await expect(f.load(c), `${dataset} ${expected}`).rejects.toThrow(expected);
  }
  // The intact corpus of the same collection still loads.
  await f.load(await referenceCorpus("cclasstrib", "intact", "rtc-v1"));
});
