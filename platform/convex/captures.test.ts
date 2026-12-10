import { beforeEach, afterEach, expect, it, vi } from "vite-plus/test";
import { createHash } from "node:crypto";
import { internal } from "./_generated/api";
import { distributionXml, nsu } from "../../tests/helpers/distribution";
import { fixture as corpus } from "../../tests/helpers/nfe-corpus";
import { payload } from "./lib/documentCore";
import { parseDistribution } from "../../packages/fiscal-nfe/src/distribution";
import { getFunctionName, type FunctionReference } from "convex/server";
import { v, type Infer } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { claimFields, outcome } from "./lib/operationValues";
import { CAPTURE_RESERVED_BYTES } from "./captureProcessing";
import { PLATFORM_PLANS } from "./lib/planCatalog";
import { platformTest, stubBuildSha } from "../../tests/helpers/platform";
import {
  fixture,
  claim,
  raw,
  persist,
  expireAndRerun,
  describeBatch,
} from "../../tests/helpers/captures";
import { laneSums } from "../../tests/helpers/capacityLanes";

/**
 * NF-e distribution capture: identity, persistence and publication, quotas, cooldown and the
 * raw answer after a crash.
 * Companies, keys and documents are synthetic; nothing here reaches a tax authority.
 */
stubBuildSha("a".repeat(40));
beforeEach(() => {
  vi.useFakeTimers();
  for (const [key, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5198",
    CONVEX_SITE_URL: "http://127.0.0.1:3255",
    BETTER_AUTH_SECRET: "synthetic-capture",
  }))
    vi.stubEnv(key, value);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("isolates the fiscal identity globally and deduplicates concurrent manual activation", async () => {
  const f = await fixture();
  const [a, b] = await Promise.all([f.command("activate"), f.command("activate")]);
  expect(a.id).toBe(b.id);
  expect(a.operationId).toBe(b.operationId);
  const other = await fixture(f.t);
  await expect(other.command("activate")).rejects.toThrow("STREAM_CONFLICT");
  expect(await f.t.run((ctx) => ctx.db.query("captureStreams").collect())).toHaveLength(1);
});
it("persists envelopes before monotonic checkpoint and publishes each document only once", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  const bytes = distributionXml({
    envelopes: [
      { nsu: 1, xml: corpus("summary-authorized") },
      { nsu: 2, xml: corpus("invoice-authorized") },
    ],
  });
  await persist(f, token, bytes);
  expect((await f.command()).checkpoint).toBe(nsu(0));
  await f.t.mutation(internal.operations.checkpoint, token);
  expect((await f.command()).checkpoint).toBe(nsu(2));
  await f.t.mutation(internal.operations.publish, token);
  expect(await f.t.mutation(internal.operations.publish, token)).toBe(false);
  const envelopes = await f.t.run((ctx) => ctx.db.query("captureEnvelopes").collect());
  for (const e of envelopes)
    await f.t.action(internal.operationWorker.run, { operationId: e.operationId!, generation: 1 });
  const docs = await f.t.run((ctx) => ctx.db.query("fiscalDocuments").collect());
  expect(docs).toHaveLength(1);
  expect(docs[0]?.completeness).toBe(2);
  const artifacts = await f.t.run((ctx) => ctx.db.query("documentArtifacts").collect());
  expect(artifacts.every((a) => a.source === "distribution-xml")).toBe(true);
  const usage = await f.t.run((ctx) => ctx.db.query("usageEvents").collect());
  expect(usage.filter((event) => event.metric === "captures")).toHaveLength(1);
  expect(usage.filter((event) => event.metric === "documents")).toHaveLength(1);
  expect(usage.find((event) => event.metric === "bytes")).toMatchObject({
    state: "committed",
    quantity: bytes.length + artifacts.reduce((sum, artifact) => sum + artifact.size, 0),
  });
  expect(await f.t.run((ctx) => ctx.db.query("outboxEvents").collect())).toHaveLength(2);
});
it("captures an NF-e with its purpose and both declared totals in the public payload", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  // Credit note with vNFTot apart from vNF; the edited XML loses its signature, not its identity.
  const xml = corpus("invoice-authorized")
    .toString()
    .replace("<finNFe>1</finNFe>", "<finNFe>5</finNFe><tpNFCredito>04</tpNFCredito>")
    .replace("</ICMSTot>", "</ICMSTot><vNFTot>27.15</vNFTot>");
  await persist(f, token, distributionXml({ envelopes: [{ nsu: 1, xml: Buffer.from(xml) }] }));
  await f.t.mutation(internal.operations.checkpoint, token);
  await f.t.mutation(internal.operations.publish, token);
  for (const e of await f.t.run((ctx) => ctx.db.query("captureEnvelopes").collect()))
    await f.t.action(internal.operationWorker.run, { operationId: e.operationId!, generation: 1 });
  const [doc] = await f.t.run((ctx) => ctx.db.query("fiscalDocuments").collect());
  const version = (await f.t.run((ctx) =>
    ctx.db.get("documentVersions", doc!.publishedVersionId!),
  ))!;
  const data = payload(version);
  if (data.kind !== "invoice") throw new Error("invoice required");
  expect(data.purpose).toEqual({
    code: "5",
    label: "Nota de crédito",
    creditNoteType: { code: "04", label: "Redução de valores" },
    debitNoteType: null,
    inconsistencies: [],
  });
  expect(data.total).toBe("24.69");
  expect(data.declaredTotals).toEqual({ vNF: "24.69", vNFTot: "27.15" });
});
it("captures an NT 2026.008 invoice valid for PL_010g and publishes its net values", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  await persist(
    f,
    token,
    distributionXml({ envelopes: [{ nsu: 1, xml: corpus("invoice-net-values") }] }),
  );
  await f.t.mutation(internal.operations.checkpoint, token);
  await f.t.mutation(internal.operations.publish, token);
  for (const e of await f.t.run((ctx) => ctx.db.query("captureEnvelopes").collect()))
    await f.t.action(internal.operationWorker.run, { operationId: e.operationId!, generation: 1 });
  const [doc] = await f.t.run((ctx) => ctx.db.query("fiscalDocuments").collect());
  const version = (await f.t.run((ctx) =>
    ctx.db.get("documentVersions", doc!.publishedVersionId!),
  ))!;
  expect(version.code).toBe("IMPORTED");
  expect(JSON.parse(version.result!).checks.xsd.code).toBe("XSD_VALID");
  const data = payload(version);
  if (data.kind !== "invoice") throw new Error("invoice required");
  expect(data.nt2026008).toEqual({ vProdLiqTot: "22.45" });
  const [item] = await f.t.run((ctx) => ctx.db.query("documentItems").collect());
  expect(JSON.parse(item!.data).nt2026008.vProdLiq.declared).toBe("22.45");
});
it("captures an NT 2026.006 invoice and publishes its payment links", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  await persist(
    f,
    token,
    distributionXml({ envelopes: [{ nsu: 1, xml: corpus("invoice-payment-link") }] }),
  );
  await f.t.mutation(internal.operations.checkpoint, token);
  await f.t.mutation(internal.operations.publish, token);
  for (const e of await f.t.run((ctx) => ctx.db.query("captureEnvelopes").collect()))
    await f.t.action(internal.operationWorker.run, { operationId: e.operationId!, generation: 1 });
  const [doc] = await f.t.run((ctx) => ctx.db.query("fiscalDocuments").collect());
  const version = (await f.t.run((ctx) =>
    ctx.db.get("documentVersions", doc!.publishedVersionId!),
  ))!;
  expect(version.code).toBe("IMPORTED");
  expect(JSON.parse(version.result!).checks.xsd.code).toBe("XSD_VALID");
  const data = payload(version);
  if (data.kind !== "invoice") throw new Error("invoice required");
  expect(data.nt2026006?.gPgtoVinc?.map((link) => [link.nPag, link.tpMeioPgto])).toEqual([
    ["1", "03"],
    ["2", "17"],
  ]);
});
it("captures a supplier RTC event summary into the history of the captured NF-e (#389)", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  const unsupported = corpus("event-summary-112150")
    .toString()
    .replace("<tpEvento>112150</tpEvento>", "<tpEvento>211110</tpEvento>");
  await persist(
    f,
    token,
    distributionXml({
      envelopes: [
        { nsu: 1, xml: corpus("invoice-authorized"), schema: "procNFe_v4.00.xsd" },
        { nsu: 2, xml: corpus("event-summary-112150"), schema: "resEvento_v1.01.xsd" },
        { nsu: 3, xml: unsupported, schema: "resEvento_v1.01.xsd" },
      ],
    }),
  );
  await f.t.mutation(internal.operations.checkpoint, token);
  await f.t.mutation(internal.operations.publish, token);
  for (const e of await f.t.run((ctx) => ctx.db.query("captureEnvelopes").collect()))
    await f.t.action(internal.operationWorker.run, { operationId: e.operationId!, generation: 1 });
  const [doc, ...others] = await f.t.run((ctx) => ctx.db.query("fiscalDocuments").collect());
  expect(others).toEqual([]);
  const versions = await f.t.run((ctx) => ctx.db.query("documentVersions").collect());
  const byCode = Object.fromEntries(versions.map((v) => [v.kind + ":" + v.code, v]));
  expect(byCode["event-summary:IMPORTED"]?.documentId).toBe(doc!._id);
  // The deferred type keeps its original and its code, outside the document history.
  const rejected = versions.find((v) => v.code === "XML_EVENT_UNSUPPORTED")!;
  expect(rejected.documentId).toBeUndefined();
  // Fiscal data is not lost: the envelope's exact bytes stay stored, hashed and downloadable.
  const sha256 = createHash("sha256").update(unsupported).digest("hex");
  const envelopes = await f.t.run((ctx) => ctx.db.query("captureEnvelopes").collect());
  expect(envelopes.find((e) => e.nsu === nsu(3))).toMatchObject({
    sha256,
    artifactId: rejected.artifactId,
  });
  const artifact = (await f.t.run((ctx) => ctx.db.get("documentArtifacts", rejected.artifactId)))!;
  expect(artifact).toMatchObject({ sha256, source: "distribution-xml" });
  const stored = await f.t.run(async (ctx) =>
    (await ctx.storage.get(artifact.storageId!))!.arrayBuffer(),
  );
  expect(Buffer.from(stored)).toEqual(Buffer.from(unsupported));
  const headers = { Authorization: `Bearer ${f.secret}`, "X-Environment": "sandbox" };
  const listed = (
    await (
      await f.t.fetch(`/v1/document-artifacts?companyId=${f.scope.companyId}`, { headers })
    ).json()
  ).data.page.find((entry: { id: string }) => entry.id === String(artifact._id));
  expect(listed).toMatchObject({ sha256, code: "XML_EVENT_UNSUPPORTED", originalAvailable: true });
  const original = await f.t.fetch(
    `/v1/document-artifacts/${artifact._id}/original?companyId=${f.scope.companyId}`,
    { headers },
  );
  expect(original.status).toBe(200);
  expect(Buffer.from(await original.arrayBuffer())).toEqual(Buffer.from(unsupported));
  const event = payload(byCode["event-summary:IMPORTED"]!);
  expect(event).toMatchObject({
    kind: "event-summary",
    type: "112150",
    description: "Atualização da Data de Previsão de Entrega",
  });
});
it("captures a 110300 payment link event and its summary into the captured NF-e history (#405)", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  await persist(
    f,
    token,
    distributionXml({
      envelopes: [
        { nsu: 1, xml: corpus("invoice-authorized"), schema: "procNFe_v4.00.xsd" },
        { nsu: 2, xml: corpus("event-110300"), schema: "procEventoNFe_v1.00.xsd" },
        { nsu: 3, xml: corpus("event-summary-110300"), schema: "resEvento_v1.01.xsd" },
      ],
    }),
  );
  await f.t.mutation(internal.operations.checkpoint, token);
  await f.t.mutation(internal.operations.publish, token);
  for (const e of await f.t.run((ctx) => ctx.db.query("captureEnvelopes").collect()))
    await f.t.action(internal.operationWorker.run, { operationId: e.operationId!, generation: 1 });
  const [doc, ...others] = await f.t.run((ctx) => ctx.db.query("fiscalDocuments").collect());
  expect(others).toEqual([]);
  const versions = await f.t.run((ctx) => ctx.db.query("documentVersions").collect());
  const byCode = Object.fromEntries(versions.map((v) => [v.kind + ":" + v.code, v]));
  for (const kind of ["event", "event-summary"]) {
    expect(byCode[kind + ":IMPORTED"]?.documentId).toBe(doc!._id);
    expect(payload(byCode[kind + ":IMPORTED"]!)).toMatchObject({
      kind,
      type: "110300",
      description: "Vinculação Pagamento",
    });
  }
});
it("keeps a captured issuer's event by another CNPJ outside the NF-e history (#532)", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  await persist(
    f,
    token,
    distributionXml({
      envelopes: [
        { nsu: 1, xml: corpus("invoice-authorized"), schema: "procNFe_v4.00.xsd" },
        { nsu: 2, xml: corpus("event-110111-other-author"), schema: "procEventoNFe_v1.00.xsd" },
        { nsu: 3, xml: corpus("event-summary-other-author"), schema: "resEvento_v1.01.xsd" },
      ],
    }),
  );
  await f.t.mutation(internal.operations.checkpoint, token);
  await f.t.mutation(internal.operations.publish, token);
  for (const e of await f.t.run((ctx) => ctx.db.query("captureEnvelopes").collect()))
    await f.t.action(internal.operationWorker.run, { operationId: e.operationId!, generation: 1 });
  const [doc, ...others] = await f.t.run((ctx) => ctx.db.query("fiscalDocuments").collect());
  expect(others).toEqual([]);
  const versions = await f.t.run((ctx) => ctx.db.query("documentVersions").collect());
  expect(versions.filter((v) => v.documentId === doc!._id).map((v) => v.kind)).toEqual(["invoice"]);
  const refused = versions.filter((v) => v.code === "IDENTITY_INVALID");
  expect(refused).toHaveLength(2);
  const envelopes = await f.t.run((ctx) => ctx.db.query("captureEnvelopes").collect());
  for (const version of refused) {
    expect(version.documentId).toBeUndefined();
    const artifact = (await f.t.run((ctx) => ctx.db.get("documentArtifacts", version.artifactId)))!;
    expect(envelopes.map((e) => e.artifactId)).toContain(artifact._id);
  }
});
it("checks capture and byte quotas before reserving the source window", async () => {
  const f = await fixture();
  await f.t.mutation(internal.usage.assignPlan, {
    organizationId: f.scope.organizationId,
    name: "Quota",
    startsAt: Date.now() - 1,
    endsAt: Date.now() + 100000,
    limits: { imports: null, bytes: 0, captures: 10, registry: null, deliveries: null },
    concurrency: 2,
    actor: "test",
    reason: "quota",
    expectedVersion: 0,
  });
  await f.command("activate");
  const token = await claim(f);
  const before = await f.command();
  expect(await f.t.mutation(internal.captureProcessing.prepare, token)).toBeNull();
  expect(await f.t.run((ctx) => ctx.db.get("operations", token.operationId))).toMatchObject({
    state: "paused",
    code: "QUOTA_EXCEEDED",
    uncertain: false,
  });
  expect((await f.command()).nextAllowedAt).toBe(before.nextAllowedAt);
  expect(
    (await f.t.run((ctx) => ctx.db.query("usageEvents").collect())).filter(
      (e) => e.metric === "captures" || e.metric === "bytes",
    ),
  ).toHaveLength(0);
});
it("does not checkpoint an incomplete raw batch", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  const batchId = await raw(f, token, distributionXml());
  await f.t.mutation(internal.captureProcessing.describe, {
    ...token,
    batchId,
    status: "138",
    lastNsu: nsu(1),
    maxNsu: nsu(1),
    count: 1,
  });
  await f.t.mutation(internal.operations.recordOutcome, {
    ...token,
    outcome: { kind: "success", response: "{}" },
  });
  await expect(f.t.mutation(internal.operations.checkpoint, token)).rejects.toThrow(
    "BATCH_INCOMPLETE",
  );
  expect((await f.command()).checkpoint).toBe(nsu(0));
});
it("cooldown survives manual sync, pause/resume and generic operation retry", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  await persist(f, token, distributionXml());
  await f.t.mutation(internal.operations.checkpoint, token);
  await f.t.mutation(internal.operations.publish, token);
  let state = await f.command();
  const until = state.nextAllowedAt;
  expect(until).toBeGreaterThan(Date.now());
  expect((await f.command("sync", state.version)).operationId).toBe(state.operationId);
  state = await f.command("pause", state.version);
  state = await f.command("resume", state.version);
  const newer = await claim(f);
  const input = (await f.t.mutation(internal.captureProcessing.prepare, newer))!;
  expect(input.waitUntil).toBe(until);
  expect(input.waitUntil).toBeGreaterThan(Date.now());
});
it("recovers raw response after crash without another source call; old lease cannot commit", async () => {
  const f = await fixture();
  await f.command("activate");
  const old = await claim(f);
  await raw(
    f,
    old,
    distributionXml({ envelopes: [{ nsu: 1, xml: corpus("summary-authorized") }] }),
  );
  await expireAndRerun(f, old);
  expect((await f.command()).checkpoint).toBe(nsu(1));
  expect(await f.t.mutation(internal.operations.checkpoint, old)).toBe(false);
  expect(await f.t.run((ctx) => ctx.db.query("captureEnvelopes").collect())).toHaveLength(1);
});

