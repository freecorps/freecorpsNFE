import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { person, projectGrant, stubBuildSha } from "../../tests/helpers/platform";
import {
  development,
  foreignKey,
  pick,
  siteFixture,
  stub,
  type SiteFixture,
} from "../../tests/helpers/siteCapture";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { defaultThresholds } from "./lib/operationalMetrics";

/**
 * With the capture release withdrawn, Produção loses `webhooks:manage` and `observability` on the
 * site. What already exists can still be switched off, and an identical retry still gets its
 * answer (#1040); everything else stays refused as before.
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

const destination = {
  name: "ERP sintético",
  url: "https://receiver.operator.invalid/hook",
  events: ["connection.release_withdrawn" as const],
};
const KEY = "destino-idempotente-1";

async function setup() {
  const f = await siteFixture();
  vi.stubEnv("FNFE_WEBHOOK_MASTER_KEY", "ab".repeat(32));
  const owner = await person(f.t, f.scope.organizationId, "owner");
  const scope = {
    organizationId: f.scope.organizationId,
    projectId: f.scope.projectId,
    companyId: f.scope.companyId,
    environment: "production" as const,
  };
  return { f, owner, scope };
}
/** The webhook REST as the route sends it, with the key's hash and the body as text. */
async function rest(
  f: SiteFixture,
  method: "GET" | "POST" | "PATCH",
  path: string,
  body: Record<string, unknown> = {},
  options: {
    keyHash?: string;
    key?: string;
    search?: string;
    environment?: "sandbox" | "production";
  } = {},
) {
  return JSON.parse(
    await f.t.mutation(internal.webhookRest.dispatch, {
      keyHash: options.keyHash ?? f.keyHash,
      environment: options.environment ?? "production",
      path: `/v1/webhook-endpoints${path}`,
      search: options.search ?? "",
      method,
      key: options.key ?? "",
      body: JSON.stringify(body),
    }),
  ) as unknown;
}
type Created = { endpoint: { id: Id<"webhookEndpoints">; version: number }; secret: string };
const createRest = (f: SiteFixture, change: Record<string, unknown> = {}, keyHash?: string) =>
  rest(
    f,
    "POST",
    "",
    { companyId: f.scope.companyId, ...destination, ...change },
    {
      key: KEY,
      ...(keyHash ? { keyHash } : {}),
    },
  ) as Promise<Created>;
const endpointRow = (f: SiteFixture, id: Id<"webhookEndpoints">) =>
  f.t.run(async (ctx) => (await ctx.db.get("webhookEndpoints", id))!);
/** What switching off must not create: deliveries, events and scheduled functions. */
const work = (f: SiteFixture) =>
  f.t.run(async (ctx) => ({
    deliveries: (await ctx.db.query("webhookDeliveries").collect()).length,
    events: (await ctx.db.query("outboxEvents").collect()).length,
    scheduled: (await ctx.db.system.query("_scheduled_functions").collect()).length,
  }));

