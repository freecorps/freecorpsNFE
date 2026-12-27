import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { ARCHIVE_DAY, archiveStatus } from "./lib/coldArchiveCore";
import { guardOf } from "./fiscalGuard";
import { FREE_IDLE_FROM, sandboxClosureMail } from "./sandboxClosure";
import {
  person,
  platformTest,
  usePlatformEnvironment,
  type PlatformTest,
} from "../../tests/helpers/platform";

/**
 * ADR 0014, §3: the Free organization idle for 12 months gets a notice, has 60 days to export and,
 * without activity, is closed without the D01 guard; no open organization goes to the cold custody
 * of ADR 0009 any more. The console's reads of fiscal data count as activity (#641).
 * Organizations, people and addresses are synthetic.
 */
usePlatformEnvironment({
  siteUrl: "http://localhost:5197",
  convexSiteUrl: "http://127.0.0.1:3253",
  secret: "synthetic-archive-notice",
  // After the terms of use 1.5 took effect for every organization.
  now: Date.UTC(2027, 1, 1, 12),
});
beforeEach(() => vi.stubEnv("FNFE_COLD_ARCHIVE", "enabled"));

const YEAR = 365 * ARCHIVE_DAY;
/**
 * Moves the frozen clock 1 ms forward and returns it. convex-test pins each transaction's
 * `Date.now()` at or after the last commit, and a commit on a frozen clock advances it 1 ns, so
 * without this step the next transaction would read the previous millisecond plus one.
 */
function tick() {
  vi.setSystemTime(Date.now() + 1);
  return Date.now();
}

/**
 * An open organization idle for `idleDays` (366 by default), with one Production note of its own,
 * on Free unless `plan` says otherwise. The note carries the organization's old date, so it is not
 * activity.
 */
async function organization(
  t: PlatformTest,
  options: {
    idleDays?: number;
    plan?: "free" | "none" | "paid" | "paid_ended";
    sandboxOnly?: boolean;
  } = {},
) {
  const idle = Date.now() - (options.idleDays ?? 366) * ARCHIVE_DAY;
  return t.run(async (ctx) => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const organizationId = await ctx.db.insert("organizations", {
      name: `Parada ${suffix}`,
      slug: `parada-${suffix}`,
      ownerCount: 1,
      memberCount: 1,
      createdAt: idle,
      updatedAt: idle,
    });
    const plan = options.plan ?? "free";
    if (plan !== "none") {
      const paid = plan !== "free";
      await ctx.db.insert("usagePlans", {
        organizationId,
        catalogTier: paid ? "intermediate" : "free",
        name: paid ? "Intermediário" : "Sandbox",
        startsAt: 0,
        endsAt: !paid ? null : plan === "paid" ? Date.now() + 30 * ARCHIVE_DAY : idle,
        limits: { imports: 100, captures: 0, registry: 0, bytes: 1e8, deliveries: 0 },
        concurrency: 1,
        version: 1,
        updatedAt: idle,
      });
    }
    const companyId = await ctx.db.insert("companies", {
      organizationId,
      cnpj: "11222333000181",
      name: "Empresa sintética",
      address: {
        street: "Rua sintética",
        number: "1",
        complement: "",
        district: "Centro",
        city: "Cidade",
        state: "SP",
        postalCode: "01000000",
      },
      kind: "declared",
      declaredBy: "synthetic",
      declaredAt: idle,
      fieldSources: { name: "declared", address: "declared" },
      version: 1,
      createdAt: idle,
      updatedAt: idle,
    });
    await ctx.db.insert("fiscalDocuments", {
      organizationId,
      companyId,
      environment: options.sandboxOnly ? "sandbox" : "production",
      model: "55",
      ...(options.sandboxOnly ? { tpAmb: "2" as const } : {}),
      fiscalKey: "35261011222333000181550010000000011000000010",
      completeness: 1,
      createdAt: idle,
    });
    return organizationId;
  });
}

const notice = (t: PlatformTest, organizationId: Id<"organizations">, key = "free-idle-1") =>
  t.mutation(internal.sandboxClosure.notice, { organizationId, key, kind: "free_idle" });
const row = (t: PlatformTest, noticeId: Id<"sandboxClosureNotices">) =>
  t.run(async (ctx) => (await ctx.db.get("sandboxClosureNotices", noticeId))!);
