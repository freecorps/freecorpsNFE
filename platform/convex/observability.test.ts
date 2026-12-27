import {
  cancelEventTask,
  cancelTask,
  issueTask,
  nfseCancelDocumentTask,
  nfseDocumentTask,
} from "./lib/issuanceValues";
import {
  nfeCancelDocumentTask,
  nfeCancelTask,
  nfeDocumentTask,
  nfeIssueTask,
  nfeVoidTask,
} from "./lib/nfeIssuanceValues";
import { consoleProjectFor } from "../../tests/helpers/console";
import { beforeEach, afterEach, expect, it, vi } from "vite-plus/test";
import { api, internal, components } from "./_generated/api";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { recordAudit, DAY } from "./lib/operationalAudit";
import { defaultThresholds } from "./lib/operationalMetrics";
import { OPERATION_SOURCES } from "./lib/operationSources";
import { effectPossible, finishAttempt } from "./lib/operationCore";
import { platformTest, signedIn } from "../../tests/helpers/platform";
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "info").mockImplementation(() => {});
  for (const [k, v] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5200",
    CONVEX_SITE_URL: "http://127.0.0.1:3259",
    BETTER_AUTH_SECRET: "synthetic-observability-secret-offline",
    FNFE_WEBHOOK_MASTER_KEY: "ab".repeat(32),
  }))
    vi.stubEnv(k, v);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
