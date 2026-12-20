import { beforeEach, afterEach, it, expect, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { reserveUsage, commitUsage, recordUsage, totalFor, rateUsage } from "./lib/usageCore";
import { usagePeriod } from "./lib/usageValues";
import { retryImportAdmission } from "./lib/importAdmission";
import { ConvexError } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { platformTest, signedIn, person } from "../../tests/helpers/platform";

it("admission retries a lost commit response with the same intent and never reserves twice", async () => {
  const f = await fixture();
  await f.plan();
  const key = await hashApiKey(`fnfe_${"b".repeat(43)}`);
  const args = {
    keyHash: key,
    environment: "sandbox",
    path: "/v1/imports",
    method: "POST",
    key: "response-lost",
    body: JSON.stringify({
      companyId: f.scope.companyId,
      files: [{ name: "nota.xml", size: 10, sha256: "a".repeat(64) }],
    }),
  };
  let calls = 0;
  const result = await retryImportAdmission(async () => {
    const admitted = await f.t.mutation(internal.importRest.dispatch, args);
    if (++calls === 1) throw new Error("Synthetic response loss after commit");
    return JSON.parse(admitted) as { reused: boolean };
  });
  expect(calls).toBe(2);
  expect(result.reused).toBe(true);
  expect(await f.total()).toMatchObject({ reserved: 1, committed: 0 });
  expect(await f.total("bytes")).toMatchObject({ reserved: 10, committed: 0 });
  expect(await f.t.run((ctx) => ctx.db.query("imports").collect())).toHaveLength(1);
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-24T12:00:00Z"));
  for (const [key, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5199",
    CONVEX_SITE_URL: "http://127.0.0.1:3257",
    BETTER_AUTH_SECRET: "synthetic-usage-test-only",
  }))
    vi.stubEnv(key, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
async function fixture() {
  const t = platformTest();
  const secret = `fnfe_${"b".repeat(43)}`;
  const scope = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash: await hashApiKey(secret),
    suffix: crypto.randomUUID(),
  });
  async function plan(
    imports: number | null = 1,
    endsAt: number | null = Date.now() + 86400000,
    expectedVersion = 0,
  ) {
    return t.mutation(internal.usage.assignPlan, {
      organizationId: scope.organizationId,
      name: "Plano de teste",
      startsAt: Date.now() - 1,
      endsAt,
      limits: { imports, bytes: 100, captures: 2, registry: 1, deliveries: 1 },
      concurrency: 1,
      actor: "local-test",
      reason: "Synthetic proof",
      expectedVersion,
    });
  }
  async function reserve(key: string, size = 10) {
    return t.fetch("/v1/imports", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "X-Environment": "sandbox",
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify({
        companyId: scope.companyId,
        files: [{ name: "nota.xml", size, sha256: "a".repeat(64) }],
      }),
    });
  }
  const total = (
    metric: "imports" | "bytes" | "documents" | "attempts" | "registry" | "captures" = "imports",
    period = usagePeriod(Date.now()),
    environment: "sandbox" | "production" = "sandbox",
  ) => t.run((ctx) => totalFor(ctx, scope.organizationId, environment, period, metric));
  return { t, scope, plan, reserve, total };
}
/** A Better Auth session of an active owner in the fixture's organization. */
function owner(f: Awaited<ReturnType<typeof fixture>>) {
  return person(f.t, f.scope.organizationId, "owner");
}
it("reserves the last commercial unit through HTTP, reuses intent and refuses the next request", async () => {
  const f = await fixture();
  await f.plan();
  expect((await f.reserve("one")).status).toBe(200);
  expect((await f.reserve("one")).status).toBe(200);
  const denied = await f.reserve("two");
  expect(denied.status).toBe(429);
  expect((await denied.json()).error).toMatchObject({ code: "RATE_LIMITED", retryable: false });
  expect(await f.total()).toMatchObject({ committed: 0, reserved: 1 });
  expect(await f.total("bytes")).toMatchObject({ committed: 0, reserved: 10 });
});
it("rolls back files, balances and jobs when the final technical budget refuses admission", async () => {
  const f = await fixture();
  await f.plan(10);
  for (let i = 0; i < 20; i++)
    await f.t.run((ctx) =>
      rateUsage(ctx, f.scope.organizationId, f.scope.keyId, {
        name: "organization-imports",
        rate: 20,
      }),
    );
  const jobsBefore = await f.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  const args = {
    keyHash: await hashApiKey(`fnfe_${"b".repeat(43)}`),
    environment: "sandbox",
    path: "/v1/imports",
    method: "POST",
    key: "final-budget",
    body: JSON.stringify({
      companyId: f.scope.companyId,
      files: [
        { name: "a.xml", size: 5, sha256: "a".repeat(64) },
        { name: "b.xml", size: 7, sha256: "b".repeat(64) },
      ],
    }),
  };
  await expect(f.t.mutation(internal.importRest.dispatch, args)).rejects.toThrow("RATE_LIMITED");
  for (const table of [
    "imports",
    "importFiles",
    "usageEvents",
    "usageTotals",
    "importMaintenance",
  ] as const)
    expect(await f.t.run((ctx) => ctx.db.query(table).collect())).toHaveLength(0);
  expect(await f.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).toEqual(
    jobsBefore,
  );
  vi.setSystemTime(Date.now() + 60_000);
  await f.t.mutation(internal.importRest.dispatch, args);
  expect(await f.total()).toMatchObject({ reserved: 2, committed: 0 });
  expect(await f.total("bytes")).toMatchObject({ reserved: 12, committed: 0 });
});
it("expires abandoned upload reservations and permits another intention", async () => {
  const f = await fixture();
  await f.plan(1, Date.now() + 86400000 * 3);
  const response = await f.reserve("first");
  const batch = (await response.json()).data;
  vi.setSystemTime(Date.now() + 86400001);
  await f.t.mutation(internal.imports.expire, { importId: batch.importId });
  await f.t.run((ctx) =>
    ctx.db.patch("apiKeys", f.scope.keyId, { expiresAt: Date.now() + 3600000 }),
  );
  expect(await f.total()).toMatchObject({ reserved: 0, committed: 0 });
  expect((await f.reserve("next")).status).toBe(200);
});
it("cancelling a console import releases the quota; the console cannot release an integration's", async () => {
  const f = await fixture();
  await f.plan();
  const person = await owner(f);
  // ADR 0005: a person's batch belongs to the console project, which the console can cancel.
  const batch = await person.mutation(api.imports.reserve, {
    organizationId: f.scope.organizationId,
    companyId: f.scope.companyId,
    environment: "sandbox",
    key: "console-cancel",
    files: [{ name: "nota.xml", size: 10, sha256: "c".repeat(64) }],
  });
  expect(await f.total()).toMatchObject({ reserved: 1, committed: 0 });
  expect((await f.reserve("while-full")).status).toBe(429);
  await person.mutation(api.imports.cancel, { fileId: batch.fileIds[0]! });
  expect(await f.total()).toMatchObject({ reserved: 0, committed: 0 });
  expect(await f.total("bytes")).toMatchObject({ reserved: 0, committed: 0 });
  const file = await f.t.run((ctx) => ctx.db.get("importFiles", batch.fileIds[0]!));
  expect(file?.state).toBe("expired");
  // The released unit is admitted again, now by the integration's key.
  const integration = await f.reserve("after-cancel");
  expect(integration.status).toBe(200);
  expect(await f.total()).toMatchObject({ reserved: 1, committed: 0 });
  const { fileIds } = (await integration.json()).data as { fileIds: Id<"importFiles">[] };
  await expect(person.mutation(api.imports.cancel, { fileId: fileIds[0]! })).rejects.toThrow(
    "INTEGRATION_RECORD",
  );
  expect(await f.total()).toMatchObject({ reserved: 1, committed: 0 });
});
it("plan expiry blocks a new request but not a reserved intent or its authorized read", async () => {
  const f = await fixture();
  await f.plan(1, Date.now() + 1000);
  const response = await f.reserve("existing");
  const batch = (await response.json()).data;
  vi.setSystemTime(Date.now() + 1001);
  expect((await f.reserve("new")).status).toBe(403);
  expect((await f.reserve("existing")).status).toBe(200);
  const read = await f.t.fetch(`/v1/imports/${batch.importId}`, {
    headers: { Authorization: `Bearer fnfe_${"b".repeat(43)}`, "X-Environment": "sandbox" },
  });
  expect(read.status).toBe(200);
  await f.t.run((ctx) => commitUsage(ctx, f.scope.organizationId, "imports", batch.fileIds[0]));
  expect(await f.total()).toMatchObject({ committed: 1, reserved: 0 });
});
it("commercial usage is scoped to the organization and document duplicates do not multiply it", async () => {
  const f = await fixture();
  const other = await f.t.mutation(internal.testing.operationProof.prepare, {
    keyHash: "other",
    suffix: "other",
  });
  for (const organizationId of [
    f.scope.organizationId,
    f.scope.organizationId,
    other.organizationId,
  ])
    await f.t.run((ctx) =>
      recordUsage(ctx, organizationId, "sandbox", "documents", "same-logical-key", 1, true),
    );
  expect(await f.total("documents")).toMatchObject({ committed: 1 });
  expect(
    await f.t.run((ctx) => totalFor(ctx, other.organizationId, "sandbox", "2026-09", "documents")),
  ).toMatchObject({ committed: 1 });
});
it("only owners/admins read organization-wide consumption, and a removed membership loses access", async () => {
  const f = await fixture();
  const now = Date.now();
  const { user, client: human } = await signedIn(f.t, {
    name: "Synthetic",
    email: "usage@development.invalid",
  });
  const member = await f.t.run((ctx) =>
    ctx.db.insert("memberships", {
      organizationId: f.scope.organizationId,
      authUserId: user._id,
      name: "Synthetic",
      email: user.email,
      role: "viewer",
      state: "active",
      version: 1,
      joinedAt: now,
      updatedAt: now,
    }),
  );
  const args = { organizationId: f.scope.organizationId, period: "2026-09", contextKey: "test" };
  await expect(human.query(api.usage.overview, args)).rejects.toThrow("ACCESS_DENIED");
  await f.t.run((ctx) => ctx.db.patch("memberships", member, { role: "admin" }));
  const view = await human.query(api.usage.overview, args);
  expect(view.environments.sandbox).toHaveLength(8);
  expect(view.environments.production).toHaveLength(8);
  await f.t.run((ctx) => ctx.db.delete("memberships", member));
  await expect(human.query(api.usage.overview, args)).rejects.toThrow("ACCESS_DENIED");
});

