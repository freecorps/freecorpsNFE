import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import * as certificateTransport from "./lib/certificateTransport";
import { ROOT_YR_BY_X1 } from "./lib/nfePortalTrust";
import { LEASE_MS } from "./lib/operationValues";
import {
  HOUR,
  KEY,
  PROTOCOL,
  ask,
  authority,
  awarenessFixture,
  check,
  code,
  garbage,
  installA1,
  look,
  manager,
  meanwhile,
  operation,
  outcome,
  processDocuments,
  processed,
  refused,
  rowOf,
  runOnce,
  runToEnd,
  sendsOfNote,
  settle,
  timeout,
  uses,
  type Awareness,
} from "../../tests/helpers/manifestation";
import { distributionXml } from "../../tests/helpers/distribution";
import { fixture as corpus } from "../../tests/helpers/nfe-corpus";
import { archiveCompany, companyCommand, person, stubBuildSha } from "../../tests/helpers/platform";
import { development, stub } from "../../tests/helpers/siteCapture";

/**
 * What each send of an awareness proves and what is sent next (#590): the event is irreversible,
 * so an answer is never lost, an unknown result is never called a failure, and no second event
 * follows one whose fate is unknown. Synthetic authority and A1 only.
 */
stubBuildSha("a".repeat(40));
beforeEach(() => {
  vi.useFakeTimers();
  stub(development);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const MINUTE = 60_000;
/** Nothing an awareness leaves behind holds the organization's archive (`assertQuiescent`). */
async function expectQuiet(f: Awareness) {
  const { ops, leases } = await f.t.run(async (ctx) => ({
    ops: (await ctx.db.query("operations").collect()).filter(
      (op) => op.task.name === "nfe.manifest",
    ),
    leases: await ctx.db.query("usageLeases").collect(),
  }));
  for (const op of ops) {
    expect(["succeeded", "failed"]).toContain(op.state);
    expect(op.uncertain).toBe(false);
    expect(op.recoveryAt).toBeUndefined();
  }
  const ids = new Set(ops.map((op) => String(op._id)));
  expect(leases.filter((lease) => ids.has(lease.key))).toEqual([]);
}
const gaps = async (f: Awareness) => {
  const starts = (await sendsOfNote(f)).map((send) => send.startedAt);
  return starts.slice(1).map((at, i) => Math.round((at - starts[i]!) / MINUTE));
};
const pause = async (f: Awareness, id: Id<"operations">) => {
  const owner = await manager(f);
  const { generation } = await operation(f, id);
  await owner.mutation(api.operations.control, {
    operationId: id,
    action: "pause",
    expectedGeneration: generation,
  });
};
const demote = (f: Awareness) =>
  f.t.run((ctx) => ctx.db.patch("memberships", f.owner.membershipId, { role: "viewer" }));
const unread = async (f: Awareness) =>
  (await sendsOfNote(f)).filter((s) => s.answeredAt !== undefined && s.readAt === undefined);
describe("desfecho de um envio", () => {
  it.each(["135", "136"])(
    "%s: registrada, com protocolo, comprovante e auditoria",
    async (status) => {
      const f = await awarenessFixture();
      const fisco = authority(processed(status));
      const id = await ask(f);
      const done = await runToEnd(f, id);
      expect(done).toMatchObject({ state: "succeeded", code: status, uncertain: false });
      const trail = await f.t.run((ctx) => ctx.db.query("operationalAudit").collect());
      expect(
        trail.filter((r) => r.operationId === id && r.action === "operation.succeeded"),
      ).toMatchObject([{ code: status }]);
      expect(await outcome(f)).toMatchObject({
        state: "registered",
        code: status,
        protocol: PROTOCOL,
      });
      const [send] = await sendsOfNote(f);
      expect(send!.proc).toContain("<procEventoNFe");
      expect(send!.proc).toContain(`<nProt>${PROTOCOL}</nProt>`);
      expect(new TextDecoder().decode(send!.response!)).toContain(`<cStat>${status}</cStat>`);
      expect(fisco.sent[0]!.event).toContain(`Id="ID210210${KEY}01"`);
      expect(fisco.sent[0]!.event).toContain("<tpAmb>1</tpAmb><CNPJ>00000000000191</CNPJ>");
      // The host leaves this link out of its chain; without it the TLS is refused.
      expect(fisco.spy.mock.calls[0]![0]).toMatchObject({ chainLink: ROOT_YR_BY_X1 });
      expect(fisco.spy.mock.calls[0]![0].ca).toBeUndefined();
      // The call ends before the lease, so the attempt that asked keeps its own answer.
      expect(fisco.sent[0]!.timeoutMs).toBeLessThan(LEASE_MS);
      expect(await uses(f)).toEqual(["authorized", "success", "registered"]);
      const audit = await f.t.run((ctx) => ctx.db.query("certificateAudit").collect());
      expect(audit.find((row) => row.result === "registered")).toMatchObject({
        protocol: PROTOCOL,
        actor: `membership:${f.owner.membershipId}`,
        operationId: id,
      });
      await expectQuiet(f);
    },
  );

  it.each([
    [processed("573"), "succeeded", { state: "already-registered", code: "573" }],
    [processed("655"), "failed", { state: "rejected", code: "655" }],
    [processed("596"), "failed", { state: "rejected", code: "596" }],
    // The codes that make a batch wait are a plain rejection on the event itself.
    [processed("108"), "failed", { state: "rejected", code: "108" }],
    [processed("656"), "failed", { state: "rejected", code: "656" }],
    [refused("215"), "failed", { state: "not-processed", code: "215" }],
  ] as const)("resposta definitiva %#: um envio só", async (reply, state, expected) => {
    const f = await awarenessFixture();
    const fisco = authority(reply);
    const done = await runToEnd(f, await ask(f));
    expect(done).toMatchObject({ state, code: expected.code });
    expect(await outcome(f)).toEqual(expected);
    expect(fisco.sent).toHaveLength(1);
    expect((await uses(f)).filter((result) => result === "registered")).toHaveLength(0);
    await expectQuiet(f);
  });

  it("rejeição ou lote recusado depois de um timeout não apaga a incerteza nem reenvia sozinho", async () => {
    for (const [reply, status] of [
      [processed("650"), "650"],
      [refused("215"), "215"],
    ] as const) {
      const f = await awarenessFixture();
      const fisco = authority(timeout, reply);
      expect(await runToEnd(f, await ask(f))).toMatchObject({ state: "failed", code: status });
      expect(await outcome(f)).toEqual({ state: "uncertain", code: status });
      expect(fisco.sent).toHaveLength(2);
      expect((await look(f)).manifestation).toMatchObject({
        outcome: { state: "uncertain" },
        checkAt: expect.any(Number),
        retryAt: null,
      });
      await expectQuiet(f);
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      stub(development);
    }
  });

  it("uma resposta ilegível é incerta, fica guardada e leva ao reenvio do mesmo evento", async () => {
    const f = await awarenessFixture();
    const fisco = authority(garbage, processed("573"));
    const id = await ask(f);
    expect(await runOnce(f, id)).toMatchObject({ state: "reconciling" });
    expect(await outcome(f)).toEqual({
      state: "uncertain",
      code: "MANIFESTATION_RESPONSE_INVALID",
    });
    expect(new TextDecoder().decode((await sendsOfNote(f))[0]!.response!)).toContain("503 Service");
    expect((await runToEnd(f, id)).state).toBe("succeeded");
    expect(fisco.sent[1]!.event).toBe(fisco.sent[0]!.event);
  });

  it("o que provadamente não saiu não conta: assina de novo, para em cinco tentativas e deixa pedir outra vez", async () => {
    const f = await awarenessFixture();
    const unsent = vi.spyOn(certificateTransport, "provenUnsent").mockReturnValue(true);
    const fisco = authority(() => new Error("CERTIFICATE_NETWORK_ERROR"));
    const done = await runToEnd(f, await ask(f));
    expect(done).toMatchObject({ state: "failed", code: "MANIFESTATION_ATTEMPTS_EXHAUSTED" });
    expect(await outcome(f)).toEqual({ state: "not-sent" });
    expect(fisco.sent).toHaveLength(5);
    expect(new Set(fisco.sent.map((s) => s.event)).size).toBe(5);
    expect(await gaps(f)).toEqual([5, 5, 5, 5]);
    await expectQuiet(f);
    unsent.mockReturnValue(false);
    authority(processed("135"));
    expect((await runToEnd(f, await ask(f))).state).toBe("succeeded");
  });

  it("um lote recusado seguido de tentativa que não saiu continua não registrado", async () => {
    const f = await awarenessFixture();
    const unsent = vi.spyOn(certificateTransport, "provenUnsent").mockReturnValue(true);
    authority(refused("108"), timeout, processed("135"));
    const id = await ask(f);
    await runOnce(f, id);
    await runOnce(f, id);
    expect(await outcome(f)).toEqual({ state: "not-processed", code: "108" });
    unsent.mockRestore();
    expect((await runToEnd(f, id)).state).toBe("succeeded");
  });
});

describe("o retorno pertence ao envio", () => {
  const during: [string, (f: Awareness, id: Id<"operations">) => Promise<unknown>][] = [
    ["acesso retirado", (f) => demote(f)],
    ["A1 renovado", (f) => installA1(f, 2)],
    ["liberação retirada", (f) => f.setRelease(false)],
    ["interrompida por uma pessoa", (f, id) => pause(f, id)],
    [
      "lease vencido e recuperado",
      async (f, id) => {
        vi.setSystemTime(Date.now() + LEASE_MS + 1000);
        await f.t.mutation(internal.operations.recoverOne, { operationId: id });
      },
    ],
  ];
  it.each(during)("%s durante a chamada: o 135 não se perde", async (_, change) => {
    const f = await awarenessFixture();
    let id: Id<"operations">;
    const fisco = authority(meanwhile(() => change(f, id), processed("135")));
    id = await ask(f);
    await runToEnd(f, id);
    // An attempt that lost its claim leaves the reading to the job scheduled with the answer.
    await settle(f);
    expect(await outcome(f)).toMatchObject({ state: "registered", protocol: PROTOCOL });
    expect(fisco.sent).toHaveLength(1);
    expect(await uses(f)).toEqual(["authorized", "success", "registered"]);
    await expectQuiet(f);
  });

  it.each(during)(
    "%s durante a chamada, sem resposta: fica incerta e a operação encerra",
    async (_, change) => {
      const f = await awarenessFixture();
      let id: Id<"operations">;
      authority(
        meanwhile(() => change(f, id), timeout),
        processed("573"),
      );
      id = await ask(f);
      await runOnce(f, id);
      expect((await outcome(f)).state).toBe("uncertain");
      await runToEnd(f, id);
      await expectQuiet(f);
    },
  );

  it("interromper depois do retorno não muda nada: a operação já acabou", async () => {
    const f = await awarenessFixture();
    authority(processed("135"));
    const id = await ask(f);
    await runToEnd(f, id);
    expect(await code(pause(f, id))).toBe("OPERATION_CONFLICT");
    expect(await operation(f, id)).toMatchObject({ state: "succeeded", code: "135" });
  });

  it("uma chamada sem resposta que volta tarde só melhora o que se sabe", async () => {
    const f = await awarenessFixture();
    authority(timeout);
    const id = await ask(f);
    await runOnce(f, id);
    await pause(f, id);
    const [send] = await sendsOfNote(f);
    const answer = (await processed("135")({
      lot: send!.lot,
      event: send!.event,
      certificate: "",
    })) as string;
    const body = new TextEncoder().encode(answer);
    const keep = (operationId: Id<"operations">, bytes = body) =>
      f.t.mutation(internal.manifestationProcessing.keep, {
        sendId: send!._id,
        operationId,
        result: { kind: "answer", httpStatus: 200, body: bytes.buffer as ArrayBuffer, sha256: "0" },
      });
    // Another operation, an answer past the limit and a second answer are refused.
    const other = await f.t.run(async (ctx) =>
      (await ctx.db.query("operations").collect()).find((op) => op._id !== id),
    );
    expect(await keep(other!._id)).toBe(false);
    expect(await keep(id, new Uint8Array(32 * 1024 + 1))).toBe(false);
    expect(await keep(id)).toBe(true);
    expect(await keep(id)).toBe(false);
    await settle(f);
    expect(await outcome(f)).toMatchObject({ state: "registered", protocol: PROTOCOL });
    await expectQuiet(f);
  });

  /** An answer kept whose reading never ran: the worker died right after keeping it. */
  async function unreadFixture() {
    const f = await awarenessFixture();
    const fisco = authority(processed("135"));
    const id = await ask(f);
    const op = await operation(f, id);
    const claimed = (await f.t.mutation(internal.operations.claim, {
      operationId: id,
      generation: op.generation,
    }))!;
    const claim = { operationId: id, generation: claimed.generation, fence: claimed.fence };
    await f.t.mutation(internal.operations.beginEffect, claim);
    const lot = "100";
    const marked = (await f.t.mutation(internal.manifestationProcessing.mark, {
      ...claim,
      lot,
      event: "<evento/>",
      receivedAt: "2026-09-12T12:01:00-03:00",
    }))!;
    const answer = (await processed("135")({ lot, event: "", certificate: "" })) as string;
    await f.t.mutation(internal.manifestationProcessing.keep, {
      sendId: marked.sendId,
      operationId: id,
      result: {
        kind: "answer",
        httpStatus: 200,
        body: new TextEncoder().encode(answer).buffer as ArrayBuffer,
        sha256: "0",
      },
    });
    // Drops the scheduled reading, as an action Convex never repeats.
    await f.t.run(async (ctx) => {
      for (const job of await ctx.db.system.query("_scheduled_functions").collect())
        if (job.name.includes("manifestationWorker") && job.state.kind === "pending")
          await ctx.scheduler.cancel(job._id);
    });
    expect(await unread(f)).toHaveLength(1);
    expect(await outcome(f)).toEqual({ state: "uncertain", code: null });
    return { f, id, fisco, sendId: marked.sendId };
  }

  it("a gravação do retorno que falha uma vez se repete com os mesmos bytes", async () => {
    const f = await awarenessFixture();
    const fisco = authority((sent) => {
      vi.spyOn(Date, "now").mockImplementationOnce(() => {
        throw new Error("queda da gravação");
      });
      return processed("135")(sent);
    });
    expect(await runToEnd(f, await ask(f))).toMatchObject({ state: "succeeded", code: "135" });
    expect(fisco.sent).toHaveLength(1);
    expect(await outcome(f)).toMatchObject({ state: "registered", protocol: PROTOCOL });
    await expectQuiet(f);
  });

  it("queda entre guardar e ler: a próxima tentativa lê, sem outro envio", async () => {
    const { f, id, fisco } = await unreadFixture();
    vi.setSystemTime(Date.now() + LEASE_MS + 1000);
    await f.t.mutation(internal.operations.recoverOne, { operationId: id });
    expect(await runToEnd(f, id)).toMatchObject({ state: "succeeded", code: "135" });
    expect(fisco.sent).toHaveLength(0);
    expect(await outcome(f)).toMatchObject({ state: "registered", protocol: PROTOCOL });
    await expectQuiet(f);
  });

  it("queda entre guardar e ler, sem A1 nem acesso: a vigia refaz a leitura", async () => {
    const { f, sendId } = await unreadFixture();
    await demote(f);
    await f.t.run(async (ctx) => {
      const [head] = await ctx.db.query("certificateHeads").collect();
      await ctx.db.patch("certificateHeads", head!._id, { activeId: undefined });
    });
    await f.t.mutation(internal.manifestationProcessing.watch, { sendId, round: 0 });
    await settle(f);
    expect(await outcome(f)).toMatchObject({ state: "registered", protocol: PROTOCOL });
    await expectQuiet(f);
  });

  it("esgotada, a vigia avisa a Freecorps, guarda o retorno, e Conferir resultado lê sem enviar", async () => {
    const { f, id, fisco, sendId } = await unreadFixture();
    await pause(f, id);
    await f.t.mutation(internal.manifestationProcessing.watch, { sendId, round: 4 });
    const alerts = await f.t.run((ctx) => ctx.db.query("captureAlerts").collect());
    expect(alerts.filter((a) => a.operationId === id).map((a) => a.kind)).toContain(
      "operation_stalled",
    );
    expect(await unread(f)).toHaveLength(1);
    expect(await check(f)).toEqual({ operationId: id, reused: true });
    await settle(f);
    expect(await outcome(f)).toMatchObject({ state: "registered", protocol: PROTOCOL });
    expect(fisco.spy).not.toHaveBeenCalled();
  });

  it("a resposta guardada e não lida continua oferecida com a captura retirada e a empresa arquivada (#1040)", async () => {
    const { f, id, fisco } = await unreadFixture();
    await pause(f, id);
    await f.setRelease(false);
    await archiveCompany(f.t, f.scope.companyId);
    expect((await look(f)).manifestation).toMatchObject({ checkAt: 0, checkRefusal: null });
    expect(await check(f)).toEqual({ operationId: id, reused: true });
    await settle(f);
    expect(await outcome(f)).toMatchObject({ state: "registered", protocol: PROTOCOL });
    expect(fisco.spy).not.toHaveBeenCalled();
  });
});

describe("o que a nota oferece com a empresa parada (#1040)", () => {
  /** An uncertain awareness whose operation ended, past the wait of the last send. */
  async function uncertainFixture() {
    const f = await awarenessFixture();
    const fisco = authority(timeout, timeout, timeout, timeout, timeout, processed("573"));
    await runToEnd(f, await ask(f));
    vi.setSystemTime(Date.now() + 2 * HOUR);
    expect((await look(f)).manifestation).toMatchObject({
      outcome: { state: "uncertain" },
      checkAt: expect.any(Number),
      checkRefusal: null,
    });
    return { f, fisco };
  }
  const fetchXml = async (f: Awareness) =>
    code((await manager(f)).mutation(api.manifestations.fetchXml, f.note));

  it("captura retirada: nem conferir nem buscar o XML, que o servidor recusa", async () => {
    const { f } = await uncertainFixture();
    expect((await look(f)).xml).toBe("offered");
    await f.setRelease(false);
    expect(await look(f)).toMatchObject({
      refusal: "CAPTURE_FISCAL_DENIED",
      manifestation: { checkAt: null, checkRefusal: "CAPTURE_FISCAL_DENIED" },
      xml: "withheld",
    });
    expect(await code(check(f))).toBe("CAPTURE_FISCAL_DENIED");
    expect(await fetchXml(f)).toBe("NOT_FOUND");
  });

  it("arquivada: o XML não se busca, e o resultado incerto ainda se confere", async () => {
    const { f, fisco } = await uncertainFixture();
    await archiveCompany(f.t, f.scope.companyId);
    expect(await look(f)).toMatchObject({
      refusal: "COMPANY_ARCHIVED",
      manifestation: { checkAt: expect.any(Number), checkRefusal: null },
      xml: "withheld",
    });
    expect(await fetchXml(f)).toBe("COMPANY_ARCHIVED");
    const sent = fisco.sent.length;
    const { operationId, reused } = await check(f);
    expect(reused).toBe(false);
    await runToEnd(f, operationId!);
    expect(fisco.sent).toHaveLength(sent + 1);
    expect(await outcome(f)).toEqual({ state: "already-registered", code: "573" });
  });
});

describe("repetição", () => {
  it("cinco timeouts: os mesmos bytes, 5 minutos e depois de hora em hora, e a operação encerra incerta", async () => {
    const f = await awarenessFixture();
    const fisco = authority(timeout);
    const done = await runToEnd(f, await ask(f));
    expect(done).toMatchObject({ state: "failed", code: "MANIFESTATION_ATTEMPTS_EXHAUSTED" });
    expect(fisco.sent).toHaveLength(5);
    expect(new Set(fisco.sent.map((s) => s.event)).size).toBe(1);
    expect(new Set(fisco.sent.map((s) => s.lot)).size).toBe(5);
    expect(await gaps(f)).toEqual([5, 60, 60, 60]);
    expect(await outcome(f)).toEqual({ state: "uncertain", code: "CERTIFICATE_TIMEOUT" });
    await expectQuiet(f);
  });

  it("outra pessoa confere com o plano vencido e o A1 renovado: o mesmo evento, assinado pelo A1 antigo", async () => {
    const f = await awarenessFixture();
    const fisco = authority(timeout, timeout, timeout, timeout, timeout, processed("573"));
    await runToEnd(f, await ask(f));
    expect(await code(check(f))).toBe("MANIFESTATION_WAIT");
    // "Dar ciência" again only answers what exists: an unknown result never opens a new event.
    expect(await code(ask(f))).toBe("OK");
    expect(fisco.sent).toHaveLength(5);
    vi.setSystemTime(Date.now() + HOUR + 1000);
    const renewed = await installA1(f, 2);
    await f.t.run(async (ctx) => {
      const [plan] = await ctx.db.query("usagePlans").collect();
      await ctx.db.patch("usagePlans", plan!._id, { endsAt: Date.now() - 1 });
    });
    const admin = await person(f.t, f.scope.organizationId, "admin");
    const { operationId } = await admin.mutation(api.manifestations.check, f.note);
    expect((await runToEnd(f, operationId!)).state).toBe("succeeded");
    expect(fisco.sent[5]!.event).toBe(fisco.sent[0]!.event);
    const last = (await sendsOfNote(f)).at(-1)!;
    expect(last.certificateId).toBe(renewed);
    expect(last.signerCertificateId).not.toBe(renewed);
    expect(await rowOf(f)).toMatchObject({ request: 2, membershipId: admin.membershipId });
    await expectQuiet(f);
  });

  it("com termos novos, o evento incerto se repete pelos termos do pedido, e nenhum evento novo sai", async () => {
    const f = await awarenessFixture();
    const fisco = authority(timeout, timeout, timeout, timeout, timeout, processed("573"));
    await runToEnd(f, await ask(f));
    const old = "ciencia-operacao-2020-01-01";
    await f.t.run(async (ctx) => {
      const [terms] = await ctx.db.query("nfeManifestationTerms").collect();
      await ctx.db.patch("nfeManifestationTerms", terms!._id, { version: old });
    });
    const row = await rowOf(f);
    await f.t.run((ctx) => ctx.db.patch("nfeManifestations", row._id, { terms: old }));
    vi.setSystemTime(Date.now() + HOUR + 1000);
    expect((await runToEnd(f, (await check(f)).operationId!)).state).toBe("succeeded");
    expect(new Set(fisco.sent.map((s) => s.event)).size).toBe(1);
    expect(await rowOf(f)).toMatchObject({ request: 2, terms: old });
  });

  it.each(["108", "109", "656"])(
    "%s no lote: hora em hora, sem gastar tentativa, até o limite do pedido",
    async (status) => {
      const f = await awarenessFixture();
      const fisco = authority(refused(status));
      const id = await ask(f);
      const started = Date.now();
      const first = await runOnce(f, id);
      expect(first).toMatchObject({ state: "retry_wait", code: status, attempts: 0 });
      const done = await runToEnd(f, id);
      expect(done).toMatchObject({ state: "failed", code: "MANIFESTATION_ATTEMPTS_EXHAUSTED" });
      // NT 2018.002, §2.2: more than 20 equal rejections block the CNPJ.
      expect(fisco.sent.length).toBe(20);
      expect(Math.min(...(await gaps(f)))).toBeGreaterThanOrEqual(60);
      expect(Date.now() - started).toBeLessThanOrEqual(24 * HOUR);
      // Nothing is of unknown fate, so each event is signed again.
      expect(new Set(fisco.sent.map((s) => s.event)).size).toBe(20);
      expect(await outcome(f)).toEqual({ state: "not-processed", code: status });
      await expectQuiet(f);
    },
  );

  it("timeout e lotes ocupados misturados: cinco envios ao todo, sempre o mesmo evento", async () => {
    const f = await awarenessFixture();
    const fisco = authority(refused("108"), timeout, refused("656"), timeout, refused("109"));
    const done = await runToEnd(f, await ask(f));
    expect(done).toMatchObject({ state: "failed", code: "MANIFESTATION_ATTEMPTS_EXHAUSTED" });
    expect(fisco.sent).toHaveLength(5);
    // The first was refused unprocessed; from the timeout on, the bytes are frozen.
    expect(new Set(fisco.sent.slice(1).map((s) => s.event)).size).toBe(1);
    expect(await outcome(f)).toEqual({ state: "uncertain", code: "109" });
    await expectQuiet(f);
  });

  it("a espera que outra nota da empresa abriu vale para esta, também depois de agendada", async () => {
    const f = await awarenessFixture();
    const fisco = authority(timeout, processed("573"));
    const block = (until: number) =>
      f.t.run(async (ctx) => {
        const { _id, _creationTime, ...row } = (await ctx.db.query("nfeManifestations").first())!;
        const manifestationId = await ctx.db.insert("nfeManifestations", {
          ...row,
          accessKey: KEY.replace(/7$/, "8"),
        });
        const send = (await ctx.db.query("nfeManifestationSends").first())!;
        const { _id: _s, _creationTime: _c, ...fields } = send;
        await ctx.db.insert("nfeManifestationSends", {
          ...fields,
          manifestationId,
          failure: undefined,
          answeredAt: Date.now(),
          readAt: Date.now(),
          batchStatus: "656",
          blockedUntil: until,
        });
      });
    const id = await ask(f);
    expect((await runOnce(f, id)).nextAttemptAt - Date.now()).toBeLessThan(6 * MINUTE);
    const until = Date.now() + HOUR;
    await block(until);
    // The scheduled reconciliation finds the company's wait and sends nothing.
    expect(await runOnce(f, id)).toMatchObject({ state: "reconciling" });
    expect(fisco.sent).toHaveLength(1);
    expect((await operation(f, id)).nextAttemptAt).toBe(until);
    expect((await runToEnd(f, id)).state).toBe("succeeded");
    expect(fisco.sent).toHaveLength(2);
  });

  it("a incerteza que some antes da marcação encerra a conferência sem enviar", async () => {
    const f = await awarenessFixture();
    const fisco = authority(timeout);
    const first = await ask(f);
    await runOnce(f, first);
    await pause(f, first);
    vi.setSystemTime(Date.now() + HOUR + 1000);
    const { operationId } = await check(f);
    const [send] = await sendsOfNote(f);
    await f.t.run((ctx) =>
      ctx.db.patch("nfeManifestationSends", send!._id, {
        answeredAt: Date.now(),
        readAt: Date.now(),
        batchStatus: "215",
      }),
    );
    expect(await runToEnd(f, operationId!)).toMatchObject({
      state: "failed",
      code: "MANIFESTATION_CHECKED",
    });
    expect(fisco.sent).toHaveLength(1);
    expect(await outcome(f)).toEqual({ state: "not-processed", code: "215" });
    await expectQuiet(f);
  });

  it("marcar exige o claim, e nunca um evento diferente durante a incerteza", async () => {
    const f = await awarenessFixture();
    authority(timeout);
    const id = await ask(f);
    await runOnce(f, id);
    vi.setSystemTime((await operation(f, id)).nextAttemptAt);
    const claimed = (await f.t.mutation(internal.operations.claim, {
      operationId: id,
      generation: (await operation(f, id)).generation,
    }))!;
    const claim = { operationId: id, generation: claimed.generation, fence: claimed.fence };
    await f.t.mutation(internal.operations.beginEffect, claim);
    const mark = (event: string, fence = claim.fence) =>
      f.t.mutation(internal.manifestationProcessing.mark, {
        ...claim,
        fence,
        lot: "1",
        event,
        receivedAt: null,
      });
    const [send] = await sendsOfNote(f);
    expect(await mark("<evento/>")).toBeNull();
    expect(await mark(send!.event, claim.fence - 1)).toBeNull();
    expect(await sendsOfNote(f)).toHaveLength(1);
    expect(await mark(send!.event)).not.toBeNull();
    // The call just marked may still be open: nothing else is sent before its deadline.
    expect(await mark(send!.event)).toBeNull();
  });
});

describe("XML completo depois da ciência", () => {
  const search = async (f: Awareness) => {
    const { xmlOperationId } = await rowOf(f);
    return xmlOperationId ? operation(f, xmlOperationId) : null;
  };

  it("registrada, abre uma busca por chave; o XML chega e o resumo e a ciência ficam", async () => {
    const f = await awarenessFixture();
    const fisco = authority(processed("135"));
    await runToEnd(f, await ask(f));
    const opened = (await search(f))!;
    expect(opened.task.name).toBe("connections.recover");
    expect(JSON.parse(opened.request)).toMatchObject({ accessKey: KEY });
    expect(opened.nextAttemptAt).toBeGreaterThanOrEqual(Date.now() + 4 * MINUTE);
    expect((await look(f)).xml).toBe("searching");
    fisco.spy.mockResolvedValue({
      status: 200,
      body: distributionXml({
        environment: "1",
        last: 2,
        max: 2,
        envelopes: [{ nsu: 2, xml: corpus("invoice-authorized"), schema: "procNFe_v4.00.xsd" }],
      }),
    });
    expect((await runToEnd(f, opened._id)).state).toBe("succeeded");
    await processDocuments(f);
    expect(await look(f)).toMatchObject({
      xml: "available",
      manifestation: { outcome: { state: "registered", protocol: PROTOCOL } },
    });
    const kinds = await f.t.run(async (ctx) =>
      (await ctx.db.query("documentVersions").collect()).map((version) => version.kind),
    );
    expect(kinds.sort()).toEqual(["invoice", "summary"]);
    const owner = await manager(f);
    expect(await owner.mutation(api.manifestations.fetchXml, f.note)).toMatchObject({
      reused: true,
    });
  });

  it("a busca que não pode abrir não desfaz a ciência, e a nota oferece buscar", async () => {
    const f = await awarenessFixture();
    authority(meanwhile(() => demote(f), processed("135")));
    await runToEnd(f, await ask(f));
    expect(await search(f)).toBeNull();
    expect(await outcome(f)).toMatchObject({ state: "registered" });
    const admin = await person(f.t, f.scope.organizationId, "admin");
    expect((await admin.query(api.manifestations.get, f.note)).xml).toBe("offered");
    const asked = await admin.mutation(api.manifestations.fetchXml, f.note);
    expect(asked.reused).toBe(false);
    expect((await admin.mutation(api.manifestations.fetchXml, f.note)).operationId).toBe(
      asked.operationId,
    );
  });

  it("arquivada enquanto a ciência é enviada: ela fica registrada e nenhuma consulta nova sai (#1040)", async () => {
    const f = await awarenessFixture();
    authority(meanwhile(() => archiveCompany(f.t, f.scope.companyId), processed("135")));
    await runToEnd(f, await ask(f));
    expect(await outcome(f)).toMatchObject({ state: "registered", protocol: PROTOCOL });
    expect(await search(f)).toBeNull();
    const recoveries = () =>
      f.t.run(async (ctx) =>
        (await ctx.db.query("operations").collect()).filter(
          (op) => op.task.name === "connections.recover",
        ),
      );
    const owner = await manager(f);
    expect(await code(owner.mutation(api.manifestations.fetchXml, f.note))).toBe(
      "COMPANY_ARCHIVED",
    );
    expect(await recoveries()).toEqual([]);
    await f.t.run((ctx) => ctx.db.patch("companies", f.scope.companyId, { archivedAt: undefined }));
    expect(await code(owner.mutation(api.manifestations.fetchXml, f.note))).toBe("OK");
    expect(await recoveries()).toHaveLength(1);
  });

  it("arquivada pelo comando durante o envio: a ciência fica, e o XML espera reativar e liberar (#1040)", async () => {
    const f = await awarenessFixture();
    authority(meanwhile(() => companyCommand(f.t, f.scope.companyId, "archive"), processed("135")));
    await runToEnd(f, await ask(f));
    expect(await outcome(f)).toMatchObject({ state: "registered", protocol: PROTOCOL });
    expect(await search(f)).toBeNull();
    const owner = await manager(f);
    const fetchXml = () => code(owner.mutation(api.manifestations.fetchXml, f.note));
    expect(await fetchXml()).not.toBe("OK");
    await companyCommand(f.t, f.scope.companyId, "reactivate");
    expect(await fetchXml()).not.toBe("OK");
    expect(await search(f)).toBeNull();
    await f.setRelease(true);
    expect(await fetchXml()).toBe("OK");
  });

  it("dar ciência na empresa arquivada recusa sem gravar pedido (#1040)", async () => {
    const f = await awarenessFixture();
    await archiveCompany(f.t, f.scope.companyId);
    const owner = await manager(f);
    expect(await code(owner.mutation(api.manifestations.request, f.note))).toBe("COMPANY_ARCHIVED");
    expect(await rowOf(f)).toBeFalsy();
  });

  it("na captura de uma integração a ciência é enviada e o XML fica com a próxima consulta dela", async () => {
    const f = await awarenessFixture({ integration: true });
    authority(processed("135"));
    expect((await runToEnd(f, await ask(f))).state).toBe("succeeded");
    expect(await search(f)).toBeNull();
    expect((await look(f)).xml).toBe("integration");
    const owner = await manager(f);
    expect(await code(owner.mutation(api.manifestations.fetchXml, f.note))).toBe(
      "INTEGRATION_RECORD",
    );
  });

  it.each([
    [processed("655"), "offered"],
    [processed("650"), "none"],
    [timeout, "offered"],
    [refused("215"), "none"],
  ] as const)("a busca só é oferecida quando a ciência pode existir (%#)", async (reply, xml) => {
    const f = await awarenessFixture();
    authority(reply);
    await runToEnd(f, await ask(f));
    expect((await look(f)).xml).toBe(xml);
    const owner = await manager(f);
    expect(await code(owner.mutation(api.manifestations.fetchXml, f.note))).toBe(
      xml === "offered" ? "OK" : "MANIFESTATION_XML_NOT_RELEASED",
    );
  });
});
