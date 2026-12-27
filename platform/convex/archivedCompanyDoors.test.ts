/// <reference types="vite/client" />
import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { defaultThresholds } from "./lib/operationalMetrics";
import type { StripeConnectionConfig } from "./lib/stripeValues";
import { syntheticCertificate } from "../../tests/helpers/certificates";
import { documentsFixture } from "../../tests/helpers/documents";
import { fixture as xmlFixture } from "../../tests/helpers/nfe-corpus";
import {
  archiveCompany,
  issuerScope,
  person,
  platformTest,
  projectGrant,
  signedIn,
  siblingCompany,
  softwareLicense,
  syntheticApiKey,
  usePlatformEnvironment,
  type PlatformTest,
} from "../../tests/helpers/platform";

/**
 * The registration and document doors of an archived company (#1040). The tests write `archivedAt`
 * directly, so each door is proven alone, without what archiving also turns off. Each door answers `COMPANY_ARCHIVED` only to who could pass it:
 * everyone else keeps the answer of an active company, which never tells that it is archived.
 */
usePlatformEnvironment({
  siteUrl: "http://localhost:5190",
  convexSiteUrl: "http://127.0.0.1:3239",
  secret: "synthetic-archived-doors",
  now: Date.UTC(2026, 11, 10, 12),
});

type Client = Awaited<ReturnType<typeof signedIn>>["client"];
const reactivate = (t: PlatformTest, companyId: Id<"companies">) =>
  t.run((ctx) => ctx.db.patch("companies", companyId, { archivedAt: undefined }));
/** `OK`, or the code of the refusal. */
const answer = (run: Promise<unknown>) =>
  run.then(
    () => "OK",
    (error: { data?: { code?: string } }) => error.data?.code ?? "ERROR",
  );

const address = {
  street: "Rua sintética",
  number: "1",
  complement: "",
  district: "Centro",
  city: "São Paulo",
  state: "SP",
  postalCode: "01000000",
};
const CNPJ = "00000000000191";

