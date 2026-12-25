import { convexTest } from "convex-test";
import { afterEach, beforeEach, vi } from "vite-plus/test";
import schema from "../../platform/convex/schema";
import { api, components, internal } from "../../platform/convex/_generated/api";
import type { Doc, Id } from "../../platform/convex/_generated/dataModel";
import { register } from "../../platform/test-setup";
import { modules } from "./convex-modules";
import { undeclaredError } from "./declared-errors";

/**
 * Actors and scopes of the platform integration suites. Each helper grants only what its caller
 * names: role, company grant, scopes and environment stay explicit in every scenario.
 */

export type PlatformTest = ReturnType<typeof platformTest>;
export type Role = Doc<"memberships">["role"];
export type IntegrationScope = Doc<"apiKeys">["scopes"][number];

export const SYNTHETIC_ISSUER_CNPJ = "11222333000181";
export const ISSUANCE_SCOPES = ["documents:issue", "documents:cancel"] as const;

/**
 * A fresh database with the platform's components registered. `overrides` replaces modules by
 * their key in `modules` (`../../platform/convex/<file>.ts`). `transactionLimits` enforces Convex's
 * limits per transaction, or lower ones, so a volume test does not need thousands of rows.
 */
export function platformTest(
  overrides: typeof modules = {},
  transactionLimits: Parameters<typeof convexTest>[0]["transactionLimits"] = false,
) {
  for (const key of Object.keys(overrides))
    if (!(key in modules)) throw new Error(`platformTest: no module ${key} to override`);
  const t = convexTest({ schema, modules: { ...modules, ...overrides }, transactionLimits });
  register(t);
  checkDeclaredErrors(t);
  return t;
}

/**
 * Every REST refusal a platform test receives is one the contract declares for the operation
 * (#661): an undeclared code or status fails the test that met it, so the error list of each
 * operation follows what the routes answer.
 */
function checkDeclaredErrors(t: ReturnType<typeof convexTest>) {
  const fetch = t.fetch.bind(t);
  t.fetch = async (path, init) => {
    const response = await fetch(path, init);
    if (
      response.status < 400 ||
      !(response.headers.get("Content-Type") ?? "").startsWith("application/json")
    )
      return response;
    const body: unknown = await response
      .clone()
      .json()
      .catch(() => null);
    const error = body && typeof body === "object" && "error" in body ? body.error : null;
    const code = error && typeof error === "object" && "code" in error ? error.code : null;
    const problem = undeclaredError(
      init?.method ?? "GET",
      new URL(path, "http://contrato.invalid").pathname,
      response.status,
      code,
    );
    if (problem) throw new Error(`Recusa REST fora do contrato (#661): ${problem}`);
    return response;
  };
}

const buildInfoState = globalThis as typeof globalThis & { __fnfeTestBuildSha?: string | null };

/**
 * Define `buildSha` durante cada teste do arquivo (`tests/setup/build-info.ts`),
 * evitando mockar o módulo de buildInfo por arquivo e mantendo o worker compartilhado.
 */
export function stubBuildSha(sha: string | null) {
  beforeEach(() => {
    buildInfoState.__fnfeTestBuildSha = sha;
  });
  afterEach(() => {
    buildInfoState.__fnfeTestBuildSha = null;
  });
}

/**
 * Stubs the local sandbox environment and fake timers around each test of the calling file, and
 * restores both after it. `now` pins the clock when the suite depends on the date.
 */
export function usePlatformEnvironment(env: {
  siteUrl: string;
  convexSiteUrl: string;
  secret: string;
  now?: number;
}) {
  beforeEach(() => {
    vi.useFakeTimers();
    if (env.now !== undefined) vi.setSystemTime(env.now);
    for (const [key, value] of Object.entries({
      APP_ENV: "development",
      PRODUCT_ENV: "sandbox",
      FISCAL_ENV: "disabled",
      FNFE_CRONS: "off",
      EMAIL_MODE: "local",
      WEBHOOK_MODE: "disabled",
      SITE_URL: env.siteUrl,
      CONVEX_SITE_URL: env.convexSiteUrl,
      BETTER_AUTH_SECRET: env.secret,
    }))
      vi.stubEnv(key, value);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });
}

/**
 * An explicit plan with finite `captures` and `bytes` quotas, which every production capture
 * requires (#429). Suites that run that capture assign it in their fixture; the refusals
 * without it are proved in `platform/convex/lib/siteCaptureQuota.test.ts`. Synthetic limits, far above a test.
 */
