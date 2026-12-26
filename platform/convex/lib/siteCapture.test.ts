import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { requirePlatformEnvironment } from "../environment";
import { SITE_CAPTURE_ACTION } from "./siteCapture";
import {
  CAPTURE_TERMS_ARCHIVE,
  CAPTURE_TERMS_REACCEPT_DAYS,
  CAPTURE_TERMS_VERSION,
} from "./fiscalCaptureRelease";
import { distributionXml, nsu } from "../../../tests/helpers/distribution";
import { errorResponse, routes } from "../../../packages/contracts/src/external";
import {
  development,
  site,
  stub,
  siteFixture,
  rest,
  foreignKey,
  transportOk,
  respond,
  streamOf,
} from "../../../tests/helpers/siteCapture";
import { person, stubBuildSha } from "../../../tests/helpers/platform";
import { opOf } from "../../../tests/helpers/siteCaptureContinuity";

/**
 * ADR 0007, phase 4: on the hosted site, a released company's production stream reaches the
 * distribution in production through its own policy, never the #50 one. Synthetic transport only.
 */
stubBuildSha("a".repeat(40));

beforeEach(() => {
  vi.useFakeTimers();
  stub(development);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("perfil do site", () => {
  it("aceita o transporte real com FISCAL_ENV desligado e informa captureFiscal", () => {
    stub(site);
    expect(requirePlatformEnvironment()).toMatchObject({
      fiscalEnv: "disabled",
      captureFiscal: "enabled",
    });
    for (const [name, value] of [
      ["FNFE_CAPTURE_TRANSPORT", "disabled"],
      ["FNFE_CAPTURE_TRANSPORT", undefined],
      ["FNFE_CAPTURE_FISCAL", undefined],
    ] as const) {
      stub(site);
      vi.stubEnv(name, value);
      expect(requirePlatformEnvironment().captureFiscal, `${name}=${value}`).toBe("disabled");
    }
  });
  it("recusa a política da #50, transporte desconhecido e FISCAL_ENV ligado", () => {
    for (const [name, value, error] of [
      ["FNFE_FISCAL_PROOF", "{}", "FNFE_FISCAL_PROOF"],
      ["FNFE_CAPTURE_TRANSPORT", "simulated", "FNFE_CAPTURE_TRANSPORT"],
      ["FISCAL_ENV", "production", "disabled fiscal transport required"],
    ] as const) {
      vi.unstubAllEnvs();
      stub(site);
      vi.stubEnv(name, value);
      expect(() => requirePlatformEnvironment(), name).toThrow(error);
    }
  });
});

describe("transporte real no site", () => {
  it("empresa liberada consulta www1 com tpAmb=1, auditada como captura do site", async () => {
    const f = await siteFixture();
    const stream = await f.command("production", "activate");
    const token = await f.claim(stream.operationId);
    expect(await f.t.mutation(internal.certificateUse.authorize, token)).not.toBeNull();
    await f.t.mutation(internal.certificateUse.complete, { ...token, result: "success" });
    const transport = transportOk();
    try {
      const result = await f.t.action(internal.captureWorker.execute, { ...token, request: "{}" });
      expect(result.kind).toBe("success");
      expect(transport).toHaveBeenCalledTimes(1);
      const request = transport.mock.calls[0]![2];
      expect(request.url).toBe(
        "https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx",
      );
      expect(request.body).toContain("<tpAmb>1</tpAmb>");
    } finally {
      transport.mockRestore();
    }
    const audit = await f.t.run((ctx) => ctx.db.query("certificateAudit").collect());
    expect(audit.map((a) => [a.action, a.result])).toEqual(
      expect.arrayContaining([[SITE_CAPTURE_ACTION, "authorized"]]),
    );
    expect(audit.some((a) => a.action === "transport")).toBe(false);
  });
  it("Produção cobra uma consulta e reserva a hora antes do envio; retomar dentro dela só espera", async () => {
    const f = await siteFixture();
    const owner = await person(f.t, f.scope.organizationId, "owner");
    const where = {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      environment: "production" as const,
    };
    const { id } = await owner.mutation(api.captures.activate, where);
    const captures = async () =>
      (await f.t.run((ctx) => ctx.db.query("usageEvents").collect()))
        .filter((event) => event.metric === "captures")
        .map((event) => [event.environment, event.state, event.quantity]);
    const token = await f.claim((await streamOf(f, id)).operationId!);
    const at = Date.now();
    expect(await f.t.mutation(internal.captureProcessing.prepare, token)).not.toBeNull();
    const reserved = await streamOf(f, id);
    expect(reserved.nextAllowedAt).toBeGreaterThanOrEqual(at + 3_600_000);
    expect(reserved.lastAttemptAt).toBeGreaterThanOrEqual(at);
    expect(await captures()).toEqual([["production", "committed", 1]]);
    // Paused with the answer lost and resumed: the next query waits for the same window.
    const control = async (action: "pause" | "resume") =>
      owner.mutation(api.captures.control, {
        ...where,
        action,
        expectedVersion: (await streamOf(f, id)).version,
      });
    await control("pause");
    await control("resume");
    const again = await f.claim((await streamOf(f, id)).operationId!);
    const transport = transportOk();
    try {
      expect(await f.t.action(internal.captureWorker.execute, { ...again, request: "{}" })).toEqual(
        {
          kind: "wait",
          code: "SOURCE_COOLDOWN",
          notBefore: reserved.nextAllowedAt,
        },
      );
      expect(transport).not.toHaveBeenCalled();
    } finally {
      transport.mockRestore();
    }
    expect((await streamOf(f, id)).nextAllowedAt).toBe(reserved.nextAllowedAt);
    expect(await captures()).toEqual([["production", "committed", 1]]);
  });
  it("sandbox do site: ativar, retomar e a consulta agendada param sem cobrar nem reservar a janela (#1357)", async () => {
    const f = await siteFixture();
    await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { environment: "sandbox" }));
    const owner = await person(f.t, f.scope.organizationId, "owner");
    const where = {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      environment: "sandbox" as const,
    };
    const send = (action: "activate" | "resume", expectedVersion?: number) =>
      f.t.mutation(internal.captureRest.dispatch, {
        keyHash: f.keyHash,
        environment: "sandbox",
        companyId: f.scope.companyId,
        action,
        ...(expectedVersion ? { expectedVersion } : {}),
      });
    const transport = transportOk();
    /** Runs the stream's query through the real worker; it must stop with nothing spent. */
    const stopsFree = async (attentions: number) => {
      const running = (await owner.query(api.captures.get, where))!;
      const { generation } = await opOf(f, running.operationId!);
      const before = await streamOf(f, running.id);
      await f.t.action(internal.operationWorker.run, {
        operationId: running.operationId!,
        generation,
      });
      const [usage, capacity, outbox] = await f.t.run(async (ctx) => [
        await ctx.db.query("usageEvents").collect(),
        await ctx.db.query("capacityEvents").collect(),
        await ctx.db.query("outboxEvents").collect(),
      ]);
      expect(usage.filter((e) => e.metric === "captures" || e.metric === "bytes")).toEqual([]);
      expect(capacity.filter((e) => e.metric === "filesBytes")).toEqual([]);
      // Ended, not paused: the operation has no resume of its own; the capture has.
      expect(await opOf(f, running.operationId!)).toMatchObject({
        state: "failed",
        code: "FISCAL_TRANSPORT_DISABLED",
        uncertain: false,
      });
      const view = (await owner.query(api.captures.get, where))!;
      expect(view).toMatchObject({
        state: "attention",
        code: "FISCAL_TRANSPORT_DISABLED",
        nextAllowedAt: before.nextAllowedAt,
        lastAttemptAt: null,
        freecorpsCut: false,
      });
      expect(await owner.query(api.captures.history, where)).toEqual([]);
      expect(outbox.filter((e) => e.type === "connection.attention_required")).toHaveLength(
        attentions,
      );
      return view;
    };
    try {
      await send("activate");
      const stopped = await stopsFree(1);
      await send("resume", stopped.version);
      const again = await stopsFree(2);
      // A window reserved before the fix does not hold the answer: there is no source to protect.
      await f.t.run((ctx) =>
        ctx.db.patch("captureStreams", again.id, { nextAllowedAt: Date.now() + 3_600_000 }),
      );
      await send("resume", again.version);
      const held = await stopsFree(3);
      // A query the stream scheduled by itself stops the same way.
      await f.t.run(async (ctx) => {
        const operationId = held.operationId!;
        await ctx.db.patch("captureStreams", held.id, {
          state: "active",
          code: undefined,
          nextAllowedAt: 0,
        });
        const { request } = (await ctx.db.get("operations", operationId))!;
        await ctx.db.patch("operations", operationId, {
          state: "succeeded",
          stage: "checkpoint",
          code: undefined,
          request: JSON.stringify({ ...JSON.parse(request), version: held.version }),
        });
      });
      await f.t.mutation(internal.captureProcessing.published, { operationId: held.operationId! });
      expect((await streamOf(f, held.id)).operationId).not.toBe(held.operationId);
      await stopsFree(4);
      expect(transport).not.toHaveBeenCalled();
    } finally {
      transport.mockRestore();
    }
  });
  it("sem FNFE_CAPTURE_TRANSPORT, prepare pausa sem reservar a janela", async () => {
    const f = await siteFixture();
    const stream = await f.command("production", "activate");
    const token = await f.claim(stream.operationId);
    const before = (await f.t.run((ctx) => ctx.db.get("captureStreams", stream.id)))!;
    vi.stubEnv("FNFE_CAPTURE_TRANSPORT", undefined);
    expect(await f.t.mutation(internal.captureProcessing.prepare, token)).toBeNull();
    const [op, after] = await f.t.run(async (ctx) => [
      await ctx.db.get("operations", stream.operationId),
      await ctx.db.get("captureStreams", stream.id),
    ]);
    expect(op).toMatchObject({
      state: "paused",
      code: "FISCAL_TRANSPORT_DISABLED",
      uncertain: false,
    });
    expect(after!.nextAllowedAt).toBe(before.nextAllowedAt);
    expect(op!.usageCaptureKey).toBeUndefined();
  });
  it("a parada geral persistida fecha prepare e authorize sem editar variável (#424)", async () => {
    const f = await siteFixture();
    const stream = await f.command("production", "activate");
    const token = await f.claim(stream.operationId);
    const before = (await f.t.run((ctx) => ctx.db.get("captureStreams", stream.id)))!;
    const halt = (kind: "halt" | "resume") =>
      f.t.mutation(internal.captureRelease.setHalt, {
        kind,
        operator: "ana-freecorps",
        reason: "Parada sintética de todas as empresas",
        runId: "4242",
        runAttempt: 1,
      });
    const health = async () =>
      (await f.t.query(internal.operatorSummary.deployment, {})).captureFiscal;
    const view = async () =>
      JSON.parse(
        await f.t.mutation(internal.captureRest.dispatch, {
          keyHash: f.keyHash,
          environment: "production",
          companyId: f.scope.companyId,
        }),
      ) as { state: string; code: string | null };
    expect(await health()).toBe("enabled");
    await halt("halt");
    expect(await health()).toBe("halted");
    expect(await view()).toMatchObject({ state: "active", code: "CAPTURE_FISCAL_HALTED" });
    expect(await f.t.mutation(internal.certificateUse.authorize, token)).toBeNull();
    // Past the earlier commits, so the deferral counts from this exact millisecond.
    vi.setSystemTime(Date.now() + 1);
    const deferred = (await f.t.mutation(internal.captureProcessing.prepare, token))!;
    expect(deferred.waitUntil).toBe(Date.now() + 3_600_000);
    const [op, after, audit, events] = await f.t.run(async (ctx) => [
      await ctx.db.get("operations", stream.operationId),
      await ctx.db.get("captureStreams", stream.id),
      await ctx.db.query("captureAudit").collect(),
      await ctx.db.query("outboxEvents").collect(),
    ]);
    // Postponed, not paused: no attention, no webhook, no usage nor window spent.
    expect(op!.state).toBe("running");
    expect(op!.usageCaptureKey).toBeUndefined();
    expect(after).toMatchObject({ state: "active", nextAllowedAt: deferred.waitUntil });
    expect(after!.code).toBeUndefined();
    expect(audit.map((a) => a.action)).toContain("fiscal_halt_deferred");
    expect(audit.map((a) => a.action)).not.toContain("budget_deferred");
    expect(events.some((e) => e.type === "connection.attention_required")).toBe(false);
    expect(before.nextAllowedAt).toBeLessThanOrEqual(Date.now());
    await halt("resume");
    expect(await health()).toBe("enabled");
    // Without the variables, the resume opens nothing and the summary keeps saying disabled.
    vi.stubEnv("FNFE_CAPTURE_TRANSPORT", undefined);
    await halt("halt");
    expect(await health()).toBe("disabled");
  });
  it("passado o prazo dos novos termos, prepare e authorize adiam até o aceite (#428)", async () => {
    const deadline =
      Date.parse(`${CAPTURE_TERMS_ARCHIVE[CAPTURE_TERMS_VERSION]!.since}T00:00:00-03:00`) +
      CAPTURE_TERMS_REACCEPT_DAYS * 86_400_000;
    vi.setSystemTime(Math.max(Date.now(), deadline));
    const f = await siteFixture();
    const stream = await f.command("production", "activate");
    const token = await f.claim(stream.operationId);
    const accepted = (terms: string) =>
      f.t.run(async (ctx) => {
        const event = (await ctx.db
          .query("captureReleaseEvents")
          .withIndex("by_companyId_and_version", (q) => q.eq("companyId", f.scope.companyId))
          .order("desc")
          .first())!;
        await ctx.db.patch("captureReleaseEvents", event._id, { terms });
      });
    await accepted("captura-fiscal-2026-01-01");
    const view = async () =>
      JSON.parse(
        await f.t.mutation(internal.captureRest.dispatch, {
          keyHash: f.keyHash,
          environment: "production",
          companyId: f.scope.companyId,
        }),
      ) as { state: string; code: string | null };
    expect(await view()).toMatchObject({ state: "active", code: "CAPTURE_TERMS_PENDING" });
    expect(await f.t.mutation(internal.certificateUse.authorize, token)).toBeNull();
    // Past the earlier commits, so the deferral counts from this exact millisecond.
    vi.setSystemTime(Date.now() + 1);
    const deferred = (await f.t.mutation(internal.captureProcessing.prepare, token))!;
    expect(deferred.waitUntil).toBe(Date.now() + 3_600_000);
    const [op, after, audit] = await f.t.run(async (ctx) => [
      await ctx.db.get("operations", stream.operationId),
      await ctx.db.get("captureStreams", stream.id),
      await ctx.db.query("captureAudit").collect(),
    ]);
    // Postponed, not paused: no attention, no usage spent.
    expect(op!.state).toBe("running");
    expect(op!.usageCaptureKey).toBeUndefined();
    expect(after).toMatchObject({ state: "active", nextAllowedAt: deferred.waitUntil });
    expect(audit.map((a) => a.action)).toContain("terms_deferred");
    await accepted(CAPTURE_TERMS_VERSION);
    expect(await view()).toMatchObject({ state: "active", code: null });
  });
  it("uma parada longa só adia: não esgota a operação, e depois do resume o próximo tick consulta", async () => {
    const f = await siteFixture();
    const person = {
      operator: "ana-freecorps",
      reason: "Parada sintética",
      runId: "1",
      runAttempt: 1,
    };
    const stream = await f.command("production", "activate");
    await f.t.mutation(internal.captureRelease.setHalt, { kind: "halt", ...person });
    const transport = transportOk();
    try {
      // More deferrals than the operation's attempts (6) and recovery budget (12).
      for (let hour = 0; hour < 14; hour++) {
        const token = await f.claim(stream.operationId);
        const result = await f.t.action(internal.captureWorker.execute, {
          ...token,
          request: "{}",
        });
        expect(result).toMatchObject({ kind: "wait", code: "SOURCE_COOLDOWN" });
        await f.t.mutation(internal.operations.recordOutcome, { ...token, outcome: result });
      }
      expect(transport).not.toHaveBeenCalled();
      const [op, view, failures, events] = await f.t.run(async (ctx) => [
        await ctx.db.get("operations", stream.operationId),
        await ctx.db.get("captureStreams", stream.id),
        await ctx.db.query("certificateAudit").collect(),
        await ctx.db.query("outboxEvents").collect(),
      ]);
      // No attempt nor recovery spent by any deferral, and no failure for the monitors (#421).
      expect(op).toMatchObject({
        state: "retry_wait",
        code: "SOURCE_COOLDOWN",
        attempts: 0,
        recoveryAttempts: 0,
        maxAttempts: 6,
      });
      expect(await f.t.run((ctx) => ctx.db.query("operationalFailures").collect())).toEqual([]);
      expect(view!.state).toBe("active");
      expect(failures.some((row) => row.result === "authorized")).toBe(false);
      expect(events.some((e) => e.type === "connection.attention_required")).toBe(false);
      const usage = await f.t.run((ctx) =>
        ctx.db
          .query("usageEvents")
          .filter((q) => q.eq(q.field("metric"), "captures"))
          .collect(),
      );
      expect(usage).toEqual([]);
      await f.t.mutation(internal.captureRelease.setHalt, { kind: "resume", ...person });
      // The next tick queries: nothing to reschedule, and the customer did nothing.
      const token = await f.claim(stream.operationId);
      const result = await f.t.action(internal.captureWorker.execute, { ...token, request: "{}" });
      expect(result.kind).toBe("success");
      expect(transport).toHaveBeenCalledTimes(1);
    } finally {
      transport.mockRestore();
    }
  });
  it("desbloquear empresa liberada é recusado e o stream segue ativo (#424)", async () => {
    const f = await siteFixture();
    const stream = await f.command("production", "activate");
    await expect(
      f.t.mutation(internal.captureRelease.set, {
        companyId: f.scope.companyId,
        kind: "unblock",
        operator: "ana-freecorps",
        reason: "Desbloqueio sintético indevido",
        runId: "4242",
        runAttempt: 1,
      }),
    ).rejects.toThrow("CAPTURE_RELEASE_NOT_BLOCKED");
    expect(await f.t.run((ctx) => ctx.db.get("captureStreams", stream.id))).toMatchObject({
      state: "active",
    });
  });
  it("empresa retirada não consulta: prepare e authorize recusam", async () => {
    const f = await siteFixture();
    const stream = await f.command("production", "activate");
    const token = await f.claim(stream.operationId);
    await f.setRelease(false);
    expect(await f.t.mutation(internal.certificateUse.authorize, token)).toBeNull();
    expect(await f.t.mutation(internal.captureProcessing.prepare, token)).toBeNull();
  });
  it("certificado de outro CNPJ ou vencido não abre o cofre", async () => {
    for (const change of [{ cnpj: "99888777000166" }, { notAfter: Date.now() - 1 }]) {
      vi.unstubAllEnvs();
      stub(development);
      const f = await siteFixture();
      const stream = await f.command("production", "activate");
      const token = await f.claim(stream.operationId);
      await f.t.run(async (ctx) => {
        const op = (await ctx.db.get("operations", stream.operationId))!;
        const cert = (await ctx.db.get("certificates", op.certificate!.id))!;
        await ctx.db.patch("certificates", cert._id, {
          metadata: { ...cert.metadata!, ...change },
        });
      });
      expect(await f.t.mutation(internal.certificateUse.authorize, token)).toBeNull();
    }
  });
  it("a política da #50 não vale no site, e a do site não vale na validação", async () => {
    const f = await siteFixture();
    const stream = await f.command("production", "activate");
    const token = await f.claim(stream.operationId);
    stub({
      APP_ENV: "validation",
      PRODUCT_ENV: "production",
      FNFE_PROOF_FISCAL_ENV: "production",
      SITE_URL: "https://freecorpsnfe-validation.freecorps.workers.dev",
      FISCAL_ENV: "production",
    });
    // Without the #50 policy, the validation target refuses the same released company.
    expect(await f.t.mutation(internal.certificateUse.authorize, token)).toBeNull();
    const audit = await f.t.run((ctx) => ctx.db.query("certificateAudit").collect());
    expect(audit.at(-1)).toMatchObject({ action: "transport", result: "denied" });
  });
});