/** An answer of `count` envelopes from NSU 1, with `xml(nsu)` as each one's content. */
const answer = (count: number, xml: (n: number) => Buffer = () => corpus("summary-authorized")) =>
  distributionXml({
    envelopes: Array.from({ length: count }, (_, i) => ({ nsu: i + 1, xml: xml(i + 1) })),
  });
const nsus = (count: number) => Array.from({ length: count }, (_, i) => nsu(i + 1));

/** What the persistence of a capture left: rows, files and each batch's progress. */
const persisted = (f: Awaited<ReturnType<typeof fixture>>) =>
  f.t.run(async (ctx) => {
    const envelopes = await ctx.db.query("captureEnvelopes").collect();
    return {
      nsus: envelopes.map((e) => e.nsu).sort(),
      envelopes: envelopes.length,
      entries: (await ctx.db.query("captureBatchEntries").collect()).length,
      artifacts: (await ctx.db.query("documentArtifacts").collect()).length,
      trackedFiles: (await ctx.db.query("capacityFiles").collect()).length,
      files: (await ctx.db.system.query("_storage").collect()).length,
      batches: (await ctx.db.query("captureBatches").collect()).map((b) => b.saved),
    };
  });

type Syscalls = {
  syscall: (op: string, args: string) => string;
  asyncSyscall: (op: string, args: string) => Promise<string>;
  jsSyscall: (op: string, args: unknown) => Promise<unknown>;
};
/**
 * Steps into the worker as convex-test runs it: `stored(n, id)` runs right after the n-th file
 * stored from now on, and the store numbered `failing` fails without storing anything. Restores
 * the runtime on dispose.
 */
