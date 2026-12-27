import { afterAll, afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import { referenceCorpus } from "../../tests/helpers/reference-corpus";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { canonicalEntries } from "./lib/referenceDataset";
import { sha256Hex } from "./lib/sha256";
import { FreecorpsClient } from "../../packages/sdk/src/index";
import { referenceLookup, referencePage } from "../../packages/contracts/src/references";
import { platformTest } from "../../tests/helpers/platform";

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
  changed.manifest.contentSha256 = await sha256Hex(canonicalEntries(changed.entries));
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
it("rejeita hash, contagem, códigos duplicados, ordem, data inválida e versão repetida", async () => {
  const f = await fixture();
  for (const [code, modify] of [
    [
      "REFERENCE_HASH_MISMATCH",
      (c: Awaited<ReturnType<typeof referenceCorpus>>) => {
        c.manifest.contentSha256 = "0".repeat(64);
      },
    ],
    [
      "REFERENCE_COUNT_MISMATCH",
      (c: Awaited<ReturnType<typeof referenceCorpus>>) => {
        c.entries.pop();
      },
    ],
    [
      "INVALID_REFERENCE_ENTRY",
      (c: Awaited<ReturnType<typeof referenceCorpus>>) => {
        const [entry] = c.entries;
        if (!entry) throw new Error("Empty corpus");
        c.entries[1] = entry;
      },
    ],
    [
      "INVALID_REFERENCE_ENTRY",
      (c: Awaited<ReturnType<typeof referenceCorpus>>) => {
        c.entries.reverse();
      },
    ],
    [
      "validFrom",
      (c: Awaited<ReturnType<typeof referenceCorpus>>) => {
        const [entry] = c.entries;
        if (!entry) throw new Error("Empty corpus");
        entry.validFrom = "2026-02-30";
      },
    ],
  ] as const) {
    const c = await referenceCorpus();
    modify(c);
    await expect(f.load(c)).rejects.toThrow(code);
  }
  await f.stage();
  await expect(f.stage()).rejects.toThrow("REFERENCE_VERSION_EXISTS");
});
it("revalida chave, escopo, concessão, empresa e ambiente a cada página", async () => {
  const f = await fixture();
  await f.publish(await f.stage(), 0);
  await expect(f.read({ environment: "production" })).rejects.toThrow("ENVIRONMENT_DENIED");
  const other = await f.t.mutation(internal.testing.operationProof.prepare, {
    keyHash: "other",
    suffix: crypto.randomUUID(),
  });
  await expect(f.read({ companyId: other.companyId })).rejects.toThrow("NOT_FOUND");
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
it("concessão sem o escopo diz a causa; desfeita e refeita, a chave antiga ouve o mesmo de uma empresa inexistente (#1157)", async () => {
  const f = await fixture();
  const list = async (companyId: string) => {
    const response = await f.t.fetch(`/v1/references/cfop?companyId=${companyId}`, {
      headers: { Authorization: `Bearer ${f.secret}`, "X-Environment": "sandbox" },
    });
    return { status: response.status, error: (await response.json()).error };
  };
  const patchGrant = (change: { scopes: ["companies:read"] } | { accessEpoch: number }) =>
    f.t.run(async (ctx) => {
      const grant = await ctx.db
        .query("projectCompanies")
        .withIndex("by_projectId_and_companyId", (q) =>
          q.eq("projectId", f.scope.projectId).eq("companyId", f.scope.companyId),
        )
        .unique();
      await ctx.db.patch("projectCompanies", grant!._id, change);
    });
  // As in the issue: neither the grant nor the key has the route's scope.
  await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { scopes: ["companies:read"] }));
  await patchGrant({ scopes: ["companies:read"] });
  expect(await list(f.scope.companyId)).toEqual({
    status: 404,
    error: {
      code: "NOT_FOUND",
      reason: "SCOPE_NOT_GRANTED",
      message: expect.stringContaining("Empresas e acesso"),
      retryable: false,
    },
  });
  await patchGrant({ accessEpoch: 1 });
  const missing = await list("a".repeat(32));
  expect(missing.error).toEqual({
    code: "NOT_FOUND",
    message: "Referência não encontrada.",
    retryable: false,
  });
  expect(await list(f.scope.companyId)).toEqual(missing);
});
it("compara o X-Environment com a chave antes de olhar escopo, empresa ou concessão", async () => {
  const f = await fixture();
  await f.publish(await f.stage(), 0);
  const other = await f.t.mutation(internal.testing.operationProof.prepare, {
    keyHash: "other",
    suffix: crypto.randomUUID(),
  });
  // Outra empresa da mesma organização, que o projeto não recebeu.
  const ungranted = await f.t.run(async (ctx) => {
    const { _id, _creationTime, ...company } = (await ctx.db.get("companies", f.scope.companyId))!;
    return ctx.db.insert("companies", { ...company, name: "Empresa sem concessão" });
  });
  const unreachable = [ungranted, other.companyId, "x".repeat(32), "INVALIDO"];
  const call = async (environment: string | null, companyId: string, path = "ncm") => {
    const response = await f.t.fetch(`/v1/references/${path}?companyId=${companyId}`, {
      headers: {
        Authorization: `Bearer ${f.secret}`,
        ...(environment === null ? {} : { "X-Environment": environment }),
      },
    });
    const { error } = (await response.json()) as { error?: { code: string; reason?: string } };
    return [response.status, error];
  };
  const denied = [
    403,
    {
      code: "ENVIRONMENT_DENIED",
      message:
        "O pedido não é aceito neste ambiente. Confira se o X-Environment é o da chave, se o recurso é deste ambiente e se a operação está disponível nele para a empresa.",
      retryable: false,
    },
  ];
  const own = f.scope.companyId;
  for (const path of ["ncm", "ncm/99000000", "cst-ibs-cbs/000/classifications"])
    expect(await call("production", own, path), path).toEqual(denied);
  // A mesma recusa para empresa sem concessão, de outra organização e id que não existe.
  for (const companyId of unreachable)
    expect(await call("production", companyId), companyId).toEqual(denied);
  for (const [header, reason] of [
    [null, "ENVIRONMENT_REQUIRED"],
    ["prod", "ENVIRONMENT_UNKNOWN"],
  ] as const)
    expect(await call(header, own)).toMatchObject([403, { code: "ENVIRONMENT_DENIED", reason }]);
  // Com o header certo, cada recusa continua a sua.
  expect((await call("sandbox", own))[0]).toBe(200);
  for (const companyId of unreachable)
    expect(await call("sandbox", companyId)).toMatchObject([404, { code: "NOT_FOUND" }]);
  const patchKey = (value: {
    environment?: "sandbox" | "production";
    scopes?: ["companies:read"];
    revokedAt?: number;
  }) => f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, value));
  await patchKey({ environment: "production" });
  for (const companyId of [own, ungranted, other.companyId])
    expect(await call("sandbox", companyId), companyId).toEqual(denied);
  await patchKey({ environment: "sandbox" });
  await patchKey({ scopes: ["companies:read"] });
  expect(await call("sandbox", own)).toMatchObject([403, { code: "SCOPE_DENIED" }]);
  expect(await call("production", own)).toEqual(denied);
  await patchKey({ revokedAt: Date.now() });
  for (const header of ["sandbox", "production", null])
    expect(await call(header, own)).toMatchObject([401, { code: "INVALID_API_KEY" }]);
});
it("tabelas da RTC recusam relação quebrada, duplicidade, vigência invertida e percentual não decimal", async () => {
  const f = await fixture();
  type Corpus = Awaited<ReturnType<typeof referenceCorpus>>;
  const rehash = async (c: Corpus) => {
    c.manifest.count = c.entries.length;
    c.manifest.contentSha256 = await sha256Hex(canonicalEntries(c.entries));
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
    ...["60%", "100.5", "1.1234567", "05"].map(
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
  ] as const) {
    const c = await referenceCorpus(dataset, `invalid-${crypto.randomUUID()}`, "rtc-v1");
    modify(c);
    await rehash(c);
    await expect(f.load(c), `${dataset} ${expected}`).rejects.toThrow(expected);
  }
  // The intact corpus of the same collection still loads.
  await f.load(await referenceCorpus("cclasstrib", "intact", "rtc-v1"));
});