describe("webhook com a captura retirada (#1040)", () => {
  it("o console desliga e exclui, sem renovar épocas nem agendar trabalho", async () => {
    const { f, owner, scope } = await setup();
    const { endpoint } = await owner.mutation(api.webhooks.create, { ...scope, ...destination });
    // Epochs older than the ones in force: saving would pin the new ones, switching off does not.
    await f.t.run((ctx) =>
      ctx.db.patch("webhookEndpoints", endpoint.id, { projectEpoch: 7, grantEpoch: 9 }),
    );
    await f.setRelease(false);
    const before = await work(f);
    const off = await owner.mutation(api.webhooks.update, {
      endpointId: endpoint.id,
      expectedVersion: 1,
      ...destination,
      active: false,
    });
    expect(off).toMatchObject({ active: false, version: 2, name: destination.name });
    expect(await endpointRow(f, endpoint.id)).toMatchObject({ projectEpoch: 7, grantEpoch: 9 });
    const removal = { endpointId: endpoint.id, expectedVersion: 2 };
    const removed = await owner.mutation(api.webhooks.remove, removal);
    expect(removed).toMatchObject({ active: false, version: 3 });
    // A repeated deletion answers the same, as with the release in force.
    expect(await owner.mutation(api.webhooks.remove, removal)).toEqual(removed);
    expect(await endpointRow(f, endpoint.id)).toMatchObject({ secret: "" });
    expect(await work(f)).toEqual(before);
    const audit = await f.t.run((ctx) => ctx.db.query("integrationAudit").collect());
    expect(audit.map((row) => row.action)).toEqual([
      "webhook.created",
      "webhook.updated",
      "webhook.deleted",
    ]);
    // The organization's trail shows both environments, so each line says its own (#1508).
    const trail = await f.t.run((ctx) => ctx.db.query("operationalAudit").collect());
    expect(trail.flatMap((row) => (row.target === endpoint.id ? [row.environment] : []))).toEqual([
      "production",
      "production",
      "production",
    ]);
  });

  it("a REST desliga e exclui com a chave do projeto", async () => {
    const { f } = await setup();
    const { endpoint } = await createRest(f);
    await f.setRelease(false);
    await expect(
      rest(f, "PATCH", `/${endpoint.id}`, { ...destination, active: false, expectedVersion: 1 }),
    ).resolves.toMatchObject({ active: false, version: 2 });
    await expect(
      rest(f, "POST", `/${endpoint.id}/delete`, { expectedVersion: 2 }),
    ).resolves.toMatchObject({ active: false, version: 3 });
  });

  it("ligar, editar, trocar segredo, testar, ler e criar continuam recusados", async () => {
    const { f, owner, scope } = await setup();
    const { endpoint } = await owner.mutation(api.webhooks.create, { ...scope, ...destination });
    await f.setRelease(false);
    const row = await endpointRow(f, endpoint.id);
    const edits = [
      { active: true },
      { active: false, name: "Outro nome" },
      { active: false, url: "https://other.operator.invalid/hook" },
      { active: false, url: "http://invalid" },
      { active: false, events: ["connection.attention_required" as const] },
      {
        active: false,
        events: ["connection.release_withdrawn" as const, "connection.attention_required" as const],
      },
    ];
    for (const change of edits) {
      const edit = { ...destination, expectedVersion: 1, ...change };
      await expect(
        owner.mutation(api.webhooks.update, { endpointId: endpoint.id, ...edit }),
      ).rejects.toThrow("NOT_FOUND");
      await expect(rest(f, "PATCH", `/${endpoint.id}`, edit)).rejects.toThrow("NOT_FOUND");
    }
    await expect(
      owner.mutation(api.webhooks.rotate, {
        endpointId: endpoint.id,
        expectedVersion: 1,
        overlapMs: 0,
      }),
    ).rejects.toThrow("NOT_FOUND");
    await expect(
      rest(f, "POST", `/${endpoint.id}/rotate-secret`, { expectedVersion: 1, overlapMs: 0 }),
    ).rejects.toThrow("NOT_FOUND");
    await expect(
      owner.mutation(api.webhooks.test, { endpointId: endpoint.id, key: "teste-sintetico" }),
    ).rejects.toThrow("NOT_FOUND");
    await expect(rest(f, "GET", `/${endpoint.id}`)).rejects.toThrow("NOT_FOUND");
    await expect(
      owner.mutation(api.webhooks.create, { ...scope, ...destination, name: "Novo" }),
    ).rejects.toThrow("NOT_FOUND");
    await expect(createRest(f)).rejects.toThrow("NOT_FOUND");
    expect(await endpointRow(f, endpoint.id)).toEqual(row);
    // Switched off, it does not come back on either.
    const off = { endpointId: endpoint.id, ...destination };
    await owner.mutation(api.webhooks.update, { ...off, expectedVersion: 1, active: false });
    await expect(
      owner.mutation(api.webhooks.update, { ...off, expectedVersion: 2, active: true }),
    ).rejects.toThrow("NOT_FOUND");
  });

  it("a criação repetida responde o mesmo destino e segredo; pedido diferente é recusado", async () => {
    const { f } = await setup();
    const first = await createRest(f);
    await f.setRelease(false);
    const before = await work(f);
    expect(await createRest(f)).toEqual(first);
    // Another request under the same key is not a repetition: no conflict is revealed.
    await expect(createRest(f, { name: "Outro nome" })).rejects.toThrow("NOT_FOUND");
    expect(await work(f)).toEqual(before);
    expect(await f.t.run((ctx) => ctx.db.query("webhookEndpoints").collect())).toHaveLength(1);
    // The secret of a deleted destination never comes back.
    await rest(f, "POST", `/${first.endpoint.id}/delete`, { expectedVersion: 1 });
    await expect(createRest(f)).rejects.toThrow("ENDPOINT_CHANGED");
  });

  /** The same three calls, with whatever access the case left the key with. */
  async function refusedRest(
    f: SiteFixture,
    id: Id<"webhookEndpoints">,
    code: string,
    keyHash?: string,
  ) {
    const options = keyHash ? { keyHash } : {};
    const row = await endpointRow(f, id);
    await expect(
      rest(f, "PATCH", `/${id}`, { ...destination, active: false, expectedVersion: 1 }, options),
    ).rejects.toThrow(code);
    await expect(rest(f, "POST", `/${id}/delete`, { expectedVersion: 1 }, options)).rejects.toThrow(
      code,
    );
    expect(await endpointRow(f, id)).toEqual(row);
  }

  it.each(["project", "organization"] as const)(
    "chave de fora (%s) não desliga, não exclui nem recebe o segredo",
    async (from) => {
      const { f } = await setup();
      const { endpoint } = await createRest(f);
      const keyHash = await hashApiKey(await foreignKey(f, from));
      vi.stubEnv("FNFE_WEBHOOK_MASTER_KEY", "ab".repeat(32));
      await f.t.run(async (ctx) => {
        // The other key and its grant manage webhooks too: only the scope of the record refuses.
        for (const key of await ctx.db.query("apiKeys").collect())
          if (key.keyHash === keyHash)
            await ctx.db.patch("apiKeys", key._id, { scopes: [...key.scopes, "webhooks:manage"] });
        for (const grant of await ctx.db.query("projectCompanies").collect())
          if (!grant.scopes.includes("webhooks:manage"))
            await ctx.db.patch("projectCompanies", grant._id, {
              scopes: [...grant.scopes, "webhooks:manage"],
            });
      });
      await f.setRelease(false);
      await refusedRest(f, endpoint.id, "NOT_FOUND", keyHash);
      await expect(createRest(f, {}, keyHash)).rejects.toThrow("NOT_FOUND");
    },
  );

  it("chave revogada, sem escopo ou sem a empresa e concessão ou projeto desligados recusam", async () => {
    const { f } = await setup();
    const { endpoint } = await createRest(f);
    await f.setRelease(false);
    const { keyId, projectId, companyId } = f.scope;
    const key = (await f.t.run((ctx) => ctx.db.get("apiKeys", keyId)))!;
    const grant = await projectGrant(f.t, projectId, companyId);
    const cases: Array<[string, () => Promise<unknown>, () => Promise<unknown>]> = [
      [
        "INVALID_API_KEY",
        () => f.t.run((ctx) => ctx.db.patch("apiKeys", keyId, { revokedAt: Date.now() })),
        () => f.t.run((ctx) => ctx.db.patch("apiKeys", keyId, { revokedAt: null })),
      ],
      [
        "NOT_FOUND",
        () =>
          f.t.run((ctx) =>
            ctx.db.patch("apiKeys", keyId, {
              scopes: key.scopes.filter((s) => s !== "webhooks:manage"),
            }),
          ),
        () => f.t.run((ctx) => ctx.db.patch("apiKeys", keyId, { scopes: key.scopes })),
      ],
      [
        "NOT_FOUND",
        () => f.t.run((ctx) => ctx.db.patch("apiKeys", keyId, { companyIds: [], grantEpochs: [] })),
        () =>
          f.t.run((ctx) =>
            ctx.db.patch("apiKeys", keyId, {
              companyIds: key.companyIds,
              grantEpochs: key.grantEpochs,
            }),
          ),
      ],
      [
        "NOT_FOUND",
        () => f.t.run((ctx) => ctx.db.patch("projectCompanies", grant._id, { active: false })),
        () => f.t.run((ctx) => ctx.db.patch("projectCompanies", grant._id, { active: true })),
      ],
      [
        "NOT_FOUND",
        () =>
          f.t.run((ctx) =>
            ctx.db.patch("projectCompanies", grant._id, {
              scopes: grant.scopes.filter((s) => s !== "webhooks:manage"),
            }),
          ),
        () =>
          f.t.run((ctx) => ctx.db.patch("projectCompanies", grant._id, { scopes: grant.scopes })),
      ],
      [
        "INVALID_API_KEY",
        () => f.t.run((ctx) => ctx.db.patch("projects", projectId, { state: "disabled" })),
        () => f.t.run((ctx) => ctx.db.patch("projects", projectId, { state: "active" })),
      ],
    ];
    for (const [code, cut, restore] of cases) {
      await cut();
      await refusedRest(f, endpoint.id, code);
      await expect(createRest(f)).rejects.toThrow(code);
      await restore();
    }
    // A Sandbox key of the same project does not learn that the Produção destination exists.
    await f.t.run((ctx) => ctx.db.patch("apiKeys", keyId, { environment: "sandbox" }));
    await expect(
      rest(
        f,
        "PATCH",
        `/${endpoint.id}`,
        { ...destination, active: false, expectedVersion: 1 },
        { environment: "sandbox" },
      ),
    ).rejects.toThrow("NOT_FOUND");
    await f.t.run((ctx) => ctx.db.patch("apiKeys", keyId, { environment: key.environment }));
    // With everything back, the same calls answer: the refusals came from each cut.
    await expect(createRest(f)).resolves.toMatchObject({ endpoint: { id: endpoint.id } });
  });

  it("papel sem gestão de projeto e outra organização não desligam no console", async () => {
    const { f, owner, scope } = await setup();
    const { endpoint } = await owner.mutation(api.webhooks.create, { ...scope, ...destination });
    await f.setRelease(false);
    const row = await endpointRow(f, endpoint.id);
    const outside = await f.t.run(async (ctx) =>
      ctx.db.insert("organizations", {
        ...pick((await ctx.db.get("organizations", scope.organizationId))!),
        slug: "outra-organizacao",
      }),
    );
    for (const [who, code] of [
      [await person(f.t, scope.organizationId, "viewer", { companyId: scope.companyId }), /./],
      [await person(f.t, outside, "owner"), "NOT_FOUND"],
    ] as const) {
      await expect(
        who.mutation(api.webhooks.update, {
          endpointId: endpoint.id,
          expectedVersion: 1,
          ...destination,
          active: false,
        }),
      ).rejects.toThrow(code);
      await expect(
        who.mutation(api.webhooks.remove, { endpointId: endpoint.id, expectedVersion: 1 }),
      ).rejects.toThrow(code);
    }
    expect(await endpointRow(f, endpoint.id)).toEqual(row);
  });

  it("empresa que nunca liberou Produção continua sem resposta", async () => {
    const { f } = await setup();
    const { endpoint } = await createRest(f);
    await f.t.run(async (ctx) => {
      for (const row of await ctx.db.query("captureReleases").collect())
        await ctx.db.delete("captureReleases", row._id);
    });
    await refusedRest(f, endpoint.id, "NOT_FOUND");
    await expect(createRest(f)).rejects.toThrow("NOT_FOUND");
  });
});

