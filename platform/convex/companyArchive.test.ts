import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { PLATFORM_PLANS } from "./lib/planCatalog";
import {
  everything,
  recordReleases,
  snapshot,
  states,
  switches,
} from "../../tests/helpers/archivedCompany";
import { documentsFixture } from "../../tests/helpers/documents";
import { fixture as importFixture } from "../../tests/helpers/imports";
import {
  companyCommand,
  person,
  siblingCompany,
  signedIn,
  stubBuildSha,
  type PlatformTest,
} from "../../tests/helpers/platform";
import { development, pick, siteFixture, stub } from "../../tests/helpers/siteCapture";

/**
 * The commands that archive and reactivate a company (#1040). What each door refuses afterwards
 * is in `archivedCompanyDoors.test.ts`; what archiving turns off, in `companyStop.test.ts`.
 * Synthetic companies; nothing here reaches a tax authority.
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

type Client = Awaited<ReturnType<typeof signedIn>>["client"];
type Ids = { organizationId: Id<"organizations">; companyId: Id<"companies"> };
const answer = (run: Promise<unknown>) =>
  run.then(
    () => "OK",
    (error: { data?: { code?: string } }) => error.data?.code ?? "ERROR",
  );
const company = (t: PlatformTest, id: Id<"companies">) =>
  t.run(async (ctx) => (await ctx.db.get("companies", id))!);
const archive = (client: Client, ids: Ids, expectedVersion = 1) =>
  client.mutation(api.companyArchive.archive, { ...ids, expectedVersion });
const reactivate = (client: Client, ids: Ids, expectedVersion = 2) =>
  client.mutation(api.companyArchive.reactivate, { ...ids, expectedVersion });
const effects = (client: Client, ids: Ids) =>
  client.query(api.companyArchive.effects, { ...ids, contextKey: "k" });
/** Everything the commands may write, to prove that a call wrote nothing. */
const written = async (t: PlatformTest) => ({
  ...(await snapshot(t)),
  ...(await t.run(async (ctx) => ({
    companies: await ctx.db.query("companies").collect(),
    companyAudit: await ctx.db.query("companyAudit").collect(),
    onboarding: await ctx.db.query("onboarding").collect(),
    connections: await ctx.db.query("stripeConnections").collect(),
  }))),
});
const trail = async (t: PlatformTest, companyId: Id<"companies">) =>
  t.run(async (ctx) => {
    const mine = (row: { companyId?: unknown; action: string }) =>
      row.companyId === companyId && /^company\.(archived|reactivated)$/.test(row.action);
    return {
      company: (await ctx.db.query("companyAudit").collect()).filter(mine).map((r) => r.action),
      operational: (await ctx.db.query("operationalAudit").collect())
        .filter(mine)
        .map((r) => r.action),
    };
  });
const syncs = (t: PlatformTest) =>
  t.run(async (ctx) =>
    (await ctx.db.query("operations").collect()).filter((op) =>
      op.task.name.startsWith("connections."),
    ),
  );
