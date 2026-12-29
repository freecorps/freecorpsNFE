import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { api } from "./_generated/api";
import type { FunctionReturnType } from "convex/server";
import type { Doc, Id } from "./_generated/dataModel";
import { CAPTURE_TERMS_VERSION, termsStanding } from "./lib/fiscalCaptureRelease";
import { settle } from "../../tests/helpers/closure";
import { actor, documentsFixture } from "../../tests/helpers/documents";
import {
  capturePlan,
  platformTest,
  signedIn,
  type PlatformTest,
} from "../../tests/helpers/platform";
import { site, stub } from "../../tests/helpers/siteCapture";
import { touches, transactionLedger } from "../../tests/helpers/transactionLedger";

/**
 * Início of the console (`consoleHome.summary`) and the landing after login
 * (`organizations.landing`): what each member sees is limited to its organization, to the
 * companies it reaches and to its role. Synthetic data only.
 */
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 9, 15, 15);
const MONTH_START = Date.UTC(2026, 9, 1);
const contextKey = "home-test";

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  for (const [key, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5182",
    CONVEX_SITE_URL: "http://127.0.0.1:3225",
    BETTER_AUTH_SECRET: "synthetic-secret-for-offline-local-tests-only",
  }))
    vi.stubEnv(key, value);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

type T = PlatformTest;
type Role = "owner" | "admin" | "operator" | "viewer" | "developer";

const address = {
  street: "Rua sintética",
  number: "1",
  complement: "",
  district: "Centro",
  city: "Cidade",
  state: "SP",
  postalCode: "01000000",
};

/**
 * A fictitious CNPJ with valid check digits, from its 12-digit base (the RFB rule, as in
 * `normalizeCnpj`). Checked against the fixtures' 11.222.333/0001-81.
 */
function validCnpj(base: string): string {
  const digit = (value: string) => {
    let sum = 0;
    for (let i = value.length - 1, weight = 2; i >= 0; i--, weight = weight === 9 ? 2 : weight + 1)
      sum += Number(value[i]) * weight;
    return sum % 11 < 2 ? 0 : 11 - (sum % 11);
  };
  const first = digit(base);
  return `${base}${first}${digit(base + first)}`;
}
if (
  validCnpj("112223330001") !== "11222333000181" ||
  validCnpj("114447770001") !== "11444777000161"
)
  throw new Error("validCnpj does not follow the RFB rule");

async function organization(t: T, slug: string) {
  return t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: `Organização ${slug}`,
      slug,
      ownerCount: 1,
      memberCount: 1,
      createdAt: now,
      updatedAt: now,
    });
    const company = (name: string, cnpj: string) =>
      ctx.db.insert("companies", {
        organizationId,
        cnpj,
        name,
        address,
        kind: "declared",
        declaredBy: "synthetic",
        declaredAt: now,
        fieldSources: { name: "declared", address: "declared" },
        version: 1,
        createdAt: now,
        updatedAt: now,
      });
    return {
      organizationId,
      first: await company(`Primeira ${slug}`, "11222333000181"),
      second: await company(`Segunda ${slug}`, "11444777000161"),
    };
  });
}

async function member(
  t: T,
  organizationId: Id<"organizations">,
  role: Role,
  companies: Id<"companies">[] = [],
) {
  const { user, client } = await signedIn(t);
  const userId = user._id;
  const membershipId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("memberships", {
      organizationId,
      authUserId: userId,
      name: "Pessoa sintética",
      email: `${userId}@development.invalid`,
      role,
      state: "active",
      version: 1,
      joinedAt: Date.now(),
      updatedAt: Date.now(),
    });
    for (const companyId of companies)
      await ctx.db.insert("companyGrants", {
        organizationId,
        companyId,
        membershipId: id,
        membershipEpoch: 0,
        active: true,
        version: 1,
        updatedAt: Date.now(),
      });
    return id;
  });
  return { userId, client, membershipId };
}

/** What the list of issuances reads of the frozen snapshot (`issuanceListRow`). */
const SNAPSHOT = JSON.stringify({
  issueDate: "2026-10-14",
  competence: "2026-10",
  market: "domestic",
  amount: { currency: "BRL", value: "100.00" },
  taker: { name: "Tomador Sintético Ltda" },
});

/** Month of synthetic work on one company: issuances, documents, a failed import and setup. */
async function work(
  t: T,
  organizationId: Id<"organizations">,
  companyId: Id<"companies">,
  membershipId: Id<"memberships">,
  options: { certificateDays?: number; profile?: boolean } = {},
) {
  return t.run(async (ctx) => {
    const now = Date.now();
    const projectId = await ctx.db.insert("projects", {
      organizationId,
      name: "Console",
      externalReference: "",
      kind: "console",
      state: "active",
      version: 1,
      accessEpoch: 0,
      creatorMembershipId: membershipId,
      creatorEpoch: 0,
      createdAt: now,
    });
    const scope = { organizationId, projectId, companyId, environment: "sandbox" as const };
    const operation = (
      state: "succeeded" | "reconciling" | "failed",
      workload: "issuance" | "import",
    ) =>
      ctx.db.insert("operations", {
        ...scope,
        task: {
          name: workload === "issuance" ? "nfse.issue" : "documents.import",
          workload,
          scope: workload === "issuance" ? "documents:issue" : "documents:import",
          executor: "synthetic",
        },
        request: "{}",
        requestHash: "synthetic",
        projectEpoch: 0,
        grantEpoch: 0,
        state,
        stage: "ready",
        generation: 1,
        fence: 0,
        attempts: 1,
        maxAttempts: 3,
        leaseUntil: 0,
        nextAttemptAt: 0,
        backoffMs: 0,
        jitterMs: 0,
        uncertain: false,
        createdAt: now,
        updatedAt: now,
      });
    let number = 0;
    const issuance = async (
      state: "authorized" | "rejected" | "processing",
      createdAt: number,
      operationState: "succeeded" | "reconciling" = "succeeded",
    ) =>
      ctx.db.insert("issuances", {
        ...scope,
        operationId: await operation(operationState, "issuance"),
        state,
        transport: "simulated",
        target: "sefin-nacional",
        series: "1",
        number: ++number,
        dpsId: `DPS${String(number).padStart(42, "0")}`,
        snapshot: SNAPSHOT,
        snapshotSha256: "synthetic",
        submissions: 1,
        version: 1,
        createdAt,
        updatedAt: createdAt,
      });
    const authorized = await issuance("authorized", now - DAY);
    const rejected = await issuance("rejected", now - 2 * DAY);
    const reconciling = await issuance("processing", now - 3 * DAY, "reconciling");
    // Last month: outside the counts and the pending list.
    await issuance("rejected", MONTH_START - DAY);
    const document = (fiscalKey: string, listedAt: number, emitted = false) =>
      ctx.db.insert("fiscalDocuments", {
        organizationId,
        companyId,
        environment: "sandbox",
        model: "55",
        ...(emitted ? { direction: "emitted" as const } : {}),
        fiscalKey,
        listedAt,
        completeness: 1,
        createdAt: listedAt,
      });
    await document("a", now - DAY);
    await document("b", now - 2 * DAY);
    await document("c", now - DAY, true);
    await document("d", MONTH_START - DAY);
    const importId = await ctx.db.insert("imports", {
      ...scope,
      key: "synthetic",
      requestHash: "synthetic",
      createdAt: now - DAY,
    });
    await ctx.db.insert("importFiles", {
      importId,
      position: 0,
      name: "nota.xml",
      size: 10,
      sha256: "synthetic",
      state: "accepted",
      expiresAt: now + DAY,
      operationId: await operation("failed", "import"),
    });
    if (options.certificateDays !== undefined) {
      const certificateId = await ctx.db.insert("certificates", {
        organizationId,
        companyId,
        version: 1,
        state: "active",
        uploaderId: "synthetic",
        membershipId,
        membershipVersion: 1,
        metadata: {
          fingerprint: "synthetic",
          subject: "Empresa sintética",
          cnpj: "11222333000181",
          notBefore: now - 300 * DAY,
          notAfter: now + options.certificateDays * DAY,
        },
        envelopeRevision: 1,
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("certificateHeads", {
        organizationId,
        companyId,
        nextVersion: 2,
        latestId: certificateId,
        activeId: certificateId,
      });
    }
    if (options.profile)
      await ctx.db.insert("nfseProfiles", {
        organizationId,
        companyId,
        municipalityCode: "3550308",
        opSimpNac: 1,
        regEspTrib: 0,
        dpsSeries: "1",
        activities: [
          {
            code: "sintetica",
            label: "Atividade sintética",
            cnae: "6202300",
            lc116Item: "01.05",
            cTribNac: "010501",
          },
        ],
        version: 1,
        updatedBy: "synthetic",
        createdAt: now,
        updatedAt: now,
      });
    return { authorized, rejected, reconciling, importId };
  });
}

async function setup() {
  const t = platformTest();
  const a = await organization(t, "alfa");
  const b = await organization(t, "beta");
  const owner = await member(t, a.organizationId, "owner");
  const records = await work(t, a.organizationId, a.first, owner.membershipId, {
    certificateDays: 10,
    profile: true,
  });
  const second = await work(t, a.organizationId, a.second, owner.membershipId);
  const otherOwner = await member(t, b.organizationId, "owner");
  await work(t, b.organizationId, b.first, otherOwner.membershipId, { certificateDays: 5 });
  return {
    t,
    a,
    b,
    records,
    second,
    owner,
    otherOwner,
    admin: await member(t, a.organizationId, "admin"),
    operator: await member(t, a.organizationId, "operator", [a.first]),
    viewer: await member(t, a.organizationId, "viewer", [a.first]),
    developer: await member(t, a.organizationId, "developer", [a.first]),
    outsider: await member(t, a.organizationId, "operator"),
    stranger: await signedIn(t),
  };
}
const args = (organizationId: Id<"organizations">) => ({
  organizationId,
  monthStart: MONTH_START,
  asOf: NOW,
  contextKey,
});
function code(promise: Promise<unknown>) {
  return promise.then(
    () => "OK",
    (error: { data?: { code?: string } }) => error.data?.code ?? "ERROR",
  );
}

describe("Início do console", () => {
  it("resume o mês, as pendências e a prontidão de todas as empresas para o gestor", async () => {
    const s = await setup();
    const summary = await s.owner.client.query(api.consoleHome.summary, args(s.a.organizationId));
    expect(summary.environment).toBe("sandbox");
    expect(summary.companies).toEqual({ count: 2, truncated: false });
    expect(summary.month).toEqual({
      environment: "sandbox",
      issuances: { authorized: 2, processing: 2, rejected: 2, cancelled: 0 },
      received: 4,
      partial: false,
    });
    // The pending items and the failed imports come from `alerts`, the bell's query (#569).
    expect(summary).not.toHaveProperty("pending");
    const alerts = await s.owner.client.query(api.consoleHome.alerts, args(s.a.organizationId));
    expect(alerts.failedImports).toBe(2);
    const kinds = alerts.pending.map((item) => [item.kind, item.companyId]);
    // The certificate comes first; the month's rejected, reconciling and failed work follows.
    expect(kinds[0]).toEqual(["certificate-expiring", s.a.first]);
    expect(kinds).toEqual(
      expect.arrayContaining([
        ["issuance-rejected", s.a.first],
        ["issuance-reconciling", s.a.first],
        ["import-failed", s.a.first],
        ["issuance-rejected", s.a.second],
        ["import-failed", s.a.second],
      ]),
    );
    expect(alerts.pending).toHaveLength(7);
    expect(
      alerts.pending.find(
        (item) => item.kind === "issuance-rejected" && item.companyId === s.a.first,
      )?.recordId,
    ).toBe(s.records.rejected);
    expect(
      alerts.pending.find((item) => item.kind === "import-failed" && item.companyId === s.a.first)
        ?.recordId,
    ).toBe(s.records.importId);
    // The readiness is by task (#510); the single checklist is gone.
    expect(summary).not.toHaveProperty("readiness");
    expect(summary.tasks.issue?.complete).toBe(true);
  });

  it("lista a emissão pela operação parada, deste mês e desta organização (#1015)", async () => {
    const s = await setup();
    const kinds = async (actor: Actor, organizationId: Id<"organizations">) =>
      (await actor.client.query(api.consoleHome.alerts, args(organizationId))).pending
        .filter((item) => item.recordId === s.records.reconciling)
        .map((item) => item.kind);
    const operationId = await s.t.run(
      async (ctx) => (await ctx.db.get("issuances", s.records.reconciling))!.operationId,
    );
    const set = (state: "running" | "paused" | "retry_wait" | "reconciling") =>
      s.t.run((ctx) => ctx.db.patch("operations", operationId, { state }));
    expect(await kinds(s.operator, s.a.organizationId)).toEqual(["issuance-reconciling"]);
    await set("paused");
    expect(await kinds(s.owner, s.a.organizationId)).toEqual(["issuance-paused"]);
    expect(await kinds(s.otherOwner, s.b.organizationId)).toEqual([]);
    expect(await kinds(s.outsider, s.a.organizationId)).toEqual([]);
    expect(await kinds(s.developer, s.a.organizationId)).toEqual([]);
    for (const state of ["running", "retry_wait"] as const) {
      await set(state);
      expect(await kinds(s.owner, s.a.organizationId)).toEqual([]);
    }
    // A paused cancellation shares the workload, and its issuance is authorized: no item.
    const everything = () => s.owner.client.query(api.consoleHome.alerts, args(s.a.organizationId));
    const before = await everything();
    await s.t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db.get("operations", operationId))!;
      void [_id, _creationTime];
      await ctx.db.insert("operations", {
        ...row,
        task: { ...row.task, name: "nfse.cancel" },
        state: "paused",
      });
    });
    expect(await everything()).toEqual(before);
    // Paused again, but of an issuance of last month: the operation's date does not decide.
    await set("paused");
    await s.t.run((ctx) =>
      ctx.db.patch("issuances", s.records.reconciling, { createdAt: MONTH_START - DAY }),
    );
    expect(await kinds(s.owner, s.a.organizationId)).toEqual([]);
  });
});

