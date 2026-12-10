import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { denialCode, requireMembership } from "./lib/organizationAccess";
import { companyGrant, platformTest, signedIn, stubBuildSha } from "../../tests/helpers/platform";
import { transactionLedger } from "../../tests/helpers/transactionLedger";

/**
 * #570: each function reads the caller's session, user and membership once. The console keeps
 * `operations.get` subscribed while an operation runs and `deployment.environments` mounted in
 * the shell, so every repeated read is paid on every re-execution.
 */
stubBuildSha("a".repeat(40));
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 10, 12));
  vi.spyOn(console, "info").mockImplementation(() => {});
  for (const [k, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5203",
    CONVEX_SITE_URL: "http://127.0.0.1:3263",
    BETTER_AUTH_SECRET: "synthetic-member-reads-secret",
  }))
    vi.stubEnv(k, value);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function scope(role: "owner" | "developer" = "owner") {
  const t = platformTest();
  const keyHash = await hashApiKey(`fnfe_${"c".repeat(43)}`);
  const scope = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash,
    suffix: crypto.randomUUID(),
  });
  const { user, client } = await signedIn(t);
  const { membershipId, operationId } = await t.run(async (ctx) => {
    const member = (await ctx.db
      .query("memberships")
      .withIndex("by_organizationId_and_state", (q) =>
        q.eq("organizationId", scope.organizationId).eq("state", "active"),
      )
      .first())!;
    await ctx.db.patch("memberships", member._id, { authUserId: user._id, role });
    const now = Date.now();
    const operationId = await ctx.db.insert("operations", {
      organizationId: scope.organizationId,
      projectId: scope.projectId,
      companyId: scope.companyId,
      environment: "sandbox",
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
      nextAttemptAt: now,
      backoffMs: 0,
      jitterMs: 0,
      uncertain: false,
      createdAt: now,
      updatedAt: now,
    });
    return { membershipId: member._id, operationId };
  });
  // A developer reaches the operation through the project it created and the company grant.
  if (role === "developer")
    await companyGrant(t, {
      organizationId: scope.organizationId,
      companyId: scope.companyId,
      membershipId,
    });
  return { t, client, scope, userId: user._id as string, membershipId, operationId };
}

/** How many times one query reads the caller's user and membership documents. */
async function reads(
  s: Awaited<ReturnType<typeof scope>>,
  run: () => Promise<unknown>,
  name: string,
) {
  const ledger = transactionLedger();
  let transactions;
  try {
    await run();
    transactions = await ledger.finish(s.t);
  } finally {
    ledger.stop();
  }
  const tx = transactions.filter((tx) => tx.functions[0] === name);
  expect(tx).toHaveLength(1);
  const ids = tx[0]!.reads;
  return {
    user: ids.filter((id) => id === s.userId).length,
    membership: ids.filter((id) => id === (s.membershipId as Id<"memberships">)).length,
  };
}

const once = { user: 1, membership: 1 };

it("operations.get lê o usuário e o vínculo uma vez, para membro e para developer (#570)", async () => {
  for (const role of ["owner", "developer"] as const) {
    const s = await scope(role);
    expect(
      await reads(
        s,
        () => s.client.query(api.operations.get, { operationId: s.operationId }),
        "operations:get",
      ),
      role,
    ).toEqual(once);
  }
});

it("observability.operation lê o usuário e o vínculo uma vez (#570)", async () => {
  const s = await scope();
  expect(
    await reads(
      s,
      () =>
        s.client.query(api.observability.operation, {
          organizationId: s.scope.organizationId,
          operationId: s.operationId,
        }),
      "observability:operation",
    ),
  ).toEqual(once);
});

it("documents.canProcess lê o usuário e o vínculo uma vez (#570)", async () => {
  const s = await scope();
  const result = { value: null as boolean | null };
  expect(
    await reads(
      s,
      async () => {
        result.value = await s.client.query(api.documents.canProcess, {
          organizationId: s.scope.organizationId,
          companyId: s.scope.companyId,
          environment: "sandbox",
        });
      },
      "documents:canProcess",
    ),
  ).toEqual(once);
  expect(result.value).toBe(true);
});

it("deployment.environments lê o usuário e o vínculo uma vez (#570)", async () => {
  const s = await scope();
  expect(
    await reads(
      s,
      () => s.client.query(api.deployment.environments, { organizationId: s.scope.organizationId }),
      "deployment:environments",
    ),
  ).toEqual(once);
});

it("operations.control lê o usuário e o vínculo uma vez antes de recusar registro de integração (#570)", async () => {
  const s = await scope();
  const result = { code: null as unknown };
  expect(
    await reads(
      s,
      async () => {
        result.code = await s.client
          .mutation(api.operations.control, {
            operationId: s.operationId,
            action: "pause",
            expectedGeneration: 1,
          })
          .then(
            () => null,
            (error: { data?: { code?: string } }) => error.data?.code,
          );
      },
      "operations:control",
    ),
  ).toEqual(once);
  expect(result.code).toBe("INTEGRATION_RECORD");
});

it("um vínculo provado com opções mais fracas não dispensa a checagem pedida (#570)", async () => {
  const s = await scope();
  const outcome = await s.client.run(async (ctx) => {
    const archived = await requireMembership(ctx, s.scope.organizationId, { archived: "allowed" });
    const strict = await requireMembership(ctx, s.scope.organizationId);
    // The membership lapses after both proofs: only a check that runs again sees it.
    await ctx.db.patch("memberships", s.membershipId, { state: "removed" });
    const reused = await requireMembership(ctx, s.scope.organizationId, {}, strict);
    const refused = await requireMembership(ctx, s.scope.organizationId, {}, archived).then(
      () => null,
      (error: unknown) => denialCode(error),
    );
    return { reused: reused === strict, refused };
  });
  expect(outcome).toEqual({ reused: true, refused: "ACCESS_DENIED" });
});
