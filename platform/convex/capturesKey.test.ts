import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { accessKeyDigit } from "@freecorps/fiscal-core";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { distributionXml, nsu } from "../../tests/helpers/distribution";
import { fixture as corpus } from "../../tests/helpers/nfe-corpus";
import { claim, fixture, persist } from "../../tests/helpers/captures";
import { person, signedIn, stubBuildSha } from "../../tests/helpers/platform";
import {
  development,
  site,
  siteFixture,
  stub,
  type SiteFixture,
} from "../../tests/helpers/siteCapture";
import { signApiRequest } from "../auth-transport";
import * as certificateRuntime from "./lib/certificateRuntime";
import {
  RECOVERY_BACKOFF_LIMIT,
  RECOVERY_HOURLY_LIMIT,
  recoveryLimit,
  recoverySlot,
} from "./lib/captureGap";
import { SITE_CAPTURE_ACTION } from "./lib/siteCapture";

/**
 * Recovery of one NF-e by its access key (#548): the `consChNFe` operation of the platform, its
 * REST and console entries. Companies, keys and documents are synthetic; the source is the local
 * synthetic one, or the site's transport replaced by a mock: nothing here reaches a tax authority.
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

/** The key of every NF-e of the corpus (summary, invoice and events). */
const KEY = "35260911222333000181550010000000691123456787";
/** Another valid key: the same issuer, another invoice number. */
const OTHER_KEY = (() => {
  const base = KEY.slice(0, 25) + "999" + KEY.slice(28, 43);
  return base + accessKeyDigit(base);
})();
const HOUR = 3_600_000;

type F = Awaited<ReturnType<typeof fixture>>;
const recover = (f: F, key = "recupera-1", accessKey = KEY, args: Partial<F["args"]> = {}) =>
  f.t.mutation(internal.captureRest.recover, { ...f.args, ...args, accessKey, key });
const answer = (f: F, streamId: Id<"captureStreams">, bytes: Buffer) =>
  f.t.mutation(internal.testing.captureProof.set, { streamId, xml: bytes.toString() });
const calls = async (f: F, streamId: Id<"captureStreams">) =>
  (await f.t.query(internal.testing.captureProof.inspect, { streamId })).calls;
const operation = (f: Pick<F, "t">, id: Id<"operations">) =>
  f.t.run(async (ctx) => (await ctx.db.get("operations", id))!);
/** Runs the operation's next attempt through the real worker, at its own time. */
async function run(f: Pick<F, "t">, id: Id<"operations">) {
  const op = await operation(f, id);
  vi.setSystemTime(Math.max(Date.now(), op.nextAttemptAt));
  await f.t.action(internal.operationWorker.run, { operationId: id, generation: op.generation });
  return operation(f, id);
}
const resultOf = (op: Doc<"operations">) =>
  JSON.parse(op.response!) as {
    accessKey: string;
    outcome: string;
    status: string | null;
    envelopes: number;
    reused: number;
    documentId: string | null;
  };
/** The stream's positions: what a key recovery never moves. */
const positions = (stream: Doc<"captureStreams">) => ({
  checkpoint: stream.checkpoint,
  sourceCursor: stream.sourceCursor,
  sourceMaxNsu: stream.sourceMaxNsu,
  mode: stream.mode,
  recovery: stream.recovery,
  received: stream.received,
  state: stream.state,
  code: stream.code,
});
const authorityCalls = (f: Pick<F, "t">) =>
  f.t.run(async (ctx) =>
    (await ctx.db.query("authorityCalls").collect()).map((row) => [
      row.authority,
      row.answered,
      row.failed,
    ]),
  );
const streamOf = (f: Pick<F, "t">, id: Id<"captureStreams">) =>
  f.t.run(async (ctx) => (await ctx.db.get("captureStreams", id))!);
/** Runs every processing (`documents.capture`) the recoveries admitted. */
async function processAll(f: Pick<F, "t">) {
  const ops = await f.t.run((ctx) => ctx.db.query("operations").collect());
  for (const op of ops)
    if (op.task.name === "documents.capture" && op.state === "queued") await run(f, op._id);
}
const audits = (f: Pick<F, "t">, streamId: Id<"captureStreams">, action: string) =>
  f.t.run(async (ctx) =>
    (
      await ctx.db
        .query("captureAudit")
        .withIndex("by_streamId", (q) => q.eq("streamId", streamId))
        .collect()
    ).filter((row) => row.action === action),
  );