describe("documentos do mês depois de uma reprojeção (#572)", () => {
  it("conta a nota pelo mês em que chegou, não pelo mês em que foi reprocessada", async () => {
    const LAST_MONTH = Date.UTC(2026, 8, 1);
    vi.setSystemTime(LAST_MONTH + 19 * DAY);
    const f = await documentsFixture();
    const imported = await f.importXml();
    const documentId = imported.file.documentId!;
    const listedAt = () =>
      f.t.run(
        async (ctx) =>
          (await ctx.db.get("fiscalDocuments", documentId as Id<"fiscalDocuments">))!.listedAt,
      );
    const arrived = await listedAt();
    expect(arrived).toBeGreaterThanOrEqual(LAST_MONTH);
    expect(arrived).toBeLessThan(MONTH_START);

    // In the next month the console asks for the document's projection again, with nothing changed.
    vi.setSystemTime(NOW);
    const owner = await actor(f.t, f.scope.organizationId, "owner");
    await owner.client.mutation(api.documents.rebuild, { ...f.queryScope, documentId });
    await settle(f);
    await f.rebuild(documentId);
    expect(await listedAt()).toBe(arrived);

    const month = async (monthStart: number, asOf: number) =>
      (
        await owner.client.query(api.consoleHome.summary, {
          organizationId: f.scope.organizationId,
          monthStart,
          asOf,
          contextKey,
        })
      ).month?.received;
    expect(await month(MONTH_START, NOW)).toBe(0);
    expect(await month(LAST_MONTH, MONTH_START - 1)).toBe(1);
  });
});

type Actor = { client: Awaited<ReturnType<typeof signedIn>>["client"] };
type Alerts = FunctionReturnType<typeof api.consoleHome.alerts>;
const refs = (items: Alerts["rest"]) =>
  items.map(({ kind, companyId, recordId, version }) => ({ kind, companyId, recordId, version }));
const mark = (
  actor: Actor,
  organizationId: Id<"organizations">,
  items: Alerts["rest"],
  seen = true,
) =>
  actor.client.mutation(api.consoleHome.setAlertsSeen, {
    organizationId,
    items: refs(items),
    seen,
  });

const tasksOf = async (actor: Actor, organizationId: Id<"organizations">) =>
  (await actor.client.query(api.consoleHome.summary, args(organizationId))).tasks;
type TaskView = {
  complete: boolean;
  steps: { key: string; state: string; companyId: string | null; reason?: string }[];
} | null;
/** Steps as `[key, state, companyId, reason]`, to read a whole task in one line. */
const steps = (task: TaskView) =>
  task?.steps.map((item) => [item.key, item.state, item.companyId, item.reason ?? null]) ?? null;

/**
 * #510: the Início computes readiness by task (import, simulated issuance, capture, integration),
 * on the server, with the same companies and roles as the rest of the summary.
 */
