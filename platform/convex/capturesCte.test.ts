import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { createHash } from "node:crypto";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { cteDistributionXml, distributionXml, nsu } from "../../tests/helpers/distribution";
import { fixture as corpus } from "../../tests/helpers/nfe-corpus";
import { stubBuildSha } from "../../tests/helpers/platform";
import { claim, expireAndRerun, fixture, human } from "../../tests/helpers/captures";
import { site, siteFixture, stub } from "../../tests/helpers/siteCapture";
import { parseCteDistribution } from "../../packages/fiscal-nfe/src/cte-distribution";
import {
  cte,
  cteKey,
  cteOs,
  event,
  processed,
  signedCte,
  takerCnpj,
} from "../../packages/fiscal-nfe/tests/cteFixtures";

/**
 * CT-e distribution capture of the taker in the sandbox (#542): its own stream beside the NF-e,
 * the synthetic round through the real worker, the resumption of a stored answer, the uncertain
 * query and the production gate. Companies, keys and documents are synthetic; nothing here reaches
 * a tax authority.
 */
stubBuildSha("c".repeat(40));
const sandbox = {
  APP_ENV: "development",
  PRODUCT_ENV: "sandbox",
  FISCAL_ENV: "disabled",
  FNFE_CRONS: "off",
  EMAIL_MODE: "local",
  WEBHOOK_MODE: "disabled",
  SITE_URL: "http://localhost:5198",
  CONVEX_SITE_URL: "http://127.0.0.1:3255",
  BETTER_AUTH_SECRET: "synthetic-capture-cte",
};
beforeEach(() => {
  vi.useFakeTimers();
  for (const [key, value] of Object.entries(sandbox)) vi.stubEnv(key, value);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

type View = {
  id: Id<"captureStreams">;
  version: number;
  operationId: Id<"operations">;
  checkpoint: string;
  state: string;
  code: string | null;
};
/** The capture fixture, with the company as the taker of the synthetic CT-e. */
async function cteFixture() {
  const f = await fixture();
  await f.t.run((ctx) => ctx.db.patch("companies", f.scope.companyId, { cnpj: takerCnpj }));
  const command = async (action?: "activate" | "sync" | "pause" | "resume", version?: number) =>
    JSON.parse(
      await f.t.mutation(internal.captureRest.dispatch, {
        ...f.args,
        service: "cte-distribution",
        ...(action ? { action } : {}),
        ...(version ? { expectedVersion: version } : {}),
      }),
    ) as View;
  return { ...f, cte: command };
}
type CteFixture = Awaited<ReturnType<typeof cteFixture>>;
const cteXml = () => processed(signedCte(cte())),
  osXml = () => processed(signedCte(cteOs(), "CTeOS"), "67");
/** One answer with a CT-e, a CT-e OS and the cancellation of the CT-e, NSU 1 to 3. */
const round = () =>
  cteDistributionXml({
    envelopes: [
      { nsu: 1, xml: cteXml() },
      { nsu: 2, xml: osXml(), schema: "procCTeOS_v4.00.xsd" },
      { nsu: 3, xml: event(), schema: "procEventoCTe_v4.00.xsd" },
    ],
  });
/** Runs the stream's current operation through the real worker, as the pool would. */
async function runStream(f: CteFixture) {
  const view = await f.cte();
  const op = (await f.t.run((ctx) => ctx.db.get("operations", view.operationId)))!;
  vi.setSystemTime(Math.max(Date.now(), op.nextAttemptAt));
  await f.t.action(internal.operationWorker.run, {
    operationId: op._id,
    generation: op.generation,
  });
}
/** Processes every captured envelope not yet processed, as the import pool would. */
async function processEnvelopes(f: CteFixture) {
  const envelopes = await f.t.run((ctx) => ctx.db.query("captureEnvelopes").take(20));
  for (const envelope of envelopes) {
    const op = (await f.t.run((ctx) => ctx.db.get("operations", envelope.operationId!)))!;
    if (op.state !== "succeeded")
      await f.t.action(internal.operationWorker.run, {
        operationId: op._id,
        generation: op.generation,
      });
  }
  return envelopes;
}
const answer = (f: CteFixture, streamId: Id<"captureStreams">, xml: Buffer) =>
  f.t.mutation(internal.testing.captureProof.set, { streamId, xml: xml.toString() });
const resultCode = (op: Doc<"operations"> | null) =>
  (JSON.parse(op!.response!) as { code: string }).code;

it("keeps the CT-e in its own stream beside the NF-e of the same company and environment", async () => {
  const f = await cteFixture();
  const nfe = await f.command("activate");
  const [a, b] = await Promise.all([f.cte("activate"), f.cte("activate")]);
  expect(a.id).toBe(b.id);
  expect(a.id).not.toBe(nfe.id);
  const streams = await f.t.run((ctx) => ctx.db.query("captureStreams").take(5));
  expect(
    streams.map((s) => [s.service, s.identity]).sort((x, y) => String(x).localeCompare(String(y))),
  ).toEqual([
    ["cte-distribution", takerCnpj],
    ["nfe-distribution", takerCnpj],
  ]);
  // Each route reads and controls only its own stream.
  expect((await f.command()).id).toBe(nfe.id);
  const paused = await f.cte("pause", a.version);
  expect(paused).toMatchObject({ id: a.id, state: "paused" });
  expect((await f.command()).state).toBe("active");
  // The console reads the same streams by service.
  const owner = await human(f.t, f.scope.organizationId, "owner");
  const scope = {
    organizationId: f.scope.organizationId,
    companyId: f.scope.companyId,
    environment: "sandbox" as const,
  };
  expect(
    (await owner.client.query(api.captures.get, { ...scope, service: "cte-distribution" }))?.id,
  ).toBe(a.id);
  expect((await owner.client.query(api.captures.get, scope))?.id).toBe(nfe.id);
  // A viewer reads the CT-e capture and controls nothing.
  const viewer = await human(f.t, f.scope.organizationId, "viewer");
  await expect(
    viewer.client.mutation(api.captures.control, {
      ...scope,
      service: "cte-distribution",
      action: "resume",
      expectedVersion: paused.version,
    }),
  ).rejects.toThrow();
});

it("persists a synthetic round of CT-e, CT-e OS and event once, through the CT-e parser and identity", async () => {
  const f = await cteFixture();
  const view = await f.cte("activate");
  await answer(f, view.id, round());
  await runStream(f);
  expect(await f.cte()).toMatchObject({ checkpoint: nsu(3), state: "active" });
  const envelopes = await processEnvelopes(f);
  expect(envelopes.map((e) => [e.nsu, e.schema, e.eventType ?? null])).toEqual([
    [nsu(1), "procCTe_v4.00.xsd", null],
    [nsu(2), "procCTeOS_v4.00.xsd", null],
    [nsu(3), "procEventoCTe_v4.00.xsd", "110111"],
  ]);
  const ops = await f.t.run((ctx) =>
    Promise.all(envelopes.map((e) => ctx.db.get("operations", e.operationId!))),
  );
  expect(ops.map(resultCode)).toEqual(["IMPORTED", "IMPORTED", "IMPORTED"]);
  const docs = await f.t.run((ctx) => ctx.db.query("fiscalDocuments").take(10));
  expect(
    docs.map((d) => [d.model, d.fiscalKey]).sort((x, y) => String(x).localeCompare(String(y))),
  ).toEqual([
    ["57", cteKey("57")],
    ["67", cteKey("67")],
  ]);
  const artifacts = await f.t.run((ctx) => ctx.db.query("documentArtifacts").take(10));
  expect(artifacts.every((a) => a.source === "distribution-xml")).toBe(true);
  // The same CT-e again, at a later NSU, is the same logical document: no second note.
  await answer(f, view.id, cteDistributionXml({ envelopes: [{ nsu: 4, xml: cteXml() }] }));
  await f.t.mutation(internal.testing.captureProof.allowNow, { streamId: view.id });
  await runStream(f);
  expect((await f.cte()).checkpoint).toBe(nsu(4));
  const again = await processEnvelopes(f);
  const repeated = await f.t.run((ctx) => ctx.db.get("operations", again.at(-1)!.operationId!));
  expect(resultCode(repeated)).toBe("DUPLICATE");
  expect(await f.t.run((ctx) => ctx.db.query("fiscalDocuments").take(10))).toHaveLength(2);
});

it("resumes from the stored answer after a crash, without another query", async () => {
  const f = await cteFixture();
  const view = await f.cte("activate");
  const token = await claim({ ...f, command: f.cte as never });
  const bytes = round();
  const input = (await f.t.mutation(internal.captureProcessing.prepare, token))!;
  expect(input).toMatchObject({ mode: "distNSU", nsu: nsu(0), uf: "35" });
  const rawId = await f.t.run((ctx) => ctx.storage.store(new Blob([Uint8Array.from(bytes)])));
  const batchId = (await f.t.mutation(internal.captureProcessing.raw, {
    ...token,
    rawId,
    rawHash: createHash("sha256").update(bytes).digest("hex"),
    nsu: input.nsu,
    mode: input.mode,
  }))!;
  const parsed = parseCteDistribution(bytes, "sandbox");
  await f.t.mutation(internal.captureProcessing.describe, {
    ...token,
    batchId,
    status: parsed.status,
    lastNsu: parsed.lastNsu,
    maxNsu: parsed.maxNsu,
    count: parsed.envelopes.length,
  });
  // The worker stops here. The synthetic source would answer a new query with one more NSU.
  await answer(f, view.id, cteDistributionXml({ envelopes: [{ nsu: 4, xml: cteXml() }] }));
  await f.t.mutation(internal.testing.captureProof.allowNow, { streamId: view.id });
  await expireAndRerun(f, token);
  expect((await f.cte()).checkpoint).toBe(nsu(3));
  const proof = await f.t.query(internal.testing.captureProof.inspect, { streamId: view.id });
  expect(proof.calls).toBe(0);
  expect(proof.envelopes.map((e) => e.nsu)).toEqual([nsu(1), nsu(2), nsu(3)]);
});

it("keeps the checkpoint after an uncertain query and reconciles with consNSU", async () => {
  const f = await cteFixture();
  const view = await f.cte("activate");
  const token = await claim({ ...f, command: f.cte as never });
  await f.t.mutation(internal.captureProcessing.prepare, token);
  // A transport timeout: the query may have reached the source.
  await f.t.mutation(internal.operations.recordOutcome, {
    ...token,
    outcome: {
      kind: "uncertain",
      code: "SOURCE_RESULT_UNCERTAIN",
      notBefore: Date.now() + 3_600_000,
    },
  });
  expect(await f.cte()).toMatchObject({ checkpoint: nsu(0) });
  const op = (await f.t.run((ctx) => ctx.db.get("operations", view.operationId)))!;
  expect(op).toMatchObject({ uncertain: true });
  expect(op.state).not.toBe("succeeded");
  // The reconciliation asks the NSU after the checkpoint, never the queue again.
  await answer(f, view.id, cteDistributionXml({ last: 1, envelopes: [{ nsu: 1, xml: cteXml() }] }));
  vi.setSystemTime(Date.now() + 3_600_001);
  await f.t.mutation(internal.testing.captureProof.allowNow, { streamId: view.id });
  await runStream(f);
  const batches = await f.t.run((ctx) => ctx.db.query("captureBatches").take(5));
  expect(batches.map((b) => [b.mode, b.requestNsu])).toEqual([["consNSU", nsu(1)]]);
  expect((await f.cte()).checkpoint).toBe(nsu(1));
});

it("refuses a company the CT-e distribution cannot ask for, before any write", async () => {
  const f = await cteFixture();
  await f.t.run(async (ctx) => {
    const company = (await ctx.db.get("companies", f.scope.companyId))!;
    await ctx.db.patch("companies", company._id, { address: { ...company.address, state: "" } });
  });
  await expect(f.cte("activate")).rejects.toThrow("CAPTURE_COMPANY_UNSUPPORTED");
  await f.t.run((ctx) => ctx.db.patch("companies", f.scope.companyId, { cnpj: "12ABC34501DE35" }));
  await expect(f.cte("activate")).rejects.toThrow("CAPTURE_COMPANY_UNSUPPORTED");
  expect(await f.t.run((ctx) => ctx.db.query("captureStreams").take(5))).toEqual([]);
});

it("stops a CT-e query on the hosted sandbox before the quota and the vault", async () => {
  const f = await cteFixture();
  const view = await f.cte("activate");
  // The hosted site: no synthetic source and no CT-e transport.
  stub(site);
  await runStream(f);
  expect(await f.t.run((ctx) => ctx.db.get("operations", view.operationId))).toMatchObject({
    state: "paused",
    code: "FISCAL_TRANSPORT_DISABLED",
  });
  const usage = await f.t.run((ctx) => ctx.db.query("usageEvents").take(10));
  expect(usage.filter((event) => event.metric === "captures")).toEqual([]);
  expect(await f.t.run((ctx) => ctx.db.query("captureBatches").take(5))).toEqual([]);
  // The stop is the stream's attention, told by webhook like the NF-e's (#1357).
  expect(await f.t.run((ctx) => ctx.db.get("captureStreams", view.id))).toMatchObject({
    state: "attention",
    code: "FISCAL_TRANSPORT_DISABLED",
    nextAllowedAt: 0,
  });
  const events = await f.t.run((ctx) => ctx.db.query("outboxEvents").take(10));
  expect(events.filter((e) => e.type === "connection.attention_required")).toHaveLength(1);
});

it("claims nothing for a production CT-e stream of a company whose NF-e capture is released", async () => {
  const f = await siteFixture();
  // A production CT-e stream cannot be created (`ENVIRONMENT_DENIED`); one restored from a backup,
  // or left by a future release withdrawn, still never runs under the NF-e release.
  const view = await f.command("production", "activate");
  await f.t.run((ctx) => ctx.db.patch("captureStreams", view.id, { service: "cte-distribution" }));
  const token = await f.claim(view.operationId);
  expect(await f.t.mutation(internal.captureProcessing.prepare, token)).toBeNull();
  const usage = await f.t.run((ctx) => ctx.db.query("usageEvents").take(10));
  expect(usage.filter((event) => event.metric === "captures")).toEqual([]);
  const vault = await f.t.run((ctx) => ctx.db.query("certificateAudit").take(20));
  expect(vault.filter((row) => row.result === "authorized")).toEqual([]);
  const stream = (await f.t.run((ctx) => ctx.db.get("captureStreams", view.id)))!;
  expect([stream.checkpoint, stream.lastAttemptAt]).toEqual([nsu(0), undefined]);
});

it("never reads an NF-e answer as CT-e, nor the other way around", async () => {
  const f = await cteFixture();
  const view = await f.cte("activate");
  await answer(
    f,
    view.id,
    distributionXml({ envelopes: [{ nsu: 1, xml: corpus("invoice-authorized") }] }),
  );
  await runStream(f);
  expect(await f.t.run((ctx) => ctx.db.get("captureStreams", view.id))).toMatchObject({
    checkpoint: nsu(0),
  });
  expect(await f.t.run((ctx) => ctx.db.query("captureEnvelopes").take(5))).toEqual([]);
});

/** Runs one import operation through the real worker once its next attempt is due. */
async function runImport(f: CteFixture, operationId: Id<"operations">) {
  const op = (await f.t.run((ctx) => ctx.db.get("operations", operationId)))!;
  vi.setSystemTime(Math.max(Date.now(), op.nextAttemptAt));
  await f.t.action(internal.operationWorker.run, { operationId, generation: op.generation });
  return (await f.t.run((ctx) => ctx.db.get("operations", operationId)))!;
}
const envelopeOps = async (f: CteFixture) =>
  (await f.t.run((ctx) => ctx.db.query("captureEnvelopes").take(20))).map((e) => e.operationId!);

it("a cancellation processed before its CT-e waits for it, however late, and alone ends refused", async () => {
  const f = await cteFixture();
  const view = await f.cte("activate");
  await answer(f, view.id, round());
  await runStream(f);
  const [cteOp, , eventOp] = await envelopeOps(f);
  // The queue ran late: the event runs first, long after the round was admitted.
  vi.setSystemTime(Date.now() + 60 * 60_000);
  for (let n = 0; n < 3; n++) {
    const waiting = await runImport(f, eventOp!);
    expect(waiting).toMatchObject({ code: "DOCUMENT_PENDING", attempts: 0 });
    expect(waiting.state).not.toBe("succeeded");
  }
  expect(resultCode(await runImport(f, cteOp!))).toBe("IMPORTED");
  expect(resultCode(await runImport(f, eventOp!))).toBe("IMPORTED");
  const failures = await f.t.run((ctx) => ctx.db.query("operationalFailures").take(10));
  expect(failures.filter((row) => row.code === "DOCUMENT_PENDING")).toEqual([]);

  // An event whose round brings no CT-e is judged by the party check right away.
  const g = await cteFixture();
  const alone = await g.cte("activate");
  await answer(
    g,
    alone.id,
    cteDistributionXml({
      envelopes: [{ nsu: 1, xml: event(), schema: "procEventoCTe_v4.00.xsd" }],
    }),
  );
  await runStream(g);
  const [only] = await envelopeOps(g);
  expect(resultCode(await runImport(g, only!))).toBe("COMPANY_MISMATCH");
});

it("refuses an NF-e carried inside a CT-e answer and keeps its original", async () => {
  const f = await cteFixture();
  const view = await f.cte("activate");
  await answer(
    f,
    view.id,
    cteDistributionXml({
      envelopes: [{ nsu: 1, xml: corpus("invoice-authorized"), schema: "procNFe_v4.00.xsd" }],
    }),
  );
  await runStream(f);
  const [op] = await envelopeOps(f);
  expect(resultCode(await runImport(f, op!))).toBe("XML_NAMESPACE_UNSUPPORTED");
  expect(await f.t.run((ctx) => ctx.db.query("fiscalDocuments").take(5))).toEqual([]);
  const artifacts = await f.t.run((ctx) => ctx.db.query("documentArtifacts").take(5));
  expect(artifacts.map((a) => a.source)).toEqual(["distribution-xml"]);
});

it("never transfers a CT-e stream between organizations", async () => {
  const f = await cteFixture();
  const view = await f.cte("activate");
  const manager = await human(f.t, f.scope.organizationId, "admin");
  const scope = {
    organizationId: f.scope.organizationId,
    companyId: f.scope.companyId,
    environment: "sandbox" as const,
  };
  // The transfer has no service: it pauses and releases the NF-e stream only.
  await expect(
    manager.client.mutation(api.captures.release, {
      ...scope,
      service: "cte-distribution",
      expectedVersion: view.version,
    } as never),
  ).rejects.toThrow();
  await expect(
    manager.client.mutation(api.captures.activate, {
      ...scope,
      service: "cte-distribution",
      transferToken: "x".repeat(72),
    }),
  ).rejects.toThrow(/STREAM_CONFLICT/);
  expect(await f.t.run((ctx) => ctx.db.get("captureStreams", view.id))).toMatchObject({
    state: "active",
    version: view.version,
  });
});

it("a production CT-e stream only pauses: no resume, sync nor accepted loss starts it", async () => {
  const f = await siteFixture();
  const view = await f.command("production", "activate");
  await f.t.run((ctx) =>
    ctx.db.patch("captureStreams", view.id, { service: "cte-distribution", state: "paused" }),
  );
  const before = (await f.t.run((ctx) => ctx.db.get("captureStreams", view.id)))!;
  const operations = await f.t.run((ctx) => ctx.db.query("operations").take(20));
  const dispatch = (action: "sync" | "resume" | "pause") =>
    f.t.mutation(internal.captureRest.dispatch, {
      keyHash: f.keyHash,
      environment: "production",
      companyId: f.scope.companyId,
      service: "cte-distribution",
      action,
      expectedVersion: before.version,
    });
  for (const action of ["resume", "sync"] as const)
    await expect(dispatch(action)).rejects.toThrow(/ENVIRONMENT_DENIED/);
  const owner = await human(f.t, f.scope.organizationId, "owner");
  await expect(
    owner.client.mutation(api.captures.acceptGap, {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      environment: "production",
      service: "cte-distribution",
      expectedVersion: before.version,
      from: nsu(1),
      to: nsu(2),
      reason: "Perda sintética conferida para o teste da captura de CT-e.",
    }),
  ).rejects.toThrow(/ENVIRONMENT_DENIED/);
  expect(await f.t.run((ctx) => ctx.db.get("captureStreams", view.id))).toEqual(before);
  expect(await f.t.run((ctx) => ctx.db.query("operations").take(20))).toEqual(operations);
  // The way out stays open.
  expect(JSON.parse(await dispatch("pause"))).toMatchObject({ state: "paused" });
});