export function capturePlan(
  t: Pick<PlatformTest, "mutation">,
  organizationId: Id<"organizations">,
  limits: Partial<Doc<"usagePlans">["limits"]> = {},
  expectedVersion = 0,
) {
  return t.mutation(internal.usage.assignPlan, {
    organizationId,
    name: "Plano sintético de captura",
    startsAt: 0,
    endsAt: Date.UTC(2100, 0, 1),
    limits: {
      imports: null,
      captures: 100_000,
      registry: null,
      bytes: 1_000_000_000_000,
      deliveries: null,
      ...limits,
    },
    concurrency: 8,
    actor: "test",
    reason: "plano sintético de captura",
    expectedVersion,
  });
}
/** A synthetic API key secret in the platform's format; `fill` pads it to full length. */
export const syntheticApiKey = (fill = "b") =>
  `fnfe_${crypto.randomUUID().replaceAll("-", "").padEnd(43, fill)}`;

/**
 * A Better Auth user with a live session, and `client` signed in as it, under the issuer the
 * suite stubs in `CONVEX_SITE_URL`. It joins no organization: membership, company grant and
 * platform role stay with the caller. `sessionExpiresAt` in the past gives an expired session.
 */
export async function signedIn(
  t: PlatformTest,
  options: {
    emailVerified?: boolean;
    name?: string;
    email?: string;
    sessionExpiresAt?: number;
  } = {},
) {
  const now = Date.now();
  const user = await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: "user",
      data: {
        name: options.name ?? "Pessoa sintética",
        email: options.email ?? `${crypto.randomUUID()}@development.invalid`,
        emailVerified: options.emailVerified ?? true,
        createdAt: now,
        updatedAt: now,
      },
    },
  });
  const session = await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: "session",
      data: {
        userId: user._id,
        expiresAt: options.sessionExpiresAt ?? now + 3600_000,
        token: crypto.randomUUID(),
        createdAt: now,
        updatedAt: now,
      },
    },
  });
  const client = t.withIdentity({
    subject: user._id,
    sessionId: session._id,
    issuer: process.env.CONVEX_SITE_URL,
  });
  return { user, session, client };
}

/** A new password login of `userId`, as the console makes when it asks for the password again. */
export async function loginAgain(t: PlatformTest, userId: string) {
  const now = Date.now();
  const session = await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: "session",
      data: {
        userId,
        expiresAt: now + 3600_000,
        token: crypto.randomUUID(),
        createdAt: now,
        updatedAt: now,
      },
    },
  });
  return t.withIdentity({
    subject: userId,
    sessionId: session._id,
    issuer: process.env.CONVEX_SITE_URL,
  });
}

/** An active membership of `role` for a signed-in `user`, under its name and e-mail. */
export function membership(
  t: PlatformTest,
  organizationId: Id<"organizations">,
  user: { _id: string; name: string; email: string },
  role: Role,
) {
  return t.run((ctx) =>
    ctx.db.insert("memberships", {
      organizationId,
      authUserId: user._id,
      name: user.name,
      email: user.email,
      role,
      state: "active",
      version: 1,
      joinedAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );
}

/**
 * A signed-in person (`signedIn`) with an active membership of `role`. Only `companyId` adds a
 * company grant; without it, members below admin reach no company.
 */
export async function person(
  t: PlatformTest,
  organizationId: Id<"organizations">,
  role: Role,
  options: { companyId?: Id<"companies">; sessionExpiresAt?: number } = {},
) {
  const { user, client } = await signedIn(t, { sessionExpiresAt: options.sessionExpiresAt });
  const membershipId = await membership(t, organizationId, user, role);
  if (options.companyId)
    await companyGrant(t, { organizationId, companyId: options.companyId, membershipId });
  return Object.assign(client, { membershipId });
}

/** An active grant of one company to one membership. */
export function companyGrant(
  t: PlatformTest,
  grant: {
    organizationId: Id<"organizations">;
    companyId: Id<"companies">;
    membershipId: Id<"memberships">;
  },
) {
  return t.run((ctx) =>
    ctx.db.insert("companyGrants", {
      ...grant,
      membershipEpoch: 0,
      active: true,
      version: 1,
      updatedAt: Date.now(),
    }),
  );
}

/** The grant of `companyId` to `projectId`. */
export function projectGrant(
  t: PlatformTest,
  projectId: Id<"projects">,
  companyId: Id<"companies">,
) {
  return t.run(
    async (ctx) =>
      (await ctx.db
        .query("projectCompanies")
        .withIndex("by_projectId_and_companyId", (q) =>
          q.eq("projectId", projectId).eq("companyId", companyId),
        )
        .unique())!,
  );
}

/**
 * Organization, integration project, key and company from `operationProof.prepare`, with the
 * company under the synthetic issuer CNPJ. The project grant and the key gain exactly the scopes
 * passed in `grantScopes` and `keyScopes`.
 */
export async function issuerScope(
  t: PlatformTest,
  options: {
    keyHash: string;
    kind: Doc<"companies">["kind"];
    grantScopes: readonly IntegrationScope[];
    keyScopes: readonly IntegrationScope[];
  },
) {
  const scope = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash: options.keyHash,
    suffix: crypto.randomUUID(),
  });
  const grant = await projectGrant(t, scope.projectId, scope.companyId);
  await t.run(async (ctx) => {
    await ctx.db.patch("companies", scope.companyId, {
      cnpj: SYNTHETIC_ISSUER_CNPJ,
      kind: options.kind,
    });
    await ctx.db.patch("projectCompanies", grant._id, {
      scopes: [...grant.scopes, ...options.grantScopes],
    });
    const key = (await ctx.db.get("apiKeys", scope.keyId))!;
    await ctx.db.patch("apiKeys", key._id, { scopes: [...key.scopes, ...options.keyScopes] });
  });
  return scope;
}