const closure = (t: PlatformTest, organizationId: Id<"organizations">) =>
  t.run((ctx) =>
    ctx.db
      .query("organizationClosures")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
      .unique(),
  );
const documents = (t: PlatformTest, organizationId: Id<"organizations">) =>
  t.run(async (ctx) =>
    (await ctx.db.query("fiscalDocuments").collect()).filter(
      (document) => document.organizationId === organizationId,
    ),
  );
const mailbox = (t: PlatformTest) =>
  t.run(async (ctx) =>
    (await ctx.db.query("developmentMail").collect())
      .filter((mail) => mail.type === "sandbox-closure-notice")
      .map(({ email, otp }) => ({ email, noticeId: otp }))
      .sort((a, b) => a.email.localeCompare(b.email)),
  );
const email = (t: PlatformTest, membershipId: Id<"memberships">) =>
  t.run(async (ctx) => (await ctx.db.get("memberships", membershipId))!.email.toLowerCase());
/** Runs the jobs due now, step by step, as the closure suite does with fake timers. */
async function drain(t: PlatformTest) {
  for (let i = 0; i < 40; i++) {
    vi.advanceTimersByTime(1);
    await t.finishInProgressScheduledFunctions();
  }
}

describe("Aviso do Sandbox ou sem plano parado com Produção (ADR 0014, §3)", () => {
  it("só depois de 12 meses sem atividade, com 60 dias até o encerramento", async () => {
    const t = platformTest();
    const organizationId = await organization(t, { idleDays: 364 });
    await expect(notice(t, organizationId)).rejects.toThrow("SANDBOX_CLOSURE_ACTIVE");
    vi.advanceTimersByTime(ARCHIVE_DAY);
    const noticeId = await notice(t, organizationId);
    expect(await row(t, noticeId)).toMatchObject({
      kind: "free_idle",
      state: "notice",
      noticeAt: Date.now(),
      closeAt: Date.now() + 60 * ARCHIVE_DAY,
    });
    // The same key returns the same notice; another one is refused while it is pending.
    expect(await notice(t, organizationId)).toBe(noticeId);
    await expect(notice(t, organizationId, "free-idle-2")).rejects.toThrow(
      "SANDBOX_CLOSURE_NOTICE_EXISTS",
    );
    // The key of a Sandbox-only notice is not reused for another kind.
    await expect(
      t.mutation(internal.sandboxClosure.notice, { organizationId, key: "free-idle-1" }),
    ).rejects.toThrow("SANDBOX_CLOSURE_KEY_REUSED");
  });

  it("não existe antes da vigência dos termos 1.5 nem com o gate desligado", async () => {
    const t = platformTest();
    // Time only moves forward: the organization exists before the instant of the refusal.
    vi.setSystemTime(FREE_IDLE_FROM - ARCHIVE_DAY);
    const organizationId = await organization(t, { idleDays: 800 });
    vi.setSystemTime(FREE_IDLE_FROM - 1);
    await expect(notice(t, organizationId)).rejects.toThrow("FREE_IDLE_NOT_IN_EFFECT");
    vi.setSystemTime(FREE_IDLE_FROM);
    vi.stubEnv("FNFE_COLD_ARCHIVE", "disabled");
    await expect(notice(t, organizationId)).rejects.toThrow("ARCHIVE_DISABLED");
    vi.stubEnv("FNFE_COLD_ARCHIVE", "enabled");
    await notice(t, organizationId);
  });

  it("só para o Sandbox ou sem plano com Produção: sem plano entra; pago, vencido, só Sandbox ou encerrada não", async () => {
    const t = platformTest();
    await notice(t, await organization(t, { plan: "none" }), "free-idle-none");
    await expect(
      notice(t, await organization(t, { plan: "paid" }), "free-idle-paid"),
    ).rejects.toThrow("SANDBOX_CLOSURE_PAID_PLAN");
    // A paid plan that ended unpaid follows the delinquency (ADR 0014, §2), not this notice.
    await expect(
      notice(t, await organization(t, { plan: "paid_ended" }), "free-idle-ended"),
    ).rejects.toThrow("SANDBOX_CLOSURE_PAID_PLAN");
    await expect(
      notice(t, await organization(t, { sandboxOnly: true }), "free-idle-sandbox"),
    ).rejects.toThrow("SANDBOX_CLOSURE_SANDBOX_ONLY");
    const closed = await organization(t);
    const owner = await person(t, closed, "owner");
    const { slug } = (await t.run((ctx) => ctx.db.get("organizations", closed)))!;
    await owner.mutation(api.organizationClosure.close, {
      organizationId: closed,
      confirmation: slug,
    });
    await expect(notice(t, closed, "free-idle-closed")).rejects.toThrow("SANDBOX_CLOSURE_CLOSED");
  });

  it("um e-mail por owner ou admin ativo, nunca duas vezes, com o prazo e o apagamento", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    const owner = await person(t, organizationId, "owner");
    const admin = await person(t, organizationId, "admin");
    await person(t, organizationId, "viewer");
    const noticeId = await notice(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const expected = [
      { email: await email(t, owner.membershipId), noticeId },
      { email: await email(t, admin.membershipId), noticeId },
    ].sort((a, b) => a.email.localeCompare(b.email));
    expect(await mailbox(t)).toEqual(expected);
    expect(await notice(t, organizationId)).toBe(noticeId);
    await t.action(internal.sandboxClosure.deliver, { noticeId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await mailbox(t)).toEqual(expected);
    expect((await row(t, noticeId)).noticeMail).toMatchObject({ state: "sent", confirmed: 2 });
  });

  it("o texto diz os 12 meses, os 60 dias, o apagamento sem nova janela e a guarda do cliente", () => {
    const mail = sandboxClosureMail({
      organization: "Parada",
      slug: "parada",
      kind: "free_idle",
      // 26/11/2026 at 23:30 in Brasília.
      closeAt: Date.UTC(2026, 10, 27, 2, 30),
      siteUrl: "https://console.example.invalid/app",
      operator: null,
    });
    expect(mail.subject).toBe("A organização Parada será encerrada a partir de 26/11/2026");
    expect(mail.text).toContain("sem plano pago, está há 12 meses sem atividade");
    expect(mail.text).toContain(
      "Você tem até 26/11/2026, 60 dias contados deste aviso, para exportar os XMLs",
    );
    expect(mail.text).toContain("inclusive os documentos fiscais, são apagados, sem novo prazo");
    expect(mail.text).toContain("obrigação do emitente e do destinatário");
    expect(mail.text).not.toContain("validade fiscal");
    expect(mail.text).toContain('"Manter ativa"');
    expect(mail.text).toContain("https://console.example.invalid/app/parada");
  });
});

describe("Durante os 60 dias", () => {
  it("todo membro vê o aviso; owner ou admin mantém ativa e os 12 meses recomeçam", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    const admin = await person(t, organizationId, "admin");
    const viewer = await person(t, organizationId, "viewer");
    const outsider = await person(t, await organization(t), "owner");
    const noticeAt = tick();
    const noticeId = await notice(t, organizationId);
    expect(await viewer.query(api.sandboxClosure.status, { organizationId })).toEqual({
      noticeId,
      kind: "free_idle",
      closeAt: noticeAt + 60 * ARCHIVE_DAY,
      canAct: false,
    });
    await expect(
      viewer.mutation(api.sandboxClosure.keepActive, { organizationId, noticeId }),
    ).rejects.toThrow("ACCESS_DENIED");
    await expect(
      outsider.mutation(api.sandboxClosure.keepActive, { organizationId, noticeId }),
    ).rejects.toThrow("ACCESS_DENIED");
    await expect(outsider.query(api.sandboxClosure.status, { organizationId })).rejects.toThrow(
      "ACCESS_DENIED",
    );
    await admin.mutation(api.sandboxClosure.keepActive, { organizationId, noticeId });
    expect(await row(t, noticeId)).toMatchObject({ state: "kept_active", version: 2 });
    expect(await viewer.query(api.sandboxClosure.status, { organizationId })).toBeNull();
    await expect(notice(t, organizationId, "free-idle-2")).rejects.toThrow(
      "SANDBOX_CLOSURE_ACTIVE",
    );
    vi.advanceTimersByTime(YEAR);
    await notice(t, organizationId, "free-idle-2");
  });

  it("a exportação continua disponível e, como toda atividade, cancela o encerramento", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    const noticeId = await notice(t, organizationId);
    vi.advanceTimersByTime(59 * ARCHIVE_DAY);
    // Sessions last an hour: the owner signs in on the day of the export.
    const owner = await person(t, organizationId, "owner");
    const job = await owner.mutation(api.exports.create, {
      organizationId,
      selection: { kind: "organization" },
      key: "free-idle-export",
    });
    expect(job.state).toBe("running");
    vi.advanceTimersByTime(ARCHIVE_DAY);
    await expect(
      t.mutation(internal.sandboxClosure.close, { noticeId, version: 1 }),
    ).resolves.toEqual({ state: "cancelled", cancelled: "activity" });
    expect(await closure(t, organizationId)).toBeNull();
    expect(await documents(t, organizationId)).toHaveLength(1);
  });

  it("contratar um plano pago cancela o encerramento", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    const noticeId = await notice(t, organizationId);
    await t.run(async (ctx) => {
      const plan = (await ctx.db
        .query("usagePlans")
        .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
        .unique())!;
      // Written with the old date, so only the plan itself can cancel the closure.
      await ctx.db.patch("usagePlans", plan._id, {
        catalogTier: "intermediate",
        endsAt: Date.now() + 90 * ARCHIVE_DAY,
      });
    });
    vi.advanceTimersByTime(60 * ARCHIVE_DAY);
    await expect(
      t.mutation(internal.sandboxClosure.close, { noticeId, version: 1 }),
    ).resolves.toEqual({ state: "cancelled", cancelled: "paid_plan" });
  });
});