describe("destino depois do login", () => {
  it("abre a organização lembrada só para quem ainda é membro dela", async () => {
    const s = await setup();
    expect(await s.owner.client.query(api.organizations.landing, { remembered: "alfa" })).toEqual({
      slug: "alfa",
      manageOrganization: true,
    });
    // #758: the role goes along, so the console does not open Uso e plano for who cannot use it.
    expect(await s.viewer.client.query(api.organizations.landing, { remembered: "alfa" })).toEqual({
      slug: "alfa",
      manageOrganization: false,
    });
    // Another organization's address does not open it, nor reveal that it exists.
    expect(await s.owner.client.query(api.organizations.landing, { remembered: "beta" })).toEqual({
      slug: "alfa",
      manageOrganization: true,
    });
    expect(
      await s.stranger.client.query(api.organizations.landing, { remembered: "alfa" }),
    ).toBeNull();
  });

  it("abre a única organização e manda à lista quando há várias sem lembrança", async () => {
    const s = await setup();
    expect(await s.owner.client.query(api.organizations.landing, {})).toEqual({
      slug: "alfa",
      manageOrganization: true,
    });
    await s.t.run((ctx) =>
      ctx.db.insert("memberships", {
        organizationId: s.b.organizationId,
        authUserId: s.owner.userId,
        name: "Pessoa sintética",
        email: `${s.owner.userId}@development.invalid`,
        role: "viewer",
        state: "active",
        version: 1,
        joinedAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
    expect(await s.owner.client.query(api.organizations.landing, {})).toBeNull();
    expect(await s.owner.client.query(api.organizations.landing, { remembered: "beta" })).toEqual({
      slug: "beta",
      manageOrganization: false,
    });
    expect(await s.stranger.client.query(api.organizations.landing, {})).toBeNull();
    expect(await code(s.t.query(api.organizations.landing, {}))).toBe("UNAUTHENTICATED");
  });
});

describe("prontidão por tarefa", () => {
  it("dá a cada papel as etapas que ele pode cumprir e bloqueia as outras", async () => {
    const s = await setup();
    const a = s.a;
    // Owner and admin: both companies; the first has a document, a valid A1 and a profile.
    for (const actor of [s.owner, s.admin]) {
      const tasks = await tasksOf(actor, a.organizationId);
      expect(tasks.import?.complete).toBe(true);
      expect(steps(tasks.import)).toEqual([
        ["company", "done", a.first, null],
        ["permission", "done", null, null],
        ["document", "done", a.first, null],
      ]);
      expect(tasks.import?.demonstrationCompanyId).toBeNull();
      // Simulated sandbox issuance: no certificate step, even with companies lacking one.
      expect(steps(tasks.issue)).toEqual([
        ["company", "done", a.first, null],
        ["permission", "done", null, null],
        ["profile", "done", a.first, null],
      ]);
      expect(tasks.issue?.complete).toBe(true);
      // Without the deployment switch the capture is not offered here.
      expect(tasks.capture).toEqual({
        complete: false,
        steps: ["company", "certificate", "authorize", "start"].map((key) => ({
          key,
          state: "unavailable",
          companyId: null,
          reason: "deployment",
        })),
      });
      expect(steps(tasks.integrate)).toEqual([
        ["project", "todo", null, null],
        ["key", "blocked", null, "previous"],
      ]);
    }
    // Operator: imports and issues on its company; integrations are not its role.
    const operator = await tasksOf(s.operator, a.organizationId);
    expect(operator.import?.complete).toBe(true);
    expect(operator.issue?.complete).toBe(true);
    expect(steps(operator.integrate)).toEqual([
      ["project", "blocked", null, "role"],
      ["key", "blocked", null, "role"],
    ]);
    // Viewer: neither imports nor issues, but sees that the organization already did both.
    const viewer = await tasksOf(s.viewer, a.organizationId);
    expect(steps(viewer.import)).toEqual([
      ["company", "done", a.first, null],
      ["permission", "blocked", null, "role"],
      ["document", "done", a.first, null],
    ]);
    expect(viewer.import?.complete).toBe(true);
    expect(viewer.issue?.steps[1]).toEqual({
      key: "permission",
      state: "blocked",
      companyId: null,
      reason: "role",
    });
    expect(viewer.issue?.complete).toBe(true);
    // A viewer granted a company with nothing yet: the task is not done, nor its to do.
    const empty = await s.t.run((ctx) =>
      ctx.db.insert("companies", {
        organizationId: a.organizationId,
        cnpj: validCnpj("112223330002"),
        name: "Sem documentos",
        address,
        kind: "declared",
        declaredBy: "synthetic",
        declaredAt: NOW,
        fieldSources: { name: "declared", address: "declared" },
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
      }),
    );
    const newViewer = await member(s.t, a.organizationId, "viewer", [empty]);
    const fresh = await tasksOf(newViewer, a.organizationId);
    expect(steps(fresh.import)?.[2]).toEqual(["document", "blocked", empty, "role"]);
    expect(fresh.import?.complete).toBe(false);
    // Developer: only the integration, as in the rest of the Início.
    expect(await tasksOf(s.developer, a.organizationId)).toEqual({
      import: null,
      issue: null,
      capture: null,
      integrate: {
        complete: false,
        steps: [
          { key: "project", state: "todo", companyId: null },
          { key: "key", state: "blocked", companyId: null, reason: "previous" },
        ],
      },
    });
    // A member without companies cannot declare one: it waits for a grant.
    const outsider = await tasksOf(s.outsider, a.organizationId);
    expect(steps(outsider.import)).toEqual([
      ["company", "blocked", null, "no-company"],
      ["permission", "done", null, null],
      ["document", "blocked", null, "previous"],
    ]);
    expect(steps(outsider.issue)).toEqual([
      ["company", "blocked", null, "no-company"],
      ["permission", "done", null, null],
      ["profile", "blocked", null, "role"],
    ]);
    // Who is not a member reads nothing.
    expect(
      await code(s.stranger.client.query(api.consoleHome.summary, args(a.organizationId))),
    ).toBe("ACCESS_DENIED");
    expect(
      await code(s.otherOwner.client.query(api.consoleHome.summary, args(a.organizationId))),
    ).toBe("ACCESS_DENIED");
  });

  it("pede certificado na emissão só quando o transporte da empresa não é o simulador", async () => {
    const s = await setup();
    vi.stubEnv("FNFE_NFSE_SANDBOX_TRANSPORT", "producao-restrita");
    vi.stubEnv("FNFE_NFSE_RESTRICTED_COMPANIES", s.a.second);
    // The second company would talk to the restricted production: it lacks a certificate and
    // a profile, so the first company, simulated and ready, is still the closest one.
    const owner = await tasksOf(s.owner, s.a.organizationId);
    expect(steps(owner.issue)).toEqual([
      ["company", "done", s.a.first, null],
      ["permission", "done", null, null],
      ["profile", "done", s.a.first, null],
    ]);
    vi.stubEnv("FNFE_NFSE_RESTRICTED_COMPANIES", s.a.first);
    // Its certificate is valid and has its CNPJ: the step appears and is done.
    expect(steps((await tasksOf(s.owner, s.a.organizationId)).issue)).toEqual([
      ["company", "done", s.a.first, null],
      ["permission", "done", null, null],
      ["certificate", "done", s.a.first, null],
      ["profile", "done", s.a.first, null],
    ]);
    await s.t.run(async (ctx) => {
      const head = await ctx.db
        .query("certificateHeads")
        .withIndex("by_companyId", (q) => q.eq("companyId", s.a.first))
        .unique();
      await ctx.db.patch("certificates", head!.activeId!, { state: "revoked" });
    });
    const after = await tasksOf(s.owner, s.a.organizationId);
    expect(after.issue?.steps[2]).toMatchObject({ key: "certificate", state: "todo" });
    expect(after.issue?.complete).toBe(false);
  });

  it("dá a emissão simulada como indisponível num deployment de produção", async () => {
    const s = await setup();
    // A demonstration company, with its example imported in the sandbox.
    const demo = await s.t.run(async (ctx) => {
      const id = await ctx.db.insert("companies", {
        organizationId: s.a.organizationId,
        cnpj: "12ABC34501DE35",
        name: "Empresa de demonstração",
        address,
        kind: "demonstration",
        declaredBy: "synthetic",
        declaredAt: NOW,
        fieldSources: { name: "demonstration", address: "demonstration" },
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
      });
      await ctx.db.insert("fiscalDocuments", {
        organizationId: s.a.organizationId,
        companyId: id,
        environment: "sandbox",
        model: "55",
        fiscalKey: "demo",
        listedAt: NOW,
        completeness: 1,
        createdAt: NOW,
      });
      return id;
    });
    // A deployment whose base environment is production (the #50 validation target's profile).
    for (const [name, value] of Object.entries({
      APP_ENV: "validation",
      PRODUCT_ENV: "production",
      FNFE_PROOF_FISCAL_ENV: "production",
      EMAIL_MODE: "disabled",
      SITE_URL: "https://freecorpsnfe-validation.freecorps.workers.dev",
    }))
      vi.stubEnv(name, value);
    const tasks = await tasksOf(s.owner, s.a.organizationId);
    // Its own environment is the only one counted: the other is refused, never answered as empty.
    const month = (environment?: "sandbox" | "production") =>
      s.owner.client.query(api.consoleHome.summary, { ...args(s.a.organizationId), environment });
    expect((await month()).month).toMatchObject({ environment: "production", received: 0 });
    expect(await month("production")).toEqual(await month());
    expect(await code(month("sandbox"))).toBe("INVALID_REQUEST");
    expect(steps(tasks.issue)).toEqual([
      ["company", "unavailable", null, "deployment"],
      ["permission", "unavailable", null, "deployment"],
      ["profile", "unavailable", null, "deployment"],
    ]);
    expect(tasks.issue?.complete).toBe(false);
    // The demonstration company exists only in the sandbox: not offered, not pointed to, and
    // its sandbox document does not count; the import waits for a production document.
    expect(tasks.import?.demonstrationCompanyId).toBeNull();
    expect(steps(tasks.import)).toEqual([
      ["company", "done", s.a.first, null],
      ["permission", "done", null, null],
      ["document", "todo", s.a.first, null],
    ]);
    expect(tasks.import?.steps.some((item) => item.companyId === demo)).toBe(false);
  });

  /** One organization, one declared company, its owner and a reader of its `document` step. */
  async function singleCompany() {
    const t = platformTest();
    const { organizationId, companyId } = await t.run(async (ctx) => {
      const organizationId = await ctx.db.insert("organizations", {
        name: "Organização emissora",
        slug: "emissora",
        ownerCount: 1,
        memberCount: 1,
        createdAt: NOW,
        updatedAt: NOW,
      });
      const companyId = await ctx.db.insert("companies", {
        organizationId,
        cnpj: "11222333000181",
        name: "Emissora",
        address,
        kind: "declared",
        declaredBy: "synthetic",
        declaredAt: NOW,
        fieldSources: { name: "declared", address: "declared" },
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
      });
      return { organizationId, companyId };
    });
    const owner = await member(t, organizationId, "owner");
    const insert = (fields: {
      fiscalKey: string;
      environment: "sandbox" | "production";
      completeness: number;
      emitted?: boolean;
      listedAt?: number;
    }) =>
      t.run((ctx) =>
        ctx.db.insert("fiscalDocuments", {
          organizationId,
          companyId,
          environment: fields.environment,
          model: fields.emitted ? "nfse" : "55",
          ...(fields.emitted ? { direction: "emitted" as const } : {}),
          fiscalKey: fields.fiscalKey,
          listedAt: fields.listedAt ?? NOW,
          completeness: fields.completeness,
          createdAt: fields.listedAt ?? NOW,
        }),
      );
    const document = async () => steps((await tasksOf(owner, organizationId)).import)?.[2] ?? null;
    return { companyId, insert, document };
  }

  it("não conta como primeira importação a NFS-e emitida nem o documento de Produção", async () => {
    const { companyId, insert, document } = await singleCompany();
    // An NFS-e the platform issued this month, not yet published (`issuanceProcessing`).
    await insert({ fiscalKey: "emitida", environment: "sandbox", completeness: -1, emitted: true });
    expect(await document()).toEqual(["document", "todo", companyId, null]);
    // Published in `documents/1` (#980), this month and in an earlier one, read by the index.
    await insert({
      fiscalKey: "publicada",
      environment: "sandbox",
      completeness: 2,
      emitted: true,
    });
    await insert({
      fiscalKey: "antiga",
      environment: "sandbox",
      completeness: 2,
      emitted: true,
      listedAt: NOW - 62 * 24 * 3600_000,
    });
    expect(await document()).toEqual(["document", "todo", companyId, null]);
    // A document received in production does not import anything in the sandbox.
    await insert({ fiscalKey: "producao", environment: "production", completeness: 1 });
    expect(await document()).toEqual(["document", "todo", companyId, null]);
    // An imported one does.
    await insert({ fiscalKey: "importada", environment: "sandbox", completeness: 1 });
    expect(await document()).toEqual(["document", "done", companyId, null]);
  });
});

/**
 * #422: the Início counts what the fiscal capture received in production and lists a production
 * capture in attention, or without an answered query for 30 days (paused included), while the
 * company's release holds. Sandbox streams and withdrawn releases are not pending items.
 */
describe("captura em Produção no Início", () => {
  type Setup = Awaited<ReturnType<typeof setup>>;
  async function released(s: Setup, companyId: Id<"companies">, released = true) {
    await s.t.run(async (ctx) => {
      const base = {
        organizationId: s.a.organizationId,
        companyId,
        released,
        blocked: false,
        minIntervalHours: 1,
      };
      const eventId = await ctx.db.insert("captureReleaseEvents", {
        ...base,
        version: 1,
        kind: released ? "console_release" : "console_withdraw",
        ...(released ? { terms: CAPTURE_TERMS_VERSION } : {}),
        revokedKeys: 0,
        reason: "Liberação sintética",
        buildSha: null,
        deployment: "",
        createdAt: Date.now(),
      });
      await ctx.db.insert("captureReleases", {
        ...base,
        releasedBefore: true,
        actor: "member:synthetic",
        reason: "Liberação sintética",
        version: 1,
        updatedAt: Date.now(),
        eventId,
      });
    });
  }
  const releasedNfse = async (s: Setup, companyId: Id<"companies">) =>
    s.t.run(async (ctx) => {
      const base = {
        organizationId: s.a.organizationId,
        companyId,
        released: true,
        blocked: false,
        minIntervalHours: 1,
        version: 1,
        reason: "Liberação sintética",
      };
      const eventId = await ctx.db.insert("nfseCaptureReleaseEvents", {
        ...base,
        kind: "console_release",
        previous: null,
        buildSha: null,
        deployment: "",
        createdAt: Date.now(),
      });
      await ctx.db.insert("nfseCaptureReleases", {
        ...base,
        releasedBefore: true,
        actor: "member:synthetic",
        updatedAt: Date.now(),
        eventId,
      });
    });
  const stream = (
    s: Setup,
    companyId: Id<"companies">,
    fields: {
      environment?: "sandbox" | "production";
      service?: "nfe-distribution" | "nfse-distribution";
      state: "active" | "paused" | "attention";
      code?: string;
      lastSuccessAt?: number;
    },
  ) =>
    s.t.run(async (ctx) => {
      const project = (await ctx.db
        .query("projects")
        .withIndex("by_organizationId", (q) => q.eq("organizationId", s.a.organizationId))
        .first())!;
      return ctx.db.insert("captureStreams", {
        organizationId: s.a.organizationId,
        projectId: project._id,
        companyId,
        environment: fields.environment ?? "production",
        identity: "11222333000181",
        service: fields.service ?? "nfe-distribution",
        state: fields.state,
        ...(fields.code ? { code: fields.code } : {}),
        version: 3,
        checkpoint: "000000000000001",
        mode: "distNSU",
        nextAllowedAt: 0,
        ...(fields.lastSuccessAt !== undefined ? { lastSuccessAt: fields.lastSuccessAt } : {}),
        lastAttemptAt: NOW - 2 * DAY,
        received: 1,
        createdAt: NOW - 90 * DAY,
      });
    });
  const captured = (s: Setup, companyId: Id<"companies">) =>
    s.t.run(async (ctx) => {
      for (const [fiscalKey, listedAt] of [
        ["p1", NOW - DAY],
        ["p2", NOW - 2 * DAY],
        ["p3", MONTH_START - DAY],
      ] as const)
        await ctx.db.insert("fiscalDocuments", {
          organizationId: s.a.organizationId,
          companyId,
          environment: "production",
          model: "55",
          fiscalKey,
          listedAt,
          completeness: 1,
          createdAt: listedAt,
        });
    });
  /** The month in production with these documents and no invoice. */
  const production = (received: number) => ({
    environment: "production",
    issuances: { authorized: 0, processing: 0, rejected: 0, cancelled: 0 },
    received,
    partial: false,
  });
  const productionOf = async (
    actor: { client: Setup["owner"]["client"] },
    id: Id<"organizations">,
  ) =>
    (
      await actor.client.query(api.consoleHome.summary, {
        ...args(id),
        environment: "production",
      })
    ).month;
  const pending = (alerts: { pending: { kind: string; companyId: string }[] }) =>
    alerts.pending.filter((item) => item.kind.startsWith("capture"));
  const alertsOf = (
    actor: { client: Setup["owner"]["client"] },
    organizationId: Id<"organizations">,
  ) => actor.client.query(api.consoleHome.alerts, args(organizationId));

  it("outra parada da captura, outro certificado e outra falha além do limite voltam", async () => {
    vi.stubEnv("FNFE_CAPTURE_NFSE_FISCAL", "enabled");
    const s = await setup();
    const id = s.a.organizationId;
    await releasedNfse(s, s.a.first);
    const capture = await stream(s, s.a.first, {
      service: "nfse-distribution",
      state: "attention",
      code: "QUOTA_EXCEEDED",
      lastSuccessAt: NOW - DAY,
    });
    // Ten newer batches with a refused file fill the company's limit before the failed operations.
    const batches = await s.t.run(async (ctx) => {
      const { _id, _creationTime, ...batch } = (await ctx.db.get("imports", s.records.importId))!;
      const {
        _id: _f,
        _creationTime: _c,
        ...file
      } = (await ctx.db
        .query("importFiles")
        .withIndex("by_importId", (q) => q.eq("importId", s.records.importId))
        .first())!;
      const ids: Id<"imports">[] = [];
      for (let n = 0; n < 10; n++) {
        const importId = await ctx.db.insert("imports", {
          ...batch,
          key: `lote-${n}`,
          marksRefusals: "company",
        });
        await ctx.db.insert("importFiles", {
          ...file,
          importId,
          companyId: s.a.first,
          environment: "sandbox",
          operationId: undefined,
          refused: true,
          refusedAt: NOW - DAY,
        });
        ids.push(importId);
      }
      return ids;
    });
    await mark(
      s.owner,
      id,
      await alertsOf(s.owner, id).then((all) => [...all.pending, ...all.rest]),
    );
    expect((await alertsOf(s.owner, id)).total).toBe(0);
    await s.t.run(async (ctx) => {
      // The stop came before the request: the date of the last attempt is the same.
      const row = (await ctx.db.get("captureStreams", capture))!;
      await ctx.db.patch("captureStreams", capture, { version: row.version + 1 });
      const head = (await ctx.db
        .query("certificateHeads")
        .filter((q) => q.eq(q.field("companyId"), s.a.first))
        .first())!;
      const { _id, _creationTime, ...old } = (await ctx.db.get("certificates", head.activeId!))!;
      const activeId = await ctx.db.insert("certificates", {
        ...old,
        version: old.version + 1,
        metadata: { ...old.metadata!, notAfter: NOW + 5 * DAY },
      });
      await ctx.db.patch("certificateHeads", head._id, { activeId });
      // Another file of a listed batch fails.
      const failed = (await ctx.db
        .query("importFiles")
        .withIndex("by_importId", (q) => q.eq("importId", s.records.importId))
        .first())!;
      const {
        _id: _o,
        _creationTime: _t,
        ...operation
      } = (await ctx.db.get("operations", failed.operationId!))!;
      const { _id: _f, _creationTime: _c, ...file } = failed;
      await ctx.db.insert("importFiles", {
        ...file,
        importId: batches[0]!,
        position: 1,
        operationId: await ctx.db.insert("operations", { ...operation, updatedAt: NOW + DAY }),
      });
    });
    const { pending, total } = await alertsOf(s.owner, id);
    expect(total).toBe(3);
    expect(new Set(pending.map((one) => [one.kind, one.recordId].join(":")))).toEqual(
      new Set([
        `capture-attention:${capture}`,
        "certificate-expiring:",
        `import-failed:${batches[0]}`,
      ]),
    );
    // Past the limit, a seen batch that fails again takes the place of the oldest problem: by a
    // refused file of the oldest batch, and by the stopped operation of a batch without refusals.
    await mark(s.owner, id, pending);
    const oldest = await s.t.run(async (ctx) => {
      const files = await ctx.db
        .query("importFiles")
        .withIndex("by_importId", (q) => q.eq("importId", s.records.importId))
        .collect();
      await ctx.db.patch("operations", files[0]!.operationId!, { updatedAt: NOW + 2 * DAY });
      const { _id, _creationTime, ...batch } = (await ctx.db.get("imports", batches[0]!))!;
      const refused = (await ctx.db
        .query("importFiles")
        .withIndex("by_importId", (q) => q.eq("importId", batches[1]!))
        .first())!;
      const { _id: _f, _creationTime: _c, ...file } = refused;
      for (let n = 10; n < 20; n++) {
        const importId = await ctx.db.insert("imports", { ...batch, key: `lote-${n}` });
        await ctx.db.insert("importFiles", { ...file, importId });
      }
      await ctx.db.patch("importFiles", refused._id, { refusedAt: NOW + 2 * DAY });
      return batches[1]!;
    });
    const again = await alertsOf(s.owner, id);
    const listed = [...again.pending, ...again.rest].map((one) => one.recordId);
    expect(listed).toEqual(expect.arrayContaining([oldest, s.records.importId]));
  });

  it("lista a captura de NFS-e em atenção pela liberação dela, sem o aviso de 30 dias da NF-e", async () => {
    vi.stubEnv("FNFE_CAPTURE_NFSE_FISCAL", "enabled");
    const s = await setup();
    const service = "nfse-distribution" as const;
    const attention = await stream(s, s.a.first, {
      service,
      state: "attention",
      code: "NSU_GAP",
      lastSuccessAt: NOW - 3 * DAY,
    });
    await stream(s, s.a.second, { service, state: "active", lastSuccessAt: NOW - 31 * DAY });
    // Not released: its production is not read.
    expect(pending(await alertsOf(s.owner, s.a.organizationId))).toEqual([]);
    await releasedNfse(s, s.a.first);
    await releasedNfse(s, s.a.second);
    expect(pending(await alertsOf(s.owner, s.a.organizationId))).toEqual([
      expect.objectContaining({
        kind: "capture-attention",
        companyId: s.a.first,
        recordId: attention,
        service,
        code: "NSU_GAP",
      }),
    ]);
  });

  it("conta os documentos de Produção e lista a captura em atenção e a parada há 30 dias", async () => {
    vi.stubEnv("FNFE_CAPTURE_FISCAL", "enabled");
    const s = await setup();
    await released(s, s.a.first);
    await released(s, s.a.second);
    await captured(s, s.a.first);
    const attention = await stream(s, s.a.first, {
      state: "attention",
      code: "SOURCE_CONSUMPTION_BLOCKED",
      lastSuccessAt: NOW - 3 * DAY,
    });
    const quiet = await stream(s, s.a.second, {
      state: "paused",
      code: "PAUSED_BY_USER",
      lastSuccessAt: NOW - 31 * DAY,
    });
    // A sandbox stream in attention is not a pending item of the Início.
    await stream(s, s.a.second, { environment: "sandbox", state: "attention" });
    const summary = await s.owner.client.query(api.consoleHome.summary, args(s.a.organizationId));
    expect(summary.month).toMatchObject({ environment: "sandbox", received: 4 });
    expect(await productionOf(s.owner, s.a.organizationId)).toEqual(production(2));
    const alerts = await alertsOf(s.owner, s.a.organizationId);
    expect(pending(alerts)).toEqual([
      expect.objectContaining({
        kind: "capture-attention",
        companyId: s.a.first,
        recordId: attention,
        at: NOW - 2 * DAY,
        // The reason, so the Início says it (#432).
        code: "SOURCE_CONSUMPTION_BLOCKED",
        // Who resumes it (#607): here the console.
        origin: { kind: "console", integration: null },
      }),
      expect.objectContaining({
        kind: "capture-quiet",
        companyId: s.a.second,
        recordId: quiet,
        at: NOW - 31 * DAY,
      }),
    ]);
    // Certificates and captures come before the month's issuances and imports.
    expect(alerts.pending.slice(0, 3).map((item) => item.kind)).toEqual([
      "certificate-expiring",
      "capture-attention",
      "capture-quiet",
    ]);
    // 29 days is not yet a pending item.
    await s.t.run((ctx) =>
      ctx.db.patch("captureStreams", quiet, { lastSuccessAt: NOW - 29 * DAY }),
    );
    expect(pending(await alertsOf(s.owner, s.a.organizationId))).toHaveLength(1);
  });

  it("avisa que a captura espera o aceite dos novos termos do fim do prazo até o aceite (#1188)", async () => {
    vi.stubEnv("FNFE_CAPTURE_FISCAL", "enabled");
    vi.stubEnv("FNFE_CAPTURE_NFSE_FISCAL", "enabled");
    const deadline = termsStanding(null)!.deadline;
    vi.setSystemTime(deadline);
    const s = await setup();
    // Only the hosted profile has the production capture of the site, with its terms and its stop.
    stub(site);
    await released(s, s.a.first);
    await released(s, s.a.second);
    // The second company accepted the current terms; the first holds an older version.
    await s.t.run(async (ctx) => {
      const event = (await ctx.db
        .query("captureReleaseEvents")
        .withIndex("by_companyId_and_version", (q) => q.eq("companyId", s.a.first))
        .unique())!;
      await ctx.db.patch("captureReleaseEvents", event._id, { terms: "captura-fiscal-2026-01-01" });
    });
    const waiting = await stream(s, s.a.first, { state: "active", lastSuccessAt: deadline - DAY });
    await stream(s, s.a.second, { state: "active", lastSuccessAt: deadline - DAY });
    // The NFS-e capture has its own terms, without a deadline to accept again (ADR 0018, §6).
    await releasedNfse(s, s.a.first);
    await stream(s, s.a.first, {
      service: "nfse-distribution",
      state: "active",
      lastSuccessAt: deadline - DAY,
    });
    const at = async (asOf: number, actor: { client: Setup["owner"]["client"] } = s.owner) =>
      pending(
        await actor.client.query(api.consoleHome.alerts, {
          ...args(s.a.organizationId),
          monthStart: deadline - 20 * DAY,
          asOf,
        }),
      );
    const item = {
      kind: "capture-terms",
      companyId: s.a.first,
      companyName: "Primeira alfa",
      recordId: waiting,
      at: deadline,
      version: deadline,
    };
    // The situation, with the running operation, is read only past the deadline (#1015).
    using ledger = transactionLedger(s.t);
    expect(await at(deadline - 1)).toEqual([]);
    const situationRead = () => ledger.transactions.some((tx) => touches(tx, "captureFiscalHalts"));
    await ledger.flush();
    expect(situationRead()).toBe(false);
    expect(await at(deadline)).toEqual([item]);
    await ledger.finish();
    expect(situationRead()).toBe(true);
    // Who reads the company sees it; the developer and the member without the company do not.
    expect(await at(deadline, s.viewer)).toEqual([item]);
    expect(await at(deadline, s.developer)).toEqual([]);
    expect(await at(deadline, s.outsider)).toEqual([]);
    const patch = (fields: { state?: "active" | "paused"; lastSuccessAt?: number }) =>
      s.t.run((ctx) => ctx.db.patch("captureStreams", waiting, fields));
    // After 30 days without a query, the reason stays instead of the generic notice.
    await patch({ lastSuccessAt: deadline - 31 * DAY });
    expect(await at(deadline)).toEqual([item]);
    await patch({ lastSuccessAt: deadline - DAY });
    // Paused by a person, the terms are not what stops it.
    await patch({ state: "paused" });
    expect(await at(deadline)).toEqual([]);
    await patch({ state: "active" });
    // Nor during the Freecorps general stop, which asks nothing of the customer (#424).
    const halt = (halted: boolean, version: number) =>
      s.t.run((ctx) =>
        ctx.db.insert("captureFiscalHalts", {
          version,
          kind: halted ? "halt" : "resume",
          halted,
          operator: "synthetic",
          reason: "Parada sintética",
          runId: "1",
          runAttempt: 1,
          buildSha: null,
          deployment: "",
          createdAt: Date.now(),
        }),
      );
    await halt(true, 1);
    expect(await at(deadline)).toEqual([]);
    await halt(false, 2);
    expect(await at(deadline)).toEqual([item]);
    await s.owner.client.mutation(api.captureRelease.acceptTerms, {
      organizationId: s.a.organizationId,
      companyId: s.a.first,
      terms: CAPTURE_TERMS_VERSION,
    });
    expect(await at(deadline)).toEqual([]);
  });

  it("só para quem lê a empresa: o concedido vê a sua, o developer e o membro sem empresa não", async () => {
    vi.stubEnv("FNFE_CAPTURE_FISCAL", "enabled");
    const s = await setup();
    await released(s, s.a.first);
    await released(s, s.a.second);
    await captured(s, s.a.first);
    await stream(s, s.a.second, { state: "attention", code: "CAPTURE_FISCAL_DENIED" });
    for (const actor of [s.operator, s.viewer]) {
      // Granted only the first company: its documents, not the other's attention.
      expect(await productionOf(actor, s.a.organizationId)).toEqual(production(2));
      expect(pending(await alertsOf(actor, s.a.organizationId))).toEqual([]);
    }
    expect(await productionOf(s.outsider, s.a.organizationId)).toEqual(production(0));
    expect(await productionOf(s.developer, s.a.organizationId)).toBeNull();
    expect(await alertsOf(s.developer, s.a.organizationId)).toMatchObject({ pending: [] });
    expect(pending(await alertsOf(s.outsider, s.a.organizationId))).toEqual([]);
    // Another organization sees none of it.
    expect(await productionOf(s.otherOwner, s.b.organizationId)).toEqual(production(0));
    expect(await code(productionOf(s.otherOwner, s.a.organizationId))).toBe("ACCESS_DENIED");
    expect(pending(await alertsOf(s.otherOwner, s.b.organizationId))).toEqual([]);
  });

  it("retirada a liberação, os documentos continuam contados e a captura sai das pendências", async () => {
    vi.stubEnv("FNFE_CAPTURE_FISCAL", "enabled");
    const s = await setup();
    await released(s, s.a.first, false);
    await captured(s, s.a.first);
    await stream(s, s.a.first, {
      state: "paused",
      code: "CAPTURE_RELEASE_WITHDRAWN",
      lastSuccessAt: NOW - 40 * DAY,
    });
    expect(await productionOf(s.owner, s.a.organizationId)).toEqual(production(2));
    expect(pending(await alertsOf(s.owner, s.a.organizationId))).toEqual([]);
    // Without the deployment switch every release reads as withdrawn: nothing pending either.
    vi.stubEnv("FNFE_CAPTURE_FISCAL", undefined);
    await released(s, s.a.second);
    await stream(s, s.a.second, { state: "attention", code: "SOURCE_CONSUMPTION_BLOCKED" });
    expect(pending(await alertsOf(s.owner, s.a.organizationId))).toEqual([]);
  });

  it("tarefa de captura: autorizar e iniciar são etapas distintas, por papel e por empresa", async () => {
    vi.stubEnv("FNFE_CAPTURE_FISCAL", "enabled");
    const s = await setup();
    const first = s.a.first;
    // The first company has its own valid A1; nothing released yet.
    expect(steps((await tasksOf(s.owner, s.a.organizationId)).capture)).toEqual([
      ["company", "done", first, null],
      ["certificate", "done", first, null],
      ["authorize", "todo", first, null],
      ["start", "blocked", first, "previous"],
    ]);
    // Authorizing is the owner's or admin's; starting, also the operator's; the viewer neither.
    expect(steps((await tasksOf(s.operator, s.a.organizationId)).capture)?.slice(2)).toEqual([
      ["authorize", "blocked", first, "role"],
      ["start", "blocked", first, "previous"],
    ]);
    expect(steps((await tasksOf(s.viewer, s.a.organizationId)).capture)?.slice(2)).toEqual([
      ["authorize", "blocked", first, "role"],
      ["start", "blocked", first, "role"],
    ]);
    await released(s, first);
    // Without a plan that includes Produção, starting is refused: the step says so, also to who
    // would start it, and never to a role that would not.
    for (const [person, reason] of [
      [s.admin, "plan"],
      [s.operator, "plan"],
      [s.viewer, "role"],
    ] as const)
      expect(steps((await tasksOf(person, s.a.organizationId)).capture)?.slice(2)).toEqual([
        ["authorize", "done", first, null],
        ["start", "blocked", first, reason],
      ]);
    await capturePlan(s.t, s.a.organizationId);
    expect(steps((await tasksOf(s.admin, s.a.organizationId)).capture)?.slice(2)).toEqual([
      ["authorize", "done", first, null],
      ["start", "todo", first, null],
    ]);
    // A paused stream has not started; an active one completes the task.
    const id = await stream(s, first, { state: "paused", code: "PAUSED_BY_USER" });
    expect((await tasksOf(s.owner, s.a.organizationId)).capture?.complete).toBe(false);
    await s.t.run((ctx) => ctx.db.patch("captureStreams", id, { state: "active" }));
    const done = await tasksOf(s.owner, s.a.organizationId);
    expect(done.capture?.complete).toBe(true);
    const granted = await member(s.t, s.a.organizationId, "operator", [s.a.second]);
    const onlyFirst = await member(s.t, s.a.organizationId, "operator", [first]);
    // An integration's paused capture: the console refuses to resume it, so nobody is asked to,
    // and whoever reaches another company is pointed to it.
    await s.t.run(async (ctx) => {
      const { projectId } = (await ctx.db.get("captureStreams", id))!;
      await ctx.db.patch("projects", projectId, { kind: undefined });
      await ctx.db.patch("captureStreams", id, { state: "paused" });
    });
    expect(steps((await tasksOf(onlyFirst, s.a.organizationId)).capture)?.[3]).toEqual([
      "start",
      "blocked",
      first,
      "integration",
    ]);
    expect(steps((await tasksOf(s.owner, s.a.organizationId)).capture)?.[1]).toEqual([
      "certificate",
      "todo",
      s.a.second,
      null,
    ]);
    await s.t.run((ctx) => ctx.db.patch("captureStreams", id, { state: "active" }));
    // A member granted only another company never sees this stream.
    expect(steps((await tasksOf(granted, s.a.organizationId)).capture)).toEqual([
      ["company", "done", s.a.second, null],
      ["certificate", "blocked", s.a.second, "role"],
      ["authorize", "blocked", s.a.second, "role"],
      ["start", "blocked", s.a.second, "previous"],
    ]);
    expect((await tasksOf(s.developer, s.a.organizationId)).capture).toBeNull();
    // The deployment switch off: the release reads as withdrawn and the task is unavailable.
    vi.stubEnv("FNFE_CAPTURE_FISCAL", undefined);
    const off = await tasksOf(s.owner, s.a.organizationId);
    expect(off.capture?.complete).toBe(false);
    expect(off.capture?.steps.every((item) => item.state === "unavailable")).toBe(true);
    expect(off.capture?.steps[0]?.reason).toBe("deployment");
  });

  it("tarefa de captura: a empresa bloqueada pela Freecorps não se autoriza nem é preferida", async () => {
    vi.stubEnv("FNFE_CAPTURE_FISCAL", "enabled");
    const s = await setup();
    // Freecorps blocks a company before any release.
    const block = (companyId: Id<"companies">) =>
      s.t.run(async (ctx) => {
        const base = {
          organizationId: s.a.organizationId,
          companyId,
          released: false,
          blocked: true,
          minIntervalHours: 1,
          reason: "Bloqueio sintético",
        };
        const eventId = await ctx.db.insert("captureReleaseEvents", {
          ...base,
          version: 1,
          kind: "emergency_withdraw",
          revokedKeys: 0,
          buildSha: null,
          deployment: "",
          createdAt: NOW,
        });
        await ctx.db.insert("captureReleases", {
          ...base,
          releasedBefore: false,
          actor: "operator:freecorps",
          version: 1,
          updatedAt: NOW,
          eventId,
        });
      });
    await block(s.a.first);
    // Only the first company: authorizing is blocked for everyone, owner included.
    const onlyFirst = await member(s.t, s.a.organizationId, "operator", [s.a.first]);
    expect(steps((await tasksOf(onlyFirst, s.a.organizationId)).capture)?.[2]).toEqual([
      "authorize",
      "blocked",
      s.a.first,
      "freecorps",
    ]);
    // The owner is pointed to the second company, which can still be released.
    expect(steps((await tasksOf(s.owner, s.a.organizationId)).capture)).toEqual([
      ["company", "done", s.a.second, null],
      ["certificate", "todo", s.a.second, null],
      ["authorize", "blocked", s.a.second, "previous"],
      ["start", "blocked", s.a.second, "previous"],
    ]);
    // Both blocked: the owner, too, cannot authorize, and nothing after it is to do.
    await block(s.a.second);
    expect(steps((await tasksOf(s.owner, s.a.organizationId)).capture)).toEqual([
      ["company", "done", s.a.first, null],
      ["certificate", "done", s.a.first, null],
      ["authorize", "blocked", s.a.first, "freecorps"],
      ["start", "blocked", s.a.first, "previous"],
    ]);
  });
});

/**
 * #1011: the key step follows the rule a REST call meets (`keyReachesCompany`), not the stored
 * fields: a key without a current company grant does not count, and a new key is seen after any
 * number of old ones. Every change goes through the console's own mutations, there and back.
 */
describe("chave da tarefa de integração", () => {
  it("só conta a chave que a REST aceitaria, e volta a contar depois de conceder e criar outra", async () => {
    const s = await setup();
    const organizationId = s.a.organizationId;
    const keyStep = async () =>
      (await tasksOf(s.owner, organizationId)).integrate?.steps.find((item) => item.key === "key")
        ?.state;
    const { projectId } = await s.owner.client.mutation(api.projects.create, {
      organizationId,
      name: "Integração sintética",
      externalReference: "erp",
    });
    const project = { organizationId, projectId };
    const grant = (expectedVersion: number) =>
      s.owner.client.mutation(api.projects.grantCompany, {
        ...project,
        companyId: s.a.first,
        scopes: ["documents:read"],
        environments: ["sandbox"],
        expectedVersion,
      });
    const createKey = () =>
      s.owner.client.action(api.keys.create, {
        ...project,
        name: "Chave sintética",
        scopes: ["documents:read"],
        environment: "sandbox",
        companyIds: [s.a.first],
        expiresAt: NOW + 30 * DAY,
      });
    await grant(0);
    expect(await keyStep()).toBe("todo");
    await createKey();
    expect(await keyStep()).toBe("done");

    // Case A: the grant revoked, the key reaches no company.
    await s.owner.client.mutation(api.projects.revokeCompany, {
      ...project,
      companyId: s.a.first,
      expectedVersion: 1,
    });
    expect(await keyStep()).toBe("todo");
    // Granted again, the old key stays off (new grant epoch); a new key turns the step done.
    await grant(2);
    expect(await keyStep()).toBe("todo");
    const second = await createKey();
    expect(await keyStep()).toBe("done");
    // The key revoked, and the expiry seen from the client clock.
    await s.owner.client.mutation(api.keys.revoke, { ...project, keyId: second.keyId });
    expect(await keyStep()).toBe("todo");
    await createKey();
    expect(await keyStep()).toBe("done");
    // Expired by the client clock, the key no longer counts.
    const late = NOW + 31 * DAY;
    const lateTasks = await s.owner.client.query(api.consoleHome.summary, {
      ...args(organizationId),
      monthStart: late - DAY,
      asOf: late,
    });
    expect(lateTasks.tasks.integrate?.steps.find((item) => item.key === "key")?.state).toBe("todo");
    // A project disabled and enabled again leaves its keys off (new project epoch).
    await s.owner.client.mutation(api.projects.update, {
      ...project,
      name: "Integração sintética",
      state: "disabled",
      expectedVersion: 1,
    });
    expect(steps((await tasksOf(s.owner, organizationId)).integrate)).toEqual([
      ["project", "todo", null, null],
      ["key", "blocked", null, "previous"],
    ]);
    await s.owner.client.mutation(api.projects.update, {
      ...project,
      name: "Integração sintética",
      state: "active",
      expectedVersion: 2,
    });
    expect(await keyStep()).toBe("todo");
  });

  it("vê a chave válida criada depois de mais de 20 chaves vencidas ou revogadas", async () => {
    const s = await setup();
    const organizationId = s.a.organizationId;
    const { projectId } = await s.owner.client.mutation(api.projects.create, {
      organizationId,
      name: "Integração sintética",
      externalReference: "erp",
    });
    const project = { organizationId, projectId };
    await s.owner.client.mutation(api.projects.grantCompany, {
      ...project,
      companyId: s.a.first,
      scopes: ["documents:read"],
      environments: ["sandbox"],
      expectedVersion: 0,
    });
    // Case B: 25 old keys of the project, half expired and half revoked, never deleted.
    await s.t.run(async (ctx) => {
      const grant = await ctx.db
        .query("projectCompanies")
        .withIndex("by_projectId_and_companyId", (q) =>
          q.eq("projectId", projectId).eq("companyId", s.a.first),
        )
        .unique();
      for (let index = 0; index < 25; index++)
        await ctx.db.insert("apiKeys", {
          organizationId,
          projectId,
          projectEpoch: 0,
          name: `Antiga ${index}`,
          keyHash: `synthetic-${index}`,
          prefix: "fnfe_synthet",
          scopes: ["documents:read"],
          environment: "sandbox",
          companyIds: [s.a.first],
          grantEpochs: [grant!.accessEpoch],
          expiresAt: index % 2 ? NOW - DAY : NOW + DAY,
          revokedAt: index % 2 ? null : NOW - DAY,
          rotatedAt: null,
          createdAt: NOW - 2 * DAY,
          creatorMembershipId: s.owner.membershipId,
        });
    });
    const keyStep = async () =>
      (await tasksOf(s.owner, organizationId)).integrate?.steps.find((item) => item.key === "key")
        ?.state;
    expect(await keyStep()).toBe("todo");
    await s.owner.client.action(api.keys.create, {
      ...project,
      name: "Nova",
      scopes: ["documents:read"],
      environment: "sandbox",
      companyIds: [s.a.first],
      expiresAt: NOW + 30 * DAY,
    });
    expect(await keyStep()).toBe("done");
    // Another organization's owner, with its own Início, does not see this project's key.
    expect(
      (await tasksOf(s.otherOwner, s.b.organizationId)).integrate?.steps.map((item) => item.state),
    ).toEqual(["todo", "blocked"]);
  });

  it("vê o projeto ativo criado depois de mais de 20 projetos desativados", async () => {
    const s = await setup();
    const organizationId = s.a.organizationId;
    const { projectId } = await s.t.run(async (ctx) => {
      const project = (index: number, state: "active" | "disabled") =>
        ctx.db.insert("projects", {
          organizationId,
          name: `Projeto ${index}`,
          externalReference: `projeto-${index}`,
          state,
          version: 1,
          accessEpoch: 0,
          creatorMembershipId: s.owner.membershipId,
          creatorEpoch: 0,
          createdAt: NOW,
        });
      for (let index = 0; index < 25; index++) await project(index, "disabled");
      return { projectId: await project(25, "active") };
    });
    await s.owner.client.mutation(api.projects.grantCompany, {
      organizationId,
      projectId,
      companyId: s.a.first,
      scopes: ["documents:read"],
      environments: ["sandbox"],
      expectedVersion: 0,
    });
    await s.owner.client.action(api.keys.create, {
      organizationId,
      projectId,
      name: "Chave sintética",
      scopes: ["documents:read"],
      environment: "sandbox",
      companyIds: [s.a.first],
      expiresAt: NOW + 30 * DAY,
    });
    expect((await tasksOf(s.owner, organizationId)).integrate?.complete).toBe(true);
  });
});

describe("empresa arquivada no Início (#1040)", () => {
  it("dez concessões arquivadas não escondem as ativas, e nada delas entra no resumo", async () => {
    const t = platformTest();
    const org = await organization(t, "arquivadas");
    const { archived, worked } = await t.run(async (ctx) => {
      const { _id, _creationTime, ...base } = (await ctx.db.get("companies", org.first))!;
      const archived: Id<"companies">[] = [];
      for (let i = 0; i < 11; i++)
        archived.push(
          await ctx.db.insert("companies", {
            ...base,
            name: `Antiga ${i}`,
            cnpj: validCnpj(`3344455500${String(i).padStart(2, "0")}`),
          }),
        );
      return { archived, worked: archived[0]! };
    });
    const grants = [...archived, org.first, org.second];
    const people = {
      owner: await member(t, org.organizationId, "owner"),
      admin: await member(t, org.organizationId, "admin"),
      operator: await member(t, org.organizationId, "operator", grants),
      viewer: await member(t, org.organizationId, "viewer", grants),
      developer: await member(t, org.organizationId, "developer", grants),
    };
    await work(t, org.organizationId, worked, people.owner.membershipId, { certificateDays: 5 });
    const args = {
      organizationId: org.organizationId,
      monthStart: MONTH_START,
      asOf: NOW,
      contextKey,
    };
    // Before: the first ten are the ones about to be archived, and their work shows.
    const before = await people.viewer.client.query(api.consoleHome.alerts, args);
    expect(before.pending.map((item) => item.companyId)).toContain(worked);

    await t.run(async (ctx) => {
      for (const id of archived) await ctx.db.patch("companies", id, { archivedAt: NOW });
    });
    for (const [role, { client }] of Object.entries(people)) {
      const summary = await client.query(api.consoleHome.summary, args);
      expect(summary.companies, role).toEqual({ count: 2, truncated: false });
      if (role !== "developer")
        expect(summary.month, role).toMatchObject({
          issuances: { authorized: 0, processing: 0, rejected: 0, cancelled: 0 },
          received: 0,
          partial: false,
        });
      expect(await client.query(api.consoleHome.alerts, args), role).toEqual({
        pending: [],
        total: 0,
        rest: [],
        seen: [],
        seenRest: [],
        seenTotal: 0,
        failedImports: 0,
        partial: false,
      });
    }
    // Another organization's archived companies change nothing here, nor the reverse.
    const other = await organization(t, "vizinha");
    const neighbour = await member(t, other.organizationId, "owner");
    expect(
      (
        await neighbour.client.query(api.consoleHome.summary, {
          ...args,
          organizationId: other.organizationId,
        })
      ).companies,
    ).toEqual({ count: 2, truncated: false });
  });
});

/**
 * #1356: "Tudo em dia" only when what it promises was checked, and the month counted from its newest
 * records. What needs a person comes from its own index, however many good records came after it.
 */
describe("recortes do Início (#1356)", () => {
  type Setup = Awaited<ReturnType<typeof setup>>;
  const alertsOf = (actor: Actor, organizationId: Id<"organizations">) =>
    actor.client.query(api.consoleHome.alerts, args(organizationId));
  const monthOf = async (
    actor: Actor,
    organizationId: Id<"organizations">,
    environment?: "sandbox" | "production",
  ) =>
    (await actor.client.query(api.consoleHome.summary, { ...args(organizationId), environment }))
      .month!;
  /** The scope of the console's project, as `work` created it. */
  const scopeOf = (s: Setup, companyId: Id<"companies">) =>
    s.t.run(async (ctx) => {
      const project = (await ctx.db
        .query("projects")
        .withIndex("by_organizationId", (q) => q.eq("organizationId", s.a.organizationId))
        .first())!;
      return { organizationId: s.a.organizationId, projectId: project._id, companyId };
    });
  /** The company's real issuance, released, or withdrawn after it (ADR 0013). */
  async function issuer(s: Setup, companyId: Id<"companies">, production = true) {
    vi.stubEnv("FNFE_ISSUANCE_FISCAL", "enabled");
    await s.t.run((ctx) =>
      ctx.db.insert("issuanceGates", {
        organizationId: s.a.organizationId,
        companyId,
        production,
        releasedBefore: true,
        actor: "member:synthetic",
        reason: "Liberação sintética",
        version: 1,
        updatedAt: NOW,
      }),
    );
  }
  async function issuances(
    s: Setup,
    companyId: Id<"companies">,
    environment: "sandbox" | "production",
    state: "authorized" | "rejected" | "processing",
    dates: number[],
    operationState: "succeeded" | "reconciling" | "paused" = "succeeded",
  ) {
    const scope = { ...(await scopeOf(s, companyId)), environment };
    return s.t.run(async (ctx) => {
      const { _id, _creationTime, ...operation } = (await ctx.db.get(
        "operations",
        (await ctx.db.get("issuances", s.records.reconciling))!.operationId,
      ))!;
      void [_id, _creationTime];
      const ids: Id<"issuances">[] = [];
      for (const [n, createdAt] of dates.entries())
        ids.push(
          await ctx.db.insert("issuances", {
            ...scope,
            operationId: await ctx.db.insert("operations", {
              ...operation,
              ...scope,
              state: operationState,
            }),
            state,
            transport: environment === "production" ? "producao" : "simulated",
            target: "sefin-nacional",
            series: "1",
            number: 1000 + n,
            dpsId: `DPS${String(1000 + n).padStart(42, "0")}`,
            snapshot: SNAPSHOT,
            snapshotSha256: "synthetic",
            submissions: 1,
            version: 1,
            createdAt,
            updatedAt: createdAt,
          }),
        );
      return ids;
    });
  }
  /** Batches of one file each, all processed without a problem, newer than the ones of `work`. */
  async function goodBatches(
    s: Setup,
    companyId: Id<"companies">,
    count: number,
    marksRefusals: Doc<"imports">["marksRefusals"] = true,
  ) {
    const scope = { ...(await scopeOf(s, companyId)), environment: "sandbox" as const };
    await s.t.run(async (ctx) => {
      const { _id, _creationTime, ...operation } = (await ctx.db.get(
        "operations",
        (await ctx.db.get("issuances", s.records.reconciling))!.operationId,
      ))!;
      void [_id, _creationTime];
      for (let n = 0; n < count; n++) {
        const importId = await ctx.db.insert("imports", {
          ...scope,
          key: `good-${n}`,
          requestHash: "synthetic",
          marksRefusals,
          createdAt: NOW - 60_000 + n,
        });
        await ctx.db.insert("importFiles", {
          importId,
          position: 0,
          ...(marksRefusals === "company" ? { companyId, environment: "sandbox" as const } : {}),
          name: "nota.xml",
          size: 10,
          sha256: "synthetic",
          state: "accepted",
          expiresAt: NOW + DAY,
          operationId: await ctx.db.insert("operations", {
            ...operation,
            ...scope,
            task: { ...operation.task, name: "documents.import", workload: "import" },
            state: "succeeded",
            response: JSON.stringify({ code: "IMPORTED" }),
          }),
        });
      }
    });
  }

  it("acha o lote com falha antes de qualquer número de lotes sem falha", async () => {
    const s = await setup();
    await goodBatches(s, s.a.first, 6);
    const alerts = await alertsOf(s.operator, s.a.organizationId);
    expect(alerts.pending.filter((item) => item.kind === "import-failed")).toEqual([
      expect.objectContaining({ companyId: s.a.first, recordId: s.records.importId }),
    ]);
    expect(alerts.failedImports).toBe(1);
    // Batches from before the index, more than the bell reads: the check was not whole.
    expect(alerts.partial).toBe(true);
  });

  /**
   * Rows from before #1356 have neither `companyId` nor `environment` on their files, and are never
   * filled in: their failure and their refusal stay listed, however many batches come after.
   */
  it.each([true, undefined] as const)(
    "o lote anterior aos campos novos continua nas pendências (marca %s)",
    async (marksRefusals) => {
      const s = await setup();
      await goodBatches(s, s.a.first, 2, marksRefusals);
      const refused = await s.t.run(async (ctx) => {
        const batch = (await ctx.db
          .query("imports")
          .withIndex("by_organizationId_and_companyId_and_environment", (q) =>
            q.eq("organizationId", s.a.organizationId).eq("companyId", s.a.first),
          )
          .order("desc")
          .first())!;
        const file = (await ctx.db
          .query("importFiles")
          .withIndex("by_importId", (q) => q.eq("importId", batch._id))
          .first())!;
        await ctx.db.patch("operations", file.operationId!, {
          response: JSON.stringify({ code: "XML_SCHEMA_UNSUPPORTED" }),
        });
        if (marksRefusals) await ctx.db.patch("importFiles", file._id, { refused: true });
        for (const row of await ctx.db.query("importFiles").collect())
          await ctx.db.patch("importFiles", row._id, {
            companyId: undefined,
            environment: undefined,
          });
        for (const row of await ctx.db.query("imports").collect())
          await ctx.db.patch("imports", row._id, { marksRefusals });
        return batch._id;
      });
      await goodBatches(s, s.a.first, 8, "company");
      const alerts = await alertsOf(s.operator, s.a.organizationId);
      expect(
        new Set(
          alerts.pending
            .filter((item) => item.kind === "import-failed")
            .map((item) => item.recordId),
        ),
      ).toEqual(new Set([s.records.importId, refused]));
      expect(alerts).toMatchObject({ failedImports: 2, partial: false });
    },
  );

  it("a recusa de um lote sem os campos aparece mesmo com o lote mais antigo do mês no índice", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("imports").collect())
        await ctx.db.patch("imports", row._id, { marksRefusals: "company" });
    });
    await goodBatches(s, s.a.first, 1);
    const refused = await s.t.run(async (ctx) => {
      const file = (await ctx.db.query("importFiles").order("desc").first())!;
      await ctx.db.patch("importFiles", file._id, { refused: true });
      return file.importId;
    });
    await goodBatches(s, s.a.first, 1, "company");
    const { pending } = await alertsOf(s.operator, s.a.organizationId);
    expect(pending.map((item) => item.recordId)).toContain(refused);
  });

  it("dez rejeições de teste mais novas não tiram da lista a rejeição real", async () => {
    const s = await setup();
    await issuer(s, s.a.first);
    const [real] = await issuances(s, s.a.first, "production", "rejected", [NOW - DAY]);
    await issuances(
      s,
      s.a.first,
      "sandbox",
      "rejected",
      Array.from({ length: 10 }, (_, n) => NOW - n - 1),
    );
    const { pending, total } = await alertsOf(s.operator, s.a.organizationId);
    expect(total).toBeGreaterThan(pending.length);
    expect(pending.find((item) => item.kind === "issuance-rejected")).toMatchObject({
      recordId: real,
      environment: "production",
    });
  });

  it("marcar como vista tira a pendência só para a pessoa, e mostrar de novo a devolve", async () => {
    const s = await setup();
    const id = s.a.organizationId;
    const before = await alertsOf(s.owner, id);
    const item = before.pending.find((one) => one.recordId === s.records.rejected)!;
    await mark(s.owner, id, [item]);
    await mark(s.owner, id, [item]);
    const after = await alertsOf(s.owner, id);
    expect(after.pending).toEqual(before.pending.filter((one) => one !== item));
    expect(after).toMatchObject({ total: before.total - 1, seen: [item], seenTotal: 1 });
    // The counts of the month are facts, not notices.
    expect(after.failedImports).toBe(before.failedImports);
    expect((await alertsOf(s.admin, id)).pending).toEqual(before.pending);
    expect(await s.t.run((ctx) => ctx.db.query("alertsSeen").collect())).toHaveLength(1);
    await mark(s.owner, id, after.seen, false);
    expect(await alertsOf(s.owner, id)).toEqual(before);
  });

  it("a pendência vista volta quando acontece de novo, e uma aba antiga não a devolve", async () => {
    const s = await setup();
    const id = s.a.organizationId;
    const shown = async (recordId: string) =>
      (await alertsOf(s.owner, id)).pending.find((one) => one.recordId === recordId);
    const first = (await shown(s.records.rejected))!;
    await mark(s.owner, id, (await alertsOf(s.owner, id)).pending);
    expect((await alertsOf(s.owner, id)).total).toBe(0);
    await s.t.run((ctx) =>
      ctx.db.patch("issuances", s.records.rejected, { updatedAt: first.version + 1 }),
    );
    const again = (await shown(s.records.rejected))!;
    expect(again.version).toBe(first.version + 1);
    await mark(s.owner, id, [again]);
    await mark(s.owner, id, [first], false);
    expect(await shown(s.records.rejected)).toBeUndefined();
    // Another file of the same batch fails later: the date shown is the batch's, the item is new.
    await s.t.run(async (ctx) => {
      const file = (await ctx.db
        .query("importFiles")
        .withIndex("by_importId", (q) => q.eq("importId", s.records.importId))
        .first())!;
      await ctx.db.patch("operations", file.operationId!, { updatedAt: NOW + DAY });
    });
    expect(await shown(s.records.importId)).toMatchObject({ version: NOW + DAY });
    // A batch from before the company's index: only its own file says the XML was refused again.
    await s.t.run(async (ctx) => {
      const file = (await ctx.db
        .query("importFiles")
        .withIndex("by_importId", (q) => q.eq("importId", s.records.importId))
        .first())!;
      await ctx.db.patch("importFiles", file._id, { refused: true, refusedAt: NOW + 2 * DAY });
    });
    expect(await shown(s.records.importId)).toMatchObject({ version: NOW + 2 * DAY });
  });

  it("limpar todas alcança o que não coube na lista", async () => {
    const s = await setup();
    const id = s.a.organizationId;
    await issuer(s, s.a.first);
    await issuances(
      s,
      s.a.first,
      "production",
      "rejected",
      Array.from({ length: 12 }, (_, index) => NOW - index * 1000),
    );
    const { pending, rest, total } = await alertsOf(s.owner, id);
    expect(pending).toHaveLength(10);
    expect(pending.length + rest.length).toBe(total);
    await mark(s.owner, id, [...refs(pending), ...rest]);
    expect(await alertsOf(s.owner, id)).toMatchObject({
      pending: [],
      total: 0,
      rest: [],
      seenTotal: total,
    });
  });

  it("só marca quem lê a empresa, e nunca em outra organização", async () => {
    const s = await setup();
    const id = s.a.organizationId;
    const { pending } = await alertsOf(s.owner, id);
    const own = pending.filter((one) => one.companyId === s.a.first);
    const other = pending.filter((one) => one.companyId === s.a.second);
    const foreign = (await alertsOf(s.otherOwner, s.b.organizationId)).pending;
    for (const actor of [s.operator, s.viewer]) expect(await code(mark(actor, id, own))).toBe("OK");
    for (const [actor, items] of [
      [s.operator, other],
      [s.outsider, own],
      [s.developer, own],
      [s.otherOwner, own],
      [s.stranger, own],
      [s.owner, foreign],
    ] as const)
      expect(await code(mark(actor, id, items))).toBe("ACCESS_DENIED");
    expect(
      await code(
        mark(
          s.owner,
          id,
          Array.from({ length: 201 }, () => own[0]!),
        ),
      ),
    ).toBe("INVALID_REQUEST");
    expect((await alertsOf(s.owner, id)).pending).toEqual(pending);
  });

  it("lista a emissão real rejeitada com o ambiente dela", async () => {
    const s = await setup();
    await issuer(s, s.a.first);
    const [rejected] = await issuances(s, s.a.first, "production", "rejected", [NOW - DAY]);
    const [stuck] = await issuances(
      s,
      s.a.first,
      "production",
      "processing",
      [NOW - DAY],
      "reconciling",
    );
    await issuances(s, s.a.first, "production", "authorized", [NOW - DAY, MONTH_START - DAY]);
    // Another company of the organization never released its issuance: production is not read.
    await issuances(s, s.a.second, "production", "rejected", [NOW - DAY]);
    const production = async (actor: Actor) =>
      (await alertsOf(actor, s.a.organizationId)).pending
        .filter((item) => item.environment === "production")
        .map((item) => [item.kind, item.recordId]);
    const both = [
      ["issuance-reconciling", stuck],
      ["issuance-rejected", rejected],
    ];
    // Every role that reads the company, Leitura included.
    for (const actor of [s.owner, s.operator, s.viewer]) {
      const found = await production(actor);
      expect(found).toHaveLength(2);
      expect(found).toEqual(expect.arrayContaining(both));
    }
    // No company granted, no fiscal reading, another organization: nothing of it.
    expect(await production(s.outsider)).toEqual([]);
    expect(await production(s.developer)).toEqual([]);
    expect(await code(alertsOf(s.otherOwner, s.a.organizationId))).toBe("ACCESS_DENIED");
    const elsewhere = await member(s.t, s.a.organizationId, "operator", [s.a.second]);
    expect(await production(elsewhere)).toEqual([]);
    // Asking for Produção does not open it: the company never released it (#1511).
    expect(await monthOf(elsewhere, s.a.organizationId, "production")).toEqual({
      environment: "production",
      issuances: { authorized: 0, processing: 0, rejected: 0, cancelled: 0 },
      received: 0,
      partial: false,
    });
  });

  it("o mês conta só o ambiente pedido, o mesmo que a lista de emissões mostra (#1511)", async () => {
    const s = await setup();
    await issuer(s, s.a.first);
    const dates = (count: number) => [
      ...Array.from({ length: count }, (_, n) => NOW - DAY - n),
      MONTH_START - 1,
    ];
    await issuances(s, s.a.first, "production", "authorized", dates(4));
    await issuances(s, s.a.first, "production", "rejected", dates(2));
    for (const [environment, expected] of [
      ["sandbox", { authorized: 1, processing: 1, rejected: 1, cancelled: 0 }],
      ["production", { authorized: 4, processing: 0, rejected: 2, cancelled: 0 }],
    ] as const) {
      const month = await monthOf(s.operator, s.a.organizationId, environment);
      expect(month).toMatchObject({ environment, issuances: expected });
      const list = await s.operator.client.query(api.issuanceConsole.list, {
        organizationId: s.a.organizationId,
        companyId: s.a.first,
        environment,
        from: MONTH_START,
        paginationOpts: { numItems: 50, cursor: null },
      });
      const listed = { authorized: 0, processing: 0, rejected: 0, cancelled: 0 };
      for (const row of list.page) listed[row.state] += 1;
      expect(listed).toEqual(month.issuances);
    }
    // The tasks do not follow the environment asked for.
    const tasks = async (environment: "sandbox" | "production") =>
      (
        await s.operator.client.query(api.consoleHome.summary, {
          ...args(s.a.organizationId),
          environment,
        })
      ).tasks;
    expect(await tasks("production")).toEqual(await tasks("sandbox"));
  });

  it("retirada a emissão real, a rejeição continua à vista", async () => {
    const s = await setup();
    await issuer(s, s.a.first, false);
    const [rejected] = await issuances(s, s.a.first, "production", "rejected", [NOW - DAY]);
    const { pending } = await alertsOf(s.viewer, s.a.organizationId);
    expect(pending.find((item) => item.recordId === rejected)?.environment).toBe("production");
  });

  it("lista a NF-e 55 rejeitada, pausada ou em reconciliação, e diz quando não leu todas", async () => {
    const s = await setup();
    const scope = { ...(await scopeOf(s, s.a.first)), environment: "sandbox" as const };
    const nfe = (
      state: "rejected" | "processing" | "authorized",
      operationState: "succeeded" | "paused" | "reconciling",
      createdAt = NOW - DAY,
      snapshot = "{}",
    ) =>
      s.t.run(async (ctx) => {
        const { _id, _creationTime, ...operation } = (await ctx.db.get(
          "operations",
          (await ctx.db.get("issuances", s.records.reconciling))!.operationId,
        ))!;
        void [_id, _creationTime];
        return ctx.db.insert("nfeIssuances", {
          ...scope,
          operationId: await ctx.db.insert("operations", {
            ...operation,
            task: { ...operation.task, name: "nfe.issue", scope: "nfe:issue" },
            state: operationState,
          }),
          state,
          transport: "simulated",
          series: "1",
          number: 1,
          snapshot,
          snapshotSha256: "synthetic",
          summary: {
            issuedAt: "2026-10-14T09:00:00-03:00",
            recipientCnpj: "11222333000181",
            recipientName: "DESTINATARIO SINTETICO",
            invoiceAmount: "100.00",
          },
          submissions: 1,
          version: 1,
          createdAt,
          updatedAt: createdAt,
        });
      });
    const expected = [
      ["issuance-rejected", await nfe("rejected", "succeeded")],
      ["issuance-paused", await nfe("processing", "paused")],
      ["issuance-reconciling", await nfe("processing", "reconciling")],
    ];
    await nfe("authorized", "succeeded");
    await nfe("rejected", "succeeded", MONTH_START - DAY);
    const found = async (actor: Actor) => {
      const alerts = await alertsOf(actor, s.a.organizationId);
      const items = alerts.pending.filter((item) => item.model === "nfe");
      for (const item of items) expect(item.environment).toBe("sandbox");
      return { items: items.map((item) => [item.kind, item.recordId]), partial: alerts.partial };
    };
    const viewer = await found(s.viewer);
    expect(viewer.partial).toBe(false);
    expect(viewer.items).toHaveLength(3);
    expect(viewer.items).toEqual(expect.arrayContaining(expected));
    for (const actor of [s.outsider, s.developer])
      expect(await found(actor)).toEqual({ items: [], partial: false });

    // Each snapshot may have 256 KiB: past 1 MiB of them the reading stops, and says so.
    for (let n = 0; n < 6; n++)
      await nfe("rejected", "succeeded", NOW - n, JSON.stringify("x".repeat(250 * 1024)));
    const alerts = await alertsOf(s.viewer, s.a.organizationId);
    expect(alerts.partial).toBe(true);
    expect(alerts.pending.filter((item) => item.model === "nfe").length).toBeLessThan(8);
  });

  it("conta os recebidos a partir dos mais recentes, sem as notas emitidas no caminho", async () => {
    const s = await setup();
    const document = (fiscalKey: string, listedAt: number, emitted: boolean) =>
      s.t.run((ctx) =>
        ctx.db.insert("fiscalDocuments", {
          organizationId: s.a.organizationId,
          companyId: s.a.first,
          environment: "sandbox",
          model: emitted ? "nfse" : "55",
          ...(emitted ? { direction: "emitted" as const } : {}),
          fiscalKey,
          listedAt,
          completeness: 1,
          createdAt: listedAt,
        }),
      );
    for (let n = 0; n < 101; n++) await document(`e${n}`, MONTH_START + n, true);
    await document("r", NOW - 1, false);
    // Two of `work` and this one.
    expect(await monthOf(s.operator, s.a.organizationId)).toMatchObject({
      received: 3,
      partial: false,
    });
    for (let n = 0; n < 98; n++) await document(`v${n}`, MONTH_START + n, false);
    expect(await monthOf(s.operator, s.a.organizationId)).toMatchObject({
      received: 100,
      partial: true,
    });
  });
});