function afterStore(stored: (n: number, id: Id<"_storage">) => Promise<void>, failing?: number) {
  const host = globalThis as unknown as { Convex: Syscalls };
  const original = host.Convex;
  let stores = 0;
  host.Convex = {
    syscall: (op, args) => original.syscall(op, args),
    asyncSyscall: (op, args) => original.asyncSyscall(op, args),
    jsSyscall: async (op, args) => {
      if (op !== "storage/storeBlob") return original.jsSyscall(op, args);
      const n = ++stores;
      if (n === failing) throw new Error("synthetic storage failure");
      const result = await original.jsSyscall(op, args);
      await stored(n, result as Id<"_storage">);
      return result;
    },
  };
  return {
    [Symbol.dispose]: () => {
      host.Convex = original;
    },
  };
}

/**
 * The real worker, whose `runMutation` of a slice throws after the slice committed when `lose()`
 * says so: an answer lost on the way back, which proves nothing about the rollback.
 */
const losingSecondSlice = (lose: () => boolean) => ({
  "../../platform/convex/captureWorker.ts": async () => {
    const real = await import("./captureWorker");
    const handler = (
      real.execute as unknown as { _handler: (ctx: ActionCtx, args: unknown) => unknown }
    )._handler;
    return {
      ...real,
      execute: internalAction({
        args: { ...claimFields, request: v.string() },
        returns: outcome,
        handler: (ctx, args) =>
          handler(
            {
              ...ctx,
              runMutation: (async (reference: FunctionReference<"mutation", "internal">, a) => {
                const result: unknown = await ctx.runMutation(reference, a);
                if (getFunctionName(reference) === "captureProcessing:envelopes" && lose())
                  throw new Error("synthetic lost answer");
                return result;
              }) as ActionCtx["runMutation"],
            },
            args,
          ) as Promise<Infer<typeof outcome>>,
      }),
    };
  },
});