describe("monitor com a captura retirada (#1040)", () => {
  async function monitored() {
    const { f, owner, scope } = await setup();
    const args = {
      ...scope,
      ownerMembershipId: owner.membershipId,
      enabled: true,
      notify: true,
      thresholds: defaultThresholds,
      expectedGeneration: 0,
    };
    const id = await owner.mutation(api.observability.configure, args);
    await f.setRelease(false);
    const row = () => f.t.run((ctx) => ctx.db.get("operationalMonitors", id));
    return { f, owner, args: { ...args, monitorId: id, expectedGeneration: 1 }, id, row };
  }

  it("pausa sem agendar avaliação e depois remove", async () => {
    const { f, owner, args, id, row } = await monitored();
    const pending = () =>
      f.t.run(async (ctx) =>
        (await ctx.db.system.query("_scheduled_functions").collect()).filter(
          (job) => job.state.kind === "pending" && job.name.includes("observability"),
        ),
      );
    expect(await pending()).toHaveLength(1);
    await owner.mutation(api.observability.configure, { ...args, enabled: false });
    expect(await row()).toMatchObject({ enabled: false, generation: 2 });
    expect(await pending()).toEqual([]);
    // Pausing one that had already stopped keeps why it stopped.
    const stopped = { code: "CAPTURE_RELEASE_WITHDRAWN" as const, at: Date.now() };
    await f.t.run((ctx) => ctx.db.patch("operationalMonitors", id, { stopped }));
    await owner.mutation(api.observability.configure, {
      ...args,
      enabled: false,
      expectedGeneration: 2,
    });
    expect(await row()).toMatchObject({ enabled: false, generation: 3, stopped });
    await owner.mutation(api.observability.remove, {
      organizationId: args.organizationId,
      monitorId: id,
      expectedGeneration: 3,
    });
    expect(await row()).toBeNull();
  });

  it("religar, mudar limiar, aviso ou responsável e criar continuam recusados", async () => {
    const { f, owner, args, id, row } = await monitored();
    const admin = await person(f.t, args.organizationId, "admin");
    const before = await row();
    for (const change of [
      {},
      { enabled: false, notify: false },
      { enabled: false, thresholds: { ...defaultThresholds, lease: defaultThresholds.lease + 1 } },
      { enabled: false, ownerMembershipId: admin.membershipId },
    ])
      await expect(
        owner.mutation(api.observability.configure, { ...args, ...change }),
      ).rejects.toThrow("NOT_FOUND");
    expect(await row()).toEqual(before);
    // Without the project's grant, or by who does not manage the organization, not even pausing.
    const off = { ...args, enabled: false };
    const viewer = await person(f.t, args.organizationId, "viewer", { companyId: args.companyId });
    await expect(viewer.mutation(api.observability.configure, off)).rejects.toThrow(
      "ACCESS_DENIED",
    );
    const grant = await projectGrant(f.t, args.projectId, args.companyId);
    await f.t.run((ctx) => ctx.db.patch("projectCompanies", grant._id, { active: false }));
    await expect(owner.mutation(api.observability.configure, off)).rejects.toThrow("NOT_FOUND");
    await f.t.run((ctx) => ctx.db.patch("projectCompanies", grant._id, { active: true }));
    expect(await row()).toEqual(before);
    await owner.mutation(api.observability.configure, off);
    await owner.mutation(api.observability.remove, {
      organizationId: args.organizationId,
      monitorId: id,
      expectedGeneration: 2,
    });
    await expect(
      owner.mutation(api.observability.configure, {
        ...off,
        monitorId: undefined,
        expectedGeneration: 0,
      }),
    ).rejects.toThrow("NOT_FOUND");
  });
});

