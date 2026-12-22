import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { consoleProjectFor } from "../../../tests/helpers/console";
import { claim, fixture, human, moveStream, persist } from "../../../tests/helpers/captures";
import { distributionXml, nsu } from "../../../tests/helpers/distribution";
import { fixture as corpus } from "../../../tests/helpers/nfe-corpus";
import {
  archiveCompany,
  person,
  siblingCompany,
  stubBuildSha,
  type PlatformTest,
} from "../../../tests/helpers/platform";
import { development, pick, siteFixture, stub } from "../../../tests/helpers/siteCapture";
import { stopCompany } from "./companyStop";
import { captureReleaseState } from "./fiscalCaptureRelease";
import { issuanceReleaseState } from "./issuanceRelease";
import { nfseCaptureReleaseState } from "./nfseCaptureRelease";

/**
 * What archiving a company turns off (#1040): the three fiscal releases, by what is recorded, and
 * every capture. No command calls it yet. Synthetic companies; nothing here reaches a tax
 * authority.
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

const SWITCHES = [
  "FNFE_CAPTURE_FISCAL",
  "FNFE_CAPTURE_NFSE_FISCAL",
  "FNFE_ISSUANCE_FISCAL",
] as const;
const switches = (on: boolean) => {
  for (const name of SWITCHES) vi.stubEnv(name, on ? "enabled" : undefined);
};

const stop = (t: PlatformTest, companyId: Id<"companies">, membershipId: Id<"memberships">) =>
  t.run(async (ctx) => stopCompany(ctx, (await ctx.db.get("companies", companyId))!, membershipId));
const NOTHING = { capture: null, nfseCapture: null, issuance: null, streams: 0 };

/** The recorded NFS-e capture and issuance releases of a company, as each `enable` leaves them. */
const recordReleases = (
  t: PlatformTest,
  company: { organizationId: Id<"organizations">; companyId: Id<"companies"> },
  state: { on: boolean; blocked: boolean } = { on: true, blocked: false },
) =>
  t.run(async (ctx) => {
    const common = {
      ...company,
      blocked: state.blocked,
      actor: "member:synthetic",
      reason: "Liberação sintética",
      version: 1,
    };
    const eventId = await ctx.db.insert("nfseCaptureReleaseEvents", {
      ...company,
      version: 1,
      kind: "console_release",
      previous: null,
      released: state.on,
      blocked: state.blocked,
      minIntervalHours: 3,
      reason: common.reason,
      buildSha: null,
      deployment: "",
      createdAt: Date.now(),
    });
    await ctx.db.insert("nfseCaptureReleases", {
      ...common,
      released: state.on,
      releasedBefore: true,
      minIntervalHours: 3,
      updatedAt: Date.now(),
      eventId,
    });
    await ctx.db.insert("issuanceGates", {
      ...common,
      production: state.on,
      releasedBefore: true,
      updatedAt: Date.now(),
    });
  });
const states = (t: PlatformTest, companyId: Id<"companies">) =>
  t.run(async (ctx) => {
    const company = (await ctx.db.get("companies", companyId))!;
    return [
      await captureReleaseState(ctx, company),
      await nfseCaptureReleaseState(ctx, company),
      await issuanceReleaseState(ctx, company),
    ];
  });
/** Everything the stop may write, to prove that a call wrote nothing. */
const snapshot = (t: PlatformTest) =>
  t.run(async (ctx) => ({
    releases: [
      await ctx.db.query("captureReleases").collect(),
      await ctx.db.query("nfseCaptureReleases").collect(),
      await ctx.db.query("issuanceGates").collect(),
    ],
    events: [
      await ctx.db.query("captureReleaseEvents").collect(),
      await ctx.db.query("nfseCaptureReleaseEvents").collect(),
      await ctx.db.query("issuanceGateEvents").collect(),
    ],
    streams: await ctx.db.query("captureStreams").collect(),
    operations: await ctx.db.query("operations").collect(),
    audit: await ctx.db.query("operationalAudit").collect(),
    captureAudit: await ctx.db.query("captureAudit").collect(),
    outbox: await ctx.db.query("outboxEvents").collect(),
    scheduled: (await ctx.db.system.query("_scheduled_functions").collect()).length,
  }));