describe("Encerramento sem guarda (ADR 0014, §4)", () => {
  it("no 60º dia encerra uma vez, sem nova janela, e apaga os documentos fiscais", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    const kept = await organization(t);
    const noticeId = await notice(t, organizationId);
    await notice(t, kept, "free-idle-kept");
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    vi.advanceTimersByTime(60 * ARCHIVE_DAY - 1);
    await expect(
      t.mutation(internal.sandboxClosure.close, { noticeId, version: 1 }),
    ).rejects.toThrow("SANDBOX_CLOSURE_NOTICE_PENDING");
    vi.advanceTimersByTime(1);
    expect(await t.query(internal.sandboxClosure.due, { before: Date.now() + 1 })).toContainEqual({
      noticeId,
      organizationId,
      kind: "free_idle",
      version: 1,
      closeAt: Date.now(),
    });

    // Freecorps' own `commercial` records: a Production total and the receipt of an operation.
    const old = Date.now() - 400 * ARCHIVE_DAY;
    const creator = await t.run(async (ctx) =>
      ctx.db.insert("memberships", {
        organizationId,
        authUserId: "synthetic-creator",
        name: "Pessoa sintética",
        email: "criador@example.invalid",
        role: "owner",
        state: "removed",
        version: 1,
        joinedAt: old,
        updatedAt: old,
      }),
    );
    const commercial = await t.run(async (ctx) => {
      const projectId = await ctx.db.insert("projects", {
        organizationId,
        name: "Projeto sintético",
        externalReference: "",
        state: "active",
        version: 1,
        accessEpoch: 0,
        creatorMembershipId: creator,
        creatorEpoch: 0,
        createdAt: old,
      });
      const company = (await ctx.db.query("companies").collect()).find(
        (row) => row.organizationId === organizationId,
      )!;
      const operationId = await ctx.db.insert("operations", {
        organizationId,
        projectId,
        companyId: company._id,
        environment: "production",
        task: {
          name: "documents.cancel",
          workload: "issuance",
          scope: "documents:cancel",
          executor: "synthetic",
        },
        request: "{}",
        requestHash: "synthetic",
        projectEpoch: 0,
        grantEpoch: 0,
        state: "succeeded",
        stage: "calling",
        generation: 1,
        fence: 1,
        attempts: 1,
        maxAttempts: 3,
        leaseUntil: old,
        nextAttemptAt: 0,
        backoffMs: 1,
        jitterMs: 1,
        uncertain: false,
        createdAt: old,
        updatedAt: old,
      });
      const receiptId = await ctx.db.insert("operationReceipts", {
        operationId,
        organizationId,
        projectId,
        kind: "usage",
        createdAt: old,
      });
      const totalId = await ctx.db.insert("usageTotals", {
        organizationId,
        environment: "production",
        period: "2026-01",
        metric: "imports",
        committed: 1,
        reserved: 0,
        updatedAt: old,
        startedAt: old,
      });
      return { operationId, receiptId, totalId };
    });

    const requestedAt = tick();
    const closed = await t.mutation(internal.sandboxClosure.close, { noticeId, version: 1 });
    const started = await closure(t, organizationId);
    expect(started).toMatchObject({
      state: "closing",
      requestedAt,
      requestedBy: "freecorps:free-inactive",
      // The 60 days were the export window: the purge starts now.
      exportUntil: requestedAt,
      withoutGuard: true,
    });
    expect(closed).toEqual({ state: "closed", closureId: started!._id });
    // Repeating it changes nothing.
    expect(await t.mutation(internal.sandboxClosure.close, { noticeId, version: 1 })).toEqual(
      closed,
    );
    expect(await t.mutation(internal.sandboxClosure.close, { noticeId, version: 2 })).toEqual(
      closed,
    );

    await drain(t);
    const purged = await closure(t, organizationId);
    expect(purged).toMatchObject({ state: "purged", withoutGuard: true });
    expect(await t.run((ctx) => ctx.db.get("organizations", organizationId))).toBeNull();
    // The fiscal data left with the purge, Production included: no D01 guard.
    expect(await documents(t, organizationId)).toEqual([]);
    const stored = (table: "operations" | "operationReceipts" | "usageTotals", id: string) =>
      t.run((ctx) => ctx.db.get(table, id as never));
    expect(await stored("operations", commercial.operationId)).toBeNull();
    // The `commercial` class stays to the deadline of the guard, as Freecorps' own records
    // (ADR 0014, §4), the receipt even without its operation.
    expect(await stored("operationReceipts", commercial.receiptId)).not.toBeNull();
    expect(await stored("usageTotals", commercial.totalId)).not.toBeNull();
    // At the deadline it goes too, found by the organization.
    vi.setSystemTime(guardOf(purged!));
    const armed = (await closure(t, organizationId))!;
    await t.mutation(internal.fiscalGuard.expire, {
      closureId: armed._id,
      generation: armed.generation,
    });
    expect(await stored("operationReceipts", commercial.receiptId)).toBeNull();
    expect(await stored("usageTotals", commercial.totalId)).toBeNull();
    // Another organization, with its own pending notice, keeps everything.
    expect(await documents(t, kept)).toHaveLength(1);
    expect(await closure(t, kept)).toBeNull();
    // Nothing of a closure without guard goes to the cold custody of a closed organization.
    await expect(
      t.mutation(internal.coldArchive.notice, { organizationId, key: "archive-unguarded" }),
    ).rejects.toThrow("ARCHIVE_CLOSURE_NOT_ELIGIBLE");
    expect(
      (
        await t.query(internal.organizationClosure.decisions, {
          paginationOpts: { numItems: 10, cursor: null },
        })
      ).page,
    ).toContainEqual(expect.objectContaining({ organizationId, withoutGuard: true }));
  });

  it("uma retenção legal ativa segura os documentos fiscais, como no D01", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    const noticeId = await notice(t, organizationId);
    await t.run((ctx) =>
      ctx.db.insert("retentionHolds", {
        organizationId,
        reference: "synthetic-hold",
        responsible: "synthetic",
        reviewAt: Date.now() + YEAR,
        createdAt: Date.now(),
      }),
    );
    vi.advanceTimersByTime(60 * ARCHIVE_DAY);
    await t.mutation(internal.sandboxClosure.close, { noticeId, version: 1 });
    await drain(t);
    expect(await closure(t, organizationId)).toMatchObject({ state: "purged" });
    expect(await documents(t, organizationId)).toHaveLength(1);
  });
});

