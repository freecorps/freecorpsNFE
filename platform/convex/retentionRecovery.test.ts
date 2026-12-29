import { expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import type { Id, TableNames } from "./_generated/dataModel";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { ERROR_RETENTION } from "./lib/platformErrorReport";
import { platformTest, usePlatformEnvironment } from "../../tests/helpers/platform";

/**
 * #1365: a snapshot brings the rows and none of their scheduled functions. The rows here are
 * inserted without jobs, as a restore leaves them.
 */
const NOW = Date.UTC(2026, 11, 1, 12);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
usePlatformEnvironment({
  siteUrl: "http://localhost:5212",
  convexSiteUrl: "http://127.0.0.1:3272",
  secret: "synthetic-retention-recovery",
  now: NOW,
});

async function restored() {
  const t = platformTest();
  const { organizationId, companyId, projectId } = await t.mutation(
    internal.testing.operationProof.prepare,
    { keyHash: await hashApiKey(`fnfe_${"r".repeat(43)}`), suffix: crypto.randomUUID() },
  );
  type Progress = { phase: number; cursor: string | null } | null;
  /** Phases with a deadline without a job. */
  const missing = async () => {
    const found: Record<string, number> = {};
    let next: Progress = { phase: 0, cursor: null };
    while (next) {
      const page: { phase: string; missing: number; next: Progress } = await t.query(
        internal.retentionRecovery.inspect,
        next,
      );
      if (page.missing) found[page.phase] = (found[page.phase] ?? 0) + page.missing;
      next = page.next;
    }
    return found;
  };
  /** Runs what is due now or within the next `ms`, and what that schedules for the same time. */
  const settle = async (ms = 0) => {
    vi.advanceTimersByTime(ms);
    for (let i = 0; i < 30; i++) {
      vi.advanceTimersByTime(1);
      await t.finishInProgressScheduledFunctions();
      await t.finishInProgressScheduledFunctions();
    }
  };
  const recover = async () => {
    await t.mutation(internal.retentionRecovery.recover, { phase: 0, cursor: null });
    await settle();
  };
  const jobs = () =>
    t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect())
        .filter((job) => job.state.kind === "pending")
        .map((job) => job.name),
    );
  const rows = <T extends TableNames>(table: T) => t.run((ctx) => ctx.db.query(table).collect());
  const scope = { organizationId, companyId };
  return { t, scope, projectId, missing, settle, recover, jobs, rows };
}

it("depois de um restore, rearma o vencimento dos certificados e encerra o que venceu entre o backup e o restore", async () => {
  const f = await restored();
  const membershipId = (await f.rows("memberships"))[0]!._id;
  const insert = (
    version: number,
    state: "active" | "validating" | "replaced" | "expired",
    notAfter?: number,
    sealed = false,
  ) =>
    f.t.run((ctx) =>
      ctx.db.insert("certificates", {
        ...f.scope,
        version,
        state,
        uploaderId: "synthetic-restore",
        membershipId,
        membershipVersion: 1,
        envelopeRevision: 0,
        createdAt: NOW - DAY,
        updatedAt: NOW - DAY,
        ...(sealed
          ? {
              envelope: {
                format: 1 as const,
                keyVersion: "v1",
                wrappedKey: new ArrayBuffer(1),
                pfx: new ArrayBuffer(1),
                password: new ArrayBuffer(1),
              },
            }
          : {}),
        ...(notAfter
          ? {
              metadata: {
                fingerprint: "0".repeat(64),
                subject: "CN=Sintético",
                cnpj: "00000000000191",
                notBefore: NOW - 300 * DAY,
                notAfter,
              },
            }
          : {}),
      }),
    );
  const replaced = await insert(1, "replaced", NOW - HOUR);
  const expired = await insert(2, "active", NOW - HOUR);
  const valid = await insert(3, "active", NOW + 5 * DAY);
  const uploading = await insert(4, "validating");
  // #1502: the envelopes the backup brings back of certificates past their validity, and the one
  // of a replaced certificate that still has some.
  const replacedSealed = await insert(5, "replaced", NOW - HOUR, true);
  const expiredSealed = await insert(6, "expired", NOW - HOUR, true);
  const replacedValid = await insert(7, "replaced", NOW + 5 * DAY, true);
  const envelopes = async () =>
    (await f.rows("certificates")).filter((cert) => cert.envelope).map((cert) => cert._id);
  await f.t.run((ctx) =>
    ctx.db.insert("certificateHeads", {
      ...f.scope,
      nextVersion: 8,
      latestId: uploading,
      activeId: expired,
    }),
  );
  const states = async () =>
    Object.fromEntries((await f.rows("certificates")).map((cert) => [cert._id, cert.state]));

  expect(await f.missing()).toMatchObject({ certificates: 6 });
  await f.recover();
  // Only this phase: fake timers clamp the audit's 365-day job and run it at once.
  expect(await f.missing()).not.toHaveProperty("certificates");
  expect(await states()).toEqual({
    [replaced]: "replaced",
    [expired]: "expired",
    [valid]: "active",
    [uploading]: "rejected",
    [replacedSealed]: "replaced",
    [expiredSealed]: "expired",
    [replacedValid]: "replaced",
  });
  expect(await envelopes()).toEqual([replacedValid]);
  expect((await f.rows("certificateHeads"))[0]!.activeId).toBeUndefined();

  // Again: nothing to schedule, and no second audit of the expiry.
  const expiries = async () => (await f.jobs()).filter((name) => name.startsWith("certificates:"));
  expect(await expiries()).toEqual(["certificates:expire", "certificates:expire"]);
  await f.recover();
  expect(await expiries()).toEqual(["certificates:expire", "certificates:expire"]);
  await f.settle(5 * DAY);
  expect((await states())[valid]).toBe("expired");
  expect(await envelopes()).toEqual([]);
  const results = (await f.rows("certificateAudit"))
    .filter((row) => row.action === "expiration")
    .map((row) => row.result);
  expect(results.filter((result) => result === "expired")).toHaveLength(2);
  expect(results.filter((result) => result === "envelope_removed")).toHaveLength(3);
});

