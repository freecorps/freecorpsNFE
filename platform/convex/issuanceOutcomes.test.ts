import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { person, usePlatformEnvironment } from "../../tests/helpers/platform";
import { VER_APLIC } from "./lib/issuanceValues";
import { effectPossible } from "./lib/operationCore";
// Same source module the platform resolves under test (vite.config.ts aliases the
// workspace packages to src), so the XSD catalog is registered once.
import {
  MAX_XML_BYTES,
  nacional,
  validatePedRegEventoXml,
} from "../../packages/fiscal-nfse/src/index";
import * as fiscalBuild from "../../packages/fiscal-nfse/src/build";
import * as fiscalEvents from "../../packages/fiscal-nfse/src/events";
import {
  fixture,
  type Fixture,
  domestic,
  code,
  request,
  cancel,
  view,
  drive,
  xmlOf,
  simulation,
  PRODREST,
} from "../../tests/helpers/issuance";

/**
 * Issuance outcomes: idempotency and numbering, the XML limit, uncertain outcomes and cancellation.
 * Every company, CNPJ, CPF and taker is synthetic; nothing here reaches a tax authority, so
 * nothing here proves an authorization.
 */
const NOW = Date.UTC(2026, 9, 8, 15); // Thursday, 08/10/2026 12:00 in Brasília

usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3257",
  secret: "synthetic-issuance",
  now: NOW,
});

describe("idempotência e numeração", () => {
  it("a mesma chave devolve o mesmo efeito, antes e depois da autorização", async () => {
    const f = await fixture();
    const first = await request(f, "same", domestic());
    const again = await request(
      f,
      "same",
      domestic({ description: "  Licença de uso de software,  outubro de 2026 " }),
    );
    expect(again).toMatchObject({ reused: true, issuance: { id: first.issuance.id, number: 1 } });
    await drive(f.t, first.issuance.operationId);
    // A later profile change does not reopen an accepted request.
    await f.t.run(async (ctx) => {
      const profile = (await ctx.db.query("nfseProfiles").first())!;
      await ctx.db.patch("nfseProfiles", profile._id, { activities: [] });
    });
    expect(await request(f, "same", domestic())).toMatchObject({
      reused: true,
      issuance: { id: first.issuance.id, state: "authorized" },
    });
    expect(
      await code(request(f, "same", domestic({ amount: { currency: "BRL", value: "999" } }))),
    ).toBe("IDEMPOTENCY_CONFLICT");
    const counts = await f.t.run(async (ctx) => ({
      issuances: (await ctx.db.query("issuances").collect()).length,
      sequence: (await ctx.db.query("dpsSequences").first())?.last,
    }));
    expect(counts).toEqual({ issuances: 1, sequence: 1 });
  });

  it("pedidos concorrentes recebem números distintos e sequenciais", async () => {
    const f = await fixture();
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => request(f, `concorrente-${i}`, domestic())),
    );
    const numbers = results.map((r) => r.issuance.number).sort((a, b) => a - b);
    expect(numbers).toEqual([1, 2, 3, 4, 5, 6]);
    expect(new Set(results.map((r) => r.issuance.dpsId)).size).toBe(6);
    expect((await f.t.run((ctx) => ctx.db.query("dpsSequences").first()))?.last).toBe(6);
  });

  it("rejeição definitiva consome o número sem reutilizá-lo", async () => {
    const f = await fixture();
    const rejected = await request(
      f,
      "rejeitar",
      domestic({ description: "Teste [simular:rejeicao]" }),
    );
    const op = await drive(f.t, rejected.issuance.operationId);
    expect(op).toMatchObject({ state: "failed", code: "ADN_REJECTED" });
    const done = await view(f, rejected.issuance.id);
    expect(done).toMatchObject({ state: "rejected", code: "ADN_REJECTED", number: 1 });
    expect(done.rejections[0]).toMatchObject({ code: "SIM100" });
    expect(done.accessKey).toBeNull();
    const next = await request(f, "depois", domestic());
    expect(next.issuance.number).toBe(2);
    expect(await code(cancel(f, "c", rejected.issuance.id, "Cancelamento de nota rejeitada"))).toBe(
      "ISSUANCE_NOT_CANCELLABLE",
    );
  });
});