/** A Stripe connection as `createConnection` leaves it, in the project of the fixture. */
const connection = (t: PlatformTest, ids: Ids, projectId: Id<"projects">) =>
  t.run((ctx) =>
    ctx.db.insert("stripeConnections", {
      ...ids,
      projectId,
      environment: "sandbox",
      name: "Loja sintética",
      active: true,
      config: {
        market: "domestic",
        domesticActivityCode: "licenca",
        description: "{itens}",
        invoices: true,
        checkouts: true,
        foreignWithoutNif: "not_required",
        refundPolicy: "notify",
      },
      secret: "",
      projectEpoch: 0,
      grantEpoch: 0,
      version: 1,
      createdBy: "synthetic",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );

describe("quem arquiva e reativa (#1040)", () => {
  it("só Proprietário e Administrador; os demais e outra organização são recusados sem gravar", async () => {
    const f = await siteFixture({ released: false });
    const ids = { organizationId: f.scope.organizationId, companyId: f.scope.companyId };
    const granted = { companyId: ids.companyId };
    const { client: stranger } = await signedIn(f.t);
    const { client: outsider } = await signedIn(f.t);
    const { organizationId: elsewhere } = await outsider.mutation(api.organizations.create, {
      name: "Outra equipe",
      slug: `org-${crypto.randomUUID()}`,
    });
    const denied: [Client, Ids][] = [
      [await person(f.t, ids.organizationId, "developer", granted), ids],
      [await person(f.t, ids.organizationId, "operator", granted), ids],
      [await person(f.t, ids.organizationId, "viewer", granted), ids],
      [stranger, ids],
      [outsider, ids],
      // The owner of another organization naming its own, with this company's id.
      [outsider, { ...ids, organizationId: elsewhere }],
    ];
    const owner = await person(f.t, ids.organizationId, "owner");
    const admin = await person(f.t, ids.organizationId, "admin");
    const refused = async () => {
      const { version } = await company(f.t, ids.companyId);
      const before = await written(f.t);
      for (const [client, target] of denied)
        for (const run of [
          archive(client, target, version),
          reactivate(client, target, version),
          effects(client, target),
        ])
          expect(await answer(run)).toBe("ACCESS_DENIED");
      expect(await answer(archive(f.t as never, ids, version))).toBe("UNAUTHENTICATED");
      expect(await written(f.t)).toEqual(before);
    };
    await refused();
    expect(await archive(admin, ids)).toEqual({ changed: true });
    // Already archived, the refusal comes before the state: nobody learns it.
    await refused();
    expect(await reactivate(owner, ids)).toEqual({ changed: true });
    await refused();
  });

  it("a demonstração não se arquiva, e versão vencida é recusada sem gravar", async () => {
    const f = await siteFixture({ released: false });
    const ids = { organizationId: f.scope.organizationId, companyId: f.scope.companyId };
    const owner = await person(f.t, ids.organizationId, "owner");
    const before = await written(f.t);
    expect(await answer(archive(owner, ids, 7))).toBe("COMPANY_CHANGED");
    expect(await written(f.t)).toEqual(before);
    await archive(owner, ids);
    const archived = await written(f.t);
    expect(await answer(reactivate(owner, ids, 1))).toBe("COMPANY_CHANGED");
    expect(await written(f.t)).toEqual(archived);
    await reactivate(owner, ids);
    await f.t.run((ctx) => ctx.db.patch("companies", ids.companyId, { kind: "demonstration" }));
    expect(await answer(archive(owner, ids, 3))).toBe("DEMONSTRATION_READ_ONLY");
  });
});

describe("arquivar", () => {
  it("retira, pausa e registra uma vez, com quem pediu; repetir não grava nada", async () => {
    const { f, owner, ids } = await everything();
    await connection(f.t, ids, f.scope.projectId);
    expect(await effects(owner, ids)).toEqual({
      capture: true,
      nfseCapture: true,
      issuance: true,
      streams: 3,
      monitors: 1,
      connections: 1,
    });
    expect(await archive(owner, ids)).toEqual({ changed: true });
    expect(await states(f.t, ids.companyId)).toEqual(["withdrawn", "withdrawn", "withdrawn"]);
    const row = await company(f.t, ids.companyId);
    expect(row).toMatchObject({
      archivedAt: expect.any(Number),
      archivedBy: expect.any(String),
      version: 2,
    });
    expect(await trail(f.t, ids.companyId)).toEqual({
      company: ["company.archived"],
      operational: ["company.archived"],
    });
    // What it turned off is still told, now as what reactivating does not bring back.
    expect(await effects(owner, ids)).toEqual({
      capture: true,
      nfseCapture: true,
      issuance: true,
      streams: 3,
      monitors: 1,
      connections: 1,
    });
    const after = await written(f.t);
    expect(after.streams.map((s) => s.state)).toEqual(Array(4).fill("paused"));
    expect(after.monitors[0]).toMatchObject({ enabled: false });
    // The connection stays on, so no payment is lost meanwhile (`stripe.test.ts`).
    expect(after.connections[0]).toMatchObject({ active: true, version: 1 });
    for (const version of [1, 2])
      expect(await archive(owner, ids, version)).toEqual({ changed: false });
    expect(await written(f.t)).toEqual(after);
  });

  it("dois pedidos simultâneos convergem para uma parada e um registro", async () => {
    const { f, owner, ids } = await everything();
    const admin = await person(f.t, ids.organizationId, "admin");
    const answers = await Promise.all([archive(owner, ids), archive(admin, ids)]);
    expect(answers.filter((a) => a.changed)).toHaveLength(1);
    const { events, outbox } = await snapshot(f.t);
    for (const list of events)
      expect(list.filter((event) => event.kind === "console_withdraw")).toHaveLength(1);
    expect(outbox.map((event) => event.type)).toEqual(["connection.release_withdrawn"]);
    expect((await trail(f.t, ids.companyId)).operational).toEqual(["company.archived"]);
    expect((await company(f.t, ids.companyId)).version).toBe(2);
  });

  it("junto com a retirada de uma liberação, cada uma é retirada uma vez, em qualquer ordem", async () => {
    for (const first of ["archive", "disable"] as const) {
      vi.unstubAllEnvs();
      stub(development);
      const { f, owner, ids } = await everything();
      const disable = () =>
        Promise.all([
          answer(owner.mutation(api.captureRelease.disable, ids)),
          answer(owner.mutation(api.issuanceFiscal.disable, ids)),
        ]);
      const [archived, disabled] =
        first === "archive"
          ? await Promise.all([archive(owner, ids), disable()])
          : await Promise.all([disable(), archive(owner, ids)]).then(([d, a]) => [a, d] as const);
      expect(archived).toEqual({ changed: true });
      if (first === "archive")
        expect(disabled).toEqual(["CAPTURE_RELEASE_NOT_RELEASED", "ISSUANCE_RELEASE_NOT_RELEASED"]);
      expect(await states(f.t, ids.companyId)).toEqual(["withdrawn", "withdrawn", "withdrawn"]);
      const { events, outbox } = await snapshot(f.t);
      for (const list of events)
        expect(list.filter((event) => event.kind === "console_withdraw")).toHaveLength(1);
      expect(outbox.map((event) => event.type)).toEqual(["connection.release_withdrawn"]);
    }
  });

  it("limpa a seleção dos primeiros passos só quando aponta para a empresa", async () => {
    const f = await siteFixture({ released: false });
    const ids = { organizationId: f.scope.organizationId, companyId: f.scope.companyId };
    const owner = await person(f.t, ids.organizationId, "owner");
    const other = await siblingCompany(f.t, f.scope);
    const select = async (companyId: Id<"companies">) => {
      const { version } = await steps();
      await owner.mutation(api.onboarding.selectCompany, {
        organizationId: ids.organizationId,
        companyId,
        expectedVersion: version,
      });
    };
    const steps = () =>
      owner.query(api.onboarding.get, { organizationId: ids.organizationId, contextKey: "k" });
    await select(other);
    const kept = await steps();
    await archive(owner, ids);
    expect(await steps()).toEqual(kept);
    await reactivate(owner, ids);
    await select(ids.companyId);
    const { version } = await steps();
    await archive(owner, ids, 3);
    expect(await steps()).toMatchObject({ company: null, version: version + 1 });
    const stored = await f.t.run((ctx) => ctx.db.query("onboarding").first());
    expect(stored).not.toHaveProperty("companyId");
    // Reactivating does not choose it again.
    await reactivate(owner, ids, 4);
    expect(await steps()).toMatchObject({ company: null });
  });

  it("outra empresa da mesma chave e projeto continua trabalhando", async () => {
    const { f, owner, ids } = await everything();
    const other = await siblingCompany(f.t, f.scope);
    await recordReleases(f.t, { ...ids, companyId: other });
    const kept = await connection(f.t, { ...ids, companyId: other }, f.scope.projectId);
    const before = await company(f.t, other);
    await archive(owner, ids);
    await reactivate(owner, ids);
    expect(await company(f.t, other)).toEqual(before);
    expect((await states(f.t, other)).slice(1)).toEqual(["released", "released"]);
    expect(await f.t.run((ctx) => ctx.db.get("stripeConnections", kept))).toMatchObject({
      active: true,
      version: 1,
    });
  });
});

describe("corridas com trabalho novo", () => {
  it("importação: o lote reservado antes termina e o de depois é recusado", async () => {
    const f = await importFixture();
    const owner = await person(f.t, f.scope.organizationId, "owner");
    const ids = { organizationId: f.scope.organizationId, companyId: f.scope.companyId };
    const reserve = (key: string) =>
      owner.mutation(api.imports.reserve, {
        ...ids,
        environment: "sandbox",
        key,
        files: [
          {
            name: "nota.xml",
            size: f.bytes.length,
            sha256: createHash("sha256").update(f.bytes).digest("hex"),
          },
        ],
      });
    await f.t.run((ctx) => ctx.db.patch("companies", ids.companyId, { kind: "declared" }));
    const batch = await reserve("antes");
    // Racing, the request is either accepted before the archiving or refused after it.
    const [, racing] = await Promise.all([archive(owner, ids), answer(reserve("junto"))]);
    const batches = await f.t.run((ctx) => ctx.db.query("imports").collect());
    expect([racing, batches.length]).toEqual(racing === "OK" ? ["OK", 2] : ["COMPANY_ARCHIVED", 1]);
    expect(await answer(reserve("depois"))).toBe("COMPANY_ARCHIVED");
    expect(await reserve("antes")).toMatchObject({ importId: batch.importId });
    // The upload, the confirmation and the processing of the accepted batch all come after.
    const ticket = await owner.mutation(api.imports.upload, { fileId: batch.fileIds[0]! });
    const sent = await f.t.fetch("/v1/import-upload", {
      method: "POST",
      headers: { "X-Upload-Token": ticket.token },
      body: new Uint8Array(f.bytes),
    });
    expect(sent.status).toBe(200);
    const { operationId } = await owner.mutation(api.imports.confirm, {
      fileId: batch.fileIds[0]!,
    });
    await f.t.action(internal.operationWorker.run, { operationId, generation: 1 });
    expect(await f.t.run((ctx) => ctx.db.get("operations", operationId))).toMatchObject({
      state: "succeeded",
    });
    expect(await f.t.run((ctx) => ctx.db.query("fiscalDocuments").collect())).toHaveLength(1);
  });

  it("monitor: reativada antes da próxima avaliação, ele continua parado até alguém salvar", async () => {
    const { f, owner, ids, monitorId } = await everything();
    const { generation, ...monitor } = await f.t.run(
      async (ctx) => (await ctx.db.get("operationalMonitors", monitorId))!,
    );
    await archive(owner, ids);
    await reactivate(owner, ids);
    // The evaluation already on its way finds another generation.
    await f.t.mutation(internal.observability.evaluate, { monitorId, generation });
    const stopped = await f.t.run((ctx) => ctx.db.get("operationalMonitors", monitorId));
    expect(stopped).toMatchObject({
      enabled: false,
      stopped: { code: "COMPANY_ARCHIVED" },
    });
    expect(await f.t.run((ctx) => ctx.db.query("operationalMonitorRuns").collect())).toEqual([]);
    await owner.mutation(api.observability.configure, {
      ...ids,
      projectId: monitor.projectId,
      environment: monitor.environment,
      ownerMembershipId: monitor.ownerMembershipId,
      enabled: true,
      notify: monitor.notify,
      thresholds: monitor.thresholds,
      monitorId,
      expectedGeneration: stopped!.generation,
    });
    const on = await f.t.run((ctx) => ctx.db.get("operationalMonitors", monitorId));
    expect(on).toMatchObject({ enabled: true });
    expect(on?.stopped).toBeUndefined();
  });
});

describe("reativar", () => {
  it("volta a aceitar trabalho com tudo desligado, mesmo com a chave geral desligada ao arquivar", async () => {
    const { f, owner, ids } = await everything();
    const linked = await connection(f.t, ids, f.scope.projectId);
    switches(false);
    await archive(owner, ids);
    switches(true);
    const { streams, monitors } = await snapshot(f.t);
    const queries = (await syncs(f.t)).length;
    expect(await reactivate(owner, ids)).toEqual({ changed: true });
    const row = await company(f.t, ids.companyId);
    expect(row).not.toHaveProperty("archivedAt");
    expect(row).not.toHaveProperty("archivedBy");
    expect(await states(f.t, ids.companyId)).toEqual(["withdrawn", "withdrawn", "withdrawn"]);
    const after = await snapshot(f.t);
    expect({ streams: after.streams, monitors: after.monitors }).toEqual({ streams, monitors });
    expect(await syncs(f.t)).toHaveLength(queries);
    // Still receiving, but it issues nothing new until a person confirms it.
    expect(await f.t.run((ctx) => ctx.db.get("stripeConnections", linked))).toMatchObject({
      active: true,
      awaitingConfirmationAt: expect.any(Number),
      version: 2,
    });
    expect(await effects(owner, ids)).toEqual({
      capture: false,
      nfseCapture: false,
      issuance: false,
      streams: 0,
      monitors: 0,
      connections: 1,
    });
    expect(await trail(f.t, ids.companyId)).toEqual({
      company: ["company.archived", "company.reactivated"],
      operational: ["company.archived", "company.reactivated"],
    });
    const written_ = await written(f.t);
    expect(await reactivate(owner, ids)).toEqual({ changed: false });
    expect(await written(f.t)).toEqual(written_);
    // New work enters again.
    const request = await owner.mutation(api.onboarding.selectCompany, {
      ...ids,
      expectedVersion: 0,
    });
    expect(request).toBeNull();
  });

  it("bloqueio e desbloqueio da Freecorps enquanto arquivada não escondem o que ela desligou", async () => {
    const { f, owner, ids } = await everything();
    await archive(owner, ids);
    const operator = {
      operator: "operador-sintetico",
      reason: "Bloqueio sintético",
      runId: "1",
      runAttempt: 1,
    };
    for (const kind of ["emergency_withdraw", "unblock"] as const) {
      for (const set of [
        internal.captureRelease.set,
        internal.nfseCaptureRelease.set,
        internal.issuanceFiscal.set,
      ])
        await f.t.mutation(set, { ...ids, kind, ...operator });
      expect(await effects(owner, ids)).toMatchObject({
        capture: true,
        nfseCapture: true,
        issuance: true,
      });
    }
  });

  it("o que já estava desligado antes de arquivar não aparece como desligado por ela", async () => {
    const f = await siteFixture({ released: false });
    const ids = { organizationId: f.scope.organizationId, companyId: f.scope.companyId };
    switches(true);
    const owner = await person(f.t, ids.organizationId, "owner");
    await recordReleases(f.t, ids, { on: false, blocked: false });
    await archive(owner, ids);
    expect(await effects(owner, ids)).toMatchObject({
      capture: false,
      nfseCapture: false,
      issuance: false,
    });
  });

  it("em sequência, a repetição atrasada do arquivamento não arquiva de novo", async () => {
    const f = await siteFixture();
    const ids = { organizationId: f.scope.organizationId, companyId: f.scope.companyId };
    const owner = await person(f.t, ids.organizationId, "owner");
    expect(
      await Promise.all([archive(owner, ids), reactivate(owner, ids), archive(owner, ids, 3)]),
    ).toEqual([{ changed: true }, { changed: true }, { changed: true }]);
    await reactivate(owner, ids, 4);
    // The answers to versions 1 and 3 were lost, and their repetitions arrive only now.
    for (const version of [1, 3])
      expect(await answer(archive(owner, ids, version))).toBe("COMPANY_CHANGED");
    expect(await company(f.t, ids.companyId)).not.toHaveProperty("archivedAt");
    expect((await trail(f.t, ids.companyId)).company).toEqual([
      "company.archived",
      "company.reactivated",
      "company.archived",
      "company.reactivated",
    ]);
  });

  it("o plano no limite ou vencido nunca a impede: a arquivada continuou na vaga", async () => {
    const f = await siteFixture({ released: false });
    // A plan of one company, and the archived one is it.
    await f.t.run(async (ctx) => {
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
        evidence: "synthetic-archive",
        updatedAt: Date.now(),
      });
      const plan = (await ctx.db.query("usagePlans").first())!;
      await ctx.db.patch("usagePlans", plan._id, {
        catalogTier: "free",
        limits: PLATFORM_PLANS.free.limits,
        capacity: { ...PLATFORM_PLANS.free.capacity, companies: 1 },
      });
    });
    const ids = { organizationId: f.scope.organizationId, companyId: f.scope.companyId };
    const owner = await person(f.t, ids.organizationId, "owner");
    const register = (cnpj: string) =>
      answer(
        owner.mutation(api.companies.create, {
          organizationId: ids.organizationId,
          cnpj,
          name: "Empresa sintética",
          address: {
            street: "Rua sintética",
            number: "1",
            complement: "",
            district: "Centro",
            city: "São Paulo",
            state: "SP",
            postalCode: "01000000",
          },
        }),
      );
    expect(await register("11222333000181")).toBe("QUOTA_EXCEEDED");
    await archive(owner, ids);
    expect(await register("11222333000181")).toBe("QUOTA_EXCEEDED");
    expect(await reactivate(owner, ids)).toEqual({ changed: true });
    await f.t.run(async (ctx) => {
      const plan = (await ctx.db.query("usagePlans").first())!;
      await ctx.db.patch("usagePlans", plan._id, { endsAt: Date.now() - 1 });
    });
    expect(await register("11222333000181")).toBe("PLAN_INACTIVE");
    expect(await archive(owner, ids, 3)).toEqual({ changed: true });
    expect(await reactivate(owner, ids, 4)).toEqual({ changed: true });
  });

  it("documentos, originais e trilha anterior ficam idênticos depois do ciclo", async () => {
    const f = await documentsFixture();
    await f.importXml();
    const { organizationId, companyId } = f.scope;
    await f.t.run((ctx) => ctx.db.patch("companies", companyId, { kind: "declared" }));
    const kept = () =>
      f.t.run(async (ctx) => ({
        documents: await ctx.db.query("fiscalDocuments").collect(),
        artifacts: await ctx.db.query("documentArtifacts").collect(),
        listings: await ctx.db.query("documentListings").collect(),
        operations: await ctx.db.query("operations").collect(),
      }));
    const audit = () => f.t.run((ctx) => ctx.db.query("operationalAudit").collect());
    const before = await kept();
    const audited = await audit();
    expect(before.documents.length).toBeGreaterThan(0);
    await companyCommand(f.t, companyId, "archive");
    expect(await kept()).toEqual(before);
    await companyCommand(f.t, companyId, "reactivate");
    expect(await kept()).toEqual(before);
    const own = (await audit()).filter((row) => row.organizationId === organizationId);
    expect(own.slice(0, audited.length).map(pick)).toEqual(audited.map(pick));
    expect(own.slice(audited.length).map((row) => row.action)).toEqual([
      "company.archived",
      "company.reactivated",
    ]);
  });
});
