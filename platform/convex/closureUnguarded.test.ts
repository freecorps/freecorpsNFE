import { beforeEach, afterEach, describe, it, expect, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Id, TableNames } from "./_generated/dataModel";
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

  it("o da Freecorps pelo operador fica sem guarda e mantém 30 dias; um instante antes, segue no D01", async () => {
    vi.setSystemTime(UNGUARDED_CLOSURE_FROM - DAY);
    const d01 = await fixture();
    vi.setSystemTime(UNGUARDED_CLOSURE_FROM - 1);
    await d01.t.mutation(internal.organizationClosure.closeByOperator, {
      organizationId: d01.scope.organizationId,
      ...operatorArgs,
    });
    const guarded = (await closureOf(d01))!;
    expect(guarded.withoutGuard).toBeUndefined();
    expect(guarded.exportUntil).toBe(UNGUARDED_CLOSURE_FROM - 1 + EXPORT_WINDOW);

    vi.setSystemTime(UNGUARDED_CLOSURE_FROM - DAY);
    const f = await fixture();
    vi.setSystemTime(UNGUARDED_CLOSURE_FROM);
    const closed = await f.t.mutation(internal.organizationClosure.closeByOperator, {
      organizationId: f.scope.organizationId,
      ...operatorArgs,
    });
    expect(closed).toMatchObject({ exportUntil: UNGUARDED_CLOSURE_FROM + EXPORT_WINDOW });
    expect(await closureOf(f)).toMatchObject({
      requestedBy: "operator:operacao-sintetica",
      exportUntil: UNGUARDED_CLOSURE_FROM + EXPORT_WINDOW,
      withoutGuard: true,
    });
  });

  it("o da organização só com Sandbox fica sem guarda, mantém 30 dias e perde também o que a decisão de 27/10/2026 já tirava", async () => {
    vi.setSystemTime(UNGUARDED_CLOSURE_FROM - 1_000);
    const f = await fixture(),
      owner = await actor(f);
    await seedGuarded(f, "sandbox");
    const before = await snapshot(f);
    const closure = await ownerClose(f, owner, UNGUARDED_CLOSURE_FROM);
    expect(closure).toMatchObject({
      exportUntil: UNGUARDED_CLOSURE_FROM + EXPORT_WINDOW,
      withoutGuard: true,
    });
    await at(f, closure.exportUntil + 1);
    await settleNow(f);
    expect((await closureOf(f))!).toMatchObject({ state: "purged", sandboxOnly: true });
    // The wider Sandbox set leaves, as under D01: only plans, payments and capacity stay.
    expect(survivors(before, await snapshot(f))).toEqual(own(before));
  });

  it("o aviso de Sandbox vencido encerra sem guarda e com 30 dias", async () => {
    // Idle since well before the notice, given 30 days before the terms 1.5.
    vi.setSystemTime(UNGUARDED_CLOSURE_FROM - 200 * DAY);
    vi.stubEnv("FNFE_COLD_ARCHIVE", "enabled");
    const f = await fixture();
    vi.setSystemTime(UNGUARDED_CLOSURE_FROM - 30 * DAY);
    const noticeId = await f.t.mutation(internal.sandboxClosure.notice, {
      organizationId: f.scope.organizationId,
      key: "sandbox-notice-499",
    });
    vi.setSystemTime(UNGUARDED_CLOSURE_FROM);
    const closed = await f.t.mutation(internal.sandboxClosure.close, { noticeId, version: 1 });
    expect(closed.state).toBe("closed");
    expect(await closureOf(f)).toMatchObject({
      requestedBy: "freecorps:sandbox-inactive",
      exportUntil: UNGUARDED_CLOSURE_FROM + EXPORT_WINDOW,
      withoutGuard: true,
    });
  });

  it("sem guarda, uma organização com run de arquivo frio não perde as linhas quentes antes do prazo", async () => {
    vi.setSystemTime(UNGUARDED_CLOSURE_FROM);
    const { f, owner } = await productionOrganization();
    // A run left from the open-organization custody of ADR 0009.
    await f.t.run((ctx) =>
      ctx.db.insert("coldArchiveRuns", {
        organizationId: f.scope.organizationId,
        key: "synthetic-unguarded-run",
        reason: "free_inactive",
        state: "archived",
        version: 4,
        noticeAt: Date.now() - 40 * DAY,
        eligibleAt: Date.now() - 10 * DAY,
        retainUntil: Date.now() + 365 * 4 * DAY,
        createdAt: Date.now() - 40 * DAY,
        updatedAt: Date.now(),
        phase: 0,
        cursor: null,
        rows: 0,
        files: 0,
        bytes: 0,
        digest: "",
        manifest: "{}",
        manifestSha256: "0".repeat(64),
      }),
    );
    const closure = await ownerClose(f, owner);
    expect(closure.withoutGuard).toBe(true);
    const before = await snapshot(f);
    await at(f, closure.exportUntil + 1);
    await settleNow(f);
    expect((await closureOf(f))!).toMatchObject({ state: "purged", sandboxOnly: false });
    const purged = (await closureOf(f))!;
    expect(await f.t.mutation(internal.fiscalGuard.early, { closureId: purged._id })).toEqual({
      done: true,
      removed: 0,
    });
    expect(fiscal(survivors(before, await snapshot(f)))).toEqual(present(before, "fiscal"));
  });

  it("restore: reapply devolve a janela do registro e recusa uma fora dos 30 dias", async () => {
    vi.setSystemTime(UNGUARDED_CLOSURE_FROM);
    const f = await fixture();
    const organizationId = f.scope.organizationId;
    const requestedAt = UNGUARDED_CLOSURE_FROM - DAY;
    const reapply = (exportUntil?: number) =>
      f.t.mutation(internal.organizationClosure.reapply, {
        organizationId,
        requestedAt,
        withoutGuard: true,
        ...(exportUntil === undefined ? {} : { exportUntil }),
      });
    await expect(reapply(requestedAt - 1)).rejects.toThrow("CLOSURE_EXPORT_UNTIL_INVALID");
    await expect(reapply(requestedAt + EXPORT_WINDOW + 1)).rejects.toThrow(
      "CLOSURE_EXPORT_UNTIL_INVALID",
    );
    expect(await reapply(requestedAt + EXPORT_WINDOW)).toBe("closing");
    expect(await closureOf(f)).toMatchObject({
      requestedAt,
      exportUntil: requestedAt + EXPORT_WINDOW,
      withoutGuard: true,
    });
    // Repeating it changes nothing.
    expect(await reapply(requestedAt + EXPORT_WINDOW)).toBe("closing");
    expect((await closureOf(f))!.exportUntil).toBe(requestedAt + EXPORT_WINDOW);
  });

  it("restore: uma decisão D01 anterior a um encerramento local sem guarda leva a data dela e a janela de 30 dias", async () => {
    vi.setSystemTime(UNGUARDED_CLOSURE_FROM + DAY - 1_000);
    const f = await fixture(),
      owner = await actor(f);
    const local = await ownerClose(f, owner, UNGUARDED_CLOSURE_FROM + DAY);
    expect(local).toMatchObject({ exportUntil: UNGUARDED_CLOSURE_FROM + DAY + EXPORT_WINDOW });
    const requestedAt = UNGUARDED_CLOSURE_FROM - DAY;
    expect(
      await f.t.mutation(internal.organizationClosure.reapply, {
        organizationId: f.scope.organizationId,
        requestedAt,
      }),
    ).toBe("closing");
    // The earlier request wins its date and its own window; the guard stays off.
    expect(await closureOf(f)).toMatchObject({
      requestedAt,
      exportUntil: requestedAt + EXPORT_WINDOW,
      withoutGuard: true,
    });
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

  it("em lotes, marca o encerrado ainda na janela sem encurtá-la e deixa de fora o arquivo frio e a guarda vencida", async () => {
    const f = await fixture();
    const requestedAt = UNGUARDED_CLOSURE_FROM - 10 * DAY;
    const ids = await f.t.run(async (ctx) => {
      const template = (await ctx.db.get("organizations", f.scope.organizationId))!;
      const { _id, _creationTime, ...org } = template;
      const make = async (n: number) =>
        ctx.db.insert("organizations", { ...org, slug: `legado-${n}`, name: `Legado ${n}` });
      const closing: Id<"organizationClosures">[] = [];
      for (let n = 0; n < 55; n++)
        closing.push(
          await ctx.db.insert("organizationClosures", {
            organizationId: await make(n),
            state: "closing",
            requestedAt,
            requestedBy: "member:synthetic",
            exportUntil: requestedAt + EXPORT_WINDOW,
            purgeBy: requestedAt + EXPORT_WINDOW + PURGE_WINDOW,
            generation: 1,
            revoked: true,
            removed: 0,
          }),
        );
      const expiredOrg = await make(100);
      await ctx.db.insert("organizationClosures", {
        organizationId: expiredOrg,
        state: "purged",
        requestedAt: 0,
        exportUntil: EXPORT_WINDOW,
        purgeBy: EXPORT_WINDOW + PURGE_WINDOW,
        generation: 1,
        expiredAt: 1,
      });
      const archivedOrg = await make(101);
      await ctx.db.insert("organizationClosures", {
        organizationId: archivedOrg,
        state: "purged",
        requestedAt: requestedAt - 400 * DAY,
        exportUntil: requestedAt - 370 * DAY,
        purgeBy: requestedAt - 363 * DAY,
        generation: 1,
        purgedAt: requestedAt - 370 * DAY,
      });
      await ctx.db.insert("coldArchiveRuns", {
        organizationId: archivedOrg,
        key: "synthetic-legacy-run",
        reason: "closed",
        state: "archived",
        version: 4,
        noticeAt: requestedAt - 360 * DAY,
        eligibleAt: requestedAt - 360 * DAY,
        retainUntil: requestedAt + 365 * 4 * DAY,
        createdAt: requestedAt - 360 * DAY,
        updatedAt: requestedAt - 300 * DAY,
        phase: 0,
        cursor: null,
        rows: 0,
        files: 0,
        bytes: 0,
        digest: "",
        manifest: "{}",
        manifestSha256: "0".repeat(64),
      });
      return closing;
    });
    vi.setSystemTime(UNGUARDED_CLOSURE_FROM);
    expect(await summary(f)).toMatchObject({
      pending: { closing: 55, purging: 0, purged: 0 },
      expired: 1,
      archived: 1,
      exportUntil: { first: requestedAt + EXPORT_WINDOW, last: requestedAt + EXPORT_WINDOW },
    });
    const first = await unguard(f);
    expect(first.isDone).toBe(false);
    await settleNow(f);
    const rows = await f.t.run((ctx) => ctx.db.query("organizationClosures").collect());
    const marked = rows.filter((row) => row.withoutGuard);
    expect(marked.map((row) => row._id).sort()).toEqual([...ids].sort());
    // The window stays: the export is still open until its own end.
    for (const row of marked) expect(row.exportUntil).toBe(requestedAt + EXPORT_WINDOW);
    expect(await summary(f)).toMatchObject({
      pending: { closing: 0, purging: 0, purged: 0 },
      unguarded: 55,
      expired: 1,
      archived: 1,
    });
  });
});

/** Ids of `before` that `after` no longer has, whatever the table. */
function missing(before: Record<string, string[]>, after: Record<string, string[]>) {
  const kept = new Set(Object.values(after).flat());
  return Object.values(before)
    .flat()
    .filter((id) => !kept.has(id));
}