async function fixture() {
  const t = platformTest();
  const secret = `fnfe_${"a".repeat(43)}`,
    keyHash = await hashApiKey(secret);
  const scope = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash,
    suffix: crypto.randomUUID(),
  });
  const { user, client } = await signedIn(t, { sessionExpiresAt: Date.now() + DAY });
  const ownerMembershipId = await t.run(async (ctx) => {
    const member = (await ctx.db
      .query("memberships")
      .withIndex("by_organizationId_and_state", (q) =>
        q.eq("organizationId", scope.organizationId).eq("state", "active"),
      )
      .first())!;
    await ctx.db.patch("memberships", member._id, { authUserId: user._id });
    return member._id;
  });
  const args = {
    organizationId: scope.organizationId,
    projectId: scope.projectId,
    companyId: scope.companyId,
    environment: "sandbox" as const,
  };
  return { t, client, scope, args, secret, keyHash, ownerMembershipId };
}
async function monitor(f: Awaited<ReturnType<typeof fixture>>) {
  return f.client.mutation(api.observability.configure, {
    ...f.args,
    ownerMembershipId: f.ownerMembershipId,
    enabled: true,
    notify: true,
    thresholds: defaultThresholds,
    expectedGeneration: 0,
  });
}
async function evaluate(
  f: Awaited<ReturnType<typeof fixture>>,
  monitorId: Awaited<ReturnType<typeof monitor>>,
) {
  const row = await f.t.run((ctx) => ctx.db.get("operationalMonitors", monitorId));
  await f.t.mutation(internal.observability.evaluate, { monitorId, generation: row!.generation });
}
it("limita amostras ao limiar, mantém alertas com contagem truncada e reavalia limiar maior", async () => {
  const f = await fixture(),
    id = await monitor(f),
    now = Date.now();
  const op = await f.t.mutation(internal.operations.reserve, {
    ...f.args,
    keyHash: f.keyHash,
    key: "bounded-signals",
    request: "{}",
    task: {
      name: "proof.import",
      scope: "documents:import",
      workload: "import",
      executor: "testing/operationTransport:execute",
    },
  });
  await f.t.run(async (ctx) => {
    const { _id, _creationTime, ...template } = (await ctx.db.get("operations", op.operationId))!;
    void _id;
    void _creationTime;
    for (let i = 0; i < 120; i++) {
      await ctx.db.insert("operations", { ...template, state: "running", leaseUntil: now - 1 });
      for (const source of OPERATION_SOURCES)
        await ctx.db.insert("operationalFailures", {
          ...f.args,
          operationId: op.operationId,
          source,
          code: "SYNTHETIC",
          createdAt: now,
          expiresAt: now + DAY,
        });
    }
  });
  await evaluate(f, id);
  let row = (await f.t.run((ctx) => ctx.db.get("operationalMonitors", id)))!;
  expect(row.metrics.find((m) => m.kind === "lease")).toMatchObject({ value: 2, capped: true });
  expect(row.metrics.find((m) => m.kind === "source")?.sources).toEqual(
    OPERATION_SOURCES.map((source) => ({
      source,
      count: 4,
      capped: true,
    })),
  );
  await f.client.mutation(api.observability.configure, {
    ...f.args,
    ownerMembershipId: f.ownerMembershipId,
    enabled: true,
    notify: true,
    thresholds: { ...defaultThresholds, lease: 100, source: 100 },
    monitorId: id,
    expectedGeneration: row.generation,
  });
  await evaluate(f, id);
  row = (await f.t.run((ctx) => ctx.db.get("operationalMonitors", id)))!;
  expect(row.metrics.find((m) => m.kind === "lease")).toMatchObject({ value: 101, capped: true });
  expect(row.metrics.find((m) => m.kind === "source")).toMatchObject({ value: 101, capped: true });
  const overview = await f.client.query(api.observability.overview, {
    organizationId: f.scope.organizationId,
    contextKey: "bounded",
  });
  expect(overview.alerts.map((a) => a.kind).sort()).toEqual(["lease", "source"]);
  expect(overview.notifications).toHaveLength(2);
});
it("auditoria indexada restringe organização, papel, período, ação e ator", async () => {
  const f = await fixture();
  await f.t.run(async (ctx) => {
    for (let i = 0; i < 70; i++)
      await recordAudit(ctx, {
        organizationId: f.scope.organizationId,
        actor: i % 2 ? "system" : "operator",
        action: "controlled.failure",
        target: `target-${i}`,
      });
  });
  const args = {
    organizationId: f.scope.organizationId,
    from: Date.now() - 1000,
    until: Date.now() + 1000,
    contextKey: "test",
    paginationOpts: { cursor: null, numItems: 1000 },
  };
  const page = await f.client.query(api.observability.audit, args);
  expect(page.page).toHaveLength(50);
  expect(page.isDone).toBe(false);
  const filtered = await f.client.query(api.observability.audit, {
    ...args,
    actor: "operator",
    action: "controlled.failure",
  });
  expect(filtered.page).toHaveLength(35);
  await expect(f.t.query(api.observability.audit, args)).rejects.toThrow("UNAUTHENTICATED");
  const other = await f.t.mutation(internal.testing.operationProof.prepare, {
    keyHash: "other",
    suffix: crypto.randomUUID(),
  });
  await expect(
    f.client.query(api.observability.audit, { ...args, organizationId: other.organizationId }),
  ).rejects.toThrow("ACCESS_DENIED");
  for (const role of ["viewer", "operator", "developer"] as const) {
    await f.t.run((ctx) => ctx.db.patch("memberships", f.ownerMembershipId, { role }));
    await expect(f.client.query(api.observability.audit, args)).rejects.toThrow("ACCESS_DENIED");
  }
});
it("totais de leitura ficam na organização e no projeto da chave, para o gestor e no período (#641)", async () => {
  vi.setSystemTime(Date.UTC(2026, 11, 13, 12, 0, 10));
  const f = await fixture();
  // A second project of the same organization, with its own key.
  const keyB = await f.t.run(async (ctx) => {
    const key = (await ctx.db.get("apiKeys", f.scope.keyId))!;
    const project = (await ctx.db.get("projects", f.scope.projectId))!;
    const { _id, _creationTime, ...projectFields } = project;
    const projectId = await ctx.db.insert("projects", {
      ...projectFields,
      name: "Outro projeto",
      externalReference: "outro",
    });
    const { _id: _k, _creationTime: _c, ...keyFields } = key;
    const keyId = await ctx.db.insert("apiKeys", { ...keyFields, projectId, keyHash: "outra" });
    return { keyId, projectId };
  });
  const other = await f.t.mutation(internal.testing.operationProof.prepare, {
    keyHash: "other",
    suffix: crypto.randomUUID(),
  });
  const read = (keyId: typeof keyB.keyId, organizationId: typeof f.scope.organizationId) =>
    f.t.mutation(internal.observability.recordRequest, {
      keyId,
      organizationId,
      requestId: crypto.randomUUID(),
      route: "listDocuments",
      status: 200,
      durationMs: 7,
      read: true,
    });
  await read(f.scope.keyId, f.scope.organizationId);
  await read(f.scope.keyId, f.scope.organizationId);
  await read(keyB.keyId, f.scope.organizationId);
  await read(other.keyId, other.organizationId);
  // A key of another organization presented with this one's id writes nothing.
  await read(other.keyId, f.scope.organizationId);
  const args = {
    organizationId: f.scope.organizationId,
    from: Date.now() - 60_000,
    until: Date.now() + 60_000,
    contextKey: "test",
  };
  const answer = await f.client.query(api.observability.readTotals, args);
  expect(answer.capped).toBe(false);
  expect(
    answer.totals.map((row) => [row.keyId, row.projectId, row.route, row.count, row.durationMs]),
  ).toHaveLength(2);
  expect(
    answer.totals.map((row) => [row.keyId, row.projectId, row.route, row.count, row.durationMs]),
  ).toEqual(
    expect.arrayContaining([
      [f.scope.keyId, f.scope.projectId, "listDocuments", 2, 14],
      [keyB.keyId, keyB.projectId, "listDocuments", 1, 7],
    ]),
  );
  const rows = await f.t.run((ctx) => ctx.db.query("restReadTotals").collect());
  expect(rows.filter((row) => row.organizationId === other.organizationId)).toMatchObject([
    { keyId: other.keyId, projectId: other.projectId, count: 1 },
  ]);
  // Outside the period, nothing.
  expect(
    (
      await f.client.query(api.observability.readTotals, {
        ...args,
        from: args.until + 1,
        until: args.until + 2,
      })
    ).totals,
  ).toEqual([]);
  // Another organization, no session, invalid period and the other roles are refused.
  await expect(
    f.client.query(api.observability.readTotals, { ...args, organizationId: other.organizationId }),
  ).rejects.toThrow("ACCESS_DENIED");
  await expect(f.t.query(api.observability.readTotals, args)).rejects.toThrow("UNAUTHENTICATED");
  await expect(
    f.client.query(api.observability.readTotals, { ...args, until: args.from - 1 }),
  ).rejects.toThrow("INVALID_REQUEST");
  for (const role of ["viewer", "operator", "developer"] as const) {
    await f.t.run((ctx) => ctx.db.patch("memberships", f.ownerMembershipId, { role }));
    await expect(f.client.query(api.observability.readTotals, args)).rejects.toThrow(
      "ACCESS_DENIED",
    );
  }
});
it("nomes de ator, empresa e projeto se resolvem só dentro da organização do gestor", async () => {
  const f = await fixture();
  const other = await f.t.mutation(internal.testing.operationProof.prepare, {
    keyHash: "other-names",
    suffix: crypto.randomUUID(),
  });
  const [own, foreign] = await f.t.run(async (ctx) => {
    const load = async (scope: typeof f.scope) => {
      const member = (await ctx.db
        .query("memberships")
        .withIndex("by_organizationId_and_state", (q) =>
          q.eq("organizationId", scope.organizationId).eq("state", "active"),
        )
        .first())!;
      return {
        member,
        key: (await ctx.db.get("apiKeys", scope.keyId))!,
        company: (await ctx.db.get("companies", scope.companyId))!,
        project: (await ctx.db.get("projects", scope.projectId))!,
      };
    };
    return [await load(f.scope), await load(other)];
  });
  const args = {
    organizationId: f.scope.organizationId,
    contextKey: "test",
    actors: [
      `membership:${own.member._id}`,
      `member:${own.member._id}`,
      `user:${own.member.authUserId}`,
      own.member._id,
      `key:${own.key._id}`,
      "system",
      `membership:${foreign.member._id}`,
      `user:${foreign.member.authUserId}`,
      foreign.member._id,
      `key:${foreign.key._id}`,
      "key:invalido",
    ],
    companyIds: [own.company._id, foreign.company._id, "invalido"],
    projectIds: [own.project._id, foreign.project._id],
  };
  const names = await f.client.query(api.observability.names, args);
  expect(names.actors).toEqual([
    { ref: `membership:${own.member._id}`, name: own.member.name },
    { ref: `member:${own.member._id}`, name: own.member.name },
    { ref: `user:${own.member.authUserId}`, name: own.member.name },
    { ref: own.member._id, name: own.member.name },
    { ref: `key:${own.key._id}`, name: own.key.name },
  ]);
  expect(names.companies).toEqual([{ ref: own.company._id, name: own.company.name }]);
  expect(names.projects).toEqual([{ ref: own.project._id, name: own.project.name }]);
  // Sem sessão, de outra organização ou sem papel de gestor, a resolução é recusada.
  await expect(f.t.query(api.observability.names, args)).rejects.toThrow("UNAUTHENTICATED");
  await expect(
    f.client.query(api.observability.names, { ...args, organizationId: other.organizationId }),
  ).rejects.toThrow("ACCESS_DENIED");
  await expect(
    f.client.query(api.observability.names, {
      ...args,
      actors: Array.from({ length: 101 }, (_, i) => `system-${i}`),
    }),
  ).rejects.toThrow("INVALID_REQUEST");
  for (const role of ["viewer", "operator", "developer"] as const) {
    await f.t.run((ctx) => ctx.db.patch("memberships", f.ownerMembershipId, { role }));
    await expect(f.client.query(api.observability.names, args)).rejects.toThrow("ACCESS_DENIED");
  }
});
it("alerta abre, deduplica, recupera e limita reabertura; geração antiga não agenda outra cadeia", async () => {
  const f = await fixture(),
    id = await monitor(f);
  const operationId = await f.t.run((ctx) =>
    ctx.db.insert("operations", {
      ...f.args,
      task: {
        name: "synthetic",
        workload: "import",
        scope: "documents:import",
        executor: "synthetic",
      },
      request: "secret-xml-not-for-logs",
      requestHash: "hash",
      projectEpoch: 0,
      grantEpoch: 0,
      state: "queued",
      stage: "ready",
      generation: 1,
      fence: 0,
      attempts: 0,
      maxAttempts: 6,
      leaseUntil: 0,
      nextAttemptAt: Date.now() - 600_000,
      backoffMs: 0,
      jitterMs: 0,
      uncertain: false,
      createdAt: Date.now() - 600_000,
      updatedAt: Date.now(),
    }),
  );
  await evaluate(f, id);
  await evaluate(f, id);
  let overview = await f.client.query(api.observability.overview, {
    organizationId: f.scope.organizationId,
    contextKey: "test",
  });
  expect(overview.alerts).toHaveLength(1);
  expect(overview.notifications).toHaveLength(1);
  expect(overview.alerts[0]?.kind).toBe("queue");
  const [watched] = overview.monitors;
  if (!watched) throw new Error("No monitor in the overview");
  const generation = watched.generation;
  await f.t.mutation(internal.observability.evaluate, { monitorId: id, generation: 1 });
  expect((await f.t.run((ctx) => ctx.db.get("operationalMonitors", id)))!.generation).toBe(
    generation,
  );
  await f.t.run((ctx) => ctx.db.patch("operations", operationId, { state: "succeeded" }));
  await evaluate(f, id);
  overview = await f.client.query(api.observability.overview, {
    organizationId: f.scope.organizationId,
    contextKey: "test",
  });
  expect(overview.alerts).toHaveLength(0);
  expect(overview.notifications).toHaveLength(2);
  await f.t.run((ctx) => ctx.db.patch("operations", operationId, { state: "queued" }));
  await evaluate(f, id);
  overview = await f.client.query(api.observability.overview, {
    organizationId: f.scope.organizationId,
    contextKey: "test",
  });
  expect(overview.alerts).toHaveLength(1);
  expect(overview.notifications).toHaveLength(2);
  expect(JSON.stringify(overview)).not.toContain("secret-xml");
  await f.t.run((ctx) => ctx.db.patch("operations", operationId, { state: "succeeded" }));
  await evaluate(f, id);
  expect(
    (
      await f.client.query(api.observability.overview, {
        organizationId: f.scope.organizationId,
        contextKey: "test",
      })
    ).notifications,
  ).toHaveLength(2);
  await f.t.run((ctx) => ctx.db.patch("operationalMonitors", id, { notify: false }));
  await f.t.run((ctx) => ctx.db.patch("operations", operationId, { state: "queued" }));
  await evaluate(f, id);
  overview = await f.client.query(api.observability.overview, {
    organizationId: f.scope.organizationId,
    contextKey: "test",
  });
  expect(overview.alerts).toHaveLength(1);
  expect(overview.notifications).toHaveLength(2);
  await f.t.run((ctx) => ctx.db.patch("memberships", f.ownerMembershipId, { state: "removed" }));
  await evaluate(f, id);
  expect((await f.t.run((ctx) => ctx.db.get("operationalMonitors", id)))!.enabled).toBe(false);
});
it("referência HTTP chega à operação sem copiar API key ou corpo de erro", async () => {
  const f = await fixture();
  const op = await f.t.mutation(internal.operations.reserve, {
    ...f.args,
    keyHash: f.keyHash,
    key: "synthetic",
    request: "{}",
    task: {
      name: "proof.import",
      workload: "import",
      scope: "documents:import",
      executor: "testing/operationTransport:execute",
    },
  });
  const response = await f.t.fetch(`/v1/operations/${op.operationId}`, {
    headers: {
      Authorization: `Bearer ${f.secret}`,
      "X-Environment": "sandbox",
      "X-Request-Id": "injected-secret",
    },
  });
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.requestId).toBe(response.headers.get("X-Request-Id"));
  expect(body.requestId).not.toBe("injected-secret");
  const rows = await f.client.query(api.observability.investigate, {
    organizationId: f.scope.organizationId,
    reference: body.requestId,
    contextKey: "test",
  });
  expect(rows.some((r) => r.operationId === op.operationId && r.action.startsWith("http."))).toBe(
    true,
  );
  expect(rows.some((r) => r.action.startsWith("operation."))).toBe(true);
  expect(JSON.stringify(rows)).not.toContain(f.secret);
  expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain(f.secret);
  await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { revokedAt: Date.now() }));
  expect(
    (
      await f.t.fetch(`/v1/operations/${op.operationId}`, {
        headers: { Authorization: `Bearer ${f.secret}`, "X-Environment": "sandbox" },
      })
    ).status,
  ).toBe(401);
});
it("limpeza de autenticação por lastRequest usa índice e conserva buckets recentes", async () => {
  const f = await fixture();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  for (let i = 0; i < 30; i++)
    await f.t.mutation(components.betterAuth.adapter.create, {
      input: {
        model: "rateLimit",
        data: { key: `synthetic-${i}`, count: 1, lastRequest: Date.now() - (i < 5 ? DAY : 0) },
      },
    });
  const result = await f.t.mutation(components.betterAuth.adapter.deleteMany, {
    input: {
      model: "rateLimit",
      where: [{ field: "lastRequest", operator: "lt", value: Date.now() - 60_000 }],
    },
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(result.count).toBe(5);
  expect(warn.mock.calls.flat().join(" ")).not.toContain("without an index");
  const recent = await f.t.query(components.betterAuth.adapter.findMany, {
    model: "rateLimit",
    paginationOpts: { cursor: null, numItems: 50 },
  });
  expect(recent.page).toHaveLength(25);
});
it("conta a falha de transporte da emissão NFS-e na fonte nfse-issuance", async () => {
  const f = await fixture(),
    id = await monitor(f),
    now = Date.now();
  const op = await f.t.mutation(internal.operations.reserve, {
    ...f.args,
    keyHash: f.keyHash,
    key: "issuance-failure",
    request: "{}",
    task: {
      name: "proof.import",
      scope: "documents:import",
      workload: "import",
      executor: "testing/operationTransport:execute",
    },
  });
  await f.t.run(async (ctx) => {
    const { _id, _creationTime, ...template } = (await ctx.db.get("operations", op.operationId))!;
    void _id;
    void _creationTime;
    const issuance = await ctx.db.insert("operations", { ...template, task: issueTask });
    await ctx.db.insert("operationAttempts", {
      operationId: issuance,
      generation: template.generation,
      fence: template.fence,
      mode: "execute",
      startedAt: now,
    });
    await finishAttempt(ctx, (await ctx.db.get("operations", issuance))!, "TRANSPORT_FAILED");
  });
  await evaluate(f, id);
  const row = (await f.t.run((ctx) => ctx.db.get("operationalMonitors", id)))!;
  const source = row.metrics.find((m) => m.kind === "source");
  expect(source?.sources).toContainEqual({ source: "nfse-issuance", count: 1, capped: false });
  expect(source?.sources?.filter((s) => s.count > 0)).toHaveLength(1);
});
it("mede seis sinais, falhas por fonte e recuperação sem alterar cursor ou janela", async () => {
  const f = await fixture(),
    id = await monitor(f),
    now = Date.now();
  const op = await f.t.mutation(internal.operations.reserve, {
    ...f.args,
    keyHash: f.keyHash,
    key: "metrics",
    request: "{}",
    task: {
      name: "registry.lookup",
      workload: "import",
      scope: "documents:import",
      executor: "testing/operationTransport:execute",
    },
  });
  await f.t.run(async (ctx) => {
    const operation = (await ctx.db.get("operations", op.operationId))!;
    for (let i = 1; i <= 3; i++) {
      await ctx.db.insert("operationAttempts", {
        operationId: op.operationId,
        generation: i,
        fence: i,
        mode: "execute",
        startedAt: now,
      });
      await finishAttempt(ctx, { ...operation, generation: i, fence: i }, "SOURCE_UNAVAILABLE");
      await finishAttempt(ctx, { ...operation, generation: i, fence: i }, "SOURCE_UNAVAILABLE");
    }
    await ctx.db.patch("operations", operation._id, { state: "running", leaseUntil: now - 1 });
    const queued = { ...operation, nextAttemptAt: now - 600_000 };
    const { _id, _creationTime, ...fields } = queued;
    void _id;
    void _creationTime;
    await ctx.db.insert("operations", fields);
    await ctx.db.insert("captureStreams", {
      ...f.args,
      identity: "synthetic",
      service: "nfe-distribution",
      state: "active",
      version: 1,
      checkpoint: "000000000000005",
      mode: "distNSU",
      nextAllowedAt: now + DAY,
      received: 0,
      createdAt: now - 3 * 3_600_000,
    });
    const cert = await ctx.db.insert("certificates", {
      organizationId: f.args.organizationId,
      companyId: f.args.companyId,
      version: 1,
      state: "active",
      uploaderId: "synthetic",
      membershipId: f.ownerMembershipId,
      membershipVersion: 1,
      envelopeRevision: 1,
      metadata: {
        fingerprint: "synthetic",
        subject: "synthetic",
        cnpj: "00000000000191",
        notBefore: now - DAY,
        notAfter: now + DAY,
      },
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("certificateHeads", {
      organizationId: f.args.organizationId,
      companyId: f.args.companyId,
      nextVersion: 2,
      activeId: cert,
    });
    const endpoint = await ctx.db.insert("webhookEndpoints", {
      ...f.args,
      name: "synthetic",
      url: "https://example.invalid",
      events: ["document.received"],
      active: true,
      version: 1,
      secretVersion: 1,
      secret: "synthetic-secret-not-for-support",
      projectEpoch: 0,
      grantEpoch: 0,
      createdAt: now,
      updatedAt: now,
    });
    const event = await ctx.db.insert("outboxEvents", {
      organizationId: f.args.organizationId,
      companyId: f.args.companyId,
      environment: "sandbox",
      logicalKey: "synthetic",
      eventId: crypto.randomUUID(),
      type: "document.received",
      resourceType: "document",
      resourceId: "synthetic",
      resourceVersion: 1,
      body: "synthetic-private-payload",
      createdAt: now,
    });
    await ctx.db.insert("webhookDeliveries", {
      endpointId: endpoint,
      eventId: event,
      state: "queued",
      generation: 1,
      attempts: 0,
      resends: 0,
      cycleAttempts: 0,
      nextAttemptAt: now,
      leaseUntil: 0,
      createdAt: now - 1_800_000,
    });
  });
  await evaluate(f, id);
  const overview = await f.client.query(api.observability.overview, {
    organizationId: f.args.organizationId,
    contextKey: "test",
  });
  expect(overview.alerts.map((a) => a.kind).sort()).toEqual([
    "certificate",
    "cursor",
    "lease",
    "queue",
    "source",
    "webhook",
  ]);
  expect(overview.monitors[0]?.metrics.find((m) => m.kind === "source")?.sources).toContainEqual({
    source: "opencnpj",
    count: 3,
    capped: false,
  });
  expect(JSON.stringify(overview)).not.toContain("synthetic-secret");
  expect(JSON.stringify(overview)).not.toContain("synthetic-private-payload");
  const stream = await f.t.run((ctx) =>
    ctx.db
      .query("captureStreams")
      .withIndex("by_companyId_and_environment_and_service", (q) =>
        q
          .eq("companyId", f.args.companyId)
          .eq("environment", "sandbox")
          .eq("service", "nfe-distribution"),
      )
      .unique(),
  );
  expect(stream).toMatchObject({ checkpoint: "000000000000005", nextAllowedAt: now + DAY });
  await f.t.run(async (ctx) => {
    for (const op of await ctx.db.query("operations").collect())
      await ctx.db.patch("operations", op._id, { state: "succeeded" });
    await ctx.db.patch("captureStreams", stream!._id, { lastSuccessAt: now });
    for (const sample of await ctx.db.query("operationalFailures").collect())
      await ctx.db.delete("operationalFailures", sample._id);
    for (const delivery of await ctx.db.query("webhookDeliveries").collect())
      await ctx.db.patch("webhookDeliveries", delivery._id, { state: "delivered" });
    for (const cert of await ctx.db.query("certificates").collect())
      await ctx.db.patch("certificates", cert._id, {
        metadata: { ...cert.metadata!, notAfter: now + 90 * DAY },
      });
  });
  await evaluate(f, id);
  const recovered = await f.client.query(api.observability.overview, {
    organizationId: f.args.organizationId,
    contextKey: "test",
  });
  expect(recovered.alerts).toHaveLength(0);
  expect(recovered.notifications.filter((n) => n.transition === "recovered")).toHaveLength(6);
});
it("retém histórico de domínio e expurga apenas telemetria vencida em lotes", async () => {
  const f = await fixture();
  await f.t.run(async (ctx) => {
    for (let i = 0; i < 60; i++)
      await recordAudit(ctx, {
        organizationId: f.args.organizationId,
        actor: "system",
        action: "http.controlled",
        target: `test-${i}`,
      });
    await recordAudit(ctx, {
      organizationId: f.args.organizationId,
      actor: "system",
      action: "operation.controlled",
      target: "domain",
    });
  });
  vi.setSystemTime(Date.now() + 31 * DAY);
  const job = (await f.t.run((ctx) =>
    ctx.db
      .query("operationalRetention")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", f.args.organizationId))
      .unique(),
  ))!;
  expect(
    await f.t.mutation(internal.telemetryRetention.sweep, {
      organizationId: f.args.organizationId,
      generation: job.generation,
    }),
  ).toBe(50);
  const remaining = await f.t.run((ctx) =>
    ctx.db
      .query("operationalAudit")
      .withIndex("by_organizationId_and_createdAt", (q) =>
        q.eq("organizationId", f.args.organizationId),
      )
      .take(100),
  );
  expect(remaining).toHaveLength(11);
  expect(remaining.some((r) => r.target === "domain")).toBe(true);
  expect(await f.t.run((ctx) => ctx.db.get("organizations", f.args.organizationId))).not.toBeNull();
});
it("total de leituras vence com a telemetria HTTP, 30 dias depois do minuto (#641)", async () => {
  const f = await fixture();
  await f.t.mutation(internal.observability.recordRequest, {
    keyId: f.scope.keyId,
    organizationId: f.scope.organizationId,
    requestId: crypto.randomUUID(),
    route: "listDocuments",
    status: 200,
    durationMs: 3,
    read: true,
  });
  const sweep = async () => {
    const job = (await f.t.run((ctx) =>
      ctx.db
        .query("operationalRetention")
        .withIndex("by_organizationId", (q) => q.eq("organizationId", f.args.organizationId))
        .unique(),
    ))!;
    return f.t.mutation(internal.telemetryRetention.sweep, {
      organizationId: f.args.organizationId,
      generation: job.generation,
    });
  };
  vi.setSystemTime(Date.now() + 29 * DAY);
  expect(await sweep()).toBe(0);
  vi.setSystemTime(Date.now() + 2 * DAY);
  expect(await sweep()).toBe(1);
  expect(await f.t.run((ctx) => ctx.db.query("restReadTotals").collect())).toEqual([]);
});
it("suporte não retorna resposta da operação e recusa escopos forjados e preferências inválidas", async () => {
  const f = await fixture();
  const op = await f.t.mutation(internal.operations.reserve, {
    ...f.args,
    keyHash: f.keyHash,
    key: "support",
    request: "{}",
    task: {
      name: "proof.import",
      workload: "import",
      scope: "documents:import",
      executor: "testing/operationTransport:execute",
    },
  });
  await f.t.run((ctx) =>
    ctx.db.patch("operations", op.operationId, {
      state: "succeeded",
      response: "private-xml-body",
    }),
  );
  expect(
    await f.client.query(api.observability.operation, {
      organizationId: f.args.organizationId,
      operationId: op.operationId,
    }),
  ).not.toHaveProperty("result");
  const foreign = await f.t.mutation(internal.testing.operationProof.prepare, {
    keyHash: "foreign",
    suffix: crypto.randomUUID(),
  });
  const a = {
    ...f.args,
    ownerMembershipId: f.ownerMembershipId,
    enabled: true,
    notify: true,
    thresholds: defaultThresholds,
    expectedGeneration: 0,
  };
  await expect(
    f.client.mutation(api.observability.configure, { ...a, companyId: foreign.companyId }),
  ).rejects.toThrow("NOT_FOUND");
  await expect(
    f.client.mutation(api.observability.configure, {
      ...a,
      thresholds: { ...defaultThresholds, source: 101 },
    }),
  ).rejects.toThrow("INVALID_REQUEST");
  await expect(
    f.client.query(api.observability.operation, {
      organizationId: foreign.organizationId,
      operationId: op.operationId,
    }),
  ).rejects.toThrow("ACCESS_DENIED");
});

it("captura e erros de transportes binários preservam a referência estruturada", async () => {
  const f = await fixture();
  const transports: [path: string, method: string][] = [
    [`/v1/connections/nfe?companyId=${f.scope.companyId}`, "GET"],
    ["/v1/import-upload", "POST"],
    ["/v1/document-download", "GET"],
  ];
  for (const [path, method] of transports) {
    const response = await f.t.fetch(path, {
      method,
      headers: {
        Authorization: `Bearer ${f.secret}`,
        "X-Environment": "sandbox",
        "X-Request-Id": "injected",
      },
    });
    const body = await response.json();
    expect(body.requestId).toBe(response.headers.get("X-Request-Id"));
    expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(
      vi
        .mocked(console.info)
        .mock.calls.some(([line]) => JSON.parse(String(line)).requestId === body.requestId),
    ).toBe(true);
  }
});
it("requisição de teste de webhook alcança evento e tentativas sem copiar segredo", async () => {
  const f = await fixture();
  const headers = {
    Authorization: `Bearer ${f.secret}`,
    "X-Environment": "sandbox",
    "Idempotency-Key": "observability-webhook",
  };
  const created = await f.t.fetch("/v1/webhook-endpoints", {
    method: "POST",
    headers,
    body: JSON.stringify({
      companyId: f.scope.companyId,
      name: "Sintético",
      url: "https://receiver.example.com/webhook",
      events: ["import.completed"],
    }),
  });
  expect(created.status).toBe(200);
  const endpoint = (await created.json()).data;
  const response = await f.t.fetch(`/v1/webhook-endpoints/${endpoint.endpoint.id}/test`, {
    method: "POST",
    headers,
    body: "{}",
  });
  expect(response.status).toBe(200);
  const body = await response.json();
  vi.stubEnv("WEBHOOK_MODE", "https");
  const delivery = (await f.t.run((ctx) =>
    ctx.db
      .query("webhookDeliveries")
      .withIndex("by_endpointId", (q) => q.eq("endpointId", endpoint.endpoint.id))
      .first(),
  ))!;
  const attempt = { deliveryId: delivery._id, generation: delivery.generation };
  expect(await f.t.mutation(internal.webhookDelivery.claim, attempt)).not.toBeNull();
  expect(
    await f.t.mutation(internal.webhookDelivery.outcome, {
      ...attempt,
      status: 503,
      durationMs: 5,
      code: "HTTP_RESPONSE",
    }),
  ).toBe(true);
  const rows = await f.client.query(api.observability.investigate, {
    organizationId: f.scope.organizationId,
    reference: body.requestId,
    contextKey: "test",
  });
  expect(rows.some((r) => r.requestId === body.requestId && r.eventId === body.data.eventId)).toBe(
    true,
  );
  expect(rows.some((r) => r.action === "webhook.attempt")).toBe(true);
  expect(JSON.stringify(rows)).not.toContain(endpoint.secret);
  expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain(endpoint.secret);
});

it("remoção de monitor pausado libera o escopo e preserva auditoria com autorização", async () => {
  const f = await fixture(),
    id = await monitor(f);
  const args = { organizationId: f.args.organizationId, monitorId: id, expectedGeneration: 1 };
  await expect(f.client.mutation(api.observability.remove, args)).rejects.toThrow(
    "OPERATION_CONFLICT",
  );
  await f.client.mutation(api.observability.configure, {
    ...f.args,
    ownerMembershipId: f.ownerMembershipId,
    enabled: false,
    notify: true,
    thresholds: defaultThresholds,
    monitorId: id,
    expectedGeneration: 1,
  });
  await expect(
    f.t.mutation(api.observability.remove, { ...args, expectedGeneration: 2 }),
  ).rejects.toThrow("UNAUTHENTICATED");
  await expect(f.client.mutation(api.observability.remove, args)).rejects.toThrow(
    "OPERATION_CONFLICT",
  );
  await f.client.mutation(api.observability.remove, { ...args, expectedGeneration: 2 });
  expect(await f.t.run((ctx) => ctx.db.get("operationalMonitors", id))).toBeNull();
  expect(await monitor(f)).not.toBe(id);
  const rows = await f.client.query(api.observability.investigate, {
    organizationId: f.args.organizationId,
    reference: id,
    contextKey: "test",
  });
  expect(rows.some((r) => r.action === "monitor.removed")).toBe(true);
});

it("pausa humana encerra tentativa sem contar indisponibilidade da fonte", async () => {
  const f = await fixture();
  // People pause only work of the console project.
  const op = await f.client.mutation(internal.operations.reserve, {
    ...f.args,
    projectId: await consoleProjectFor(f.t, f.scope.organizationId),
    key: "human-pause",
    request: "{}",
    task: {
      name: "registry.lookup",
      workload: "import",
      scope: "documents:import",
      executor: "testing/operationTransport:execute",
    },
  });
  expect(
    await f.t.mutation(internal.operations.claim, { operationId: op.operationId, generation: 1 }),
  ).not.toBeNull();
  await f.client.mutation(api.operations.control, {
    operationId: op.operationId,
    action: "pause",
    expectedGeneration: 1,
  });
  expect(await f.t.run((ctx) => ctx.db.query("operationalFailures").collect())).toEqual([]);
  const attempts = await f.t.run((ctx) => ctx.db.query("operationAttempts").collect());
  expect(attempts[0]).toMatchObject({ code: "PAUSED_BY_USER", finishedAt: expect.any(Number) });
});
it("métricas estáveis não regravam monitor nem alerta; a cadeia segue com um tick por vez (#571)", async () => {
  const f = await fixture(),
    id = await monitor(f);
  await f.t.run((ctx) =>
    ctx.db.insert("operations", {
      ...f.args,
      task: { name: "synthetic", workload: "import", scope: "documents:import", executor: "x" },
      request: "{}",
      requestHash: "hash",
      projectEpoch: 0,
      grantEpoch: 0,
      state: "queued",
      stage: "ready",
      generation: 1,
      fence: 0,
      attempts: 0,
      maxAttempts: 6,
      leaseUntil: 0,
      nextAttemptAt: Date.now() - 600_000,
      backoffMs: 0,
      jitterMs: 0,
      uncertain: false,
      createdAt: Date.now() - 600_000,
      updatedAt: Date.now(),
    }),
  );
  const state = () =>
    f.t.run(async (ctx) => ({
      monitor: (await ctx.db.get("operationalMonitors", id))!,
      alerts: await ctx.db.query("operationalAlerts").collect(),
      run: (await ctx.db
        .query("operationalMonitorRuns")
        .withIndex("by_monitorId", (q) => q.eq("monitorId", id))
        .unique())!,
      pending: (await ctx.db.system.query("_scheduled_functions").collect()).filter(
        (job) => job.name.includes("evaluate") && job.state.kind === "pending",
      ),
    }));
  // `configure` scheduled the first evaluation with tick 1.
  vi.advanceTimersByTime(1);
  await f.t.finishInProgressScheduledFunctions();
  const first = await state();
  const queue = first.monitor.metrics.find((m) => m.kind === "queue")!;
  expect(queue.value).toBeGreaterThanOrEqual(600_000);
  expect(queue.anchor! + queue.value!).toBe(first.monitor.checkedAt);
  expect(first.alerts).toMatchObject([{ kind: "queue", state: "open", value: queue.value }]);
  expect(first.run).toMatchObject({ tick: 2, checkedAt: first.monitor.checkedAt });
  expect(first.pending).toHaveLength(1);
  // Ten minutes later the queue is older, and nothing the panel reads was written.
  for (let minute = 0; minute < 10; minute++) {
    vi.advanceTimersByTime(61_000);
    await f.t.finishInProgressScheduledFunctions();
  }
  const later = await state();
  expect(later.monitor).toEqual(first.monitor);
  expect(later.alerts).toEqual(first.alerts);
  expect(later.run.tick).toBe(12);
  expect(later.run.checkedAt).toBeGreaterThan(first.run.checkedAt! + 600_000);
  expect(later.pending).toHaveLength(1);
  // A consumed tick does nothing: no evaluation, no second chain.
  await f.t.mutation(internal.observability.evaluate, {
    monitorId: id,
    generation: later.monitor.generation,
    tick: 11,
  });
  expect(await state()).toEqual(later);
  // Called without a tick, the evaluation takes the chain over: still one scheduled.
  await evaluate(f, id);
  const taken = await state();
  expect(taken.run.tick).toBe(13);
  expect(taken.pending).toHaveLength(1);
  expect(taken.pending[0]!._id).toBe(taken.run.scheduledId);
  expect(taken.monitor).toEqual(first.monitor);
  // The queue empties: the panel's monitor and alert change once.
  await f.t.run(async (ctx) => {
    for (const op of await ctx.db.query("operations").collect())
      await ctx.db.patch("operations", op._id, { state: "succeeded" });
  });
  await evaluate(f, id);
  const recovered = await state();
  expect(recovered.monitor.metrics.find((m) => m.kind === "queue")).toEqual({
    kind: "queue",
    value: 0,
    capped: false,
    target: "queue",
  });
  expect(recovered.monitor.checkedAt).toBe(recovered.run.checkedAt);
  expect(recovered.alerts).toMatchObject([{ state: "recovered" }]);
  // Pausing stops the chain: no run, nothing scheduled.
  await f.client.mutation(api.observability.configure, {
    ...f.args,
    ownerMembershipId: f.ownerMembershipId,
    enabled: false,
    notify: true,
    thresholds: defaultThresholds,
    monitorId: recovered.monitor._id,
    expectedGeneration: recovered.monitor.generation,
  });
  expect(
    await f.t.run(async (ctx) => ({
      runs: await ctx.db.query("operationalMonitorRuns").collect(),
      pending: (await ctx.db.system.query("_scheduled_functions").collect()).filter(
        (job) => job.name.includes("evaluate") && job.state.kind === "pending",
      ),
    })),
  ).toEqual({ runs: [], pending: [] });
});
it("ativar um monitor arma a varredura de recuperação, que inspeciona a cadeia dele (#679)", async () => {
  const f = await fixture();
  expect(await f.t.run((ctx) => ctx.db.query("operationRecovery").unique())).toBeNull();
  await monitor(f);
  const row = (await f.t.run((ctx) => ctx.db.query("operationRecovery").unique()))!;
  const job = await f.t.run((ctx) => ctx.db.system.get("_scheduled_functions", row.scheduledId!));
  expect(job).toMatchObject({ name: "operations:sweep", state: { kind: "pending" } });
});

it("a operação diz quando a retomada seria recusada, pela mesma regra do comando (#1040)", async () => {
  const f = await fixture();
  const { operationId } = await f.t.mutation(internal.operations.reserve, {
    ...f.args,
    keyHash: f.keyHash,
    key: "resume-refused",
    request: "{}",
    task: {
      name: "proof.import",
      scope: "documents:import",
      workload: "import",
      executor: "testing/operationTransport:execute",
      reconciler: "testing/operationTransport:reconcile",
    },
  });
  const accepted = (await f.t.run((ctx) => ctx.db.get("operations", operationId)))!;
  const refused: string[] = [];
  const spent = { attempts: accepted.maxAttempts };
  for (const archived of [true, false])
    for (const [workload, stage, uncertain, rest] of [
      ["capture", "ready", false, {}],
      ["capture", "calling", true, {}],
      ["capture", "response", false, {}],
      ["capture", "checkpoint", false, {}],
      ["import", "ready", false, {}],
      // The refusals that are not the company's (#1517).
      ["import", "calling", false, spent],
      ["import", "calling", true, spent],
      ["import", "ready", false, { recoveryAttempts: 12 }],
      ["import", "ready", false, { grantEpoch: accepted.grantEpoch + 1 }],
      ["import", "response", false, { grantEpoch: accepted.grantEpoch + 1 }],
    ] as const) {
      await f.t.run(async (ctx) => {
        await ctx.db.patch("companies", f.scope.companyId, {
          archivedAt: archived ? 5 : undefined,
        });
        await ctx.db.patch("operations", operationId, {
          state: "paused",
          stage,
          uncertain,
          attempts: accepted.attempts,
          maxAttempts: accepted.maxAttempts,
          recoveryAttempts: accepted.recoveryAttempts,
          grantEpoch: accepted.grantEpoch,
          task: { ...accepted.task, workload },
          ...rest,
        });
      });
      const told = await f.client.query(api.observability.operation, {
        organizationId: f.scope.organizationId,
        operationId,
      });
      const answer = await f.t
        .mutation(internal.operationRest.control, {
          keyHash: f.keyHash,
          environment: "sandbox",
          id: operationId,
          action: "retry",
          expectedGeneration: told.generation,
        })
        .then(
          () => "OK",
          (error: { data?: { code?: string } }) => error.data?.code,
        );
      expect(answer).toBe(told.resumeDenial ?? "OK");
      // A stored answer counts as an effect even when it is certain.
      expect(told.effectPossible).toBe(uncertain || stage === "response" || stage === "checkpoint");
      if (told.resumeDenial) refused.push(`${archived} ${workload} ${stage} ${told.resumeDenial}`);
    }
  const others = (archived: boolean) => [
    `${archived} import calling ATTEMPTS_EXHAUSTED`,
    `${archived} import ready RECOVERY_BUDGET_EXHAUSTED`,
    `${archived} import ready ACCESS_REVOKED`,
    `${archived} import response ACCESS_REVOKED`,
  ];
  expect(refused).toEqual([
    "true capture ready COMPANY_ARCHIVED",
    ...others(true),
    ...others(false),
  ]);
  // Fiscal work: what publishes an answered request exists only after the effect (#1517).
  const possible: Record<string, boolean> = {};
  for (const task of [
    issueTask,
    nfseDocumentTask,
    cancelTask,
    nfseCancelDocumentTask,
    cancelEventTask,
    nfeIssueTask,
    nfeDocumentTask,
    nfeCancelTask,
    nfeVoidTask,
    nfeCancelDocumentTask,
  ]) {
    await f.t.run((ctx) =>
      ctx.db.patch("operations", operationId, { stage: "ready", uncertain: false, task }),
    );
    possible[task.name] = await f.t.run(async (ctx) =>
      effectPossible(ctx, (await ctx.db.get("operations", operationId))!),
    );
  }
  expect(possible).toEqual({
    [issueTask.name]: false,
    [nfseDocumentTask.name]: true,
    [cancelTask.name]: false,
    [nfseCancelDocumentTask.name]: true,
    [cancelEventTask.name]: true,
    [nfeIssueTask.name]: false,
    [nfeDocumentTask.name]: true,
    [nfeCancelTask.name]: false,
    [nfeVoidTask.name]: false,
    [nfeCancelDocumentTask.name]: true,
  });
  await f.t.run((ctx) => ctx.db.patch("operations", operationId, { task: accepted.task }));
  // An integration's operation: the panel's own command is refused, and the query says whose it is.
  const told = await f.client.query(api.observability.operation, {
    organizationId: f.scope.organizationId,
    operationId,
  });
  expect(told.origin).toMatchObject({ kind: "integration", integration: expect.any(String) });
  for (const action of ["pause", "retry"] as const)
    await expect(
      f.client.mutation(api.operations.control, {
        operationId,
        action,
        expectedGeneration: told.generation,
      }),
    ).rejects.toThrow("INTEGRATION_RECORD");
});
