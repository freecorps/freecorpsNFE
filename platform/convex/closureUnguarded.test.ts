import { beforeEach, afterEach, describe, it, expect, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { TableNames } from "./_generated/dataModel";
import { EXPORT_WINDOW, PURGE_WINDOW } from "./lib/organizationClosure";
import { retentionClass } from "./lib/retentionClasses";
import { UNGUARDED_CLOSURE_FROM } from "./lib/unguardedClosure";
import { actor } from "../../tests/helpers/export-fixture";
import {
  DAY,
  fixture,
  type Fixture,
  settleNow,
  at,
  code,
  slug,
  closureOf,
  seedGuarded,
  production,
  snapshot,
  survivors,
  twin,
  own,
} from "../../tests/helpers/closure";

/**
 * #499: from the terms of use 1.5 on, the owner's, the operator's and the Sandbox closure keep
 * their 30 days to export and then lose the fiscal documents, with no D01 guard; the closures
 * requested before lose them through `legacyClosures:unguard`, run only by the operator.
 */
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(UNGUARDED_CLOSURE_FROM - 60 * DAY);
  for (const [key, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5203",
    CONVEX_SITE_URL: "http://127.0.0.1:3265",
    BETTER_AUTH_SECRET: "synthetic-closure-secret",
  }))
    vi.stubEnv(key, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const classOf = (table: string) => retentionClass[table as TableNames];
const fiscal = (tables: string[]) => tables.filter((table) => classOf(table) === "fiscal");
/** Tables of `before` with a row of the class, the ones a purge may leave behind. */
const present = (before: Record<string, string[]>, kind: string) =>
  Object.keys(before)
    .filter((table) => classOf(table) === kind && before[table]!.length)
    .sort();
const operatorArgs = { actor: "operacao-sintetica", reason: "Vai do mantenedor na issue #499" };

/** An organization with Production data of every guarded class, and its owner. */
async function productionOrganization() {
  const f = await fixture(),
    owner = await actor(f);
  await seedGuarded(f, "production");
  await production(f);
  return { f, owner };
}
/**
 * The owner closes at `requestedAt`, by default 1 ms after now. convex-test pins a transaction's time at or after the last
 * commit, and the setup's commits on a frozen clock leave it 1 ms ahead, so the setup runs earlier
 * and the request gets its own instant.
 */
async function ownerClose(
  f: Fixture,
  owner: Awaited<ReturnType<typeof actor>>,
  requestedAt = Date.now() + 1,
) {
  const confirmation = await slug(f);
  vi.setSystemTime(requestedAt);
  await owner.client.mutation(api.organizationClosure.close, {
    organizationId: f.scope.organizationId,
    confirmation,
  });
  await settleNow(f);
  return (await closureOf(f))!;
}

describe("Encerramento a partir de 08/01/2027", () => {
  it("o do owner fica sem guarda e mantém 30 dias; um instante antes, segue no D01", async () => {
    vi.setSystemTime(UNGUARDED_CLOSURE_FROM - 1_000);
    const d01 = await productionOrganization();
    const guarded = await ownerClose(d01.f, d01.owner, UNGUARDED_CLOSURE_FROM - 1);
    expect(guarded.requestedAt).toBe(UNGUARDED_CLOSURE_FROM - 1);
    expect(guarded.withoutGuard).toBeUndefined();
    expect(guarded.exportUntil).toBe(guarded.requestedAt + EXPORT_WINDOW);
    const keptBefore = await snapshot(d01.f);
    await at(d01.f, guarded.exportUntil + 1);
    expect((await closureOf(d01.f))!.state).toBe("purged");
    // D01 keeps the fiscal documents to the guard's deadline.
    expect(fiscal(survivors(keptBefore, await snapshot(d01.f)))).toEqual(
      present(keptBefore, "fiscal"),
    );

    vi.setSystemTime(UNGUARDED_CLOSURE_FROM - 1_000);
    const { f, owner } = await productionOrganization();
    const closure = await ownerClose(f, owner, UNGUARDED_CLOSURE_FROM);
    expect(closure).toMatchObject({
      state: "closing",
      requestedAt: UNGUARDED_CLOSURE_FROM,
      exportUntil: UNGUARDED_CLOSURE_FROM + EXPORT_WINDOW,
      purgeBy: UNGUARDED_CLOSURE_FROM + EXPORT_WINDOW + PURGE_WINDOW,
      withoutGuard: true,
    });
    const before = await snapshot(f);
    expect(present(before, "fiscal")).toEqual(
      expect.arrayContaining(["fiscalDocuments", "documentVersions", "imports", "operations"]),
    );
    const other = await twin(f);
    // The 30 days to export keep everything: a purge run before their end only waits again.
    vi.setSystemTime(closure.exportUntil - 1);
    await f.t.mutation(internal.organizationClosure.purge, {
      closureId: closure._id,
      generation: (await closureOf(f))!.generation,
    });
    expect((await closureOf(f))!.state).toBe("closing");
    expect(missing(before, await snapshot(f))).toEqual([]);
    // Then the purge and the fiscal class go; the commercial class stays to the deadline.
    await at(f, closure.exportUntil + 1);
    expect((await closureOf(f))!).toMatchObject({ state: "purged", withoutGuard: true });
    await settleNow(f);
    const after = await snapshot(f);
    const left = survivors(before, after);
    expect(fiscal(left)).toEqual([]);
    expect(left).toEqual(
      expect.arrayContaining(["operationReceipts", "usageTotals", ...own(before)]),
    );
    // Another organization keeps its tree.
    expect(missing({ other: [...other.ids, other.storageId] }, after)).toEqual([]);
  });
});

describe("Expurgo dos encerrados sob D01", () => {
  const unguard = (f: Fixture, args: Partial<typeof operatorArgs> = {}) =>
    f.t.mutation(internal.legacyClosures.unguard, { ...operatorArgs, ...args, cursor: null });
  const summary = (f: Fixture) =>
    f.t.query(internal.legacyClosures.summary, {
      paginationOpts: { numItems: 100, cursor: null },
    });

  it("só roda depois de 08/01/2027, tira os documentos fiscais do encerrado e repetir não muda nada", async () => {
    const { f, owner } = await productionOrganization();
    const closure = await ownerClose(f, owner);
    await at(f, closure.exportUntil + 1);
    const purged = (await closureOf(f))!;
    expect(purged).toMatchObject({ state: "purged" });
    expect(purged.withoutGuard).toBeUndefined();
    const before = await snapshot(f);
    // An open organization with its own document tree.
    const other = await twin(f);

    await expect(unguard(f)).rejects.toThrow("LEGACY_UNGUARD_NOT_IN_EFFECT");
    vi.setSystemTime(UNGUARDED_CLOSURE_FROM);
    expect(await code(unguard(f, { actor: "a@b.invalid" }))).toBe("INVALID_REQUEST");
    expect(await code(unguard(f, { reason: "curto" }))).toBe("INVALID_REQUEST");
    expect(await summary(f)).toMatchObject({
      pending: { closing: 0, purging: 0, purged: 1 },
      held: 0,
      unguarded: 0,
      expired: 0,
      archived: 0,
      exportUntil: null,
      isDone: true,
    });

    expect(await unguard(f)).toEqual({
      unguarded: 1,
      skipped: { unguarded: 0, expired: 0, archived: 0 },
      isDone: true,
    });
    await settleNow(f);
    const after = await snapshot(f);
    const left = survivors(before, after);
    expect(fiscal(left)).toEqual([]);
    expect(left).toEqual(expect.arrayContaining(["operationReceipts", "usageTotals"]));
    expect((await closureOf(f))!).toMatchObject({ withoutGuard: true });
    expect((await closureOf(f))!.expiredAt).toBeUndefined();
    expect(missing({ other: [...other.ids, other.storageId] }, after)).toEqual([]);

    // Again: nothing new.
    expect(await unguard(f)).toEqual({
      unguarded: 0,
      skipped: { unguarded: 1, expired: 0, archived: 0 },
      isDone: true,
    });
    await settleNow(f);
    expect(await snapshot(f)).toEqual(after);
    expect(await summary(f)).toMatchObject({
      pending: { closing: 0, purging: 0, purged: 0 },
      unguarded: 1,
    });
  });

  it("uma retenção legal ativa segura o expurgo", async () => {
    const { f, owner } = await productionOrganization();
    const closure = await ownerClose(f, owner);
    await at(f, closure.exportUntil + 1);
    await f.t.run((ctx) =>
      ctx.db.insert("retentionHolds", {
        organizationId: f.scope.organizationId,
        reference: "synthetic-hold-499",
        responsible: "synthetic",
        reviewAt: UNGUARDED_CLOSURE_FROM + 90 * DAY,
        createdAt: Date.now(),
      }),
    );
    const before = await snapshot(f);
    vi.setSystemTime(UNGUARDED_CLOSURE_FROM);
    expect((await summary(f)).held).toBe(1);
    expect((await unguard(f)).unguarded).toBe(1);
    await settleNow(f);
    expect(fiscal(survivors(before, await snapshot(f)))).toEqual(present(before, "fiscal"));
    // Released, the next check of the guard removes them.
    await f.t.mutation(internal.fiscalGuard.release, {
      organizationId: f.scope.organizationId,
      reference: "synthetic-hold-499",
    });
    const armed = (await closureOf(f))!;
    await f.t.mutation(internal.fiscalGuard.expire, {
      closureId: armed._id,
      generation: armed.generation,
    });
    await settleNow(f);
    expect(fiscal(survivors(before, await snapshot(f)))).toEqual([]);
  });
});

/** Ids of `before` that `after` no longer has, whatever the table. */
function missing(before: Record<string, string[]>, after: Record<string, string[]>) {
  const kept = new Set(Object.values(after).flat());
  return Object.values(before)
    .flat()
    .filter((id) => !kept.has(id));
}