it("persists a full answer of 50 envelopes in slices and closes the batch's usage once (#163)", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  const bytes = answer(50);
  await raw(f, token, bytes);
  expect(await f.t.action(internal.captureWorker.execute, { ...token, request: "{}" })).toEqual({
    kind: "success",
    response: JSON.stringify({ status: "138", count: 50 }),
  });
  expect(await persisted(f)).toEqual({
    nsus: nsus(50),
    envelopes: 50,
    entries: 50,
    artifacts: 50,
    trackedFiles: 51,
    files: 51,
    batches: [50],
  });
  const envelopeBytes = parseDistribution(bytes, "sandbox").envelopes.reduce(
    (sum, e) => sum + e.xml.length,
    0,
  );
  const usage = await f.t.run((ctx) => ctx.db.query("usageEvents").collect());
  expect(usage.filter((e) => e.metric === "bytes")).toEqual([
    expect.objectContaining({ state: "committed", quantity: bytes.length + envelopeBytes }),
  ]);
  await f.t.mutation(internal.operations.recordOutcome, {
    ...token,
    outcome: { kind: "success", response: "{}" },
  });
  await f.t.mutation(internal.operations.checkpoint, token);
  expect((await f.command()).checkpoint).toBe(nsu(50));
});

it("a claim changed while a slice is stored writes nothing of it and deletes its files (#163)", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  await raw(f, token, answer(50));
  // The stream is paused right after the 4th file of the second slice is stored.
  using _ = afterStore(async (n) => {
    if (n === 20) await f.command("pause", (await f.command()).version);
  });
  expect(await f.t.action(internal.captureWorker.execute, { ...token, request: "{}" })).toEqual({
    kind: "uncertain",
    code: "CAPTURE_CHANGED",
  });
  // The first slice stays; the second left no row and no file; the rest was never stored.
  expect(await persisted(f)).toEqual({
    nsus: nsus(16),
    envelopes: 16,
    entries: 16,
    artifacts: 16,
    trackedFiles: 17,
    files: 17,
    batches: [16],
  });
});