// #429: each environment has its own balance under the same plan limits.
it("sandbox and production keep separate balances under the same plan limit", async () => {
  const f = await fixture();
  await f.plan();
  expect((await f.reserve("sandbox-one")).status).toBe(200);
  const full = await f.reserve("sandbox-two");
  expect(full.status).toBe(429);
  expect((await full.json()).error).toMatchObject({ code: "RATE_LIMITED", retryable: false });
  // The sandbox has no unit left; production still has the plan's whole limit.
  await f.t.run((ctx) =>
    reserveUsage(ctx, f.scope.organizationId, "production", "imports", "production-file"),
  );
  const refused = await f.t
    .run((ctx) =>
      reserveUsage(ctx, f.scope.organizationId, "production", "imports", "production-next"),
    )
    .catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(ConvexError);
  expect((refused as ConvexError<Record<string, string>>).data).toMatchObject({
    code: "QUOTA_EXCEEDED",
    metric: "imports",
    environment: "production",
    period: "2026-09",
  });
  expect(await f.total("imports")).toMatchObject({ reserved: 1, committed: 0 });
  expect(await f.total("imports", "2026-09", "production")).toMatchObject({ reserved: 1 });
});
it("assigning a plan without an end validates the numbers, audits null and the overview shows it", async () => {
  const f = await fixture();
  const base = {
    organizationId: f.scope.organizationId,
    name: "Plano gratuito",
    startsAt: Date.now(),
    endsAt: null,
    limits: { imports: 5, bytes: 100, captures: 2, registry: 1, deliveries: 1 },
    concurrency: 1,
    actor: "local-test",
    reason: "Synthetic proof",
    expectedVersion: 0,
  };
  for (const invalid of [
    { startsAt: -1 },
    { startsAt: 1.5 },
    { startsAt: Number.NaN },
    { endsAt: Number.POSITIVE_INFINITY },
    { endsAt: base.startsAt },
    { limits: { ...base.limits, captures: -1 } },
    { limits: { ...base.limits, bytes: 0.5 } },
    { concurrency: 0 },
  ])
    await expect(f.t.mutation(internal.usage.assignPlan, { ...base, ...invalid })).rejects.toThrow(
      "INVALID_REQUEST",
    );
  expect(await f.t.run((ctx) => ctx.db.query("usagePlans").collect())).toHaveLength(0);
  expect(await f.t.mutation(internal.usage.assignPlan, base)).toBe(1);
  await f.plan(1, Date.now() + 1000, 1);
  expect(await f.t.mutation(internal.usage.assignPlan, { ...base, expectedVersion: 2 })).toBe(3);
  const audit = await f.t.run((ctx) => ctx.db.query("usagePlanAudit").collect());
  expect(audit.map((row) => JSON.parse(row.after).endsAt)).toEqual([
    null,
    expect.any(Number),
    null,
  ]);
  expect(JSON.parse(audit[1]?.before ?? "{}").endsAt).toBeNull();
  expect(JSON.parse(audit[2]?.before ?? "{}").endsAt).toEqual(expect.any(Number));
  const person = await owner(f);
  const view = await person.query(api.usage.overview, {
    organizationId: f.scope.organizationId,
    period: "2026-09",
    contextKey: "test",
  });
  expect(view.plan).toMatchObject({ name: "Plano gratuito", endsAt: null, version: 3 });
});
it("commit and release follow the event's environment, and a key cannot change environment", async () => {
  const f = await fixture();
  await f.t.run((ctx) =>
    reserveUsage(ctx, f.scope.organizationId, "production", "bytes", "file", 30),
  );
  await f.t.run((ctx) => commitUsage(ctx, f.scope.organizationId, "bytes", "file", 12));
  expect(await f.total("bytes", "2026-09", "production")).toMatchObject({
    committed: 12,
    reserved: 0,
  });
  expect(await f.total("bytes")).toBeNull();
  await expect(
    f.t.run((ctx) => reserveUsage(ctx, f.scope.organizationId, "sandbox", "bytes", "file", 30)),
  ).rejects.toThrow("OPERATION_CONFLICT");
});