describe("Sem custódia fria de organização aberta (ADR 0014, §3)", () => {
  it("o arquivo frio recusa organização aberta, parada ou não", async () => {
    const t = platformTest();
    const organizationId = await organization(t, { idleDays: 800 });
    await expect(
      t.mutation(internal.coldArchive.notice, { organizationId, key: "archive-open-1" }),
    ).rejects.toThrow("ARCHIVE_OPEN_ORGANIZATION");
    expect(await t.run((ctx) => archiveStatus(ctx, organizationId))).toBeNull();
  });
});

describe("Leitura de documentos fiscais no console como atividade (#641)", () => {
  const updatedAt = (t: PlatformTest, organizationId: Id<"organizations">) =>
    t.run(async (ctx) => (await ctx.db.get("organizations", organizationId))!.updatedAt);

  it("a leitura de qualquer membro ativo adia o aviso por 12 meses", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    const viewer = await person(t, organizationId, "viewer");
    tick();
    await viewer.mutation(api.archiveNotice.markFiscalRead, { organizationId });
    await expect(notice(t, organizationId)).rejects.toThrow("SANDBOX_CLOSURE_ACTIVE");
    vi.advanceTimersByTime(YEAR - 1);
    await expect(notice(t, organizationId)).rejects.toThrow("SANDBOX_CLOSURE_ACTIVE");
    vi.advanceTimersByTime(1);
    await notice(t, organizationId);
  });

  it("grava no máximo uma marca por organização a cada dia", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    const owner = await person(t, organizationId, "owner");
    const first = tick();
    await owner.mutation(api.archiveNotice.markFiscalRead, { organizationId });
    expect(await updatedAt(t, organizationId)).toBe(first);
    vi.advanceTimersByTime(ARCHIVE_DAY - 2);
    // Sessions last an hour: other people read the next day.
    const operator = await person(t, organizationId, "operator");
    const viewer = await person(t, organizationId, "viewer");
    // The reads one instant before the day ends, each in its own transaction after the setup.
    vi.advanceTimersByTime(1);
    await operator.mutation(api.archiveNotice.markFiscalRead, { organizationId });
    await viewer.mutation(api.archiveNotice.markFiscalRead, { organizationId });
    expect(await updatedAt(t, organizationId)).toBe(first);
    vi.advanceTimersByTime(1);
    await operator.mutation(api.archiveNotice.markFiscalRead, { organizationId });
    expect(await updatedAt(t, organizationId)).toBe(first + ARCHIVE_DAY);
  });

  it("membro de outra organização não conta", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    const outsider = await person(t, await organization(t), "owner");
    const idle = await updatedAt(t, organizationId);
    await expect(
      outsider.mutation(api.archiveNotice.markFiscalRead, { organizationId }),
    ).rejects.toThrow("ACCESS_DENIED");
    expect(await updatedAt(t, organizationId)).toBe(idle);
    await notice(t, organizationId);
  });
});