/**
 * A company on the site with the three releases, an integration's production NF-e capture, and
 * the other three captures a company can have, each running its own queued operation.
 */
async function everything() {
  const f = await siteFixture();
  switches(true);
  const owner = await person(f.t, f.scope.organizationId, "owner");
  const ids = { organizationId: f.scope.organizationId, companyId: f.scope.companyId };
  await recordReleases(f.t, ids);
  const production = (await f.command("production", "activate")).id;
  const others = await f.t.run(async (ctx) => {
    const stream = (await ctx.db.get("captureStreams", production))!;
    const op = (await ctx.db.get("operations", stream.operationId!))!;
    const { workId: _w, ...base } = pick(op);
    const made: Id<"captureStreams">[] = [];
    for (const [environment, service, state] of [
      ["sandbox", "nfe-distribution", "active"],
      ["sandbox", "cte-distribution", "attention"],
      ["production", "cte-distribution", "active"],
    ] as const) {
      const id = await ctx.db.insert("captureStreams", {
        ...pick(stream),
        environment,
        service,
        state,
        operationId: undefined,
      });
      const operationId = await ctx.db.insert("operations", {
        ...base,
        environment,
        request: JSON.stringify({ streamId: id, version: stream.version }),
      });
      await ctx.db.patch("captureStreams", id, { operationId });
      made.push(id);
    }
    return made;
  });
  return { f, owner, ids, production, others };
}