it("an NSU repeated in the same slice reuses its envelope and deletes the repeated file (#163)", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  const bytes = answer(2);
  const batchId = await raw(f, token, bytes);
  // The parser refuses a repeated NSU in one answer; the mutation holds the rule anyway.
  await f.t.mutation(internal.captureProcessing.describe, {
    ...token,
    batchId,
    status: "138",
    lastNsu: nsu(2),
    maxNsu: nsu(2),
    count: 3,
  });
  const [first, second] = parseDistribution(bytes, "sandbox").envelopes;
  const store = (xml: Uint8Array) =>
    f.t.run((ctx) => ctx.storage.store(new Blob([Uint8Array.from(xml)])));
  const slice = async () =>
    Promise.all(
      [first!, second!, first!].map(async (e) => ({
        nsu: e.nsu,
        schema: e.schema,
        sha256: e.sha256,
        eventType: e.eventType,
        size: e.xml.length,
        storageId: await store(e.xml),
      })),
    );
  const items = await slice();
  const write = (sent: typeof items) =>
    f.t.mutation(internal.captureProcessing.envelopes, {
      ...token,
      batchId,
      from: 0,
      items: sent,
    });
  expect(await write(items)).toEqual({ saved: 3, stop: null });
  expect(await persisted(f)).toMatchObject({
    nsus: [nsu(1), nsu(2)],
    entries: 3,
    artifacts: 2,
    files: 3,
    batches: [3],
  });
  expect(await f.t.run((ctx) => ctx.storage.getUrl(items[2]!.storageId))).toBeNull();
  // Sent again, the slice finds its entries: nothing more is written and its files go.
  expect(await write(await slice())).toEqual({ saved: 3, stop: null });
  expect(await persisted(f)).toMatchObject({ entries: 3, artifacts: 2, files: 3, batches: [3] });
});

/** A first query that stored NSU 1 to `count`, checkpointed, and the next claim of the stream. */
async function storedBefore(f: Awaited<ReturnType<typeof fixture>>, count: number) {
  await f.command("activate");
  const first = await claim(f);
  await persist(f, first, answer(count));
  await f.t.mutation(internal.operations.checkpoint, first);
  await f.t.mutation(internal.operations.publish, first);
  vi.setSystemTime(Math.max(Date.now(), (await f.command()).nextAllowedAt));
  return claim(f);
}

it("an NSU stored by an earlier query is reused, without another original (#163)", async () => {
  const f = await fixture();
  const next = await storedBefore(f, 3);
  await raw(f, next, answer(20));
  expect(await f.t.action(internal.captureWorker.execute, { ...next, request: "{}" })).toEqual({
    kind: "success",
    response: JSON.stringify({ status: "138", count: 20 }),
  });
  // Two raw answers, 3 originals from the first and 17 new ones; the 3 repeated files are gone.
  expect(await persisted(f)).toEqual({
    nsus: nsus(20),
    envelopes: 20,
    entries: 23,
    artifacts: 20,
    trackedFiles: 22,
    files: 22,
    batches: [3, 20],
  });
});