describe("agenda, 656 e retirada", () => {
  it("um intervalo fora de 1 a 24 h gravado no banco é limitado", async () => {
    const f = await siteFixture({ released: false });
    await f.setRelease(true, 10_000);
    const stream = await f.command("production", "activate");
    const token = await f.claim(stream.operationId);
    const now = Date.now();
    await respond(f, token, distributionXml({ status: "137", environment: "1" }));
    expect((await streamOf(f, stream.id)).nextAllowedAt).toBeLessThanOrEqual(
      now + 24 * 3_600_000 + 1000,
    );
  });
  it("um 999 repete a consulta só depois do intervalo da empresa, sem alerta (#195)", async () => {
    const f = await siteFixture({ released: false });
    await f.setRelease(true, 6);
    const stream = await f.command("production", "activate");
    const token = await f.claim(stream.operationId);
    const now = Date.now();
    await respond(f, token, distributionXml({ status: "999", environment: "1" }));
    const retrying = await streamOf(f, stream.id);
    expect(retrying).toMatchObject({ state: "active", code: "SOURCE_999", sourceErrors: 1 });
    // The source's hour is not enough: the retry spends no more queries than the release allows.
    expect(retrying.nextAllowedAt).toBeGreaterThanOrEqual(now + 6 * 3_600_000);
    expect(await f.t.run((ctx) => ctx.db.query("captureAlerts").collect())).toEqual([]);
  });
  it("656 entra em atenção, conta como falha da fonte e só retoma depois da janela", async () => {
    const f = await siteFixture();
    const stream = await f.command("production", "activate");
    const token = await f.claim(stream.operationId);
    // As production answers it: ultNSU is the CNPJ's last query and maxNSU zero.
    await respond(
      f,
      token,
      distributionXml({ status: "656", environment: "1", last: 2628, max: 0 }),
    );
    const blocked = await streamOf(f, stream.id);
    expect(blocked).toMatchObject({ state: "attention", code: "SOURCE_CONSUMPTION_BLOCKED" });
    const failures = await f.t.run((ctx) => ctx.db.query("operationalFailures").collect());
    expect(failures.map((row) => [row.source, row.code])).toContainEqual([
      "nfe-distribution",
      "SOURCE_CONSUMPTION_BLOCKED",
    ]);
    const resume = () =>
      f.t.mutation(internal.captureRest.dispatch, {
        keyHash: f.keyHash,
        environment: "production",
        companyId: f.scope.companyId,
        action: "resume",
        expectedVersion: blocked.version,
      });
    await expect(resume()).rejects.toThrow("SOURCE_COOLDOWN");
    vi.setSystemTime(blocked.nextAllowedAt + 1);
    await expect(resume()).resolves.toBeTruthy();
  });
  it("pela API, sourceMaxNsu fica null até a primeira resposta e só o projeto dono o lê (#494)", async () => {
    const f = await siteFixture();
    const read = async (secret = f.secret) => {
      const answer = await rest(f, secret, "GET");
      return { ...answer, parsed: routes.getCapture.output.safeParse(answer.body) };
    };
    expect((await read()).body.data).toBeNull();
    const stream = await f.command("production", "activate");
    const pending = await read();
    expect(pending.parsed.success && pending.parsed.data.data).toMatchObject({
      sourceMaxNsu: null,
    });
    const token = await f.claim(stream.operationId);
    await respond(f, token, distributionXml({ status: "137", last: 3, max: 3, environment: "1" }));
    const answered = await read();
    expect(answered.status).toBe(200);
    expect(answered.parsed.success && answered.parsed.data.data).toMatchObject({
      sourceMaxNsu: nsu(3),
    });
    // Another project of the organization sees no stream; another organization, no company.
    const project = await read(await foreignKey(f, "project"));
    expect(project.status).toBe(200);
    expect(project.body.data).toBeNull();
    const organization = await read(await foreignKey(f, "organization"));
    expect(organization.status).toBe(404);
    expect(errorResponse.parse(organization.body).error.code).toBe("NOT_FOUND");
    expect(JSON.stringify(organization.body)).not.toContain(nsu(3));
  });
  it("pela API, retomar antes da janela do 656 recebe SOURCE_COOLDOWN com nextAllowedAt (#494)", async () => {
    const f = await siteFixture();
    const stream = await f.command("production", "activate");
    const token = await f.claim(stream.operationId);
    await respond(f, token, distributionXml({ status: "656", environment: "1" }));
    const blocked = await streamOf(f, stream.id);
    const resume = (secret: string) =>
      rest(f, secret, "POST", {
        companyId: f.scope.companyId,
        action: "resume",
        expectedVersion: blocked.version,
      });
    const refused = await resume(f.secret);
    expect(refused.status).toBe(409);
    expect(errorResponse.parse(refused.body).error).toMatchObject({
      code: "SOURCE_COOLDOWN",
      retryable: true,
      nextAllowedAt: blocked.nextAllowedAt,
    });
    // Neither another project of the organization nor another organization learns the window.
    for (const owner of ["project", "organization"] as const) {
      const other = await resume(await foreignKey(f, owner));
      expect(other.status, owner).toBe(404);
      expect(errorResponse.parse(other.body).error.code, owner).toBe("NOT_FOUND");
      expect(JSON.stringify(other.body), owner).not.toContain("nextAllowedAt");
      expect(JSON.stringify(other.body), owner).not.toContain("SOURCE_COOLDOWN");
    }
    expect((await streamOf(f, stream.id)).version).toBe(blocked.version);
    vi.setSystemTime(blocked.nextAllowedAt + 1);
    const resumed = await resume(f.secret);
    expect(resumed.status).toBe(200);
    expect(routes.controlCapture.output.parse(resumed.body).data.state).toBe("active");
  });
  it("656: uma hora contada da resposta, alerta da Freecorps, e outro 656 depois da retomada para de novo (#425)", async () => {
    const f = await siteFixture();
    const stream = await f.command("production", "activate");
    const resume = (expectedVersion: number) =>
      f.t.mutation(internal.captureRest.dispatch, {
        keyHash: f.keyHash,
        environment: "production",
        companyId: f.scope.companyId,
        action: "resume",
        expectedVersion,
      });
    const blockedOnce = async (operationId: Id<"operations">) => {
      const token = await f.claim(operationId);
      await respond(f, token, distributionXml({ status: "656", environment: "1" }));
      const blocked = await streamOf(f, stream.id);
      expect(blocked).toMatchObject({ state: "attention", code: "SOURCE_CONSUMPTION_BLOCKED" });
      // An hour from the answer: the batch saved when it arrived.
      const answeredAt = (await f.t.run((ctx) =>
        ctx.db
          .query("captureBatches")
          .withIndex("by_operationId", (q) => q.eq("operationId", operationId))
          .unique(),
      ))!.createdAt;
      expect(answeredAt).toBeGreaterThanOrEqual(Date.now());
      expect(blocked.nextAllowedAt).toBe(answeredAt + 3_600_000);
      return blocked;
    };
    const first = await blockedOnce(stream.operationId);
    const [alerts, audit] = await f.t.run(async (ctx) => [
      await ctx.db.query("captureAlerts").collect(),
      await ctx.db.query("captureAudit").collect(),
    ]);
    expect(alerts.map((a) => [a.kind, a.code])).toEqual([
      ["attention", "SOURCE_CONSUMPTION_BLOCKED"],
    ]);
    expect(audit.map((a) => a.action)).toContain("recovery_backoff");
    vi.setSystemTime(first.nextAllowedAt);
    await resume(first.version);
    const again = await blockedOnce((await streamOf(f, stream.id)).operationId!);
    expect(again.version).toBeGreaterThan(first.version);
    await expect(resume(again.version)).rejects.toThrow("SOURCE_COOLDOWN");
    const events = await f.t.run(async (ctx) =>
      (await ctx.db.query("outboxEvents").collect()).filter(
        (e) => e.type === "connection.attention_required",
      ),
    );
    expect(events).toHaveLength(2);
  });
  it("um 656 guardado e só confirmado numa retomada horas depois conta a hora da resposta, sem nova consulta", async () => {
    const f = await siteFixture();
    const stream = await f.command("production", "activate");
    const bytes = distributionXml({ status: "656", environment: "1", last: 2628, max: 0 });
    // As in production before #901: the answer arrived and was kept, the worker could not read
    // it, and the stream stopped with SOURCE_RESPONSE_INVALID.
    const first = await f.claim(stream.operationId);
    const input = (await f.t.mutation(internal.captureProcessing.prepare, first))!;
    const rawId = await f.t.run((ctx) => ctx.storage.store(new Blob([Uint8Array.from(bytes)])));
    const batchId = (await f.t.mutation(internal.captureProcessing.raw, {
      ...first,
      rawId,
      rawHash: createHash("sha256").update(bytes).digest("hex"),
      nsu: input.nsu,
      mode: input.mode,
    }))!;
    await f.t.mutation(internal.captureProcessing.failed, {
      ...first,
      code: "SOURCE_RESPONSE_INVALID",
    });
    const answeredAt = (await f.t.run((ctx) => ctx.db.get("captureBatches", batchId)))!.createdAt;
    const stopped = await streamOf(f, stream.id);
    expect(stopped).toMatchObject({ state: "attention", code: "SOURCE_RESPONSE_INVALID" });
    const queries = () =>
      f.t.run(async (ctx) =>
        (await ctx.db.query("captureAudit").collect()).filter((a) => a.action === "query_started"),
      );
    const asked = (await queries()).length;
    // A person resumes 17 h later; the resume adopts the kept answer and reads it again.
    vi.setSystemTime(answeredAt + 17 * 3_600_000);
    const resume = (expectedVersion: number) =>
      f.t.mutation(internal.captureRest.dispatch, {
        keyHash: f.keyHash,
        environment: "production",
        companyId: f.scope.companyId,
        action: "resume",
        expectedVersion,
      });
    await resume(stopped.version);
    const second = await f.claim((await streamOf(f, stream.id)).operationId!);
    // The worker reads the kept answer again; nothing goes to the Receita.
    const transport = transportOk();
    try {
      const result = await f.t.action(internal.captureWorker.execute, { ...second, request: "{}" });
      expect(result).toMatchObject({ kind: "success" });
      expect(transport).not.toHaveBeenCalled();
      await f.t.mutation(internal.operations.recordOutcome, { ...second, outcome: result });
    } finally {
      transport.mockRestore();
    }
    expect((await f.t.run((ctx) => ctx.db.get("captureBatches", batchId)))!.operationId).toBe(
      second.operationId,
    );
    await f.t.mutation(internal.operations.checkpoint, second);
    const blocked = await streamOf(f, stream.id);
    expect(blocked).toMatchObject({ state: "attention", code: "SOURCE_CONSUMPTION_BLOCKED" });
    // The source's hour ran from the answer and is over; the resume did not start another.
    expect(blocked.nextAllowedAt).toBe(answeredAt + 3_600_000);
    expect((await queries()).length).toBe(asked);
    const backoff = await f.t.run(async (ctx) =>
      (await ctx.db.query("captureAudit").collect()).filter((a) => a.action === "recovery_backoff"),
    );
    expect(backoff.map((a) => a.createdAt)).toEqual([answeredAt]);
    // The operator reads the kept answer through the resume's operation, which adopted it.
    const report = JSON.parse(
      (await f.t.action(internal.captureKeyWorker.diagnose, {
        operationId: second.operationId,
      }))!,
    );
    expect(report).toMatchObject({
      mode: "distNSU",
      hashMatches: true,
      parser: null,
      answer: { header: { cStat: "656", maxNSU: nsu(0) }, xMotivo: { class: null } },
    });
    expect(
      await f.t.action(internal.captureKeyWorker.diagnose, { operationId: first.operationId }),
    ).toBeNull();
    await expect(resume(blocked.version)).resolves.toBeTruthy();
  });
  it("retirar a liberação pausa o stream e a operação", async () => {
    const f = await siteFixture();
    const stream = await f.command("production", "activate");
    await f.t.mutation(internal.captureRelease.set, {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      kind: "emergency_withdraw",
      operator: "ana-freecorps",
      reason: "Suspensão sintética da captura",
      runId: "4242",
      runAttempt: 1,
    });
    expect(await streamOf(f, stream.id)).toMatchObject({
      state: "paused",
      code: "CAPTURE_RELEASE_WITHDRAWN",
    });
    // A withdrawal is a decision, not a source failure for the monitors.
    const failures = await f.t.run((ctx) => ctx.db.query("operationalFailures").collect());
    expect(failures.some((row) => row.code === "CAPTURE_RELEASE_WITHDRAWN")).toBe(false);
    const op = (await f.t.run((ctx) => ctx.db.get("operations", stream.operationId)))!;
    expect(op.state).toBe("paused");
  });
});