describe("retirada das liberações ao arquivar (#1040)", () => {
  it("retira as três e pausa as quatro capturas, com a pessoa e o motivo; repetir não grava nada", async () => {
    const { f, owner, ids, production, others } = await everything();
    expect(await states(f.t, ids.companyId)).toEqual(["released", "released", "released"]);
    expect(await stop(f.t, ids.companyId, owner.membershipId)).toEqual({
      capture: 2,
      nfseCapture: 2,
      issuance: 2,
      // The production NF-e capture stopped with its release.
      streams: 3,
    });
    expect(await states(f.t, ids.companyId)).toEqual(["withdrawn", "withdrawn", "withdrawn"]);
    const after = await snapshot(f.t);
    for (const [row] of after.releases)
      expect(row).toMatchObject({
        blocked: false,
        releasedBefore: true,
        actor: `member:${owner.membershipId}`,
        reason: "Empresa arquivada no painel",
        version: 2,
      });
    for (const events of after.events)
      expect(events.at(-1)).toMatchObject({
        kind: "console_withdraw",
        membershipId: owner.membershipId,
        reason: "Empresa arquivada no painel",
        version: 2,
      });
    const stream = (id: Id<"captureStreams">) => after.streams.find((s) => s._id === id)!;
    expect(stream(production)).toMatchObject({
      state: "paused",
      code: "CAPTURE_RELEASE_WITHDRAWN",
    });
    for (const id of others)
      expect(stream(id)).toMatchObject({ state: "paused", code: "COMPANY_ARCHIVED" });
    expect(after.operations.map((op) => op.state)).toEqual(Array(4).fill("paused"));
    // Decided by a person: no attention, no source failure, and only the last event leaves.
    expect(after.outbox.map((event) => event.type)).toEqual(["connection.release_withdrawn"]);
    expect(await f.t.run((ctx) => ctx.db.query("operationalFailures").collect())).toEqual([]);
    expect(after.audit.filter((row) => row.action === "capture.pause")).toHaveLength(3);
    for (const row of after.audit.filter((row) => row.action === "capture.pause"))
      expect(row).toMatchObject({
        actor: `member:${owner.membershipId}`,
        code: "COMPANY_ARCHIVED",
      });

    expect(await stop(f.t, ids.companyId, owner.membershipId)).toEqual(NOTHING);
    expect(await snapshot(f.t)).toEqual(after);
  });

  it("com as chaves gerais desligadas, a retirada grava, e a volta das chaves não religa", async () => {
    const { f, owner, ids } = await everything();
    switches(false);
    // The effective state already reads as off: only the record says it would come back.
    expect(await states(f.t, ids.companyId)).toEqual(["withdrawn", "withdrawn", "cut"]);
    expect(await stop(f.t, ids.companyId, owner.membershipId)).toMatchObject({
      capture: 2,
      nfseCapture: 2,
      issuance: 2,
    });
    switches(true);
    expect(await states(f.t, ids.companyId)).toEqual(["withdrawn", "withdrawn", "withdrawn"]);
    const { streams } = await snapshot(f.t);
    expect(streams.map((s) => s.state)).toEqual(Array(4).fill("paused"));
  });

  it("o bloqueio da Freecorps fica, com ou sem liberação gravada", async () => {
    for (const on of [true, false]) {
      vi.unstubAllEnvs();
      stub(development);
      const f = await siteFixture();
      switches(true);
      const owner = await person(f.t, f.scope.organizationId, "owner");
      const ids = { organizationId: f.scope.organizationId, companyId: f.scope.companyId };
      await recordReleases(f.t, ids, { on, blocked: true });
      await f.t.run(async (ctx) => {
        const row = (await ctx.db.query("captureReleases").first())!;
        await ctx.db.patch("captureReleases", row._id, { released: on, blocked: true });
      });
      const before = await snapshot(f.t);
      const result = await stop(f.t, ids.companyId, owner.membershipId);
      const after = await snapshot(f.t);
      if (on) expect(result).toEqual({ capture: 2, nfseCapture: 2, issuance: 2, streams: 0 });
      else {
        expect(result).toEqual(NOTHING);
        expect(after).toEqual(before);
      }
      for (const [row] of after.releases) expect(row).toMatchObject({ blocked: true });
    }
  });

  it("empresa que nunca liberou nem capturou não ganha registro", async () => {
    const f = await siteFixture({ released: false });
    const owner = await person(f.t, f.scope.organizationId, "owner");
    const before = await snapshot(f.t);
    expect(await stop(f.t, f.scope.companyId, owner.membershipId)).toEqual(NOTHING);
    expect(await snapshot(f.t)).toEqual(before);
  });

  it("outra empresa da mesma organização, projeto e chave fica intacta", async () => {
    const { f, owner, ids, production } = await everything();
    const other = await siblingCompany(f.t, f.scope);
    await recordReleases(f.t, { ...ids, companyId: other });
    const kept = await f.t.run(async (ctx) => {
      const release = (await ctx.db.query("captureReleases").first())!;
      await ctx.db.insert("captureReleases", { ...pick(release), companyId: other });
      const stream = (await ctx.db.get("captureStreams", production))!;
      return ctx.db.insert("captureStreams", {
        ...pick(stream),
        companyId: other,
        identity: "11444777000161",
      });
    });
    const rows = async () => {
      const all = await snapshot(f.t);
      const own = <T extends { companyId?: unknown }>(list: T[]) =>
        list.filter((row) => row.companyId === other);
      return [
        ...all.releases.map((r) => own<Doc<"captureReleases">>(r as never)),
        own(all.streams),
      ];
    };
    const before = await rows();
    await stop(f.t, ids.companyId, owner.membershipId);
    expect(await rows()).toEqual(before);
    expect(await states(f.t, other)).toEqual(["released", "released", "released"]);
    expect(await f.t.run((ctx) => ctx.db.get("captureStreams", kept))).toMatchObject({
      state: "active",
    });
  });

  it("mais capturas do que ambientes e serviços: nada é gravado", async () => {
    const { f, owner, ids, production } = await everything();
    await f.t.run(async (ctx) => {
      const stream = (await ctx.db.get("captureStreams", production))!;
      await ctx.db.insert("captureStreams", { ...pick(stream), state: "active" });
    });
    const before = await snapshot(f.t);
    await expect(stop(f.t, ids.companyId, owner.membershipId)).rejects.toThrow(
      "more streams than environments and services",
    );
    expect(await snapshot(f.t)).toEqual(before);
  });
});