it("a content conflict inside a slice keeps the envelopes before it and deletes the rest (#163)", async () => {
  const f = await fixture();
  const next = await storedBefore(f, 16);
  // The stream already holds NSU 20 with other content than the answer will bring.
  await f.t.run(async (ctx) => {
    const { _id, _creationTime, ...last } = (await ctx.db.query("captureEnvelopes").collect()).find(
      (e) => e.nsu === nsu(16),
    )!;
    await ctx.db.insert("captureEnvelopes", { ...last, nsu: nsu(20), sha256: "0".repeat(64) });
  });
  const stored = () =>
    f.t.run(async (ctx) =>
      (await ctx.db.query("captureEnvelopes").collect()).find((e) => e.nsu === nsu(20)),
    );
  const before = await stored();
  // Second slice: NSU 17 to 19 are new, NSU 20 (its 4th envelope) conflicts.
  await raw(f, next, answer(40));
  expect(await f.t.action(internal.captureWorker.execute, { ...next, request: "{}" })).toEqual({
    kind: "uncertain",
    code: "CAPTURE_CHANGED",
  });
  expect(
    await f.t.run(async (ctx) => (await ctx.db.query("captureStreams").first())!),
  ).toMatchObject({ state: "attention", code: "NSU_CONTENT_CONFLICT" });
  // NSU 1 to 16 of the second answer reuse the first one's envelopes; NSU 17 to 19 are new
  // envelopes with their originals; the stored NSU 20 keeps its content; the files of NSU 20 on
  // are gone.
  expect(await persisted(f)).toEqual({
    nsus: nsus(20),
    envelopes: 20,
    entries: 35,
    artifacts: 19,
    trackedFiles: 21,
    files: 21,
    batches: [16, 19],
  });
  expect(await stored()).toEqual(before);
  const kept = await f.t.run(async (ctx) =>
    Promise.all(
      (await ctx.db.query("captureEnvelopes").collect())
        .filter((e) => e.nsu > nsu(16) && e.nsu < nsu(20))
        .map(async (e) => {
          const artifact = (await ctx.db.get("documentArtifacts", e.artifactId))!;
          return (await ctx.storage.getUrl(artifact.storageId!)) !== null;
        }),
    ),
  );
  expect(kept).toEqual([true, true, true]);
});

it("refuses a slice whose own items cross the reserved bytes, with nothing written (#163)", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  const bytes = answer(2);
  const batchId = await raw(f, token, bytes);
  await describeBatch(f, token, batchId, bytes);
  const envelopes = parseDistribution(bytes, "sandbox").envelopes;
  const [a, b] = envelopes.map((e) => e.xml.length) as [number, number];
  // Each item fits the reservation left; both together pass it by one byte.
  const storedBytes = CAPTURE_RESERVED_BYTES - a - b + 1;
  await f.t.run((ctx) => ctx.db.patch("captureBatches", batchId, { storedBytes }));
  const items = await Promise.all(
    envelopes.map(async (e) => ({
      nsu: e.nsu,
      schema: e.schema,
      sha256: e.sha256,
      eventType: e.eventType,
      size: e.xml.length,
      storageId: await f.t.run((ctx) => ctx.storage.store(new Blob([Uint8Array.from(e.xml)]))),
    })),
  );
  await expect(
    f.t.mutation(internal.captureProcessing.envelopes, { ...token, batchId, from: 0, items }),
  ).rejects.toThrow("INVALID_FILE");
  expect(await persisted(f)).toMatchObject({ envelopes: 0, entries: 0, artifacts: 0 });
  expect(await f.t.run((ctx) => ctx.db.get("captureBatches", batchId))).toMatchObject({
    saved: 0,
    storedBytes,
  });
  // The first item alone fits.
  expect(
    await f.t.mutation(internal.captureProcessing.envelopes, {
      ...token,
      batchId,
      from: 0,
      items: [items[0]!],
    }),
  ).toEqual({ saved: 1, stop: null });
});

it("refuses a slice that does not start at the batch's next position (#163)", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  const bytes = answer(3);
  const batchId = await raw(f, token, bytes);
  await describeBatch(f, token, batchId, bytes);
  const envelopes = parseDistribution(bytes, "sandbox").envelopes;
  const items = await Promise.all(
    envelopes.map(async (e) => ({
      nsu: e.nsu,
      schema: e.schema,
      sha256: e.sha256,
      eventType: e.eventType,
      size: e.xml.length,
      storageId: await f.t.run((ctx) => ctx.storage.store(new Blob([Uint8Array.from(e.xml)]))),
    })),
  );
  const write = (from: number, sent: typeof items) =>
    f.t.mutation(internal.captureProcessing.envelopes, { ...token, batchId, from, items: sent });
  await expect(write(1, items.slice(1))).rejects.toThrow("OPERATION_CONFLICT");
  expect(await persisted(f)).toMatchObject({ envelopes: 0, entries: 0, batches: [0] });
  expect(await write(0, items.slice(0, 1))).toEqual({ saved: 1, stop: null });
  await expect(write(2, items.slice(2))).rejects.toThrow("OPERATION_CONFLICT");
  expect(await persisted(f)).toMatchObject({ envelopes: 1, entries: 1, batches: [1] });
  expect(await write(1, items.slice(1))).toEqual({ saved: 2, stop: null });
  expect(await persisted(f)).toMatchObject({ envelopes: 3, entries: 3, batches: [3] });
});

it("a store that fails inside a slice deletes the slice's files already stored (#163)", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  await raw(f, token, answer(50));
  {
    // The 5th of the first 8 parallel stores of the first slice fails.
    using _ = afterStore(async () => {}, 5);
    await expect(
      f.t.action(internal.captureWorker.execute, { ...token, request: "{}" }),
    ).rejects.toThrow("synthetic storage failure");
  }
  // Only the raw answer is left.
  expect(await persisted(f)).toMatchObject({ envelopes: 0, entries: 0, files: 1, batches: [0] });
  await expireAndRerun(f, token);
  expect(await persisted(f)).toMatchObject({ envelopes: 50, entries: 50, files: 51 });
});