it("depois de um restore, rearma o segredo anterior do webhook, os erros da plataforma, as consultas e os tíquetes", async () => {
  const f = await restored();
  const membershipId = (await f.rows("memberships"))[0]!._id;
  const ids = await f.t.run(async (ctx) => {
    const endpoint = {
      ...f.scope,
      projectId: f.projectId,
      environment: "sandbox" as const,
      name: "Destino sintético",
      url: "https://receiver.development.invalid",
      events: [],
      active: true,
      version: 2,
      secretVersion: 2,
      secret: "cifra-nova",
      projectEpoch: 0,
      grantEpoch: 0,
      createdAt: NOW,
      updatedAt: NOW,
    };
    const error = {
      channel: "server" as const,
      source: "convex" as const,
      kind: "Synthetic",
      where: "synthetic:run",
      count: 1,
      firstAt: NOW - 40 * DAY,
      delivery: "sent" as const,
    };
    const lookup = {
      organizationId: f.scope.organizationId,
      cnpj: "11222333000181",
      actorUserId: "synthetic-restore",
      environment: "sandbox" as const,
      quotaExceeded: false,
      createdAt: NOW - DAY,
    };
    const exportId = await ctx.db.insert("documentExports", {
      organizationId: f.scope.organizationId,
      environment: "sandbox",
      selection: { kind: "organization" },
      actor: "synthetic-restore",
      key: "synthetic-restore",
      state: "succeeded",
      checkpoint: "",
      sequence: 1,
      bytes: 9,
      createdAt: NOW,
      expiresAt: NOW + 5 * DAY,
    });
    const partId = await ctx.db.insert("exportParts", {
      exportId,
      sequence: 0,
      storageId: await ctx.storage.store(new Blob(["synthetic"])),
      sha256: "0".repeat(64),
      size: 9,
    });
    await ctx.db.insert("webhookEndpoints", endpoint);
    await ctx.db.insert("documentDownloads", {
      ...f.scope,
      projectId: f.projectId,
      environment: "sandbox",
      // The deadline never reads the artifact.
      artifactId: "0000000000000099999documentArtifacts" as Id<"documentArtifacts">,
      tokenHash: "synthetic",
      membershipId,
      accessVersion: "1",
      projectEpoch: 0,
      grantEpoch: 0,
      expiresAt: NOW - HOUR,
    });
    await ctx.db.insert("exportTickets", {
      exportId,
      partId,
      tokenHash: "synthetic",
      expiresAt: NOW - HOUR,
    });
    return {
      rotated: await ctx.db.insert("webhookEndpoints", {
        ...endpoint,
        previousSecret: "cifra-antiga",
        previousVersion: 1,
        previousUntil: NOW - HOUR,
      }),
      oldError: await ctx.db.insert("platformErrors", {
        ...error,
        fingerprint: "a".repeat(64),
        lastAt: NOW - ERROR_RETENTION,
      }),
      recentError: await ctx.db.insert("platformErrors", {
        ...error,
        fingerprint: "b".repeat(64),
        lastAt: NOW - ERROR_RETENTION + 2 * DAY,
      }),
      oldLookup: await ctx.db.insert("registryLookups", { ...lookup, key: "a", expiresAt: NOW }),
      lookup: await ctx.db.insert("registryLookups", {
        ...lookup,
        key: "b",
        expiresAt: NOW + 2 * HOUR,
      }),
    };
  });
  expect(await f.missing()).toMatchObject({
    webhookSecrets: 1,
    platformErrors: 2,
    registryLookups: 2,
    documentDownloads: 1,
    exportTickets: 1,
  });
  await f.recover();
  expect(await f.missing()).toEqual({});
  const rotated = (await f.t.run((ctx) => ctx.db.get("webhookEndpoints", ids.rotated)))!;
  expect(rotated).toMatchObject({ secret: "cifra-nova", secretVersion: 2 });
  expect(rotated.previousSecret).toBeUndefined();
  expect((await f.rows("platformErrors")).map((row) => row._id)).toEqual([ids.recentError]);
  expect((await f.rows("registryLookups")).map((row) => row._id)).toEqual([ids.lookup]);
  expect(await f.rows("documentDownloads")).toEqual([]);
  expect(await f.rows("exportTickets")).toEqual([]);
  const before = await f.jobs();
  await f.recover();
  expect(await f.jobs()).toEqual(before);
});