describe("cadastro", () => {
  async function fixture() {
    vi.stubEnv(
      "FNFE_PLATFORM_CERT_KEYS",
      JSON.stringify({ active: "v1", keys: { v1: randomBytes(32).toString("hex") } }),
    );
    const t = platformTest();
    const { client: owner } = await signedIn(t);
    const { organizationId } = await owner.mutation(api.organizations.create, {
      name: "Equipe sintética",
      slug: `org-${crypto.randomUUID()}`,
    });
    const create = (cnpj: string, name = "Empresa sintética") =>
      owner.mutation(api.companies.create, { organizationId, cnpj, name, address });
    const { companyId } = await create(CNPJ);
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("registryCache", {
        provider: "opencnpj",
        cnpj: CNPJ,
        status: "found",
        data: { name: "Nome da fonte", status: "Ativa", address },
        sourceUpdatedAt: null,
        consultedAt: now,
        lastAttemptAt: now,
        expiresAt: now + 86_400_000,
        refreshAfter: now + 86_400_000,
        retainUntil: now + 30 * 86_400_000,
        version: 1,
        stale: false,
      });
    });
    const scope = { organizationId, companyId };
    const onboarding = () => t.run((ctx) => ctx.db.query("onboarding").first());
    /** Everything these doors write, to prove a refusal wrote nothing. */
    const written = () =>
      t.run(async (ctx) => ({
        companies: await ctx.db.query("companies").collect(),
        audit: await ctx.db.query("companyAudit").collect(),
        nfse: await ctx.db.query("nfseProfiles").collect(),
        dps: await ctx.db.query("dpsSequences").collect(),
        nfe: await ctx.db.query("nfeProfiles").collect(),
        nfeNumbers: await ctx.db.query("nfeSequences").collect(),
        certificates: await ctx.db.query("certificates").collect(),
        onboarding: await ctx.db.query("onboarding").collect(),
      }));
    const upload = (client: Client) => {
      const material = syntheticCertificate();
      return client.action(api.certificateWorker.upload, {
        ...scope,
        pfx: Uint8Array.from(material.pfx).buffer,
        password: material.password.toString(),
      });
    };
    return { t, owner, organizationId, scope, create, onboarding, written, upload };
  }
  type Fixture = Awaited<ReturnType<typeof fixture>>;

  const saveNfse = (f: Fixture, client: Client) =>
    client.mutation(api.nfseProfiles.save, {
      ...f.scope,
      municipalityCode: "3547809",
      opSimpNac: 1,
      regEspTrib: 0,
      dpsSeries: "1",
      activities: [softwareLicense],
      expectedVersion: 0,
    });
  const saveNfe = (f: Fixture, client: Client) =>
    client.mutation(api.nfeIssuanceConsole.saveProfile, {
      ...f.scope,
      stateRegistration: "110042490114",
      taxRegime: "3",
      series: "1",
      cityCode: "3550308",
      expectedVersion: 0,
    });
  type Door = (f: Fixture, client: Client) => Promise<unknown>;
  const doors: [string, Door, ((f: Fixture) => Promise<unknown>)?][] = [
    [
      "editar o cadastro",
      (f, client) =>
        client.mutation(api.companies.update, {
          ...f.scope,
          name: "Nome novo",
          address,
          expectedVersion: 1,
        }),
    ],
    [
      "aplicar a consulta de CNPJ",
      (f, client) =>
        client.mutation(api.registry.apply, {
          ...f.scope,
          expectedCompanyVersion: 1,
          expectedCacheVersion: 1,
          fields: ["name"],
        }),
    ],
    ["enviar certificado", (f, client) => f.upload(client)],
    ["salvar o perfil NFS-e", saveNfse],
    [
      "definir o número inicial da DPS",
      (f, client) =>
        client.mutation(api.nfseProfiles.setDpsStart, {
          ...f.scope,
          environment: "sandbox",
          series: "1",
          start: 10,
        }),
      (f) => saveNfse(f, f.owner),
    ],
    ["salvar o perfil NF-e", saveNfe],
    [
      "definir o número inicial da NF-e",
      (f, client) =>
        client.mutation(api.nfeIssuanceConsole.setStart, { ...f.scope, series: "1", start: 10 }),
      (f) => saveNfe(f, f.owner),
    ],
    [
      "escolher a empresa nos primeiros passos",
      async (f, client) =>
        client.mutation(api.onboarding.selectCompany, {
          ...f.scope,
          expectedVersion: (await f.onboarding())!.version,
        }),
      async (f) => {
        const other = await f.create("11222333000181", "Outra empresa");
        await f.owner.mutation(api.onboarding.selectCompany, {
          organizationId: f.organizationId,
          companyId: other.companyId,
          expectedVersion: (await f.onboarding())!.version,
        });
      },
    ],
  ];

  it.each(doors)(
    "%s: recusa na arquivada sem gravar, e aceita na ativa",
    async (_, door, prepare) => {
      const f = await fixture();
      await prepare?.(f);
      const granted = { companyId: f.scope.companyId };
      const admin = await person(f.t, f.organizationId, "admin");
      const { client: stranger } = await signedIn(f.t);
      const { client: outsider } = await signedIn(f.t);
      await outsider.mutation(api.organizations.create, {
        name: "Outra equipe",
        slug: `org-${crypto.randomUUID()}`,
      });
      const denied: Client[] = [
        await person(f.t, f.organizationId, "operator", granted),
        await person(f.t, f.organizationId, "developer", granted),
        await person(f.t, f.organizationId, "viewer", granted),
        stranger,
        outsider,
      ];
      const answers = async () => {
        const codes = [];
        for (const client of denied) codes.push(await answer(door(f, client)));
        return codes;
      };
      const active = await answers();
      expect(active).not.toContain("OK");
      expect(active).not.toContain("ERROR");
      await archiveCompany(f.t, f.scope.companyId);
      expect(await answers()).toEqual(active);
      const before = await f.written();
      expect(await answer(door(f, f.owner))).toBe("COMPANY_ARCHIVED");
      expect(await answer(door(f, admin))).toBe("COMPANY_ARCHIVED");
      expect(await f.written()).toEqual(before);
      await reactivate(f.t, f.scope.companyId);
      expect(await answer(door(f, f.owner))).toBe("OK");
    },
  );

  it("CNPJ de empresa arquivada: devolve a existente e não muda cadastro nem primeiros passos", async () => {
    const f = await fixture();
    // The first steps wait for a company, which is what a reused registration would fill.
    await f.t.run(async (ctx) => {
      const row = (await ctx.db.query("onboarding").first())!;
      await ctx.db.patch("onboarding", row._id, { companyId: undefined });
    });
    const lookup = (key: string) =>
      f.owner.mutation(api.registry.lookup, {
        organizationId: f.organizationId,
        cnpj: CNPJ,
        key,
      });
    const { companyId } = f.scope;
    expect(await lookup("consulta-ativa")).toEqual({ kind: "existing", companyId });
    await archiveCompany(f.t, companyId);
    const before = await f.written();
    expect(await f.create(CNPJ, "Nome digitado")).toEqual({
      companyId,
      reused: true,
      archived: true,
    });
    expect(await lookup("consulta-arquivada")).toEqual({
      kind: "existing",
      companyId,
      archived: true,
    });
    expect(await f.written()).toEqual(before);

    // Who cannot register learns nothing, and another organization registers the CNPJ as its own.
    const input = { cnpj: CNPJ, name: "Empresa sintética", address };
    const register = (client: Client, organizationId = f.organizationId) =>
      client.mutation(api.companies.create, { organizationId, ...input });
    const operator = await person(f.t, f.organizationId, "operator");
    const { client: outsider } = await signedIn(f.t);
    const other = await outsider.mutation(api.organizations.create, {
      name: "Outra equipe",
      slug: `org-${crypto.randomUUID()}`,
    });
    for (const client of [operator, outsider])
      expect(await answer(register(client))).toBe("ACCESS_DENIED");
    expect(await register(outsider, other.organizationId)).toEqual({
      companyId: expect.any(String),
      reused: false,
    });

    await reactivate(f.t, companyId);
    expect(await f.create(CNPJ)).toEqual({ companyId, reused: true });
    expect((await f.onboarding())!.companyId).toBe(companyId);
  });

  it("certificado já em envio termina, e revogar continua permitido", async () => {
    const f = await fixture();
    const id = await f.upload(f.owner);
    await archiveCompany(f.t, f.scope.companyId);
    await f.t.action(internal.certificateWorker.validate, { id });
    const state = () => f.t.run(async (ctx) => (await ctx.db.get("certificates", id))!.state);
    expect(await state()).toBe("active");
    await f.owner.mutation(api.certificates.revoke, { ...f.scope, id });
    expect(await state()).toBe("revoked");
  });
});