it("an error after the slice committed keeps its envelopes and files, and the retry converges (#163)", async () => {
  let lost = 0;
  const f = await fixture(platformTest(losingSecondSlice(() => ++lost === 2)));
  await f.command("activate");
  const token = await claim(f);
  await raw(f, token, answer(50));
  await expect(
    f.t.action(internal.captureWorker.execute, { ...token, request: "{}" }),
  ).rejects.toThrow("synthetic lost answer");
  // The second slice committed: its envelopes stay, and so do the files they point to.
  expect(await persisted(f)).toEqual({
    nsus: nsus(32),
    envelopes: 32,
    entries: 32,
    artifacts: 32,
    trackedFiles: 33,
    files: 33,
    batches: [32],
  });
  await expireAndRerun(f, token);
  expect((await f.command()).checkpoint).toBe(nsu(50));
  expect(await persisted(f)).toEqual({
    nsus: nsus(50),
    envelopes: 50,
    entries: 50,
    artifacts: 50,
    trackedFiles: 51,
    files: 51,
    batches: [50],
  });
});

it("a refused slice is rolled back with its files, and the watchdog's retry converges (#163)", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  await raw(f, token, answer(50));
  {
    // The 4th file of the second slice is gone before the slice is written: `INVALID_FILE`
    // after 3 writes, which roll back with it.
    using _ = afterStore(async (n, id) => {
      if (n === 20) await f.t.run((ctx) => ctx.storage.delete(id));
    });
    await expect(
      f.t.action(internal.captureWorker.execute, { ...token, request: "{}" }),
    ).rejects.toThrow("INVALID_FILE");
  }
  // The first slice stays; none of the second slice's files is left.
  expect(await persisted(f)).toEqual({
    nsus: nsus(16),
    envelopes: 16,
    entries: 16,
    artifacts: 16,
    trackedFiles: 17,
    files: 17,
    batches: [16],
  });
  await expireAndRerun(f, token);
  expect((await f.command()).checkpoint).toBe(nsu(50));
  expect(await persisted(f)).toEqual({
    nsus: nsus(50),
    envelopes: 50,
    entries: 50,
    artifacts: 50,
    trackedFiles: 51,
    files: 51,
    batches: [50],
  });
  const capacity = await f.t.run(async (ctx) => {
    const files = await ctx.db.query("capacityFiles").collect();
    const totals = laneSums(await ctx.db.query("capacityTotals").collect());
    return {
      tracked: files.reduce((sum, file) => sum + file.size, 0),
      stock: totals.filter((row) => row.period === "stock" && row.metric === "filesBytes"),
    };
  });
  expect(capacity.stock).toEqual([
    expect.objectContaining({ committed: capacity.tracked, reserved: 0 }),
  ]);
});

/** Capacity policy on, with room for the capture: the plan alone opens no capacity account. */
const capacityPolicyOn = (f: Awaited<ReturnType<typeof fixture>>) =>
  f.t.run(async (ctx) => {
    await ctx.db.insert("platformPlanSettings", {
      key: "platform",
      enabled: true,
      version: 1,
      filesBytes: 1e12,
      databaseBytes: 1e12,
      freeMonthlyCents: 1e9,
      allocatedFilesBytes: 0,
      allocatedDatabaseBytes: 0,
      allocatedFreeMonthlyCents: 0,
      admissionsUntil: Date.now() + 86_400_000,
      evidence: "synthetic-capture-capacity",
      updatedAt: Date.now(),
    });
    await ctx.db.insert("usagePlans", {
      organizationId: f.scope.organizationId,
      catalogTier: "free",
      name: "Prova",
      startsAt: 0,
      endsAt: null,
      limits: PLATFORM_PLANS.free.limits,
      concurrency: 2,
      capacity: { ...PLATFORM_PLANS.free.capacity, filesBytes: 1e12, databaseBytes: 1e12 },
      version: 1,
      updatedAt: Date.now(),
    });
  });
const capacityAccounts = (f: Awaited<ReturnType<typeof fixture>>) =>
  f.t.run((ctx) => ctx.db.query("capacityAccounts").collect());