/** Another organization in the same deployment, with another (synthetic) CNPJ: one stream each. */
async function another(f: F, cnpj = "11444777000161") {
  const g = await fixture(f.t);
  await f.t.run((ctx) => ctx.db.patch("companies", g.scope.companyId, { cnpj }));
  return g;
}
/** A stream with a queue already read: positions a key answer must leave as they are. */
async function activeStream(f: F) {
  const stream = await f.command("activate");
  await f.t.run((ctx) =>
    ctx.db.patch("captureStreams", stream.id, {
      checkpoint: nsu(10),
      sourceCursor: nsu(10),
      sourceMaxNsu: nsu(12),
      mode: "distNSU",
      received: 10,
    }),
  );
  return stream;
}

describe("recuperação por chave com a fonte sintética", () => {
  it("recebe a NF-e completa sem mover checkpoint, cursor, maxNSU nem modo, e a segunda vez não consulta", async () => {
    const f = await fixture();
    const stream = await activeStream(f);
    const before = positions(await streamOf(f, stream.id));
    // The key answer's ultNSU and maxNSU are below and above the stream's: neither is a cursor.
    await answer(
      f,
      stream.id,
      distributionXml({
        last: 5,
        max: 900,
        envelopes: [{ nsu: 777, xml: corpus("invoice-authorized"), schema: "procNFe_v4.00.xsd" }],
      }),
    );
    const { operationId, reused } = await recover(f);
    expect(reused).toBe(false);
    const done = await run(f, operationId);
    expect(done).toMatchObject({ state: "succeeded", uncertain: false });
    expect(resultOf(done)).toEqual({
      accessKey: KEY,
      outcome: "document",
      status: "138",
      envelopes: 1,
      reused: 0,
      documentId: null,
    });
    expect(positions(await streamOf(f, stream.id))).toEqual(before);
    const [batch, ...others] = await f.t.run((ctx) => ctx.db.query("captureBatches").collect());
    expect(others).toHaveLength(0);
    expect(batch).toMatchObject({
      mode: "consChNFe",
      accessKey: KEY,
      status: "138",
      committed: true,
    });
    expect(batch!.lastNsu).toBeUndefined();
    expect(batch!.maxNsu).toBeUndefined();
    expect(batch!.requestNsu).toBeUndefined();
    // Outside the queue: nothing in the stream's NSU index, which the gap recovery reads.
    expect(await f.t.run((ctx) => ctx.db.query("captureEnvelopes").collect())).toHaveLength(0);
    const [artifact] = await f.t.run((ctx) => ctx.db.query("documentArtifacts").collect());
    expect(artifact).toMatchObject({ source: "distribution-xml", captureStreamId: stream.id });
    await processAll(f);
    const [document, ...more] = await f.t.run((ctx) => ctx.db.query("fiscalDocuments").collect());
    expect(more).toHaveLength(0);
    expect(document).toMatchObject({ fiscalKey: KEY, completeness: 2 });
    expect(await audits(f, stream.id, "key_query_started")).toHaveLength(1);
    // The same key also names a note issued by the company, first in the index: it is not the
    // received one.
    const received = await f.t.run(async (ctx) => {
      const { _id, _creationTime, ...rest } = document!;
      await ctx.db.patch("fiscalDocuments", _id, { direction: "emitted" });
      return ctx.db.insert("fiscalDocuments", rest);
    });
    // The complete NF-e is held: a new recovery ends without a query, a charge or the budget.
    const again = await run(f, (await recover(f, "recupera-2")).operationId);
    expect(resultOf(again)).toMatchObject({ outcome: "already_captured", documentId: received });
    expect(await calls(f, stream.id)).toBe(1);
    expect(await audits(f, stream.id, "key_query_started")).toHaveLength(1);
    const usage = await f.t.run((ctx) => ctx.db.query("usageEvents").collect());
    expect(usage.filter((event) => event.metric === "captures")).toHaveLength(1);
    expect(usage.find((event) => event.metric === "bytes")?.state).toBe("committed");
  });

  it("um resumo sem XML completo mostra a condição, sem manifestar, e repetido vira o mesmo documento", async () => {
    const f = await fixture();
    const stream = await activeStream(f);
    await answer(
      f,
      stream.id,
      distributionXml({ envelopes: [{ nsu: 40, xml: corpus("summary-authorized") }] }),
    );
    const first = await run(f, (await recover(f)).operationId);
    expect(resultOf(first)).toMatchObject({ outcome: "summary", status: "138", envelopes: 1 });
    await processAll(f);
    // A summary is not the complete NF-e: asking again queries the source again.
    const second = await run(f, (await recover(f, "recupera-2")).operationId);
    expect(resultOf(second)).toMatchObject({ outcome: "summary" });
    await processAll(f);
    expect(await calls(f, stream.id)).toBe(2);
    const documents = await f.t.run((ctx) => ctx.db.query("fiscalDocuments").collect());
    expect(documents).toHaveLength(1);
    expect(documents[0]).toMatchObject({ fiscalKey: KEY, completeness: 1 });
    // No manifestation or any other effect besides processing what was received.
    const tasks = new Set(
      (await f.t.run((ctx) => ctx.db.query("operations").collect())).map((op) => op.task.name),
    );
    expect([...tasks].sort()).toEqual([
      "connections.recover",
      "connections.sync",
      "documents.capture",
    ]);
  });

  it("recusa a resposta inteira quando um envelope é de outra chave, guardando o bruto", async () => {
    const f = await fixture();
    const stream = await activeStream(f);
    const foreign = corpus("summary-authorized").toString().replaceAll(KEY, OTHER_KEY);
    await answer(
      f,
      stream.id,
      distributionXml({
        envelopes: [
          { nsu: 40, xml: corpus("event-summary") },
          { nsu: 41, xml: foreign },
        ],
      }),
    );
    const done = await run(f, (await recover(f)).operationId);
    expect(done).toMatchObject({ state: "failed", code: "SOURCE_KEY_MISMATCH" });
    expect(await f.t.run((ctx) => ctx.db.query("documentArtifacts").collect())).toHaveLength(0);
    const [batch] = await f.t.run((ctx) => ctx.db.query("captureBatches").collect());
    expect(batch).toMatchObject({ mode: "consChNFe", committed: true, saved: 0 });
    expect(await f.t.run(async (ctx) => (await ctx.storage.get(batch!.rawId)) !== null)).toBe(true);
    const usage = await f.t.run((ctx) => ctx.db.query("usageEvents").collect());
    expect(usage.find((event) => event.metric === "bytes")?.state).toBe("committed");
  });

  it("uma resposta ilegível falha guardando o bruto, e o diagnóstico do operador diz por quê sem consultar", async () => {
    const f = await fixture();
    const stream = await activeStream(f);
    const unread = distributionXml({ status: "137" })
      .toString()
      .replace(/<maxNSU>[^<]*<\/maxNSU>/, "");
    await answer(f, stream.id, Buffer.from(unread));
    const { operationId } = await recover(f);
    const done = await run(f, operationId);
    expect(done).toMatchObject({ state: "failed", code: "SOURCE_RESPONSE_INVALID" });
    const before = await calls(f, stream.id);
    const report = JSON.parse(
      (await f.t.action(internal.captureKeyWorker.diagnose, { operationId }))!,
    );
    expect(report).toMatchObject({
      hashMatches: true,
      parser: { code: "DISTRIBUTION_SCHEMA_INVALID" },
      answer: {
        header: { cStat: "137" },
        schemaProblems: [{ element: "retDistDFeInt", rule: "missing", expected: ["maxNSU"] }],
      },
    });
    expect(await calls(f, stream.id)).toBe(before);
    // Only a key recovery's kept answer: another operation has none to read.
    const activation = await f.t.run(async (ctx) =>
      (await ctx.db.query("operations").collect()).find((op) => op._id !== operationId),
    );
    expect(
      await f.t.action(internal.captureKeyWorker.diagnose, { operationId: activation!._id }),
    ).toBeNull();
  });

  // A 217 of production came without `ultNSU` and `maxNSU` (#550), which the XSD requires.
  it.each([
    ["137", "not_found", false],
    ["640", "unavailable", false],
    ["217", "unavailable", true],
  ] as const)(
    "a resposta %s da Receita termina em %s, sem documento",
    async (status, outcome, withoutNsu) => {
      const f = await fixture();
      const stream = await activeStream(f);
      const before = positions(await streamOf(f, stream.id));
      await answer(f, stream.id, distributionXml({ status, last: 0, max: 0, withoutNsu }));
      const done = await run(f, (await recover(f)).operationId);
      expect(done.state).toBe("succeeded");
      expect(resultOf(done)).toMatchObject({ outcome, status, envelopes: 0 });
      expect(positions(await streamOf(f, stream.id))).toEqual(before);
      expect(await f.t.run((ctx) => ctx.db.query("documentArtifacts").collect())).toHaveLength(0);
    },
  );

  it("um 656 segura a janela da captura por uma hora, corta o orçamento à metade e faz a próxima esperar", async () => {
    const f = await fixture();
    const stream = await activeStream(f);
    const before = positions(await streamOf(f, stream.id));
    // The 656's ultNSU is the CNPJ's last query by any system: never a cursor.
    await answer(f, stream.id, distributionXml({ status: "656", last: 999, max: 999 }));
    const blocked = await run(f, (await recover(f)).operationId);
    expect(resultOf(blocked)).toMatchObject({ outcome: "blocked", status: "656" });
    const after = await streamOf(f, stream.id);
    expect(positions(after)).toEqual(before);
    expect(after.nextAllowedAt).toBeGreaterThanOrEqual(Date.now() + HOUR);
    expect(await f.t.run((ctx) => recoveryLimit(ctx, stream.id, Date.now()))).toBe(
      RECOVERY_BACKOFF_LIMIT,
    );
    const failures = await f.t.run((ctx) => ctx.db.query("operationalFailures").collect());
    expect(failures.map((row) => [row.source, row.code])).toEqual([
      ["nfe-distribution", "SOURCE_CONSUMPTION_BLOCKED"],
    ]);
    // The next one waits the source's hour, sending nothing and spending no attempt.
    await answer(f, stream.id, distributionXml({ status: "137", last: 0, max: 0 }));
    const { operationId } = await recover(f, "recupera-2");
    const waiting = await run(f, operationId);
    expect(waiting).toMatchObject({ state: "retry_wait", code: "SOURCE_COOLDOWN", attempts: 0 });
    expect(waiting.nextAttemptAt).toBeGreaterThanOrEqual(Date.now() + HOUR - 1000);
    expect(await calls(f, stream.id)).toBe(1);
    expect(resultOf(await run(f, operationId))).toMatchObject({ outcome: "not_found" });
    expect(await calls(f, stream.id)).toBe(2);
  });

  it("divide com a recuperação de lacunas o orçamento de consNSU e consChNFe da identidade", async () => {
    const f = await fixture();
    const stream = await activeStream(f);
    await answer(f, stream.id, distributionXml({ status: "137", last: 0, max: 0 }));
    // Half of the hour's budget already spent by the stream's own consNSU.
    await f.t.run(async (ctx) => {
      for (let n = 0; n < RECOVERY_HOURLY_LIMIT / 2; n++)
        await ctx.db.insert("captureAudit", {
          streamId: stream.id,
          organizationId: f.scope.organizationId,
          action: "reconciliation_started",
          actor: "system",
          checkpoint: nsu(10),
          createdAt: Date.now() - n,
        });
    });
    for (let n = 0; n < RECOVERY_HOURLY_LIMIT / 2; n++)
      expect((await run(f, (await recover(f, `recupera-${n}`)).operationId)).state).toBe(
        "succeeded",
      );
    expect(await calls(f, stream.id)).toBe(RECOVERY_HOURLY_LIMIT / 2);
    // The budget is spent: the key recovery waits, and so would the stream's next consNSU.
    const waiting = await run(f, (await recover(f, "recupera-extra")).operationId);
    expect(waiting).toMatchObject({ state: "retry_wait", code: "SOURCE_COOLDOWN", attempts: 0 });
    expect(await calls(f, stream.id)).toBe(RECOVERY_HOURLY_LIMIT / 2);
    expect(await f.t.run((ctx) => recoverySlot(ctx, stream.id, Date.now()))).toBeGreaterThan(
      Date.now(),
    );
  });

  it("um tempo esgotado fica incerto e só se repete como reconciliação depois da hora, sob a mesma cobrança", async () => {
    const f = await fixture();
    const stream = await activeStream(f);
    const { operationId } = await recover(f);
    const op = await operation(f, operationId);
    const claimed = (await f.t.mutation(internal.operations.claim, {
      operationId,
      generation: op.generation,
    }))!;
    const token = { operationId, generation: claimed.generation, fence: claimed.fence };
    await f.t.mutation(internal.operations.beginEffect, token);
    expect(await f.t.mutation(internal.captureKeyProcessing.prepare, token)).toMatchObject({
      accessKey: KEY,
      batch: null,
      waitUntil: 0,
    });
    await f.t.mutation(internal.operations.recordOutcome, {
      ...token,
      outcome: { kind: "uncertain", code: "SOURCE_RESULT_UNCERTAIN", notBefore: Date.now() + HOUR },
    });
    const uncertain = await operation(f, operationId);
    expect(uncertain).toMatchObject({ state: "reconciling", uncertain: true });
    expect(uncertain.nextAttemptAt).toBeGreaterThanOrEqual(Date.now() + HOUR);
    await answer(
      f,
      stream.id,
      distributionXml({ envelopes: [{ nsu: 40, xml: corpus("summary-authorized") }] }),
    );
    const done = await run(f, operationId);
    expect(done).toMatchObject({ state: "succeeded", uncertain: false });
    expect(resultOf(done)).toMatchObject({ outcome: "summary" });
    // Two queries reached the budget; the plan charged one, under the first attempt's key.
    expect(await audits(f, stream.id, "key_query_started")).toHaveLength(2);
    const usage = await f.t.run((ctx) => ctx.db.query("usageEvents").collect());
    expect(usage.filter((event) => event.metric === "captures")).toHaveLength(1);
  });

  it("uma tentativa perdida depois de cobrada só consulta de novo uma hora depois", async () => {
    const f = await fixture();
    const stream = await activeStream(f);
    const { operationId } = await recover(f);
    const op = await operation(f, operationId);
    const claimed = (await f.t.mutation(internal.operations.claim, {
      operationId,
      generation: op.generation,
    }))!;
    const token = { operationId, generation: claimed.generation, fence: claimed.fence };
    await f.t.mutation(internal.operations.beginEffect, token);
    await f.t.mutation(internal.captureKeyProcessing.prepare, token);
    const charged = Date.now();
    // The action dies here: the query may have left. The lease expires and the reconciliation runs.
    vi.setSystemTime(Date.now() + 60_001);
    await f.t.mutation(internal.operations.recoverOne, { operationId });
    await answer(f, stream.id, distributionXml({ status: "137", last: 0, max: 0 }));
    const waiting = await run(f, operationId);
    expect(waiting).toMatchObject({ uncertain: true, code: "SOURCE_COOLDOWN" });
    expect(waiting.nextAttemptAt - charged - HOUR).toBeGreaterThanOrEqual(0);
    expect(waiting.nextAttemptAt - charged - HOUR).toBeLessThan(1000);
    expect(await calls(f, stream.id)).toBe(0);
    // The reconciliation is lost too, after its own `prepare`: the hour counts from it.
    vi.setSystemTime(waiting.nextAttemptAt);
    const again = (await f.t.mutation(internal.operations.claim, {
      operationId,
      generation: waiting.generation,
    }))!;
    const second = { operationId, generation: again.generation, fence: again.fence };
    await f.t.mutation(internal.operations.beginEffect, second);
    expect(await f.t.mutation(internal.captureKeyProcessing.prepare, second)).toMatchObject({
      waitUntil: 0,
    });
    const resent = Date.now();
    vi.setSystemTime(Date.now() + 60_001);
    await f.t.mutation(internal.operations.recoverOne, { operationId });
    const held = await run(f, operationId);
    expect(held).toMatchObject({ uncertain: true, code: "SOURCE_COOLDOWN" });
    expect(held.nextAttemptAt - resent - HOUR).toBeGreaterThanOrEqual(0);
    expect(held.nextAttemptAt - resent - HOUR).toBeLessThan(1000);
    expect(await calls(f, stream.id)).toBe(0);
    const done = await run(f, operationId);
    expect(resultOf(done)).toMatchObject({ outcome: "not_found" });
    expect(await calls(f, stream.id)).toBe(1);
    const usage = await f.t.run((ctx) => ctx.db.query("usageEvents").collect());
    expect(usage.filter((event) => event.metric === "captures")).toHaveLength(1);
  });

  it("uma resposta já guardada é relida sem nova consulta quando a tentativa cai", async () => {
    const f = await fixture();
    const stream = await activeStream(f);
    const { operationId } = await recover(f);
    const op = await operation(f, operationId);
    const claimed = (await f.t.mutation(internal.operations.claim, {
      operationId,
      generation: op.generation,
    }))!;
    const token = { operationId, generation: claimed.generation, fence: claimed.fence };
    await f.t.mutation(internal.operations.beginEffect, token);
    await f.t.mutation(internal.captureKeyProcessing.prepare, token);
    const kept = distributionXml({ envelopes: [{ nsu: 40, xml: corpus("summary-authorized") }] });
    const rawId = await f.t.run((ctx) => ctx.storage.store(new Blob([Uint8Array.from(kept)])));
    const { createHash } = await import("node:crypto");
    await f.t.mutation(internal.captureKeyProcessing.raw, {
      ...token,
      rawId,
      rawHash: createHash("sha256").update(kept).digest("hex"),
    });
    // The worker stops here. The source would now answer something else.
    await answer(f, stream.id, distributionXml({ status: "137", last: 0, max: 0 }));
    vi.setSystemTime(Date.now() + 60_001);
    await f.t.mutation(internal.operations.recoverOne, { operationId });
    const done = await run(f, operationId);
    expect(resultOf(done)).toMatchObject({ outcome: "summary", envelopes: 1 });
    expect(await calls(f, stream.id)).toBe(0);
    expect(await f.t.run((ctx) => ctx.db.query("captureBatches").collect())).toHaveLength(1);
  });

  it("um envelope que a captura já guarda sob o mesmo NSU é o mesmo, sem outro original", async () => {
    const f = await fixture();
    await f.command("activate");
    const token = await claim(f);
    const queue = distributionXml({ envelopes: [{ nsu: 1, xml: corpus("summary-authorized") }] });
    await persist(f, token, queue);
    await f.t.mutation(internal.operations.checkpoint, token);
    await f.t.mutation(internal.operations.publish, token);
    const stream = await f.command();
    await answer(f, stream.id, queue);
    const done = await run(f, (await recover(f)).operationId);
    expect(resultOf(done)).toMatchObject({ outcome: "summary", envelopes: 1, reused: 1 });
    expect(await f.t.run((ctx) => ctx.db.query("documentArtifacts").collect())).toHaveLength(1);
    expect((await streamOf(f, stream.id)).checkpoint).toBe(nsu(1));
    // The stream's envelope is the key's answer: one logical document, from that one original.
    await processAll(f);
    const documents = await f.t.run((ctx) => ctx.db.query("fiscalDocuments").collect());
    expect(documents.map((document) => document.fiscalKey)).toEqual([KEY]);
  });

  it("isola a recuperação por organização, projeto, empresa, escopo e ambiente, inclusive na resposta deduplicada", async () => {
    const f = await fixture();
    const other = await another(f);
    const stream = await f.command("activate");
    await other.command("activate");
    const created = await recover(f, "mesma-chave");
    // Same key, same request: the same operation; another request under it: a conflict.
    expect(await recover(f, "mesma-chave")).toEqual({ ...created, reused: true });
    await expect(recover(f, "mesma-chave", OTHER_KEY)).rejects.toThrow("IDEMPOTENCY_CONFLICT");
    // Another organization's key, with the same idempotency key, gets its own operation.
    const theirs = await recover(other, "mesma-chave");
    expect(theirs.operationId).not.toBe(created.operationId);
    // A lost answer is found again after the A1 stopped serving: it gates a new query only.
    const head = await f.t.run(
      async (ctx) =>
        (await ctx.db
          .query("certificateHeads")
          .withIndex("by_companyId", (q) => q.eq("companyId", f.scope.companyId))
          .unique())!,
    );
    await f.t.run((ctx) => ctx.db.patch("certificateHeads", head._id, { activeId: undefined }));
    expect(await recover(f, "mesma-chave")).toEqual({ ...created, reused: true });
    await expect(recover(f, "sem-a1")).rejects.toThrow("CERTIFICATE_UNAVAILABLE");
    await f.t.run((ctx) => ctx.db.patch("certificateHeads", head._id, { activeId: head.activeId }));
    // Neither key reaches the other company.
    await expect(recover(other, "x", KEY, { companyId: f.scope.companyId })).rejects.toThrow(
      "NOT_FOUND",
    );
    await expect(recover(f, "x", KEY, { companyId: other.scope.companyId })).rejects.toThrow(
      "NOT_FOUND",
    );
    await expect(recover(f, "x", KEY, { environment: "production" })).rejects.toThrow(
      "ENVIRONMENT_DENIED",
    );
    // The stream of another project of the organization is not the key's.
    await f.t.run((ctx) =>
      ctx.db.patch("captureStreams", stream.id, { projectId: other.scope.projectId }),
    );
    await expect(recover(f, "outro-projeto")).rejects.toThrow("NOT_FOUND");
    await f.t.run((ctx) =>
      ctx.db.patch("captureStreams", stream.id, { projectId: f.scope.projectId }),
    );
    // A grant without connections:write, then without the company: the deduplicated answer too.
    const grant = await f.t.run(
      async (ctx) =>
        (await ctx.db
          .query("projectCompanies")
          .withIndex("by_projectId_and_companyId", (q) =>
            q.eq("projectId", f.scope.projectId).eq("companyId", f.scope.companyId),
          )
          .unique())!,
    );
    await f.t.run((ctx) =>
      ctx.db.patch("projectCompanies", grant._id, {
        scopes: grant.scopes.filter((scope) => scope !== "connections:write"),
      }),
    );
    await expect(recover(f, "mesma-chave")).rejects.toThrow("NOT_FOUND");
    await f.t.run((ctx) => ctx.db.patch("projectCompanies", grant._id, { scopes: grant.scopes }));
    await f.t.run(async (ctx) => {
      const key = (await ctx.db.get("apiKeys", f.scope.keyId))!;
      await ctx.db.patch("apiKeys", key._id, {
        scopes: key.scopes.filter((scope) => scope !== "connections:write"),
      });
    });
    await expect(recover(f, "mesma-chave")).rejects.toThrow("SCOPE_DENIED");
    await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { revokedAt: Date.now() }));
    await expect(recover(f, "mesma-chave")).rejects.toThrow("INVALID_API_KEY");
    // A wrong check digit spends neither a record nor a query; a company without capture neither.
    const fresh = await another(f, "11222333000181");
    const bad = KEY.slice(0, 43) + String((Number(KEY[43]) + 1) % 10);
    await expect(recover(fresh, "y", bad)).rejects.toThrow("INVALID_REQUEST");
    await expect(recover(fresh, "y")).rejects.toThrow("NOT_FOUND");
    const operations = await f.t.run((ctx) => ctx.db.query("operations").collect());
    expect(operations.filter((op) => op.task.name === "connections.recover")).toHaveLength(2);
  });

  it("no console, operador recupera na captura do console; leitor e quem não é membro não", async () => {
    const f = await fixture();
    const args = (accessKey = KEY) => ({
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      environment: "sandbox" as const,
      accessKey,
      key: "console-1",
    });
    const owner = await person(f.t, f.scope.organizationId, "owner");
    // The integration's capture is managed by the integration.
    await f.command("activate");
    await expect(owner.mutation(api.captures.recoverKey, args())).rejects.toThrow(
      "INTEGRATION_RECORD",
    );
    const g = await another(f);
    const manager = await person(g.t, g.scope.organizationId, "owner");
    await manager.mutation(api.captures.activate, {
      organizationId: g.scope.organizationId,
      companyId: g.scope.companyId,
      environment: "sandbox",
    });
    const scope = { companyId: g.scope.companyId };
    const operator = await person(g.t, g.scope.organizationId, "operator", scope);
    const ask = { ...args(), organizationId: g.scope.organizationId, companyId: g.scope.companyId };
    const done = await operator.mutation(api.captures.recoverKey, ask);
    expect(done.reused).toBe(false);
    expect(await operation(g, done.operationId)).toMatchObject({
      sourceMembershipId: operator.membershipId,
      task: { name: "connections.recover" },
    });
    // The role at the limit: a viewer reads the captures and cannot ask for a key.
    const viewer = await person(g.t, g.scope.organizationId, "viewer", scope);
    await expect(viewer.mutation(api.captures.recoverKey, ask)).rejects.toThrow("SCOPE_DENIED");
    const stranger = (await signedIn(g.t)).client;
    await expect(stranger.mutation(api.captures.recoverKey, ask)).rejects.toThrow("ACCESS_DENIED");
  });
});