describe("por que o monitor parou (#1244)", () => {
  type Capture = "released" | "withdrawn";
  type Releases = { nfe?: Capture; nfse?: Capture; issuance?: Capture | "cut" };
  /** Leaves the company's three releases as asked; what is not named was never released. */
  async function release(f: SiteFixture, { nfe, nfse, issuance }: Releases) {
    await f.t.run(async (ctx) => {
      for (const table of ["captureReleases", "nfseCaptureReleases", "issuanceGates"] as const)
        for (const row of await ctx.db.query(table).collect()) await ctx.db.delete(table, row._id);
    });
    if (nfe) await f.setRelease(nfe === "released");
    await f.t.run(async (ctx) => {
      const common = {
        organizationId: f.scope.organizationId,
        companyId: f.scope.companyId,
        actor: "member:synthetic",
        reason: "Liberação sintética",
        version: 1,
        releasedBefore: true,
        updatedAt: Date.now(),
      };
      if (nfse) {
        const released = nfse === "released";
        const eventId = await ctx.db.insert("nfseCaptureReleaseEvents", {
          organizationId: common.organizationId,
          companyId: common.companyId,
          version: 1,
          kind: released ? "console_release" : "console_withdraw",
          previous: null,
          released,
          blocked: false,
          minIntervalHours: 1,
          reason: common.reason,
          buildSha: null,
          deployment: "",
          createdAt: Date.now(),
        });
        await ctx.db.insert("nfseCaptureReleases", {
          ...common,
          released,
          blocked: false,
          minIntervalHours: 1,
          eventId,
        });
      }
      if (issuance)
        await ctx.db.insert("issuanceGates", {
          ...common,
          production: issuance === "released",
          blocked: issuance === "cut",
        });
    });
  }
  async function monitored(
    releases: Releases,
    environment: "sandbox" | "production" = "production",
  ) {
    // The fixture is prepared on the local profile, also from the second one of a test on.
    vi.unstubAllEnvs();
    stub(development);
    const f = await siteFixture({ released: false });
    stub({ FNFE_CAPTURE_NFSE_FISCAL: "enabled", FNFE_ISSUANCE_FISCAL: "enabled" });
    await release(f, releases);
    const owner = await person(f.t, f.scope.organizationId, "owner");
    const responsible = await person(f.t, f.scope.organizationId, "admin");
    const row = async () =>
      (await f.t.run((ctx) => ctx.db.query("operationalMonitors").collect()))[0]!;
    const save = async (enabled = true) =>
      owner.mutation(api.observability.configure, {
        organizationId: f.scope.organizationId,
        projectId: f.scope.projectId,
        companyId: f.scope.companyId,
        environment,
        ownerMembershipId: responsible.membershipId,
        enabled,
        notify: false,
        thresholds: defaultThresholds,
        monitorId: (await row())?._id,
        expectedGeneration: (await row())?.generation ?? 0,
      });
    await save();
    /** One evaluation; why it stopped the monitor, or null while it goes on. */
    const evaluate = async () => {
      const { _id: monitorId, generation } = await row();
      await f.t.mutation(internal.observability.evaluate, { monitorId, generation });
      const { enabled, stopped } = await row();
      expect(enabled).toBe(stopped === undefined);
      return stopped?.code ?? null;
    };
    const grant = await projectGrant(f.t, f.scope.projectId, f.scope.companyId);
    /** Takes one of the accesses the monitor runs with away, or gives it back. */
    const access = {
      papel: (on: boolean) =>
        f.t.run((ctx) =>
          ctx.db.patch("memberships", responsible.membershipId, {
            role: on ? "admin" : "operator",
          }),
        ),
      projeto: (on: boolean) =>
        f.t.run((ctx) =>
          ctx.db.patch("projects", f.scope.projectId, { state: on ? "active" : "disabled" }),
        ),
      concessão: (on: boolean) =>
        f.t.run((ctx) => ctx.db.patch("projectCompanies", grant._id, { active: on })),
    };
    return { f, save, evaluate, access, row };
  }
  const losses = ["papel", "projeto", "concessão"] as const;

  // Production is still served by a release that holds, or by the issuance even after withdrawn.
  it.each<[string, Releases, Releases]>([
    ["só a emissão, sem nunca ter tido captura", { issuance: "released" }, {}],
    [
      "captura de NF-e retirada e emissão liberada",
      { nfe: "released", issuance: "released" },
      { nfe: "withdrawn", issuance: "released" },
    ],
    [
      "captura de NFS-e retirada e emissão liberada",
      { nfse: "released", issuance: "released" },
      { nfse: "withdrawn", issuance: "released" },
    ],
    [
      "as capturas e a emissão retiradas",
      { nfe: "released", nfse: "released", issuance: "released" },
      { nfe: "withdrawn", nfse: "withdrawn", issuance: "withdrawn" },
    ],
    [
      "captura retirada e emissão cortada",
      { nfe: "released", issuance: "released" },
      { nfe: "withdrawn", issuance: "cut" },
    ],
    [
      "captura de NF-e retirada e a de NFS-e liberada",
      { nfe: "released", nfse: "released" },
      { nfe: "withdrawn", nfse: "released" },
    ],
    [
      "captura de NFS-e retirada e a de NF-e liberada",
      { nfe: "released", nfse: "released" },
      { nfe: "released", nfse: "withdrawn" },
    ],
  ])("%s: segue ativo, e só a perda de acesso o para", async (_, before, after) => {
    for (const loss of losses) {
      const m = await monitored(before);
      if (Object.keys(after).length) await release(m.f, after);
      expect(await m.evaluate(), loss).toBeNull();
      await m.access[loss](false);
      expect(await m.evaluate(), loss).toBe("ACCESS_REVOKED");
      // Solving the cause does not turn it on by itself; saving does, and clears the reason.
      await m.access[loss](true);
      expect(await m.evaluate(), loss).toBe("ACCESS_REVOKED");
      await m.save();
      expect(await m.evaluate(), loss).toBeNull();
    }
  });

  it.each<[string, Releases, Releases]>([
    ["só a captura de NF-e", { nfe: "released" }, { nfe: "withdrawn" }],
    ["só a captura de NFS-e", { nfse: "released" }, { nfse: "withdrawn" }],
    [
      "as duas capturas",
      { nfe: "released", nfse: "released" },
      { nfe: "withdrawn", nfse: "withdrawn" },
    ],
  ])("%s retirada, sem emissão: a captura é o motivo", async (_, before, after) => {
    const m = await monitored(before);
    await release(m.f, after);
    expect(await m.evaluate()).toBe("CAPTURE_RELEASE_WITHDRAWN");
    await expect(m.save()).rejects.toThrow("NOT_FOUND");
    // Any of the three releases serves Produção again.
    for (const reopened of [
      { ...after, nfe: "released" },
      { ...after, nfse: "released" },
      { ...after, issuance: "released" },
    ] satisfies Releases[]) {
      await release(m.f, reopened);
      await m.save();
      expect(await m.evaluate()).toBeNull();
      await release(m.f, after);
      expect(await m.evaluate()).toBe("CAPTURE_RELEASE_WITHDRAWN");
    }
  });

  it.each([
    ["nfe", "FNFE_CAPTURE_FISCAL"],
    ["nfse", "FNFE_CAPTURE_NFSE_FISCAL"],
  ])("o corte geral da captura (%s) só é o motivo sem a emissão", async (capture, variable) => {
    const only = await monitored({ [capture]: "released" });
    stub({ [variable]: undefined });
    expect(await only.evaluate()).toBe("CAPTURE_RELEASE_WITHDRAWN");
    // The issuance still serves Produção, whatever the variable of the capture says.
    const m = await monitored({ [capture]: "released", issuance: "released" });
    stub({ [variable]: undefined });
    expect(await m.evaluate()).toBeNull();
    await m.access.papel(false);
    expect(await m.evaluate()).toBe("ACCESS_REVOKED");
  });

  it("captura retirada e acesso perdido juntos: a captura prevalece, e sem o acesso ele não volta", async () => {
    for (const loss of losses) {
      const m = await monitored({ nfe: "released" });
      await release(m.f, { nfe: "withdrawn" });
      await m.access[loss](false);
      expect(await m.evaluate(), loss).toBe("CAPTURE_RELEASE_WITHDRAWN");
      // Giving the access back is not enough.
      await m.access[loss](true);
      await expect(m.save(), loss).rejects.toThrow("NOT_FOUND");
      // Nor is releasing the capture without the access: saving is refused or it stops again.
      await release(m.f, { nfe: "released" });
      await m.access[loss](false);
      await m.save().catch((error) => expect(String(error), loss).toContain("NOT_FOUND"));
      await m.evaluate();
      expect(await m.row(), loss).toMatchObject({ enabled: false });
      await m.access[loss](true);
      await m.save();
      expect(await m.evaluate(), loss).toBeNull();
    }
  });

  it("em Sandbox a retirada não para o monitor nem entra no motivo", async () => {
    const m = await monitored({ nfe: "released", nfse: "released" }, "sandbox");
    await release(m.f, { nfe: "withdrawn", nfse: "withdrawn" });
    expect(await m.evaluate()).toBeNull();
    await m.access.papel(false);
    expect(await m.evaluate()).toBe("ACCESS_REVOKED");
  });
});