describe("Restore da decisão sem guarda (RETENTION.md, D05)", () => {
  it("decisions exporta withoutGuard e reapply recria o encerramento sem guarda", async () => {
    const t = platformTest();
    const organizationId = await organization(t);
    const requestedAt = Date.now() - ARCHIVE_DAY;
    // The restored snapshot predates the closure: the organization is still open.
    expect(
      await t.mutation(internal.organizationClosure.reapply, {
        organizationId,
        requestedAt,
        withoutGuard: true,
      }),
    ).toBe("closing");
    expect(await closure(t, organizationId)).toMatchObject({
      requestedAt,
      exportUntil: requestedAt,
      withoutGuard: true,
    });
    const page = await t.query(internal.organizationClosure.decisions, {
      paginationOpts: { numItems: 10, cursor: null },
    });
    expect(page.page).toContainEqual(
      expect.objectContaining({ organizationId, requestedAt, withoutGuard: true }),
    );
    // A later local D01 request takes the earlier decision without guard.
    const other = await organization(t);
    const owner = await person(t, other, "owner");
    const { slug } = (await t.run((ctx) => ctx.db.get("organizations", other)))!;
    await owner.mutation(api.organizationClosure.close, {
      organizationId: other,
      confirmation: slug,
    });
    await t.mutation(internal.organizationClosure.reapply, {
      organizationId: other,
      requestedAt,
      withoutGuard: true,
    });
    expect(await closure(t, other)).toMatchObject({
      requestedAt,
      exportUntil: requestedAt,
      withoutGuard: true,
    });
    // Repeating it changes nothing.
    await t.mutation(internal.organizationClosure.reapply, {
      organizationId: other,
      requestedAt,
      withoutGuard: true,
    });
    expect(
      (await t.run((ctx) => ctx.db.query("organizationClosures").collect())).filter(
        (row) => row.organizationId === other,
      ),
    ).toHaveLength(1);
  });
});