describe("documentos", () => {
  const file = (bytes: Uint8Array) => ({
    name: "nota.xml",
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
  async function fixture() {
    const f = await documentsFixture();
    const imported = await f.importXml();
    const documentId = imported.file.documentId!;
    const owner = await person(f.t, f.scope.organizationId, "owner");
    const rows = () =>
      f.t.run(async (ctx) => ({
        imports: await ctx.db.query("imports").collect(),
        operations: await ctx.db.query("operations").collect(),
        documents: await ctx.db.query("fiscalDocuments").collect(),
      }));
    return { ...f, documentId, owner, rows };
  }
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  const doors: [string, (f: Fixture, client: Client) => Promise<unknown>][] = [
    [
      "importar XML",
      (f, client) =>
        client.mutation(api.imports.reserve, {
          ...f.queryScope,
          key: crypto.randomUUID(),
          files: [file(f.bytes)],
        }),
    ],
    [
      "reconstruir a leitura",
      (f, client) =>
        client.mutation(api.documents.rebuild, { ...f.queryScope, documentId: f.documentId }),
    ],
    [
      "reprocessar o documento",
      (f, client) =>
        client.mutation(api.documents.reprocess, {
          ...f.queryScope,
          documentId: f.documentId,
          key: crypto.randomUUID(),
        }),
    ],
  ];
  it.each(doors)(
    "%s no painel: recusa na arquivada sem gravar, e aceita na ativa",
    async (_, door) => {
      const f = await fixture();
      const organizationId = f.scope.organizationId;
      const granted = { companyId: f.scope.companyId };
      const writers: Client[] = [
        f.owner,
        await person(f.t, organizationId, "admin"),
        await person(f.t, organizationId, "operator", granted),
      ];
      const foreign = await f.t.mutation(internal.testing.operationProof.prepare, {
        keyHash: "other-organization",
        suffix: "other-organization",
      });
      const denied: Client[] = [
        await person(f.t, organizationId, "operator"),
        await person(f.t, organizationId, "developer", granted),
        await person(f.t, organizationId, "viewer", granted),
        await person(f.t, foreign.organizationId, "owner"),
      ];
      const answers = async () => {
        const codes = [];
        for (const client of denied) codes.push(await answer(door(f, client)));
        return codes;
      };
      const active = await answers();
      expect(active).not.toContain("OK");
      expect(active).not.toContain("ERROR");
      await archiveCompany(f.t, f.scope.companyId);
      expect(await answers()).toEqual(active);
      const before = await f.rows();
      for (const client of writers) expect(await answer(door(f, client))).toBe("COMPANY_ARCHIVED");
      expect(await f.rows()).toEqual(before);
      await reactivate(f.t, f.scope.companyId);
      for (const client of writers) expect(await answer(door(f, client))).toBe("OK");
    },
  );

  it("o painel deixa de oferecer o que seria recusado, e a leitura e a exportação seguem", async () => {
    const f = await fixture();
    const document = { ...f.queryScope, documentId: f.documentId };
    const offered = async () => [
      await f.owner.query(api.documents.canProcess, f.queryScope),
      await f.owner.query(api.documents.canReprocess, document),
      await f.owner.query(api.refusalReprocess.canRequest, f.queryScope),
    ];
    expect(await offered()).toEqual([true, true, true]);
    const read = async () => {
      const response = await f.get(`/v1/documents/${f.documentId}`);
      expect(response.status).toBe(200);
      return (await response.json()).data;
    };
    const active = await read();
    await archiveCompany(f.t, f.scope.companyId);
    expect(await offered()).toEqual([false, false, false]);
    expect(await f.owner.query(api.refusalReprocess.canRead, f.queryScope)).toBe(true);
    expect(await read()).toEqual(active);
    expect(
      await answer(
        f.owner.mutation(api.exports.create, {
          organizationId: f.scope.organizationId,
          selection: {
            kind: "document",
            companyId: f.scope.companyId,
            documentId: f.documentId as Id<"fiscalDocuments">,
          },
          key: crypto.randomUUID(),
        }),
      ),
    ).toBe("OK");
  });

  it("REST: lote aceito antes responde à repetição, termina e tem a leitura feita sozinha", async () => {
    const f = await documentsFixture();
    const batch = await f.reserve();
    await archiveCompany(f.t, f.scope.companyId);
    expect(await f.reserve()).toEqual({ ...batch, reused: true });
    expect((await f.upload(batch)).status).toBe(200);
    const operation = await f.confirm(batch);
    await f.t.action(internal.operationWorker.run, {
      operationId: operation.operationId,
      generation: 1,
    });
    const imported = (await f.result(batch)).files[0]!;
    expect(imported).toMatchObject({ state: "succeeded", code: "IMPORTED" });
    // The projection the publication scheduled, which no person asked for.
    await f.rebuild(imported.documentId!);
    const doc = await f.t.run((ctx) =>
      ctx.db.get("fiscalDocuments", imported.documentId as Id<"fiscalDocuments">),
    );
    expect(doc!.projectionState).toBe("ready");
  });

  it("REST: lote novo recebe 409, e chave de outra organização ou projeto não descobre o estado", async () => {
    const f = await documentsFixture();
    const accepted = await f.reserve();
    const sibling = await siblingCompany(f.t, f.scope);
    const otherOrganization = syntheticApiKey("o");
    await f.t.mutation(internal.testing.operationProof.prepare, {
      keyHash: await hashApiKey(otherOrganization),
      suffix: "other-organization",
    });
    const otherProject = syntheticApiKey("p");
    const otherProjectHash = await hashApiKey(otherProject);
    await f.t.run(async (ctx) => {
      const { _id, _creationTime, ...project } = (await ctx.db.get("projects", f.scope.projectId))!;
      const projectId = await ctx.db.insert("projects", {
        ...project,
        externalReference: "irmao",
      });
      const { _id: _k, _creationTime: _c, ...key } = (await ctx.db.get("apiKeys", f.scope.keyId))!;
      // The key names the company, but its project has no grant for it.
      await ctx.db.insert("apiKeys", { ...key, projectId, keyHash: otherProjectHash });
    });
    const ask = async (companyId: string, key: string, secret = f.secret, bytes = f.bytes) => {
      const response = await f.t.fetch("/v1/imports", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${secret}`,
          "X-Environment": "sandbox",
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        },
        body: JSON.stringify({ companyId, files: [file(bytes)] }),
      });
      return `${response.status}:${(await response.json()).error?.code ?? "OK"}`;
    };
    const strangers = async (key: string) => [
      await ask(f.scope.companyId, key, otherOrganization),
      await ask(f.scope.companyId, key, otherProject),
    ];
    const active = await strangers("de-fora");
    expect(active).toEqual(["404:NOT_FOUND", "404:NOT_FOUND"]);
    // Active, the project's key already names another company's batch.
    expect(await ask(sibling, "first")).toBe("409:IDEMPOTENCY_CONFLICT");
    await archiveCompany(f.t, sibling);
    expect(await ask(sibling, "first")).toBe("409:COMPANY_ARCHIVED");
    expect(await ask(sibling, "nunca-usada")).toBe("409:COMPANY_ARCHIVED");
    // Archiving one company leaves the other of the same key as it was.
    expect(await ask(f.scope.companyId, "outro-lote")).toBe("200:OK");
    await archiveCompany(f.t, f.scope.companyId);
    expect(await strangers("de-fora-arquivada")).toEqual(active);
    expect(await ask(f.scope.companyId, "mais-um")).toBe("409:COMPANY_ARCHIVED");
    expect(await ask(f.scope.companyId, "first", f.secret, xmlFixture("invoice-authorized"))).toBe(
      "409:IDEMPOTENCY_CONFLICT",
    );
    expect(await f.reserve()).toEqual({ ...accepted, reused: true });
    expect(await f.t.run((ctx) => ctx.db.query("imports").collect())).toHaveLength(2);
  });
});

describe("integrações", () => {
  const config: StripeConnectionConfig = {
    market: "both",
    domesticActivityCode: softwareLicense.code,
    exportActivityCode: softwareLicense.code,
    description: "{itens}",
    issRate: "2.5",
    invoices: true,
    checkouts: true,
    foreignWithoutNif: "not_required",
    refundPolicy: "notify",
  };
  const destination = {
    name: "Destino sintético",
    url: "https://receiver.example.com/webhook",
    events: ["import.completed" as const],
  };
  async function fixture() {
    vi.stubEnv("FNFE_WEBHOOK_MASTER_KEY", "ab".repeat(32));
    const t = platformTest();
    const scope = await issuerScope(t, {
      keyHash: await hashApiKey(syntheticApiKey()),
      kind: "declared",
      grantScopes: ["documents:issue", "documents:read"],
      keyScopes: [],
    });
    const { organizationId, projectId, companyId } = scope;
    const owner = await person(t, organizationId, "owner");
    await owner.mutation(api.nfseProfiles.save, {
      organizationId,
      companyId,
      municipalityCode: "3547809",
      issuerEmail: "fiscal@prestador.example",
      opSimpNac: 1,
      regEspTrib: 0,
      dpsSeries: "1",
      activities: [softwareLicense],
      expectedVersion: 0,
    });
    const project = { organizationId, projectId };
    const target = { ...project, companyId };
    const where = { ...target, environment: "sandbox" as const };
    const only = <T>(rows: T[]) => rows[0]!;
    const endpoint = () =>
      t.run(async (ctx) => only(await ctx.db.query("webhookEndpoints").collect()));
    const connection = () =>
      t.run(async (ctx) => only(await ctx.db.query("stripeConnections").collect()));
    const monitor = () =>
      t.run(async (ctx) => (await ctx.db.query("operationalMonitors").collect())[0] ?? null);
    const written = () =>
      t.run(async (ctx) => ({
        grants: await ctx.db.query("projectCompanies").collect(),
        keys: await ctx.db.query("apiKeys").collect(),
        endpoints: await ctx.db.query("webhookEndpoints").collect(),
        connections: await ctx.db.query("stripeConnections").collect(),
        monitors: await ctx.db.query("operationalMonitors").collect(),
        audit: await ctx.db.query("operationalAudit").collect(),
      }));
    return { t, owner, scope, project, target, where, endpoint, connection, monitor, written };
  }
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  type Door = (f: Fixture, client: Client) => Promise<unknown>;

  const grant: Door = async (f, client) => {
    const { version, scopes } = await projectGrant(f.t, f.scope.projectId, f.scope.companyId);
    return client.mutation(api.projects.grantCompany, {
      ...f.target,
      scopes,
      environments: ["sandbox"],
      expectedVersion: version,
    });
  };
  const revoke: Door = async (f, client) =>
    client.mutation(api.projects.revokeCompany, {
      ...f.target,
      expectedVersion: (await projectGrant(f.t, f.scope.projectId, f.scope.companyId)).version,
    });
  /** Revoked and granted again: what was saved before waits for someone to confirm it. */
  const regrant = async (f: Fixture) => {
    await revoke(f, f.owner);
    await grant(f, f.owner);
  };
  const createKey = (f: Fixture, client: Client) =>
    client.action(api.keys.create, {
      ...f.project,
      name: "Chave sintética",
      companyIds: [f.scope.companyId],
      scopes: ["documents:import"],
      environment: "sandbox",
      expiresAt: Date.now() + 86_400_000,
    });
  const createEndpoint: Door = (f, client) =>
    client.mutation(api.webhooks.create, { ...f.where, ...destination });
  const editEndpoint = async (f: Fixture, client: Client, active: boolean, name = "Outro nome") => {
    const { _id, version } = await f.endpoint();
    return client.mutation(api.webhooks.update, {
      ...destination,
      name,
      endpointId: _id,
      expectedVersion: version,
      active,
    });
  };
  const createConnection: Door = (f, client) =>
    client.mutation(api.stripe.createConnection, { ...f.where, name: "Loja sintética", config });
  const editConnection = async (f: Fixture, client: Client, active: boolean) => {
    const { _id, version } = await f.connection();
    return client.mutation(api.stripe.updateConnection, {
      connectionId: _id,
      expectedVersion: version,
      name: "Outro nome",
      config,
      active,
    });
  };
  const configureMonitor = async (f: Fixture, client: Client, enabled: boolean) =>
    client.mutation(api.observability.configure, {
      ...f.where,
      ownerMembershipId: f.owner.membershipId,
      enabled,
      notify: false,
      thresholds: defaultThresholds,
      monitorId: (await f.monitor())?._id,
      expectedGeneration: (await f.monitor())?.generation ?? 0,
    });

  const doors: [string, Door, ((f: Fixture) => Promise<unknown>)?][] = [
    ["editar o acesso do projeto", grant],
    ["conceder de novo o acesso revogado", grant, (f) => revoke(f, f.owner)],
    ["criar chave", createKey],
    ["criar destino de webhook", createEndpoint],
    [
      "religar destino desligado",
      (f, client) => editEndpoint(f, client, true),
      async (f) => {
        await createEndpoint(f, f.owner);
        await editEndpoint(f, f.owner, false);
      },
    ],
    [
      "confirmar destino que espera confirmação",
      (f, client) => editEndpoint(f, client, true),
      async (f) => {
        await createEndpoint(f, f.owner);
        await regrant(f);
      },
    ],
    ["criar conexão Stripe", createConnection],
    [
      "religar conexão Stripe desligada",
      (f, client) => editConnection(f, client, true),
      async (f) => {
        await createConnection(f, f.owner);
        await editConnection(f, f.owner, false);
      },
    ],
    [
      "confirmar conexão Stripe que espera confirmação",
      (f, client) => editConnection(f, client, true),
      async (f) => {
        await createConnection(f, f.owner);
        await regrant(f);
      },
    ],
    ["ligar o monitor", (f, client) => configureMonitor(f, client, true)],
  ];
  it.each(doors)(
    "%s: recusa na arquivada sem gravar, e aceita na ativa",
    async (_, door, prepare) => {
      const f = await fixture();
      await prepare?.(f);
      const { organizationId, companyId } = f.scope;
      const admin = await person(f.t, organizationId, "admin");
      const foreign = await f.t.mutation(internal.testing.operationProof.prepare, {
        keyHash: "other-organization",
        suffix: "other-organization",
      });
      const { client: stranger } = await signedIn(f.t);
      const denied: Client[] = [
        await person(f.t, organizationId, "operator", { companyId }),
        // Reaches the company, but manages only the projects of their own creation.
        await person(f.t, organizationId, "developer", { companyId }),
        await person(f.t, organizationId, "viewer", { companyId }),
        await person(f.t, foreign.organizationId, "owner"),
        stranger,
      ];
      const answers = async () => {
        const codes = [];
        for (const client of denied) codes.push(await answer(door(f, client)));
        return codes;
      };
      const active = await answers();
      expect(active).not.toContain("OK");
      expect(active).not.toContain("ERROR");
      await archiveCompany(f.t, companyId);
      expect(await answers()).toEqual(active);
      const before = await f.written();
      for (const client of [f.owner, admin])
        expect(await answer(door(f, client))).toBe("COMPANY_ARCHIVED");
      expect(await f.written()).toEqual(before);
      await reactivate(f.t, companyId);
      expect(await answer(door(f, f.owner))).toBe("OK");
    },
  );

  it("criar chave recusa quando uma das empresas está arquivada, e aceita só com as ativas", async () => {
    const f = await fixture();
    const sibling = await siblingCompany(f.t, f.scope);
    await archiveCompany(f.t, sibling);
    const create = (companyIds: Id<"companies">[]) =>
      answer(
        f.owner.action(api.keys.create, {
          ...f.project,
          name: "Chave sintética",
          companyIds,
          scopes: ["documents:import"],
          environment: "sandbox",
          expiresAt: Date.now() + 86_400_000,
        }),
      );
    expect(await create([f.scope.companyId, sibling])).toBe("COMPANY_ARCHIVED");
    expect(await create([f.scope.companyId])).toBe("OK");
  });

  it("o que mantém ou encerra uma integração segue permitido na arquivada", async () => {
    const f = await fixture();
    const key = await createKey(f, f.owner);
    await createEndpoint(f, f.owner);
    await createConnection(f, f.owner);
    await configureMonitor(f, f.owner, true);
    await archiveCompany(f.t, f.scope.companyId);

    const rotated = await f.owner.action(api.keys.rotate, {
      ...f.project,
      keyId: key.keyId,
      overlapMs: 0,
      name: "Chave sintética",
      companyIds: [f.scope.companyId],
      scopes: ["documents:import"],
      environment: "sandbox",
      expiresAt: Date.now() + 3_600_000,
    });
    await f.owner.mutation(api.keys.revoke, { ...f.project, keyId: rotated.keyId });

    expect(await editEndpoint(f, f.owner, true)).toMatchObject({
      active: true,
      name: "Outro nome",
    });
    const { _id: endpointId } = await f.endpoint();
    await f.owner.mutation(api.webhooks.test, { endpointId, key: "teste-arquivada" });
    await f.owner.mutation(api.webhooks.rotate, {
      endpointId,
      expectedVersion: (await f.endpoint()).version,
      overlapMs: 0,
    });
    expect(await editEndpoint(f, f.owner, false)).toMatchObject({ active: false });
    // Off, its fields are still editable: only turning it on is refused.
    expect(await editEndpoint(f, f.owner, false, "Desligado")).toMatchObject({ name: "Desligado" });
    await f.owner.mutation(api.webhooks.remove, {
      endpointId,
      expectedVersion: (await f.endpoint()).version,
    });

    expect(await editConnection(f, f.owner, true)).toMatchObject({ active: true });
    expect(await editConnection(f, f.owner, false)).toMatchObject({ active: false });

    await configureMonitor(f, f.owner, false);
    await f.owner.mutation(api.observability.remove, {
      organizationId: f.scope.organizationId,
      monitorId: (await f.monitor())!._id,
      expectedGeneration: (await f.monitor())!.generation,
    });
    expect(await f.monitor()).toBeNull();
    await revoke(f, f.owner);
  });

  it("o monitor ligado para na próxima avaliação, diz por quê e não volta com a reativação", async () => {
    const f = await fixture();
    await configureMonitor(f, f.owner, true);
    const { _id: monitorId, generation } = (await f.monitor())!;
    const evaluate = () => f.t.mutation(internal.observability.evaluate, { monitorId, generation });
    await evaluate();
    expect(await f.monitor()).toMatchObject({ enabled: true, generation });
    await archiveCompany(f.t, f.scope.companyId);
    await evaluate();
    const stopped = (await f.monitor())!;
    expect(stopped).toMatchObject({
      enabled: false,
      generation: generation + 1,
      stopped: { code: "COMPANY_ARCHIVED" },
    });
    // The console locks the switch by this list, whatever page of companies it has loaded.
    const archivedCompanies = async () =>
      (
        await f.owner.query(api.observability.overview, {
          organizationId: f.scope.organizationId,
          contextKey: "k",
        })
      ).archivedCompanies;
    expect(await archivedCompanies()).toEqual([f.scope.companyId]);
    await reactivate(f.t, f.scope.companyId);
    expect(await archivedCompanies()).toEqual([]);
    await evaluate();
    expect(await f.monitor()).toEqual(stopped);
    await configureMonitor(f, f.owner, true);
    expect((await f.monitor())!.stopped).toBeUndefined();
  });
});