describe("recuperação por chave no site", () => {
  const KEY_RESPONSE = () =>
    distributionXml({
      environment: "1",
      last: 0,
      max: 0,
      envelopes: [{ nsu: 77, xml: corpus("summary-authorized") }],
    });
  /** The public REST of the site, signed like the Worker. */
  async function post(f: SiteFixture, idempotencyKey: string, body: unknown) {
    const path = "/v1/connections/nfe/recover";
    const signed = await signApiRequest(
      { method: "POST", url: site.CONVEX_SITE_URL + path },
      "203.0.113.9",
      site.AUTH_PROXY_SECRET,
    );
    const response = await f.t.fetch(path, {
      method: "POST",
      headers: {
        ...signed,
        Authorization: `Bearer ${f.secret}`,
        "X-Environment": "production",
        "Idempotency-Key": idempotencyKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  }

  it("empresa liberada consulta www1 por chave com o A1 dela, no teto do site, sem tocar a captura", async () => {
    const f = await siteFixture();
    const stream = await f.command("production", "activate");
    const before = positions(await streamOf(f, stream.id));
    const answer = await post(f, "site-1", { companyId: f.scope.companyId, accessKey: KEY });
    expect(answer.status).toBe(200);
    const operationId = answer.body.data.operationId as Id<"operations">;
    // The vault decides and audits as in production; only the request to www1 is replaced.
    const transport = vi
      .spyOn(certificateRuntime, "transportWithCertificate")
      .mockImplementation(async (ctx, claim) => {
        const decision = await ctx.runMutation(internal.certificateUse.authorizeTransport, claim);
        if ("refused" in decision) throw new Error(decision.refused);
        return { status: 200, body: KEY_RESPONSE() };
      });
    try {
      const done = await run(f, operationId);
      expect(done.state).toBe("succeeded");
      expect(resultOf(done)).toMatchObject({ outcome: "summary", status: "138" });
      expect(transport).toHaveBeenCalledTimes(1);
      const request = transport.mock.calls[0]![2];
      expect(request.url).toBe(
        "https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx",
      );
      expect(request.body).toContain(`<tpAmb>1</tpAmb>`);
      expect(request.body).toContain(`<consChNFe><chNFe>${KEY}</chNFe></consChNFe>`);
    } finally {
      transport.mockRestore();
    }
    // The vault audited it under the site's ceiling; the stream kept its positions.
    const audited = await f.t.run((ctx) => ctx.db.query("certificateAudit").collect());
    expect(
      audited.filter((row) => row.action === SITE_CAPTURE_ACTION && row.result === "authorized"),
    ).toHaveLength(1);
    expect(positions(await streamOf(f, stream.id))).toEqual(before);
    // The status page counts the answered production call (#900).
    expect(await authorityCalls(f)).toEqual([["nfe-distribuicao", 1, 0]]);
    // The same Idempotency-Key answers the same operation.
    const repeated = await post(f, "site-1", { companyId: f.scope.companyId, accessKey: KEY });
    expect(repeated.body.data).toEqual({ operationId, reused: true });
  });

  it("liberação retirada antes da consulta pausa a recuperação sem consultar e sem pôr a captura em atenção", async () => {
    const f = await siteFixture();
    const stream = await f.command("production", "activate");
    const before = positions(await streamOf(f, stream.id));
    const answer = await post(f, "site-1", { companyId: f.scope.companyId, accessKey: KEY });
    const operationId = answer.body.data.operationId as Id<"operations">;
    await f.setRelease(false);
    const transport = vi.spyOn(certificateRuntime, "transportWithCertificate");
    try {
      const done = await run(f, operationId);
      expect(done.state).toBe("paused");
      expect(transport).not.toHaveBeenCalled();
    } finally {
      transport.mockRestore();
    }
    expect(positions(await streamOf(f, stream.id))).toEqual(before);
    // Withdrawn, the production command is no longer served at all.
    expect((await post(f, "site-2", { companyId: f.scope.companyId, accessKey: KEY })).status).toBe(
      404,
    );
  });

  it("no sandbox do site a recuperação termina em FISCAL_TRANSPORT_DISABLED sem cobrar nem gastar o orçamento", async () => {
    const f = await siteFixture();
    await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { environment: "sandbox" }));
    const stream = await f.command("sandbox", "activate");
    const { operationId } = await f.t.mutation(internal.captureRest.recover, {
      keyHash: f.keyHash,
      environment: "sandbox",
      companyId: f.scope.companyId,
      accessKey: KEY,
      key: "site-sandbox",
    });
    const transport = vi.spyOn(certificateRuntime, "transportWithCertificate");
    try {
      const done = await run(f, operationId);
      expect(done).toMatchObject({ state: "failed", code: "FISCAL_TRANSPORT_DISABLED" });
      expect(transport).not.toHaveBeenCalled();
    } finally {
      transport.mockRestore();
    }
    // No source to ask: no capture nor bytes charged (the attempt itself is metered, as any
    // operation's), and the identity's budget untouched.
    const charged = await f.t.run((ctx) => ctx.db.query("usageEvents").collect());
    expect(
      charged.filter((event) => event.metric === "captures" || event.metric === "bytes"),
    ).toEqual([]);
    expect(await audits(f, stream.id, "key_query_started")).toEqual([]);
    expect((await streamOf(f, stream.id)).state).toBe("active");
  });

  it("o cofre que recusa antes do envio devolve a captura e os bytes cobrados e pausa a recuperação", async () => {
    const f = await siteFixture();
    const stream = await f.command("production", "activate");
    const answer = await post(f, "site-1", { companyId: f.scope.companyId, accessKey: KEY });
    const operationId = answer.body.data.operationId as Id<"operations">;
    // The release falls between `prepare` (which charged) and the vault's decision.
    const transport = vi
      .spyOn(certificateRuntime, "transportWithCertificate")
      .mockImplementation(async (ctx, claim) => {
        await f.setRelease(false);
        const decision = await ctx.runMutation(internal.certificateUse.authorizeTransport, claim);
        if ("refused" in decision)
          throw new certificateRuntime.RefusedBeforeSend(
            decision.refused,
            decision.defer,
            decision.cut,
          );
        return { status: 200, body: KEY_RESPONSE() };
      });
    try {
      const done = await run(f, operationId);
      expect(done.state).toBe("paused");
      expect(done.usageCaptureKey).toBeUndefined();
      // Nothing reached the SEFAZ: the status page counts nothing (#900).
      expect(await authorityCalls(f)).toEqual([]);
    } finally {
      transport.mockRestore();
    }
    const usage = await f.t.run((ctx) => ctx.db.query("usageEvents").collect());
    for (const metric of ["captures", "bytes"])
      expect(
        usage.filter((event) => event.metric === metric && event.state === "committed"),
      ).toEqual([]);
    expect(await f.t.run((ctx) => ctx.db.query("captureBatches").collect())).toEqual([]);
    expect((await streamOf(f, stream.id)).state).toBe("active");
  });
});