describe("a captura parada não volta sozinha (#1040)", () => {
  const syncs = (t: PlatformTest) =>
    t.run(async (ctx) =>
      (await ctx.db.query("operations").collect()).filter(
        (op) => op.task.name === "connections.sync",
      ),
    );
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  const operation = (f: Fixture, id: Id<"operations">) =>
    f.t.run(async (ctx) => (await ctx.db.get("operations", id))!);
  /** Stops the company and records it as archived, as the command will. */
  async function archive(f: Fixture, membershipId: Id<"memberships">) {
    await stop(f.t, f.scope.companyId, membershipId);
    await archiveCompany(f.t, f.scope.companyId);
  }
  /** One worker run at the operation's time. */
  async function run(f: Fixture, id: Id<"operations">) {
    const op = await operation(f, id);
    vi.setSystemTime(Math.max(Date.now(), op.nextAttemptAt));
    await f.t.action(internal.operationWorker.run, { operationId: id, generation: op.generation });
  }
  /** Resumes the paused operation by its key and runs it, recoveries included, until it settles. */
  async function retried(f: Fixture, id: Id<"operations">, stage: string) {
    const paused = await operation(f, id);
    expect(paused).toMatchObject({ state: "paused", stage });
    await f.t.mutation(internal.operationRest.control, {
      keyHash: f.args.keyHash,
      environment: "sandbox",
      id,
      action: "retry",
      expectedGeneration: paused.generation,
    });
    for (let n = 0; n < 20; n++) {
      if (["paused", "failed", "succeeded"].includes((await operation(f, id)).state)) break;
      // A stream that is not active refuses the checkpoint; the watchdog takes the attempt back.
      await run(f, id).catch((error: unknown) =>
        expect(String(error)).toContain("OPERATION_CONFLICT"),
      );
      if ((await operation(f, id)).state !== "running") continue;
      vi.setSystemTime(Date.now() + 60_001);
      await f.t.mutation(internal.operations.recoverOne, { operationId: id });
    }
    return operation(f, id);
  }
  const answer = distributionXml({
    last: 1,
    max: 3,
    envelopes: [{ nsu: 1, xml: corpus("summary-authorized") }],
  });

  it("consulta ativa em `checkpoint` agenda a próxima; parada antes, retomá-la conclui sem agendar", async () => {
    for (const archived of [false, true]) {
      const f = await fixture();
      const owner = await human(f.t, f.scope.organizationId, "owner");
      const { id } = await f.command("activate");
      const token = await claim(f);
      await persist(f, token, answer);
      await f.t.mutation(internal.operations.checkpoint, token);
      if (!archived) {
        await f.t.mutation(internal.operations.publish, token);
        expect(await syncs(f.t)).toHaveLength(2);
        continue;
      }
      await archive(f, owner.membershipId);
      const stopped = await f.t.run((ctx) => ctx.db.get("captureStreams", id));
      expect(stopped).toMatchObject({ state: "paused", code: "COMPANY_ARCHIVED" });
      // The worker that held the answer lost its claim.
      expect(await f.t.mutation(internal.operations.publish, token)).toBe(false);
      const ended = await retried(f, token.operationId, "checkpoint");
      expect(ended.state).toBe("succeeded");
      expect(await syncs(f.t)).toHaveLength(1);
      expect(await f.t.run((ctx) => ctx.db.get("captureStreams", id))).toEqual(stopped);
    }
  });

  it("consulta em `response`: retomá-la não anda a captura parada nem agenda, e a resposta fica", async () => {
    const f = await fixture();
    const owner = await human(f.t, f.scope.organizationId, "owner");
    const { id } = await f.command("activate");
    const token = await claim(f);
    const batchId = await persist(f, token, answer);
    await archive(f, owner.membershipId);
    const stopped = await f.t.run((ctx) => ctx.db.get("captureStreams", id));
    const ended = await retried(f, token.operationId, "response");
    expect(ended).toMatchObject({ state: "paused", stage: "response" });
    expect(await syncs(f.t)).toHaveLength(1);
    expect(await f.t.run((ctx) => ctx.db.get("captureStreams", id))).toEqual(stopped);
    // Reactivated and resumed by a person, the capture takes the stored answer up, without asking.
    const batch = () => f.t.run((ctx) => ctx.db.get("captureBatches", batchId));
    expect(await batch()).toMatchObject({ committed: false });
    await f.t.run((ctx) => ctx.db.patch("companies", f.scope.companyId, { archivedAt: undefined }));
    const { operationId } = await f.command("resume", stopped!.version);
    await run(f, operationId);
    expect(await batch()).toMatchObject({ committed: true });
    expect(await f.command()).toMatchObject({ state: "active", checkpoint: nsu(1) });
  });

  it("consulta já concluída: a publicação atrasada não agenda a próxima", async () => {
    const f = await fixture();
    const owner = await human(f.t, f.scope.organizationId, "owner");
    const { id } = await f.command("activate");
    const { operationId } = await f.command();
    await f.t.run((ctx) => ctx.db.patch("operations", operationId, { state: "succeeded" }));
    await stop(f.t, f.scope.companyId, owner.membershipId);
    await f.t.mutation(internal.captureProcessing.published, { operationId });
    expect(await syncs(f.t)).toHaveLength(1);
    expect(await f.t.run((ctx) => ctx.db.get("captureStreams", id))).toMatchObject({
      state: "paused",
      operationId,
    });
  });

  it("em atenção à espera do plano ou do A1: a retomada automática não a religa", async () => {
    for (const code of ["QUOTA_EXCEEDED", "CERTIFICATE_UNAVAILABLE"]) {
      for (const archived of [false, true]) {
        vi.unstubAllEnvs();
        stub(development);
        const f = await siteFixture();
        const owner = await person(f.t, f.scope.organizationId, "owner");
        const { id, operationId } = await f.command("production", "activate");
        await f.t.run(async (ctx) => {
          await ctx.db.patch("operations", operationId, { state: "paused", code });
          await ctx.db.patch("captureStreams", id, { state: "attention", code });
        });
        const stream = () => f.t.run(async (ctx) => (await ctx.db.get("captureStreams", id))!);
        const waiting = await stream();
        if (archived) await stop(f.t, f.scope.companyId, owner.membershipId);
        const before = await stream();
        for (const version of new Set([waiting.version, before.version]))
          await f.t.mutation(internal.captureProcessing.resumeEligible, { streamId: id, version });
        if (archived) {
          expect(before.state).toBe("paused");
          expect(await stream()).toEqual(before);
          expect(await syncs(f.t)).toHaveLength(1);
        } else expect(await stream()).toMatchObject({ state: "active" });
      }
    }
  });

  it("um código de transferência já emitido vale até o prazo dele, e não depois", async () => {
    for (const late of [false, true]) {
      const f = await fixture(),
        other = await fixture(f.t);
      const owner = await human(f.t, f.scope.organizationId, "owner");
      const recipient = await human(f.t, other.scope.organizationId, "owner");
      const { version } = await f.command("activate");
      await moveStream(f, await consoleProjectFor(f.t, f.scope.organizationId));
      const scope = {
        organizationId: f.scope.organizationId,
        companyId: f.scope.companyId,
        environment: "sandbox" as const,
      };
      const code = await owner.client.mutation(api.captures.release, {
        ...scope,
        expectedVersion: version,
      });
      const streams = () => f.t.run((ctx) => ctx.db.query("captureStreams").collect());
      const before = await streams();
      expect(await stop(f.t, f.scope.companyId, owner.membershipId)).toEqual(NOTHING);
      expect(await streams()).toEqual(before);
      if (late) vi.setSystemTime(code.expiresAt + 1);
      const received = recipient.client.mutation(api.captures.activate, {
        organizationId: other.scope.organizationId,
        companyId: other.scope.companyId,
        environment: "sandbox",
        transferToken: code.token,
      });
      if (late) await expect(received).rejects.toThrow("STREAM_CONFLICT");
      else await expect(received).resolves.toMatchObject({ state: "paused", checkpoint: nsu(0) });
    }
  });

  it("a retirada em Produção não encurta um código já emitido", async () => {
    const f = await siteFixture();
    const owner = await person(f.t, f.scope.organizationId, "owner");
    const { id } = await f.command("production", "activate");
    const transfer = { transferHash: "e".repeat(64), transferExpiresAt: Date.now() + 60_000 };
    await f.t.run((ctx) =>
      ctx.db.patch("captureStreams", id, { state: "paused", code: "PAUSED_BY_USER", ...transfer }),
    );
    expect(await stop(f.t, f.scope.companyId, owner.membershipId)).toMatchObject({
      capture: 2,
      streams: 0,
    });
    expect(await f.t.run((ctx) => ctx.db.get("captureStreams", id))).toMatchObject({
      state: "paused",
      code: "PAUSED_BY_USER",
      ...transfer,
    });
  });
});