describe("limite de XML da emissão", () => {
  afterEach(() => vi.restoreAllMocks());
  // Multibyte text proves that the limit measures UTF-8 bytes, not string length.
  const oversized = () => "é".repeat(MAX_XML_BYTES / 2 + 1);

  it("rejeita DPS local acima do teto sem envio nem nova tentativa", async () => {
    const f = await fixture();
    const build = fiscalBuild.buildDps;
    vi.spyOn(fiscalBuild, "buildDps").mockImplementation((input) => ({
      ...build(input),
      xml: oversized(),
    }));
    const accepted = await request(f, "dps-grande", domestic());
    const operationId = accepted.issuance.operationId;
    expect(await drive(f.t, operationId, 2)).toMatchObject({
      state: "failed",
      code: "NFSE_XML_LIMIT",
      uncertain: false,
    });
    expect(await view(f, accepted.issuance.id)).toMatchObject({
      state: "rejected",
      code: "NFSE_XML_LIMIT",
      artifacts: [],
    });
    expect(await simulation(f.t, accepted.issuance.dpsId)).toBeNull();
    expect(await f.t.run((ctx) => ctx.db.query("operationAttempts").collect())).toHaveLength(1);
  });

  it("rejeita pedido local de cancelamento acima do teto e preserva a nota", async () => {
    const f = await fixture();
    const accepted = await request(f, "nota", domestic());
    await drive(f.t, accepted.issuance.operationId);
    const build = fiscalEvents.buildCancelEvent;
    vi.spyOn(fiscalEvents, "buildCancelEvent").mockImplementation((input) => ({
      ...build(input),
      xml: oversized(),
    }));
    const submit = vi.spyOn(nacional, "submitCancelEvent");
    const requested = await cancel(
      f,
      "cancelar",
      accepted.issuance.id,
      "Erro na emissão sintética",
    );
    expect(await drive(f.t, requested.issuance.cancellation!.operationId, 2)).toMatchObject({
      state: "failed",
      code: "NFSE_XML_LIMIT",
      uncertain: false,
    });
    expect(submit).not.toHaveBeenCalled();
    expect(await view(f, accepted.issuance.id)).toMatchObject({
      state: "authorized",
      cancellation: { state: "rejected", code: "NFSE_XML_LIMIT" },
    });
    expect(await xmlOf(f.t, accepted.issuance.id, "cancel-request")).toEqual([]);
  });

  it("resposta autorizada acima do teto fica incerta e é recuperada sem reenviar DPS", async () => {
    const f = await fixture();
    const submit = nacional.submitDps.bind(nacional);
    const sent = vi.spyOn(nacional, "submitDps").mockImplementationOnce(async (...args) => {
      const result = await submit(...args);
      return result.kind === "success"
        ? { ...result, nfseXml: `${result.nfseXml}<!--${oversized()}-->` }
        : result;
    });
    const accepted = await request(f, "resposta-grande", domestic());
    expect(await drive(f.t, accepted.issuance.operationId)).toMatchObject({
      state: "reconciling",
      code: "NFSE_XML_LIMIT",
      uncertain: true,
    });
    expect((await view(f, accepted.issuance.id)).state).toBe("processing");
    expect(await xmlOf(f.t, accepted.issuance.id, "dps")).toHaveLength(1);
    expect((await drive(f.t, accepted.issuance.operationId)).state).toBe("succeeded");
    expect(sent).toHaveBeenCalledTimes(1);
    expect(await view(f, accepted.issuance.id)).toMatchObject({ state: "authorized" });
  });
});