export const softwareLicense = {
  code: "licenca",
  label: "Licenciamento de software",
  cnae: "6203100",
  lc116Item: "01.05",
  cTribNac: "010501",
  nbs: "111032200",
};
export type ProfileFields = Partial<Omit<Doc<"nfseProfiles">, "_id" | "_creationTime">>;

/** An NFS-e profile in Santo André (Sefin Nacional for every regime) offering `softwareLicense`, unless overridden. */
export function nfseProfile(
  t: PlatformTest,
  scope: { organizationId: Id<"organizations">; companyId: Id<"companies"> },
  fields: ProfileFields = {},
) {
  return t.run((ctx) =>
    ctx.db.insert("nfseProfiles", {
      organizationId: scope.organizationId,
      companyId: scope.companyId,
      municipalityCode: "3547809",
      opSimpNac: 1,
      regEspTrib: 0,
      dpsSeries: "1",
      activities: [softwareLicense],
      version: 1,
      updatedBy: "synthetic",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      ...fields,
    }),
  );
}

/** The archived state alone (#1040), without what the command turns off: each door by itself. */
export const archiveCompany = (t: PlatformTest, companyId: Id<"companies">) =>
  t.run((ctx) => ctx.db.patch("companies", companyId, { archivedAt: Date.now() }));

/** Archives or reactivates a company as an owner does in the panel. */
export async function companyCommand(
  t: PlatformTest,
  companyId: Id<"companies">,
  command: "archive" | "reactivate",
) {
  const company = (await t.run((ctx) => ctx.db.get("companies", companyId)))!;
  const owner = await person(t, company.organizationId, "owner");
  return owner.mutation(api.companyArchive[command], {
    organizationId: company.organizationId,
    companyId,
    expectedVersion: company.version,
  });
}

/** A second company under the same project grant and the same API key: one idempotency namespace. */
export const siblingCompany = (
  t: PlatformTest,
  scope: { companyId: Id<"companies">; projectId: Id<"projects">; keyId: Id<"apiKeys"> },
) =>
  t.run(async (ctx) => {
    const { _id, _creationTime, ...company } = (await ctx.db.get("companies", scope.companyId))!;
    const companyId = await ctx.db.insert("companies", { ...company, cnpj: "11444777000161" });
    const {
      _id: _g,
      _creationTime: _c,
      ...grant
    } = (await ctx.db
      .query("projectCompanies")
      .withIndex("by_projectId_and_companyId", (q) =>
        q.eq("projectId", scope.projectId).eq("companyId", scope.companyId),
      )
      .unique())!;
    await ctx.db.insert("projectCompanies", { ...grant, companyId });
    const key = (await ctx.db.get("apiKeys", scope.keyId))!;
    await ctx.db.patch("apiKeys", key._id, {
      companyIds: [...key.companyIds, companyId],
      grantEpochs: [...key.grantEpochs, grant.accessEpoch],
    });
    return companyId;
  });