it("capture activated before any reservation opens a ready capacity account, and its stock writes never rewrite it (#309)", async () => {
  const f = await fixture();
  await capacityPolicyOn(f);
  expect(await capacityAccounts(f)).toEqual([]);
  // A repeated activation (convex-test runs them one at a time) reuses the stream and the account.
  await f.command("activate");
  await f.command("activate");
  const [opened, ...others] = await capacityAccounts(f);
  expect(others).toEqual([]);
  expect(opened).toMatchObject({ ready: true });
  const token = await claim(f);
  await persist(
    f,
    token,
    distributionXml({ envelopes: [{ nsu: 1, xml: corpus("invoice-authorized") }] }),
  );
  await f.t.mutation(internal.operations.checkpoint, token);
  await f.t.mutation(internal.operations.publish, token);
  for (const e of await f.t.run((ctx) => ctx.db.query("captureEnvelopes").collect()))
    await f.t.action(internal.operationWorker.run, { operationId: e.operationId!, generation: 1 });
  expect(
    await f.t.run(async (ctx) => (await ctx.db.query("fiscalDocuments").collect()).length),
  ).toBe(1);
  // Read, never written: no revision bump for a recount that does not exist.
  expect(await capacityAccounts(f)).toEqual([opened]);
  // The totals stay exact: what the ledgers of files and records hold.
  const capacity = await f.t.run(async (ctx) => {
    const files = await ctx.db.query("capacityFiles").collect();
    const records = await ctx.db.query("capacityRecords").collect();
    const totals = laneSums(await ctx.db.query("capacityTotals").collect());
    const stock = (metric: string) =>
      totals.find((row) => row.period === "stock" && row.metric === metric);
    return {
      files: files.reduce((sum, row) => sum + row.size, 0),
      records: records.reduce((sum, row) => sum + row.size, 0),
      filesBytes: stock("filesBytes"),
      databaseBytes: stock("databaseBytes"),
    };
  });
  expect(capacity.files).toBeGreaterThan(0);
  expect(capacity.records).toBeGreaterThan(0);
  expect(capacity.filesBytes).toMatchObject({ committed: capacity.files, reserved: 0 });
  expect(capacity.databaseBytes).toMatchObject({ committed: capacity.records, reserved: 0 });
});
it("capture activated in an organization with earlier fiscal data keeps the account not ready and stops before the fiscal call", async () => {
  const f = await fixture();
  await capacityPolicyOn(f);
  await f.t.run((ctx) =>
    ctx.db.insert("fiscalDocuments", {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      environment: "sandbox",
      model: "55",
      fiscalKey: "synthetic",
      completeness: 0,
      createdAt: 0,
    }),
  );
  const view = await f.command("activate");
  expect(await capacityAccounts(f)).toEqual([expect.objectContaining({ ready: false })]);
  const op = (await f.t.run((ctx) => ctx.db.get("operations", view.operationId)))!;
  vi.setSystemTime(Math.max(Date.now(), op.nextAttemptAt));
  const claimed = (await f.t.mutation(internal.operations.claim, {
    operationId: op._id,
    generation: op.generation,
  }))!;
  const token = { operationId: op._id, generation: claimed.generation, fence: claimed.fence };
  await f.t.mutation(internal.operations.beginEffect, token);
  expect(await f.t.mutation(internal.captureProcessing.prepare, token)).toBeNull();
  expect(await f.t.run((ctx) => ctx.db.get("operations", op._id))).toMatchObject({
    state: "paused",
    code: "CAPACITY_INVENTORY_REQUIRED",
    uncertain: false,
  });
});

it("records the event type of each event envelope, even one the parser does not accept (#29)", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  // Series 610 comes from the tax authority and has no package in the portal: still counted.
  const unsupported = Buffer.from(
    corpus("event-summary")
      .toString()
      .replace("<tpEvento>110111</tpEvento>", "<tpEvento>610600</tpEvento>"),
  );
  const bytes = distributionXml({
    envelopes: [
      { nsu: 1, xml: corpus("summary-authorized") },
      { nsu: 2, xml: corpus("event-summary"), schema: "resEvento_v1.01.xsd" },
      { nsu: 3, xml: unsupported, schema: "resEvento_v1.01.xsd" },
      { nsu: 4, xml: corpus("event-112110"), schema: "procEventoNFe_v1.00.xsd" },
    ],
  });
  await persist(f, token, bytes);
  const envelopes = await f.t.run((ctx) => ctx.db.query("captureEnvelopes").collect());
  expect(
    envelopes
      .map(({ nsu, eventType }) => ({ nsu, eventType: eventType ?? null }))
      .sort((a, b) => a.nsu.localeCompare(b.nsu)),
  ).toEqual([
    { nsu: nsu(1), eventType: null },
    { nsu: nsu(2), eventType: "110111" },
    { nsu: nsu(3), eventType: "610600" },
    { nsu: nsu(4), eventType: "112110" },
  ]);
  // A non-event envelope keeps the document without the field, like those saved before #29.
  expect(envelopes.find((e) => e.nsu === nsu(1))).not.toHaveProperty("eventType");
});

it("refuses a slice whose event type is not six digits and accepts one without the type (#29)", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  const bytes = distributionXml({ envelopes: [{ nsu: 1, xml: corpus("event-summary") }] });
  const batchId = await raw(f, token, bytes);
  await describeBatch(f, token, batchId, bytes);
  const [e] = parseDistribution(bytes, "sandbox").envelopes;
  for (const eventType of ["11011", "1101110", "<tpEvento>", ""]) {
    const storageId = await f.t.run((ctx) =>
      ctx.storage.store(new Blob([Uint8Array.from(e!.xml)])),
    );
    await expect(
      f.t.mutation(internal.captureProcessing.envelopes, {
        ...token,
        batchId,
        from: 0,
        items: [
          {
            nsu: e!.nsu,
            schema: e!.schema,
            sha256: e!.sha256,
            eventType,
            size: e!.xml.length,
            storageId,
          },
        ],
      }),
    ).rejects.toThrow("OPERATION_CONFLICT");
  }
  expect(await persisted(f)).toMatchObject({ envelopes: 0, entries: 0, artifacts: 0 });
  // A worker started before #29 was deployed sends no type: the slice is saved without it.
  const storageId = await f.t.run((ctx) => ctx.storage.store(new Blob([Uint8Array.from(e!.xml)])));
  expect(
    await f.t.mutation(internal.captureProcessing.envelopes, {
      ...token,
      batchId,
      from: 0,
      items: [
        { nsu: e!.nsu, schema: e!.schema, sha256: e!.sha256, size: e!.xml.length, storageId },
      ],
    }),
  ).toEqual({ saved: 1, stop: null });
  const [saved] = await f.t.run((ctx) => ctx.db.query("captureEnvelopes").collect());
  expect(saved).not.toHaveProperty("eventType");
});