describe("desfechos incertos e reconciliação", () => {
  it("indisponibilidade transitória volta a tentar, consultando antes de reenviar", async () => {
    const f = await fixture();
    const accepted = await request(
      f,
      "503",
      domestic({ description: "Teste [simular:indisponivel]" }),
    );
    const first = await drive(f.t, accepted.issuance.operationId);
    expect(first).toMatchObject({ state: "retry_wait", code: "ADN_UNAVAILABLE", uncertain: false });
    const done = await drive(f.t, accepted.issuance.operationId);
    expect(done.state).toBe("succeeded");
    expect((await view(f, accepted.issuance.id)).state).toBe("authorized");
    expect((await simulation(f.t, accepted.issuance.dpsId))?.posts).toBe(2);
  });

  it("com o fisco fora o tempo todo, a emissão espera minutos entre tentativas antes de pausar (#679)", async () => {
    const f = await fixture();
    const accepted = await request(
      f,
      "fora",
      domestic({ description: "Teste [simular:indisponivel]" }),
    );
    const operationId = accepted.issuance.operationId;
    const start = Date.now();
    const waits: number[] = [];
    let op = (await f.t.run((ctx) => ctx.db.get("operations", operationId)))!;
    const possible = () => f.t.run((ctx) => effectPossible(ctx, op));
    expect(await possible()).toBe(false);
    while (op.state === "queued" || op.state === "retry_wait") {
      // The simulated authority answers 503 to every submission: its count starts over each time.
      await f.t.run(async (ctx) => {
        const row = (await ctx.db.query("issuanceSimulations").collect()).find(
          (s) => s.dpsId === accepted.issuance.dpsId,
        );
        if (row) await ctx.db.delete("issuanceSimulations", row._id);
      });
      const before = Date.now();
      op = await drive(f.t, operationId);
      if (op.state === "retry_wait") {
        expect(op).toMatchObject({ code: "ADN_UNAVAILABLE", uncertain: false });
        // It was sent: losing the access now must not suggest a request that could issue again.
        expect(await possible()).toBe(true);
        waits.push(op.nextAttemptAt - before);
      }
    }
    expect(op).toMatchObject({ state: "paused", code: "ATTEMPTS_EXHAUSTED", attempts: 6 });
    expect(waits.length).toBe(5);
    expect(Math.min(...waits)).toBeGreaterThanOrEqual(60_000);
    // About 17 minutes between the first submission and the pause, never the old minute.
    expect(Date.now() - start).toBeGreaterThanOrEqual(15 * 60_000);
    expect((await view(f, accepted.issuance.id)).state).toBe("processing");
  });

  it("timeout com nota autorizada: a reconciliação encontra a NFS-e sem reenviar", async () => {
    const f = await fixture();
    const accepted = await request(
      f,
      "timeout",
      domestic({ description: "Teste [simular:timeout]" }),
    );
    const lost = await drive(f.t, accepted.issuance.operationId);
    expect(lost).toMatchObject({
      state: "reconciling",
      uncertain: true,
      code: "TRANSPORT_UNCERTAIN",
    });
    expect((await view(f, accepted.issuance.id)).state).toBe("processing");
    const done = await drive(f.t, accepted.issuance.operationId);
    expect(done.state).toBe("succeeded");
    const recovered = await f.t.run((ctx) => ctx.db.get("issuances", accepted.issuance.id));
    expect(recovered).toMatchObject({
      state: "authorized",
      recoveredByConsult: true,
      submissions: 1,
    });
    expect((await simulation(f.t, accepted.issuance.dpsId))?.posts).toBe(1);
    const attempts = await f.t.run((ctx) =>
      ctx.db
        .query("operationAttempts")
        .withIndex("by_operationId_and_generation_and_fence", (q) =>
          q.eq("operationId", accepted.issuance.operationId),
        )
        .collect(),
    );
    expect(attempts.map((a) => a.mode)).toEqual(["execute", "reconcile"]);
  });

  it("timeout sem nota: a consulta confirma ausência e reenvia o mesmo XML e nDPS", async () => {
    const f = await fixture();
    const accepted = await request(f, "perda", domestic({ description: "Teste [simular:perda]" }));
    expect((await drive(f.t, accepted.issuance.operationId)).state).toBe("reconciling");
    const before = await xmlOf(f.t, accepted.issuance.id, "dps");
    expect((await drive(f.t, accepted.issuance.operationId)).state).toBe("succeeded");
    const done = await view(f, accepted.issuance.id);
    expect(done).toMatchObject({ state: "authorized", number: 1 });
    expect(await xmlOf(f.t, accepted.issuance.id, "dps")).toEqual(before);
    expect((await simulation(f.t, accepted.issuance.dpsId))?.posts).toBe(2);
    expect((await f.t.run((ctx) => ctx.db.get("issuances", done.id)))?.submissions).toBe(2);
  });

  it("retomada manual de emissão incerta com tentativas esgotadas reconcilia sem reenviar (#197)", async () => {
    const f = await fixture();
    const accepted = await request(
      f,
      "presa",
      domestic({ description: "Teste [simular:timeout]" }),
    );
    const operationId = accepted.issuance.operationId;
    expect((await drive(f.t, operationId)).state).toBe("reconciling");
    // The state observed on #197: every attempt spent, paused while uncertain.
    await f.t.run((ctx) =>
      ctx.db.patch("operations", operationId, {
        state: "paused",
        stage: "calling",
        code: "RECONCILIATION_REQUIRED",
        generation: 9,
        attempts: 6,
        maxAttempts: 6,
        recoveryAttempts: 5,
        uncertain: true,
        leaseUntil: 0,
        recoveryAt: undefined,
        workId: undefined,
      }),
    );
    const retry = (actor: typeof f.owner) =>
      actor.mutation(api.operations.control, {
        operationId,
        action: "retry",
        expectedGeneration: 9,
      });
    const viewer = await person(f.t, f.scope.organizationId, "viewer", {
      companyId: f.scope.companyId,
    });
    expect(await code(retry(viewer))).toBe("SCOPE_DENIED");
    const other = await fixture(f.t);
    expect(await code(retry(other.owner))).toBe("NOT_FOUND");
    expect((await f.t.run((ctx) => ctx.db.get("operations", operationId)))?.state).toBe("paused");
    await retry(f.owner);
    expect(await f.t.run((ctx) => ctx.db.get("operations", operationId))).toMatchObject({
      state: "reconciling",
      code: "MANUAL_RECONCILE",
      attempts: 6,
      maxAttempts: 7,
    });
    const done = await drive(f.t, operationId);
    expect(done).toMatchObject({ state: "succeeded", attempts: 7 });
    expect(await f.t.run((ctx) => ctx.db.get("issuances", accepted.issuance.id))).toMatchObject({
      state: "authorized",
      recoveredByConsult: true,
      submissions: 1,
    });
    expect((await simulation(f.t, accepted.issuance.dpsId))?.posts).toBe(1);
    const attempts = await f.t.run((ctx) =>
      ctx.db
        .query("operationAttempts")
        .withIndex("by_operationId_and_generation_and_fence", (q) =>
          q.eq("operationId", operationId),
        )
        .collect(),
    );
    expect(attempts.map((a) => a.mode)).toEqual(["execute", "reconcile"]);
  });

  it("DPS duplicada no reenvio é incerta e se resolve pela consulta, nunca por rejeição", async () => {
    const f = await fixture();
    const accepted = await request(
      f,
      "dup",
      domestic({ description: "Teste [simular:duplicada]" }),
    );
    expect((await drive(f.t, accepted.issuance.operationId)).state).toBe("reconciling");
    const second = await drive(f.t, accepted.issuance.operationId);
    expect(second).toMatchObject({ state: "reconciling", code: "DPS_ALREADY_EXISTS" });
    const done = await drive(f.t, accepted.issuance.operationId);
    expect(done.state).toBe("succeeded");
    expect((await view(f, accepted.issuance.id)).state).toBe("authorized");
    expect((await simulation(f.t, accepted.issuance.dpsId))?.posts).toBe(2);
  });
});