it("depois de um restore, rearma a reserva da importação não concluída e não toca na aceita", async () => {
  const f = await restored();
  const ids = await f.t.run(async (ctx) => {
    const batch = (key: string) =>
      ctx.db.insert("imports", {
        ...f.scope,
        projectId: f.projectId,
        environment: "sandbox",
        key,
        requestHash: key,
        createdAt: NOW - DAY,
      });
    const file = (
      importId: Id<"imports">,
      state: "reserved" | "uploaded" | "accepted" | "expired",
      expiresAt: number,
      storageId?: Id<"_storage">,
    ) =>
      ctx.db.insert("importFiles", {
        importId,
        position: 0,
        name: "sintetico.xml",
        size: 9,
        sha256: "0".repeat(64),
        state,
        expiresAt,
        ...(storageId ? { storageId } : {}),
      });
    const blob = () => ctx.storage.store(new Blob(["synthetic"]));
    const [sent, kept] = [await blob(), await blob()];
    const past = await batch("vencida");
    const ahead = await batch("no-prazo");
    return {
      sent,
      kept,
      reserved: await file(past, "reserved", NOW - HOUR),
      uploaded: await file(past, "uploaded", NOW - HOUR, sent),
      accepted: await file(past, "accepted", NOW - HOUR, kept),
      ahead: await file(ahead, "reserved", NOW + HOUR),
      expired: await file(ahead, "expired", NOW - HOUR),
    };
  });
  const states = async () =>
    Object.fromEntries((await f.rows("importFiles")).map((file) => [file._id, file.state]));
  expect(await f.missing()).toMatchObject({ imports: 3 });
  await f.recover();
  expect(await f.missing()).not.toHaveProperty("imports");
  const kept = { [ids.accepted]: "accepted", [ids.expired]: "expired" };
  const released = { [ids.reserved]: "expired", [ids.uploaded]: "expired" };
  expect(await states()).toEqual({ ...kept, ...released, [ids.ahead]: "reserved" });
  const stored = (id: Id<"_storage">) => f.t.run((ctx) => ctx.db.system.get("_storage", id));
  expect(await stored(ids.sent)).toBeNull();
  expect(await stored(ids.kept)).not.toBeNull();
  await f.recover();
  expect((await f.jobs()).filter((name) => name === "imports:expire")).toHaveLength(1);
  await f.settle(HOUR);
  expect(await states()).toEqual({ ...kept, ...released, [ids.ahead]: "expired" });
});