describe("cancelamento", () => {
  async function authorized(f: Fixture, key = "base") {
    const accepted = await request(f, key, domestic());
    await drive(f.t, accepted.issuance.operationId);
    return accepted.issuance.id;
  }

  it("cancela, preserva pedido e evento, e um pedido repetido não cria outro efeito", async () => {
    const f = await fixture();
    const id = await authorized(f);
    const reason = "Serviço faturado em duplicidade";
    const requested = await cancel(f, "cancelar", id, reason);
    expect(requested).toMatchObject({
      reused: false,
      issuance: { state: "authorized", cancellation: { state: "processing", sequence: 1 } },
    });
    const op = await drive(f.t, requested.issuance.cancellation!.operationId);
    expect(op.state).toBe("succeeded");
    const done = await view(f, id);
    expect(done).toMatchObject({
      state: "cancelled",
      cancellation: { state: "registered", alreadyRegistered: false },
    });
    const [event] = await xmlOf(f.t, id, "cancel-request");
    expect(event).toContain(`Id="PRE${done.accessKey}101101"`);
    // The official XSD has no nPedRegEvento; the sequence stays internal.
    expect(event).not.toContain("nPedRegEvento");
    expect(event).toContain(`<verAplic>${VER_APLIC}</verAplic>`);
    expect(validatePedRegEventoXml(event!, PRODREST)).toEqual({ valid: true });
    const registered = await xmlOf(f.t, id, "cancel-event");
    expect(registered).toHaveLength(1);
    expect(registered[0]).toMatch(
      /^<evento [^>]*versao="1\.02">.*<pedRegEvento [^>]*versao="1\.02">/s,
    );
    expect(await cancel(f, "cancelar", id, reason)).toMatchObject({ reused: true });
    expect(await cancel(f, "outra-chave", id, "Outro motivo qualquer de teste")).toMatchObject({
      reused: true,
      issuance: { state: "cancelled" },
    });
    expect((await f.t.run((ctx) => ctx.db.query("issuanceCancellations").collect())).length).toBe(
      1,
    );
  });

  it("cancelamento rejeitado mantém a nota autorizada e o próximo usa o pedido seguinte", async () => {
    const f = await fixture();
    const id = await authorized(f);
    const rejected = await cancel(f, "c1", id, "Pedido sintético [simular:rejeicao]");
    const op = await drive(f.t, rejected.issuance.cancellation!.operationId);
    expect(op).toMatchObject({ state: "failed", code: "ADN_REJECTED" });
    const after = await view(f, id);
    expect(after).toMatchObject({
      state: "authorized",
      cancellation: { state: "rejected", code: "ADN_REJECTED" },
    });
    expect(after.cancellation?.rejections[0]?.code).toBe("SIM200");
    const retry = await cancel(f, "c2", id, "Erro na emissão da nota sintética");
    expect(retry.issuance.cancellation?.sequence).toBe(2);
    await drive(f.t, retry.issuance.cancellation!.operationId);
    expect((await view(f, id)).state).toBe("cancelled");
  });

  it("timeout no cancelamento reenvia o mesmo pedido e aceita 'evento já registrado'", async () => {
    const f = await fixture();
    const id = await authorized(f);
    const requested = await cancel(f, "c", id, "Pedido sintético [simular:timeout]");
    const operationId = requested.issuance.cancellation!.operationId;
    expect((await drive(f.t, operationId)).state).toBe("reconciling");
    expect((await drive(f.t, operationId)).state).toBe("succeeded");
    expect(await view(f, id)).toMatchObject({
      state: "cancelled",
      cancellation: { alreadyRegistered: true },
    });
    expect(await xmlOf(f.t, id, "cancel-request")).toHaveLength(1);
  });

  it("com 20 pedidos rejeitados antes, o timeout do 21º reusa o XML dele e a nota segue com os arquivos (#1350)", async () => {
    const f = await fixture();
    const id = await authorized(f);
    for (let i = 1; i <= 20; i++) {
      const rejected = await cancel(f, `c${i}`, id, "Pedido sintético [simular:rejeicao]");
      await drive(f.t, rejected.issuance.cancellation!.operationId);
    }
    const last = await cancel(f, "c21", id, "Pedido sintético [simular:timeout]");
    const { id: cancellationId, operationId, sequence } = last.issuance.cancellation!;
    expect(sequence).toBe(21);
    expect((await drive(f.t, operationId)).state).toBe("reconciling");
    expect((await drive(f.t, operationId)).state).toBe("succeeded");
    const own = await f.t.run(async (ctx) =>
      (await ctx.db.query("issuanceArtifacts").collect()).filter(
        (row) => row.cancellationId === cancellationId,
      ),
    );
    expect(own.map((row) => row.kind).sort()).toEqual(["cancel-event", "cancel-request"]);
    expect(await xmlOf(f.t, id, "cancel-request")).toHaveLength(21);

    const detail = await f.owner.query(api.issuanceConsole.detail, {
      organizationId: f.where.organizationId,
      companyId: f.where.companyId,
      environment: "sandbox",
      issuanceId: id,
    });
    expect(detail.issuance).toMatchObject({ state: "cancelled", historyTruncated: true });
    const listed = detail.issuance.artifacts;
    expect(listed.slice(-3).map((row) => row.kind)).toEqual(["danfse", "dps", "nfse"]);
    expect(listed.map((row) => row.id)).toEqual(expect.arrayContaining(own.map((row) => row._id)));
    expect(new Set(listed.map((row) => row.id)).size).toBe(listed.length);
    const requests = listed.filter((row) => row.kind === "cancel-request");
    expect(requests[0]!.id).toBe(own.find((row) => row.kind === "cancel-request")!._id);
    expect(detail.eventsTruncated).toBe(false);
  });

  it("depois de 100 pedidos a sequência segue crescendo, também sobre linhas já repetidas, e o histórico mostra o fim (#1350)", async () => {
    const f = await fixture();
    const id = (await authorized(f)) as Id<"issuances">;
    const first = await cancel(f, "c1", id, "Pedido sintético [simular:rejeicao]");
    await drive(f.t, first.issuance.cancellation!.operationId);
    // Histórico gravado antes da correção: 102 pedidos, os dois últimos com a sequência 101.
    await f.t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db.query("issuanceCancellations").first())!;
      for (let sequence = 2; sequence <= 102; sequence++)
        await ctx.db.patch("issuances", id, {
          cancellationId: await ctx.db.insert("issuanceCancellations", {
            ...row,
            sequence: Math.min(sequence, 101),
          }),
        });
      for (let i = 0; i < 100; i++)
        await ctx.db.insert("issuanceEvents", {
          organizationId: row.organizationId,
          issuanceId: id,
          kind: "cancel_rejected",
          createdAt: Date.now(),
        });
    });
    const reason = "Pedido sintético [simular:rejeicao]";
    // Dois pedidos ao mesmo tempo: um cria a linha, o outro encontra o pedido em andamento.
    const both = await Promise.all([cancel(f, "a", id, reason), cancel(f, "b", id, reason)]);
    expect(both.filter((item) => item.reused)).toHaveLength(1);
    expect(both.map((item) => item.issuance.cancellation!.sequence)).toEqual([102, 102]);
    await drive(f.t, both[0]!.issuance.cancellation!.operationId);
    const next = await cancel(f, "c", id, "Serviço faturado em duplicidade");
    expect(next.issuance.cancellation!.sequence).toBe(103);
    await drive(f.t, next.issuance.cancellation!.operationId);
    const sequences = await f.t.run(async (ctx) =>
      (await ctx.db.query("issuanceCancellations").collect()).map((row) => row.sequence),
    );
    expect(sequences.slice(-4)).toEqual([101, 101, 102, 103]);

    const detail = await f.owner.query(api.issuanceConsole.detail, {
      organizationId: f.where.organizationId,
      companyId: f.where.companyId,
      environment: "sandbox",
      issuanceId: id,
    });
    expect(detail.eventsTruncated).toBe(true);
    expect(detail.events).toHaveLength(100);
    expect(detail.events.slice(-3).map((event) => event.kind)).toEqual([
      "cancel_requested",
      "cancel_submitted",
      "cancelled",
    ]);
  });
});
