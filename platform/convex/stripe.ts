import { hojeBrasilia } from "@freecorps/fiscal-nfse/pure";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { issuanceOfKey, requestCancellation, requestIssuance } from "./issuance";
import { companyArchived, refuseArchived } from "./lib/companyArchive";
import { normalizeIssuanceInput, productionRequestAllowed } from "./lib/issuanceCore";
import { hasControl } from "./lib/nfseProfileRules";
import {
  CANCEL_SCOPE,
  ISSUE_SCOPE,
  issuanceState,
  issuanceTaker,
  rejectionItem,
} from "./lib/issuanceValues";
import type { FrozenSnapshot } from "./lib/issuanceDps";
import { exchangeRuleIn, nfseProfileOf } from "./lib/nfseProfile";
import { municipalityState } from "./lib/nfseProfileRules";
import {
  READ_ROLES,
  humanAccess,
  integrationState,
  integrationStateOf,
  lostScopes,
  memberAccess,
  projectAccess,
} from "./lib/operationAccess";
import {
  boundedPagination,
  deny,
  limitOrganizationAction,
  requireInsider,
  requireMembership,
  requireRecentLogin,
} from "./lib/organizationAccess";
import {
  integrationActor,
  integrationAudit,
  requireGrantableCompany,
  requireProject,
} from "./lib/projectAccess";
import { findCompany } from "./lib/companyAccess";
import { baseEnvironment } from "./lib/environmentAccess";
import { issuanceReleaseState } from "./lib/issuanceRelease";
import { assertOrganizationHot, inCustody, stableJson } from "./lib/coldArchiveCore";
import { scopeFields } from "./lib/operationValues";
import { readReferences } from "./lib/referenceRead";
import { referenceSearch } from "../../packages/contracts/src/references";
import { awaitsConfirmation } from "./lib/stripeAccess";
import { encryptSecret } from "./lib/webhookSecrets";
import {
  coverageOf,
  coversPayment,
  invoiceDateOf,
  planIssuance,
  scopeOf,
  type ChargeReading,
} from "./lib/stripeEvent";
import {
  MAX_CHARGE_ROWS,
  cancellationInProgress,
  cancellationOutcome,
  refundActionOf,
  reversalCode,
} from "./lib/stripeReversal";
import {
  MAX_CONNECTIONS,
  MAX_SCOPE_PRODUCTS,
  connectionView,
  stripeCancellation,
  stripeCharge,
  stripeConnectionConfig,
  stripeEventState,
  nextStripeState,
  stripeRefundAction,
  stripeMoney,
  stripeReversal,
  type StripeCharge,
  type StripeConnectionConfig,
} from "./lib/stripeValues";

/**
 * Stripe connection (ADR 0006). The console configures it; `stripeRest.ts` receives the signed
 * events and hands them to `record`, which deduplicates them; `process` turns a paid charge into
 * an issuance and a full refund into a cancellation, under the connection's project grant.
 */

const MANAGERS: readonly string[] = ["owner", "admin"];

function view(c: Doc<"stripeConnections">): Infer<typeof connectionView> {
  return {
    id: c._id,
    projectId: c.projectId,
    companyId: c.companyId,
    environment: c.environment,
    name: c.name,
    active: c.active,
    config: c.config,
    ...(c.paidFrom !== undefined ? { paidFrom: c.paidFrom } : {}),
    secretSet: c.secret !== "",
    secretSetAt: c.secretSetAt ?? null,
    secretRevision: c.endpointRevision ?? null,
    lastEventAt: c.lastEventAt ?? null,
    lastFailureAt: c.lastFailureAt ?? null,
    lastFailureCode: c.lastFailureCode ?? null,
    // Invoices arrive without the PaymentIntent and the endpoint never sent the link (#393).
    paymentLinkMissing: c.config.invoices && !!c.unlinkedInvoiceAt && !c.paymentLinkAt,
    version: c.version,
    createdAt: c.createdAt,
  };
}

type Scope = Pick<
  Doc<"stripeConnections">,
  "organizationId" | "projectId" | "companyId" | "environment"
>;

/**
 * Creating, configuring and disabling a connection: an owner or admin who manages the project,
 * with access to the company, and the project's grant with `documents:issue` (and
 * `documents:cancel` when refunds cancel). The connection issues on its own, like a key with
 * those scopes, which only owners and admins may grant.
 */
async function manageAccess(ctx: QueryCtx, scope: Scope, config: StripeConnectionConfig) {
  const { membership, user, project } = await requireProject(
    ctx,
    scope.organizationId,
    scope.projectId,
  );
  if (!MANAGERS.includes(membership.role)) deny("SCOPE_DENIED");
  const company = await requireGrantableCompany(ctx, membership, scope.companyId);
  if (company.kind === "demonstration") deny("ISSUANCE_DEMONSTRATION_DENIED");
  const { grant } = await projectAccess(ctx, { ...scope, task: { scope: ISSUE_SCOPE } });
  if (config.refundPolicy === "cancel")
    await projectAccess(ctx, { ...scope, task: { scope: CANCEL_SCOPE } }).catch(() =>
      deny("STRIPE_CANCEL_SCOPE_REQUIRED"),
    );
  return { user, project, grant, company };
}

/**
 * Same rule as `normalizeIssuanceInput`: above zero, at most 5%, up to 4 places with the last
 * two only zeros (the DPS carries 2). Checked here so a bad rate fails when saved, not per charge.
 */
function validIssRate(rate: string) {
  const match = /^(\d)(?:\.(\d{1,4}))?$/.exec(rate);
  return (
    !!match &&
    !/^0(\.0+)?$/.test(rate) &&
    !/[1-9]/.test((match[2] ?? "").slice(2)) &&
    (match[1]! < "5" || (match[1] === "5" && !/[1-9]/.test(match[2] ?? "")))
  );
}

async function validateConfig(
  ctx: QueryCtx,
  companyId: Id<"companies">,
  name: string,
  config: StripeConnectionConfig,
) {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 100) deny("INVALID_REQUEST");
  const description = config.description.trim();
  if (!description || description.length > 2000 || hasControl(description.replace(/[\t\n]/g, " ")))
    deny("STRIPE_DESCRIPTION_INVALID");
  if (!config.invoices && !config.checkouts) deny("STRIPE_TRIGGER_REQUIRED");
  if (config.subscriptionsOnly && (!config.invoices || config.checkouts))
    deny("STRIPE_TRIGGER_REQUIRED");
  const profile = await nfseProfileOf(ctx, companyId);
  if (!profile) deny("NFSE_PROFILE_REQUIRED");
  // The connection never sends `issuerEmail`: the DPS takes the profile's.
  if (!profile.issuerEmail) deny("STRIPE_ISSUER_EMAIL_REQUIRED");
  const codes = new Set(profile.activities.map((a) => a.code));
  const needsDomestic = config.market !== "export";
  const needsExport = config.market !== "domestic";
  const domestic = config.domesticActivityCode?.trim() || undefined;
  const exported = config.exportActivityCode?.trim() || undefined;
  if (needsDomestic && (!domestic || !codes.has(domestic)))
    deny("STRIPE_DOMESTIC_ACTIVITY_INVALID");
  if (needsExport && (!exported || !codes.has(exported))) deny("STRIPE_EXPORT_ACTIVITY_INVALID");
  const issRate = config.issRate?.trim() || undefined;
  // Same shape the issuance accepts (at most 5%, 4 places); the issuance checks it again.
  if (issRate !== undefined && (!needsDomestic || !validIssRate(issRate)))
    deny("STRIPE_ISS_RATE_INVALID");
  // An empty scope is no scope: every charge of the endpoint belongs to the connection (#745).
  // Stripe ids are `prod_…` unless the account chose its own: printable, no spaces, as the console
  // splits them.
  if ((config.products ?? []).length > MAX_SCOPE_PRODUCTS) deny("STRIPE_PRODUCTS_INVALID");
  const products = [...new Set((config.products ?? []).map((p) => p.trim()).filter(Boolean))];
  if (products.some((p) => p.length > 255 || !/^[\x21-\x7E]+$/.test(p) || /[,;]/.test(p)))
    deny("STRIPE_PRODUCTS_INVALID");
  return {
    name: trimmed,
    config: {
      market: config.market,
      ...(needsDomestic ? { domesticActivityCode: domestic } : {}),
      ...(needsExport ? { exportActivityCode: exported } : {}),
      description,
      ...(issRate !== undefined ? { issRate } : {}),
      invoices: config.invoices,
      checkouts: config.checkouts,
      ...(config.subscriptionsOnly ? { subscriptionsOnly: true as const } : {}),
      foreignWithoutNif: config.foreignWithoutNif,
      ...(config.nifExceptions?.length ? { nifExceptions: config.nifExceptions } : {}),
      refundPolicy: config.refundPolicy,
      ...(products.length ? { products } : {}),
    },
  };
}

// A fresh, opaque grant per inclusion prevents a removal followed by a new confirmation
// from reactivating old work. Audit both ends without copying customer data into the log.
async function confirmNifExceptions(
  ctx: MutationCtx,
  project: Doc<"projects">,
  actor: string,
  connection: Doc<"stripeConnections">,
  config: StripeConnectionConfig,
) {
  const keys = config.nifExceptions ?? [];
  if (
    keys.length > 50 ||
    new Set(keys).size !== keys.length ||
    (keys.length && (config.market === "domestic" || config.foreignWithoutNif !== "hold")) ||
    keys.some(
      (key) =>
        !/^cus_[A-Za-z0-9]{1,251} (real|teste)( acct_[A-Za-z0-9]{1,250})?$/.test(key) ||
        (connection.environment === "production" && key.split(" ")[1] !== "real"),
    )
  )
    deny("STRIPE_NIF_EXCEPTIONS_INVALID");
  const before = connection.nifGrants ?? {};
  const after: Record<string, string> = {};
  for (const key of keys) {
    const grant = before[key] ?? crypto.randomUUID();
    after[key] = grant;
    if (!before[key])
      await integrationAudit(
        ctx,
        project,
        actor,
        "stripe.nif_exception_added",
        `${connection._id}:${grant}`,
        connection.environment,
      );
  }
  for (const [key, grant] of Object.entries(before))
    if (!after[key])
      await integrationAudit(
        ctx,
        project,
        actor,
        "stripe.nif_exception_removed",
        `${connection._id}:${grant}`,
        connection.environment,
      );
  return keys.length ? after : undefined;
}

/**
 * The listing also says whether each connection issues now (`integrationStateOf`, #1008), and
 * whether what stops it is only the confirmation after its company was reactivated (#1040) or its
 * real issuance released again (#1355), one or the other. Newest
 * first, so one just created is on the first page. The page leaves out, after being read, the
 * connections of companies the member does not reach: it may come short, or empty with more to read.
 */
export const listConnections = query({
  args: {
    organizationId: v.id("organizations"),
    projectId: v.id("projects"),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(
    v.object({
      ...connectionView.fields,
      state: integrationState,
      reactivated: v.boolean(),
      releasedAgain: v.boolean(),
      /** A refund is set to cancel, and the grant lost `documents:cancel` (#1059). */
      cancelRefused: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    const { membership } = await requireProject(ctx, args.organizationId, args.projectId, {
      archived: "allowed",
    });
    const rows = await ctx.db
      .query("stripeConnections")
      .withIndex("by_projectId", (q) => q.eq("projectId", args.projectId))
      .order("desc")
      .paginate(boundedPagination(args.paginationOpts));
    // Like the project's webhooks: only connections of companies the member reaches.
    const visible = [];
    for (const c of rows.page)
      if (
        c.organizationId === args.organizationId &&
        (await findCompany(ctx, membership, c.companyId))
      ) {
        const state = await integrationStateOf(ctx, c, ISSUE_SCOPE);
        const waits = state === "active" && awaitsConfirmation(c);
        const releasedAgain = waits && c.awaitingConfirmationCause === "release";
        visible.push({
          ...view(c),
          state: waits ? ("needs_confirmation" as const) : state,
          reactivated: waits && !releasedAgain,
          releasedAgain,
          cancelRefused:
            state === "active" &&
            c.config.refundPolicy === "cancel" &&
            (await lostScopes(ctx, c, [{ scope: CANCEL_SCOPE }])).size > 0,
        });
      }
    return { ...rows, page: visible };
  },
});

/**
 * A production connection on the site only turns on with the company's issuance released now (ADR
 * 0013): whoever turns it on says it may issue now. Left on through a withdrawal, it waits for that
 * confirmation at the next release (#1355). Called after the access check, so only whoever manages the connection learns the state.
 */
async function requireIssuanceReleased(
  ctx: MutationCtx,
  scope: { organizationId: Id<"organizations">; companyId: Id<"companies">; environment: string },
) {
  if (
    scope.environment === "production" &&
    baseEnvironment() === "sandbox" &&
    (await issuanceReleaseState(ctx, {
      _id: scope.companyId,
      organizationId: scope.organizationId,
    })) !== "released"
  )
    deny("ISSUANCE_PRODUCTION_DISABLED");
}

// Stripe timestamps have second precision. Keep the boundary fixed across edits and retries.
function paymentStart(day: string | undefined, now: number) {
  if (day === undefined) return Math.floor(now / 1000) * 1000;
  const start = Date.parse(`${day}T00:00:00-03:00`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    !Number.isFinite(start) ||
    hojeBrasilia(new Date(start)) !== day
  )
    deny("STRIPE_INVALID_START");
  return start;
}

export const createConnection = mutation({
  args: {
    ...scopeFields,
    name: v.string(),
    config: stripeConnectionConfig,
    startDay: v.optional(v.string()),
  },
  returns: connectionView,
  handler: async (ctx, args) => {
    const scope = {
      organizationId: args.organizationId,
      projectId: args.projectId,
      companyId: args.companyId,
      environment: args.environment,
    };
    // Access first: whoever lacks it learns nothing about the configuration rules.
    const { user, project, grant, company } = await manageAccess(ctx, scope, args.config);
    refuseArchived(company);
    await requireIssuanceReleased(ctx, scope);
    const fields = await validateConfig(ctx, args.companyId, args.name, args.config);
    await limitOrganizationAction(ctx, "stripe-connection", args.projectId);
    const current = await ctx.db
      .query("stripeConnections")
      .withIndex("by_projectId_and_companyId_and_environment", (q) =>
        q
          .eq("projectId", args.projectId)
          .eq("companyId", args.companyId)
          .eq("environment", args.environment),
      )
      .take(MAX_CONNECTIONS);
    if (current.length >= MAX_CONNECTIONS) deny("STRIPE_CONNECTION_LIMIT");
    const now = Date.now();
    const id = await ctx.db.insert("stripeConnections", {
      ...scope,
      ...fields,
      paidFrom: paymentStart(args.startDay, now),
      active: true,
      secret: "",
      projectEpoch: project.accessEpoch,
      grantEpoch: grant.accessEpoch,
      version: 1,
      createdBy: user._id,
      createdAt: now,
      updatedAt: now,
    });
    if (fields.config.nifExceptions) {
      const connection = (await ctx.db.get("stripeConnections", id))!;
      const nifGrants = await confirmNifExceptions(
        ctx,
        project,
        user._id,
        connection,
        fields.config,
      );
      await ctx.db.patch("stripeConnections", id, { nifGrants });
    }
    await integrationAudit(
      ctx,
      project,
      user._id,
      "stripe.connection_created",
      id,
      args.environment,
    );
    return view((await ctx.db.get("stripeConnections", id))!);
  },
});

/**
 * Revoking a connection is kept in cold custody (ADR 0009, §2): an owner or admin who manages the
 * project, with access to the company, switches it off. The project's grant is not checked, since
 * it goes through the archive refusal of `projectAccess`, and switching off issues nothing. Name
 * and configuration must stay as they are and `active` must be false; anything else is refused
 * with `ORGANIZATION_ARCHIVED`.
 */
async function disableInCustody(
  ctx: MutationCtx,
  connection: Doc<"stripeConnections">,
  args: { expectedVersion: number; name: string; config: StripeConnectionConfig; active: boolean },
) {
  const { membership, user, project } = await requireProject(
    ctx,
    connection.organizationId,
    connection.projectId,
    { archived: "allowed" },
  );
  if (!MANAGERS.includes(membership.role)) deny("SCOPE_DENIED");
  await requireGrantableCompany(ctx, membership, connection.companyId);
  if (
    args.active ||
    args.name.trim() !== connection.name ||
    stableJson(args.config) !== stableJson(connection.config)
  )
    await assertOrganizationHot(ctx, connection.organizationId);
  if (connection.version !== args.expectedVersion) deny("STRIPE_CONNECTION_CHANGED");
  await ctx.db.patch("stripeConnections", connection._id, {
    active: false,
    version: connection.version + 1,
    updatedAt: Date.now(),
  });
  await integrationAudit(
    ctx,
    project,
    user._id,
    "stripe.connection_disabled",
    connection._id,
    connection.environment,
  );
  return view((await ctx.db.get("stripeConnections", connection._id))!);
}
export const updateConnection = mutation({
  args: {
    connectionId: v.id("stripeConnections"),
    expectedVersion: v.number(),
    name: v.string(),
    config: stripeConnectionConfig,
    active: v.boolean(),
  },
  returns: connectionView,
  handler: async (ctx, args) => {
    const connection = await ctx.db.get("stripeConnections", args.connectionId);
    if (!connection) return deny("NOT_FOUND");
    // Both paths start with these checks; doing them first keeps the custody state from outsiders.
    await requireInsider(ctx, connection.organizationId);
    await integrationActor(ctx, connection.organizationId, { archived: "allowed" });
    if (await inCustody(ctx, connection.organizationId))
      return disableInCustody(ctx, connection, args);
    // Access first: whoever lacks it learns nothing about the configuration rules.
    const { user, project, grant, company } = await manageAccess(ctx, connection, args.config);
    const fields = await validateConfig(ctx, connection.companyId, args.name, args.config);
    // A stale draft is a conflict first: `on` describes a connection its author has not seen.
    if (connection.version !== args.expectedVersion) deny("STRIPE_CONNECTION_CHANGED");
    // Reactivating is turning on again: same rule as creating. A connection is off when `active`
    // is false, when its pinned epochs no longer match (`connectionAccess`) or while it awaits
    // confirmation; saving settles all three, so they count. Saving one that is still on is an
    // edit, not refused while withdrawn. Archived, nobody confirms: the edit keeps it waiting.
    const on =
      connection.active &&
      (!awaitsConfirmation(connection) || companyArchived(company)) &&
      connection.projectEpoch === project.accessEpoch &&
      connection.grantEpoch === grant.accessEpoch;
    if (args.active && !on) {
      refuseArchived(company);
      await requireIssuanceReleased(ctx, connection);
    }
    // Saving re-pins the grant in force: whoever saves vouches for the connection again.
    await ctx.db.patch("stripeConnections", connection._id, {
      ...fields,
      nifGrants: await confirmNifExceptions(ctx, project, user._id, connection, fields.config),
      active: args.active,
      ...(args.active && on
        ? {}
        : { awaitingConfirmationAt: undefined, awaitingConfirmationCause: undefined }),
      projectEpoch: project.accessEpoch,
      grantEpoch: grant.accessEpoch,
      version: connection.version + 1,
      updatedAt: Date.now(),
    });
    await integrationAudit(
      ctx,
      project,
      user._id,
      args.active ? "stripe.connection_updated" : "stripe.connection_disabled",
      connection._id,
      connection.environment,
    );
    return view((await ctx.db.get("stripeConnections", connection._id))!);
  },
});

/** The `whsec_…` of the Stripe endpoint. Stored encrypted and never returned. */
export const setSigningSecret = mutation({
  args: {
    connectionId: v.id("stripeConnections"),
    /** `secretRevision` of the form. Apart from `version`, so an open settings draft survives. */
    expectedRevision: v.union(v.string(), v.null()),
    secret: v.string(),
  },
  returns: connectionView,
  handler: async (ctx, args) => {
    const connection = await ctx.db.get("stripeConnections", args.connectionId);
    if (!connection) return deny("NOT_FOUND");
    await requireInsider(ctx, connection.organizationId);
    const { user, project, company } = await manageAccess(ctx, connection, connection.config);
    // The first secret is what starts receiving payments; replacing one keeps it (#1040).
    if (!connection.secret) refuseArchived(company);
    const secret = args.secret.trim();
    if (!/^whsec_[A-Za-z0-9+/=_-]{16,200}$/.test(secret)) deny("STRIPE_SECRET_INVALID");
    if ((connection.endpointRevision ?? null) !== args.expectedRevision)
      deny("STRIPE_CONNECTION_CHANGED");
    await requireRecentLogin(ctx);
    const now = Date.now();
    await ctx.db.patch("stripeConnections", connection._id, {
      secret: await encryptSecret(secret, `stripe:${connection._id}`),
      // A new endpoint can belong to another direct account. Require fresh confirmation.
      ...(connection.secret && connection.nifGrants
        ? {
            config: { ...connection.config, nifExceptions: undefined },
            nifGrants: await confirmNifExceptions(ctx, project, user._id, connection, {
              ...connection.config,
              nifExceptions: undefined,
            }),
            version: connection.version + 1,
          }
        : {}),
      secretSetAt: now,
      endpointRevision: crypto.randomUUID(),
      lastEventAt: undefined,
      lastFailureAt: undefined,
      lastFailureCode: undefined,
      // Without grants the open configuration draft remains valid.
      updatedAt: now,
    });
    await integrationAudit(
      ctx,
      project,
      user._id,
      "stripe.secret_set",
      connection._id,
      connection.environment,
    );
    return view((await ctx.db.get("stripeConnections", connection._id))!);
  },
});

const eventView = v.object({
  id: v.id("stripeEvents"),
  stripeEventId: v.string(),
  type: v.string(),
  livemode: v.boolean(),
  state: stripeEventState,
  code: v.union(v.string(), v.null()),
  charge: v.union(stripeCharge, v.null()),
  reversal: v.union(stripeReversal, v.null()),
  missing: v.array(v.string()),
  /** What a person completed; on a rejected NFS-e, what it was sent with, for the correction. */
  taker: v.union(issuanceTaker, v.null()),
  issuance: v.union(
    v.object({
      id: v.id("issuances"),
      state: issuanceState,
      series: v.string(),
      number: v.number(),
      nfseNumber: v.union(v.string(), v.null()),
      code: v.union(v.string(), v.null()),
      /** The tax authority's words, bounded when stored; null to who cannot read the NFS-e. */
      rejections: v.union(v.array(rejectionItem), v.null()),
    }),
    v.null(),
  ),
  /** NFS-e of this charge the tax authority rejected before the current attempt, newest first. */
  previous: v.array(v.object({ id: v.id("issuances"), series: v.string(), number: v.number() })),
  refundAction: v.union(stripeRefundAction, v.null()),
  cancellation: v.union(stripeCancellation, v.null()),
  /** A full refund or lost dispute reached this charge: it is never issued again. */
  reversed: v.boolean(),
  receivedAt: v.number(),
  updatedAt: v.number(),
});

/** People read the events like the issuances of the company (ADR 0005), whatever the project. */
async function readAccess(ctx: QueryCtx, connection: Doc<"stripeConnections">) {
  const member = await requireMembership(ctx, connection.organizationId, { outsider: "NOT_FOUND" });
  await humanAccess(ctx, { ...connection, task: { scope: ISSUE_SCOPE } }, false, member);
  return member.membership.role;
}

/** Idempotency key of the charge's issuance: each rejection opens the next attempt. */
const issuanceKey = (chargeId: string, attempt = 0) =>
  attempt ? `stripe:${chargeId}:${attempt}` : `stripe:${chargeId}`;

/** Attempts of a charge listed at once; the older ones stay in the company's issuances. */
const MAX_PREVIOUS = 10;
/**
 * The rejected NFS-e of the earlier attempts, found by their keys: the row links only the current
 * one, and the rows that lost the link before (#1352) are found too.
 */
async function previousOf(ctx: QueryCtx, event: Doc<"stripeEvents">) {
  const { charge, attempt = 0 } = event;
  if (!charge) return [];
  const found = await Promise.all(
    Array.from({ length: Math.min(attempt, MAX_PREVIOUS) }, (_, i) =>
      issuanceOfKey(ctx, event, issuanceKey(charge.id, attempt - 1 - i)),
    ),
  );
  return found.flatMap((i) => (i ? [{ id: i._id, series: i.series, number: i.number }] : []));
}
function takerSent({ snapshot }: Doc<"issuances">): Infer<typeof issuanceTaker> {
  const { taker } = JSON.parse(snapshot) as FrozenSnapshot;
  if (taker.kind === "foreign") return taker;
  const { documentType: _, ...national } = taker;
  return national;
}

export const listEvents = query({
  args: {
    connectionId: v.id("stripeConnections"),
    state: v.optional(stripeEventState),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(eventView),
  handler: async (ctx, args) => {
    const connection = await ctx.db.get("stripeConnections", args.connectionId);
    if (!connection) return deny("NOT_FOUND");
    // `humanAccess` answers NOT_FOUND to a member of another organization, not to a caller
    // without a session.
    await requireInsider(ctx, connection.organizationId);
    // A developer gets in through the project; the issuance's own query refuses the role.
    const readsIssuances = READ_ROLES.includes(await readAccess(ctx, connection));
    const base = args.state
      ? ctx.db
          .query("stripeEvents")
          .withIndex("by_connectionId_and_state_and_receivedAt", (q) =>
            q.eq("connectionId", connection._id).eq("state", args.state!),
          )
      : ctx.db
          .query("stripeEvents")
          .withIndex("by_connectionId_and_receivedAt", (q) => q.eq("connectionId", connection._id));
    const page = await base.order("desc").paginate(boundedPagination(args.paginationOpts));
    return {
      ...page,
      page: await Promise.all(
        page.page.map(async (e) => {
          const issuance = e.issuanceId ? await ctx.db.get("issuances", e.issuanceId) : null;
          return {
            id: e._id,
            stripeEventId: e.stripeEventId,
            type: e.type,
            livemode: e.livemode,
            state: e.state,
            code: e.code ?? null,
            charge: e.charge ?? null,
            reversal: e.reversal ?? null,
            missing: e.missing ?? [],
            taker:
              e.charge && issuance?.state === "rejected" ? takerSent(issuance) : (e.taker ?? null),
            issuance: issuance
              ? {
                  id: issuance._id,
                  state: issuance.state,
                  series: issuance.series,
                  number: issuance.number,
                  nfseNumber: issuance.nfseNumber ?? null,
                  code: issuance.code ?? null,
                  rejections: readsIssuances ? (issuance.rejections ?? []) : null,
                }
              : null,
            previous: await previousOf(ctx, e),
            refundAction: e.refundAction ?? null,
            cancellation: await cancellationOutcome(ctx, e, issuance, readsIssuances),
            reversed: Boolean(e.charge && e.refundEventId),
            receivedAt: e.receivedAt,
            updatedAt: e.updatedAt,
          };
        }),
      ),
    };
  },
});

/** Why a connection that is not `active` releases nothing, as `integrationStateOf` tells it. */
const STOPPED = {
  disabled: "STRIPE_CONNECTION_DISABLED",
  access_revoked: "STRIPE_CONNECTION_REVOKED",
  needs_confirmation: "STRIPE_CONNECTION_UNCONFIRMED",
} as const;

/**
 * A person with write access to the company releases a held charge: completing the taker
 * (`pending_data`), retrying after a refusal (`failed`), or issuing again, with the taker as sent
 * or corrected, after the NFS-e was rejected by the tax authority. The issuance still goes out
 * under the connection's grant.
 *
 * What would refuse the issuance for the connection itself is refused here, before the event is
 * touched (#1040, #1352): in the step, the release would already have spent an attempt and
 * unlinked the rejected NFS-e. Read from the event only after the access check.
 */
async function releaseAccess(ctx: MutationCtx, eventId: Id<"stripeEvents">) {
  const event = await ctx.db.get("stripeEvents", eventId);
  if (!event) return deny("NOT_FOUND");
  await requireInsider(ctx, event.organizationId);
  const { user, company } = await memberAccess(
    ctx,
    { ...event, task: { scope: ISSUE_SCOPE } },
    true,
  );
  refuseArchived(company);
  const connection = await ctx.db.get("stripeConnections", event.connectionId);
  if (!connection) return deny("NOT_FOUND");
  if (awaitsConfirmation(connection)) deny("STRIPE_CONNECTION_UNCONFIRMED");
  const state = await integrationStateOf(ctx, connection, ISSUE_SCOPE);
  if (state !== "active") deny(STOPPED[state]);
  if (
    connection.environment === "production" &&
    !(await productionRequestAllowed(ctx, company, "issue"))
  )
    deny("ISSUANCE_PRODUCTION_DISABLED");
  if (!event.charge) deny("STRIPE_EVENT_NOT_RELEASABLE");
  // A refunded or lost charge is never issued, whoever releases it.
  if (await reversed(ctx, event)) deny("STRIPE_CHARGE_REVERSED");
  return { event, user, connection };
}
/**
 * What releasing the event writes, besides who did it. A held charge has no NFS-e and may go. One
 * already asked for goes again only with its NFS-e rejected, the one state that proves there is no
 * note: processing, uncertain, authorized or cancelled is refused. Whoever releases second, twice
 * or at the same time, finds the event `queued` and is refused too.
 *
 * The attempt moves past every rejected NFS-e of the company in the environment, also those that another connection of the project
 * or the API asked for with the same keys: with other data, their key would refuse this charge
 * forever. It stops at a key whose NFS-e may stand, and the issuance answers by it.
 */
async function releaseOf(
  ctx: QueryCtx,
  event: Doc<"stripeEvents">,
): Promise<Partial<Doc<"stripeEvents">>> {
  const issued = event.state === "issued";
  if (issued) {
    const issuance = event.issuanceId ? await ctx.db.get("issuances", event.issuanceId) : null;
    if (issuance?.state !== "rejected") return deny("STRIPE_EVENT_NOT_RELEASABLE");
  } else if (event.state !== "pending_data" && event.state !== "failed")
    return deny("STRIPE_EVENT_NOT_RELEASABLE");
  const spent = event.attempt ?? 0;
  let attempt = issued ? spent + 1 : spent;
  const rejectedAt = async (n: number) =>
    (await issuanceOfKey(ctx, event, issuanceKey(event.charge!.id, n)))?.state === "rejected";
  while (await rejectedAt(attempt)) attempt += 1;
  return attempt === spent ? {} : { attempt, issuanceId: undefined };
}
async function requeue(
  ctx: MutationCtx,
  event: Doc<"stripeEvents">,
  patch: Partial<Doc<"stripeEvents">>,
) {
  await ctx.db.patch("stripeEvents", event._id, {
    ...patch,
    state: nextStripeState(event.state, "queued"),
    code: undefined,
    missing: undefined,
    updatedAt: Date.now(),
  });
  await ctx.scheduler.runAfter(0, internal.stripe.processEvent, {
    eventId: event._id,
    step: "issue",
  });
}

export const completeEvent = mutation({
  args: { eventId: v.id("stripeEvents"), taker: issuanceTaker },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { event, user, connection } = await releaseAccess(ctx, args.eventId);
    const release = await releaseOf(ctx, event);
    // Refuse a bad taker now, with the issuance's own codes, rather than as a failed event later.
    const plan = planIssuance({
      config: connection.config,
      charge: event.charge!,
      taker: args.taker,
    });
    if (plan.kind !== "ready") return deny(plan.kind === "pending" ? "INVALID_REQUEST" : plan.code);
    normalizeIssuanceInput(plan.input);
    await requeue(ctx, event, { ...release, taker: args.taker, completedBy: user._id });
    return null;
  },
});

export const retryEvent = mutation({
  args: { eventId: v.id("stripeEvents") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { event, user } = await releaseAccess(ctx, args.eventId);
    await requeue(ctx, event, {
      ...(await releaseOf(ctx, event)),
      completedBy: user._id,
      // Retrying a charge held by the scope is the person vouching that the whole charge belongs
      // to this connection (#745). Completing the taker is not.
      ...(event.state === "failed" && event.code?.startsWith("STRIPE_SCOPE_")
        ? { scopeConfirmedBy: user._id }
        : {}),
    });
    return null;
  },
});

// ---------------------------------------------------------------------------------------------
// Webhook side: called by `stripeRest.ts` after the signature checked out.

export const webhookTarget = internalQuery({
  args: { connectionId: v.string() },
  returns: v.union(
    v.object({
      id: v.id("stripeConnections"),
      secret: v.string(),
      endpointRevision: v.optional(v.string()),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("stripeConnections", args.connectionId);
    const connection = id ? await ctx.db.get("stripeConnections", id) : null;
    if (!connection) return null;
    return {
      id: connection._id,
      secret: connection.secret,
      endpointRevision: connection.endpointRevision,
    };
  },
});

/** How stale `lastEventAt` may get before an event writes it again (#396). */
const LAST_EVENT_PRECISION_MS = 60_000;

/** Last signature failure, shown in the setup guide. At most one write per minute. */
export const noteFailure = internalMutation({
  args: {
    connectionId: v.id("stripeConnections"),
    endpointRevision: v.optional(v.string()),
    code: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const connection = await ctx.db.get("stripeConnections", args.connectionId);
    if (!connection || connection.endpointRevision !== args.endpointRevision) return null;
    const now = Date.now();
    if (connection.lastFailureCode === args.code && (connection.lastFailureAt ?? 0) > now - 60_000)
      return null;
    await ctx.db.patch("stripeConnections", connection._id, {
      lastFailureAt: now,
      lastFailureCode: args.code,
    });
    return null;
  },
});

const reading = v.union(
  v.object({ kind: v.literal("charge"), charge: stripeCharge }),
  v.object({ kind: v.literal("reversal"), reversal: stripeReversal }),
  v.object({
    kind: v.literal("link"),
    invoiceId: v.string(),
    paymentIntentId: v.string(),
    paid: v.optional(stripeMoney),
  }),
  v.object({ kind: v.literal("ignored"), code: v.string() }),
);

/**
 * Records a signed event once (by its Stripe id) and schedules what comes next in the same
 * transaction, so an answer lost after the write never leaves a charge `queued` with nothing to
 * move it. A charge already recorded by another event (completed, then async succeeded) is a
 * duplicate: the first row carries the issuance. Never throws for what the event says: Stripe
 * gets 200 either way.
 *
 * The new secret holds from the commit that saved it (#1046). An event verified with the previous
 * one that gets here later stays in the history and starts nothing by itself: a charge waits for a
 * person, a reversal at most suggests the cancellation, a link is not used.
 */
export const record = internalMutation({
  args: {
    connectionId: v.id("stripeConnections"),
    stripeEventId: v.string(),
    type: v.string(),
    livemode: v.boolean(),
    nifKey: v.optional(v.string()),
    endpointRevision: v.optional(v.string()),
    reading,
  },
  returns: v.id("stripeEvents"),
  handler: async (ctx, args) => {
    const { eventId, next } = await recordEvent(ctx, args);
    if (next)
      await ctx.scheduler.runAfter(0, internal.stripe.processEvent, { eventId, step: next });
    return eventId;
  },
});

async function recordEvent(
  ctx: MutationCtx,
  args: {
    connectionId: Id<"stripeConnections">;
    stripeEventId: string;
    type: string;
    livemode: boolean;
    nifKey?: string;
    endpointRevision?: string;
    reading: Infer<typeof reading>;
  },
): Promise<{ eventId: Id<"stripeEvents">; next: "issue" | "cancel" | null }> {
  const connection = (await ctx.db.get("stripeConnections", args.connectionId))!;
  const seen = await ctx.db
    .query("stripeEvents")
    .withIndex("by_connectionId_and_stripeEventId", (q) =>
      q.eq("connectionId", connection._id).eq("stripeEventId", args.stripeEventId),
    )
    .unique();
  const now = Date.now();
  // Renewals arrive together at the turn of the month: writing the connection on every event would
  // make them conflict on one document and invalidate `listConnections` each time. The guide only
  // needs the minute, and a failure newer than the last event must still be overtaken at once.
  // A redelivery proves the current secret works too. An in-flight request verified with
  // the previous secret must never update the new endpoint's status.
  const lastEventAt = connection.lastEventAt;
  const current = args.endpointRevision === connection.endpointRevision;
  if (
    current &&
    (lastEventAt === undefined ||
      lastEventAt < (connection.secretSetAt ?? 0) ||
      lastEventAt <= now - LAST_EVENT_PRECISION_MS ||
      (connection.lastFailureAt ?? 0) > lastEventAt)
  )
    await ctx.db.patch("stripeConnections", connection._id, { lastEventAt: now });
  if (seen) return { eventId: seen._id, next: null };
  const base = {
    organizationId: connection.organizationId,
    projectId: connection.projectId,
    companyId: connection.companyId,
    environment: connection.environment,
    connectionId: connection._id,
    stripeEventId: args.stripeEventId,
    type: args.type,
    livemode: args.livemode,
    receivedAt: now,
    updatedAt: now,
  };
  const ignore = async (code: string, extra: Partial<Doc<"stripeEvents">> = {}) => ({
    eventId: await ctx.db.insert("stripeEvents", {
      ...base,
      ...extra,
      state: nextStripeState("initial", "ignored"),
      code,
    }),
    next: null,
  });
  const r = args.reading as ChargeReading;
  // Turned off, a payment is not recorded, but a reversal still counts: otherwise the charge held
  // here would be issued once the connection is on again (#1087). So does the link that ties the
  // reversal to its invoice.
  if (!connection.active && (r.kind === "charge" || r.kind === "ignored"))
    return ignore("CONNECTION_DISABLED");
  // A test-mode payment never becomes a production NFS-e. Sandbox accepts both (ADR 0006 §6).
  if (connection.environment === "production" && !args.livemode) return ignore("LIVEMODE_MISMATCH");
  if (r.kind === "ignored") return ignore(r.code);
  if (r.kind === "link") {
    if (!current)
      return ignore("STRIPE_SECRET_CHANGED", {
        chargeId: r.invoiceId,
        paymentIntentId: r.paymentIntentId,
      });
    // The row keeps the link for an `invoice.paid` still to come; rows already here get it now.
    const rows = await ctx.db
      .query("stripeEvents")
      .withIndex("by_connectionId_and_chargeId", (q) =>
        q.eq("connectionId", connection._id).eq("chargeId", r.invoiceId),
      )
      .take(20);
    // An ignored row never issues nor cancels: only live charge rows take the link.
    for (const e of rows)
      if (e.charge && !e.paymentIntentId && e.state !== "ignored")
        await ctx.db.patch("stripeEvents", e._id, {
          paymentIntentId: r.paymentIntentId,
          charge: { ...e.charge, paymentIntentId: r.paymentIntentId },
          updatedAt: now,
        });
    // The endpoint sends the link: the console stops asking for it.
    if (!connection.paymentLinkAt)
      await ctx.db.patch("stripeConnections", connection._id, { paymentLinkAt: now });
    const eventId = await ctx.db.insert("stripeEvents", {
      ...base,
      chargeId: r.invoiceId,
      paymentIntentId: r.paymentIntentId,
      ...(r.paid ? { linkPaid: r.paid } : {}),
      state: nextStripeState("initial", "ignored"),
      code: "PAYMENT_LINKED",
    });
    // A full refund or lost dispute that came before the link found no NFS-e: settle it now. The
    // link may also tell what the reversals of the invoice's other payments left in doubt (#1349).
    const [charged] = await liveChargesOf(ctx, connection._id, r.paymentIntentId);
    if (charged?.charge) {
      const payments = await paymentsOf(ctx, connection._id, charged.charge);
      const linked = (p: (typeof payments)[number]) => p.paymentIntentId === r.paymentIntentId;
      // The payment just linked settles first: its reversal is the one that was waiting.
      const ordered = [...payments.filter(linked), ...payments.filter((p) => !linked(p))];
      await settleWaiting(ctx, connection, { chargeId: charged.charge.id, payments: ordered }, now);
    }
    return { eventId, next: null };
  }
  if (r.kind === "charge") {
    const found = r.charge;
    if (connection.paidFrom !== undefined && found.paidAt < connection.paidFrom)
      return ignore("BEFORE_START", { chargeId: found.id });
    const earlier = await ctx.db
      .query("stripeEvents")
      .withIndex("by_connectionId_and_chargeId", (q) =>
        q.eq("connectionId", connection._id).eq("chargeId", found.id),
      )
      .take(20);
    // An `invoice.paid` of API 2025-03-31 or later names no PaymentIntent: take the link's.
    const linked = found.paymentIntentId
      ? undefined
      : earlier.find((e) => e.code === "PAYMENT_LINKED")?.paymentIntentId;
    const charge = linked ? { ...found, paymentIntentId: linked } : found;
    const keys = {
      charge,
      chargeId: charge.id,
      ...(charge.paymentIntentId ? { paymentIntentId: charge.paymentIntentId } : {}),
    };
    if (charge.kind === "invoice" ? !connection.config.invoices : !connection.config.checkouts)
      return ignore("TRIGGER_DISABLED", keys);
    // A Checkout that creates an invoice is one payment arriving twice (`cs_…`, then `in_…`).
    // With invoices on, the invoice issues; deciding from the session alone keeps the order of
    // the events, and whether the PaymentIntent link came yet, out of it.
    if (charge.kind === "checkout" && charge.invoiced && connection.config.invoices)
      return ignore("CHECKOUT_INVOICED", keys);
    // A charge of another application on the same Stripe account (#745). One the scope cannot
    // tell apart is queued and held by `issueEvent`, which checks the scope again before issuing.
    const scope = scopeOf(connection.config, charge);
    if (scope === "OUT_OF_SCOPE" || scope === "SUBSCRIPTION_REQUIRED") return ignore(scope, keys);
    const live = (rows: Doc<"stripeEvents">[]) =>
      rows.find((e) => e.state !== "ignored" && e.state !== "refund");
    // The same payment under another id, when both sides already name its PaymentIntent.
    const first =
      live(earlier) ??
      (charge.paymentIntentId
        ? live(await chargeRowsOf(ctx, connection._id, charge.paymentIntentId, LIVE))
        : undefined);
    if (first)
      return ignore("DUPLICATE_CHARGE", {
        chargeId: charge.id,
        ...(first.issuanceId ? { issuanceId: first.issuanceId } : {}),
      });
    if (!current)
      return {
        eventId: await ctx.db.insert("stripeEvents", {
          ...base,
          ...keys,
          state: nextStripeState("initial", "failed"),
          code: "STRIPE_SECRET_CHANGED",
        }),
        next: null,
      };
    // An invoice with no PaymentIntent and no `invoice_payment.paid` so far: the endpoint likely
    // lacks that event, and refunds would never find the NFS-e. Noted once, for the console.
    if (
      charge.kind === "invoice" &&
      !charge.paymentIntentId &&
      !connection.paymentLinkAt &&
      !connection.unlinkedInvoiceAt
    )
      await ctx.db.patch("stripeConnections", connection._id, { unlinkedInvoiceAt: now });
    return {
      eventId: await ctx.db.insert("stripeEvents", {
        ...base,
        ...keys,
        state: nextStripeState("initial", "queued"),
        nifGrant: args.nifKey ? connection.nifGrants?.[args.nifKey] : undefined,
      }),
      next: "issue" as const,
    };
  }
  const { reversal } = r;
  const refundRow = (code: string, extra: Partial<Doc<"stripeEvents">> = {}) =>
    ctx.db.insert("stripeEvents", {
      ...base,
      reversal,
      ...(reversal.paymentIntentId ? { paymentIntentId: reversal.paymentIntentId } : {}),
      ...extra,
      state: nextStripeState("initial", "refund"),
      code,
    });
  if (!reversal.total)
    return {
      eventId: await refundRow(reversal.kind === "refund" ? "PARTIAL_REFUND" : "DISPUTE_NOT_LOST"),
      next: null,
    };
  // Turned off, or verified with the previous secret, a reversal at most suggests the cancellation.
  const refundPolicy = connection.active && current ? connection.config.refundPolicy : "notify";
  if (!current)
    return settleReversal(
      ctx,
      connection._id,
      refundPolicy,
      reversal,
      now,
      // `NO_ISSUANCE` waits for the link, and this one starts nothing later either.
      (code, extra) => refundRow(code === "NO_ISSUANCE" ? "STRIPE_SECRET_CHANGED" : code, extra),
    );
  return settleReversal(ctx, connection._id, refundPolicy, reversal, now, async (code, extra) =>
    refundRow(code, {
      ...extra,
      ...(OPEN_REVERSAL.has(code) ? { refundPolicy: await waitingPolicy(ctx, connection) } : {}),
    }),
  );
}

/** Codes of a full reversal that did not settle its charge: another payment may still do it. */
const OPEN_REVERSAL: ReadonlySet<string> = new Set([
  "NO_ISSUANCE",
  "PARTIAL_REFUND",
  "DISPUTE_PARTIAL",
  "CANCEL_UNCONFIRMED",
  "ISSUANCE_REJECTED",
]);
/**
 * Those a link or an issuance may change. `ISSUANCE_REJECTED` is one because a charge returned in
 * part can be issued again; `DISPUTE_PARTIAL`, because the dispute may have come before the link that
 * tells it took its whole payment.
 */
const WAITING_REVERSAL: ReadonlySet<string> = new Set([
  "NO_ISSUANCE",
  "DISPUTE_PARTIAL",
  "CANCEL_UNCONFIRMED",
  "ISSUANCE_REJECTED",
]);
/** A reversal already settled the charge: a later link never asks for a second cancellation. */
const settledRow = (row: Doc<"stripeEvents">) =>
  row.refundAction === "failed" ||
  [
    "CANCEL_SUGGESTED",
    "CANCEL_QUEUED",
    "CANCEL_WAITING",
    "CANCEL_REQUESTED",
    "ALREADY_CANCELLED",
  ].includes(row.code ?? "");

/**
 * Settles the waiting reversals of the charge's payments, in this order, until one settles the charge; the
 * ones left (a refund and a lost dispute of the same payment) keep their code. The policy is the
 * one of its arrival (#1347); off now, the connection cancels nothing.
 */
async function settleWaiting(
  ctx: MutationCtx,
  connection: Doc<"stripeConnections">,
  known: KnownPayments,
  now: number,
) {
  if (known.payments.some((p) => p.rows.some(settledRow))) return;
  for (const { rows } of known.payments)
    for (const row of rows) {
      if (!WAITING_REVERSAL.has(row.code ?? "")) continue;
      let written = "";
      const write = async (code: string, extra: Partial<Doc<"stripeEvents">> = {}) => {
        written = code;
        await ctx.db.patch("stripeEvents", row._id, { ...extra, code, updatedAt: now });
        return row._id;
      };
      const policy = connection.active ? (row.refundPolicy ?? "notify") : "notify";
      const settled = await settleReversal(
        ctx,
        connection._id,
        policy,
        row.reversal!,
        now,
        write,
        known,
      );
      if (settled.next)
        await ctx.scheduler.runAfter(0, internal.stripe.processEvent, {
          eventId: settled.eventId,
          step: settled.next,
        });
      if (!OPEN_REVERSAL.has(written)) return;
    }
}

/**
 * What a reversal that waits for the link to its invoice may do when it comes (#1347): cancel only
 * if the cancellation would be accepted now. A connection stopped by its grant, one without
 * `documents:cancel`, or production blocked or cut would refuse it, and lifting that later is not
 * a decision about this reversal.
 */
async function waitingPolicy(
  ctx: QueryCtx,
  connection: Doc<"stripeConnections">,
): Promise<StripeConnectionConfig["refundPolicy"]> {
  if (
    connection.config.refundPolicy !== "cancel" ||
    (await integrationStateOf(ctx, connection, CANCEL_SCOPE)) !== "active"
  )
    return "notify";
  const company = { _id: connection.companyId, organizationId: connection.organizationId };
  return connection.environment !== "production" ||
    (await productionRequestAllowed(ctx, company, "cancel"))
    ? "cancel"
    : "notify";
}

/**
 * What a full refund or lost dispute does: cancel or suggest cancelling the NFS-e, stop a charge
 * not issued yet, or say there is no NFS-e. It cancels or stops only when the whole charge is known
 * to be returned (`coverageOf`); in doubt, it suggests (#1349). `write` records the reversal row with its code (a new
 * row, or the waiting one when the link to the invoice arrives later) and returns its id.
 */
async function settleReversal(
  ctx: MutationCtx,
  connectionId: Id<"stripeConnections">,
  policy: StripeConnectionConfig["refundPolicy"],
  reversal: Doc<"stripeEvents">["reversal"] & {},
  now: number,
  write: (code: string, extra?: Partial<Doc<"stripeEvents">>) => Promise<Id<"stripeEvents">>,
  /** Already read by the caller, so many waiting reversals do not each read them all again. */
  known?: KnownPayments,
): Promise<{ eventId: Id<"stripeEvents">; next: "cancel" | null }> {
  const rows = reversal.paymentIntentId
    ? await liveChargesOf(ctx, connectionId, reversal.paymentIntentId)
    : [];
  const charged = rows.find((e) => e.state === "issued" && e.issuanceId);
  // The charge may still be held (missing data, refused, or on its way).
  const held = rows.filter(
    (e) => e.state === "pending_data" || e.state === "failed" || e.state === "queued",
  );
  const target = charged ?? held[0];
  const charge = target?.charge;
  if (!charge) return { eventId: await write("NO_ISSUANCE"), next: null };
  const partOf = {
    chargeId: target.chargeId,
    ...(charged?.issuanceId ? { issuanceId: charged.issuanceId } : {}),
  };
  const payments =
    known?.chargeId === charge.id ? known.payments : await paymentsOf(ctx, connectionId, charge);
  const own = payments.find((p) => p.paymentIntentId === reversal.paymentIntentId);
  // A lost dispute of part of the payment stays on record, like a partial refund (#392).
  if (reversal.kind === "dispute" && !coversPayment(reversal, own?.paid ?? charge))
    return {
      eventId: await write("DISPUTE_PARTIAL", {
        ...partOf,
        // Compared with the invoice for want of the payment's amount, it may still be all of the
        // payment: it counts when the others are known (#1349).
        ...(own?.paid || charge.kind === "checkout"
          ? { reversal: { ...reversal, total: false } }
          : {}),
      }),
      next: null,
    };
  // The row of this reversal may not be written yet; `coverageOf` counts a repeated one once.
  const coverage = coverageOf(
    charge,
    payments.map((p) => ({
      ...p,
      reversals: [...p.rows.map((e) => e.reversal!), ...(p === own ? [reversal] : [])],
    })),
  );
  if (coverage === "part") {
    const code = reversal.kind === "refund" ? "PARTIAL_REFUND" : "DISPUTE_PARTIAL";
    const eventId = await write(code, partOf);
    // The suggestion made in doubt does not stand.
    if (charged?.refundEventId === eventId)
      await ctx.db.patch("stripeEvents", charged._id, {
        refundAction: undefined,
        refundEventId: undefined,
        updatedAt: now,
      });
    return { eventId, next: null };
  }
  if (!charged) {
    // In doubt the charge stays held: a person may release it, and `issueEvent` then suggests.
    if (coverage === "unknown") return { eventId: await write("NO_ISSUANCE"), next: null };
    // A held charge must never become an NFS-e. `issueEvent` checks the same reversal, so a
    // later release stops too.
    const eventId = await write("ISSUANCE_STOPPED", { chargeId: held[0]!.chargeId });
    for (const e of held)
      await ctx.db.patch("stripeEvents", e._id, {
        state: nextStripeState(e.state, "ignored"),
        code: "CHARGE_REVERSED",
        missing: undefined,
        refundEventId: eventId,
        updatedAt: now,
      });
    return { eventId, next: null };
  }
  const link = { chargeId: charged.chargeId, issuanceId: charged.issuanceId };
  // A rejected issuance has no NFS-e; one still processing waits for the tax authority.
  const issuance = await ctx.db.get("issuances", charged.issuanceId!);
  // Cancels by itself only if the reversals of the other payments arrived allowing it too (#1347).
  const others = payments.filter((p) => p !== own && p.rows.length);
  const allowed =
    (reversal.amount !== undefined || !!own?.paid) &&
    others.every((p) => p.rows.some((e) => e.refundPolicy === "cancel"));
  let code = reversalCode(
    coverage === "all" && allowed ? policy : "notify",
    issuance?.state,
    coverage === "all" && (await cancellationInProgress(ctx, issuance)),
  );
  if (coverage === "unknown" && code === "CANCEL_SUGGESTED") code = "CANCEL_UNCONFIRMED";
  const eventId = await write(code, link);
  // Settled now, the doubt of the earlier ones is over: each returned its part.
  if (coverage === "all")
    for (const row of payments.flatMap((p) => p.rows))
      if (row._id !== eventId && row.code === "CANCEL_UNCONFIRMED")
        await ctx.db.patch("stripeEvents", row._id, {
          code: row.reversal!.kind === "refund" ? "PARTIAL_REFUND" : "DISPUTE_PARTIAL",
          updatedAt: now,
        });
  // A second reversal of a note already cancelled keeps the mark of the first one.
  if (code === "ALREADY_CANCELLED" && charged.refundEventId) return { eventId, next: null };
  await ctx.db.patch("stripeEvents", charged._id, {
    refundAction: refundActionOf(code),
    // Rejected and not known to be returned, the charge may still be issued again.
    refundEventId: coverage === "unknown" && code === "ISSUANCE_REJECTED" ? undefined : eventId,
    updatedAt: now,
  });
  return { eventId, next: code === "CANCEL_QUEUED" ? "cancel" : null };
}

/** Charge states that still issue, or issued, the payment's NFS-e. */
const LIVE: readonly Doc<"stripeEvents">["state"][] = [
  "issued",
  "pending_data",
  "failed",
  "queued",
];

/**
 * Charge rows of the connection that share the PaymentIntent, in one of `states`. Read state by
 * state and never as a window of the payment's rows, which partial refunds grow without bound
 * (#1007). `recordEvent` keeps one live charge row per payment.
 */
async function chargeRowsOf(
  ctx: QueryCtx,
  connectionId: Id<"stripeConnections">,
  paymentIntentId: string,
  states: readonly Doc<"stripeEvents">["state"][],
) {
  const rows: Doc<"stripeEvents">[] = [];
  for (const state of states)
    rows.push(
      ...(await ctx.db
        .query("stripeEvents")
        .withIndex("by_connectionId_and_paymentIntentId_and_state_and_reversal_total", (q) =>
          q
            .eq("connectionId", connectionId)
            .eq("paymentIntentId", paymentIntentId)
            .eq("state", state),
        )
        .take(20)),
    );
  return rows;
}

/**
 * Live charge rows of a payment: by its PaymentIntent, or by the link that names its invoice. The
 * charge row keeps one PaymentIntent, and an invoice may have several (#1349).
 */
async function liveChargesOf(
  ctx: QueryCtx,
  connectionId: Id<"stripeConnections">,
  paymentIntentId: string,
) {
  const rows = await chargeRowsOf(ctx, connectionId, paymentIntentId, LIVE);
  if (rows.length) return rows;
  const links = await chargeRowsOf(ctx, connectionId, paymentIntentId, ["ignored"]);
  for (const link of links) {
    if (link.code !== "PAYMENT_LINKED") continue;
    const found = await ctx.db
      .query("stripeEvents")
      .withIndex("by_connectionId_and_chargeId", (q) =>
        q.eq("connectionId", connectionId).eq("chargeId", link.chargeId),
      )
      .take(MAX_CHARGE_ROWS);
    const live = found.filter((e) => e.charge && LIVE.includes(e.state));
    if (live.length) return live;
  }
  return [];
}

type KnownPayments = { chargeId: string; payments: Awaited<ReturnType<typeof paymentsOf>> };

/** The payments known of a charge, each with its full reversals (#1349). */
async function paymentsOf(
  ctx: QueryCtx,
  connectionId: Id<"stripeConnections">,
  charge: StripeCharge,
) {
  const paid = new Map<string, Doc<"stripeEvents">["linkPaid"]>();
  if (charge.paymentIntentId) paid.set(charge.paymentIntentId, undefined);
  if (charge.kind === "invoice")
    for (const e of await ctx.db
      .query("stripeEvents")
      .withIndex("by_connectionId_and_chargeId", (q) =>
        q.eq("connectionId", connectionId).eq("chargeId", charge.id),
      )
      .take(MAX_CHARGE_ROWS))
      if (e.code === "PAYMENT_LINKED" && e.paymentIntentId)
        paid.set(e.paymentIntentId, e.linkPaid ?? paid.get(e.paymentIntentId));
  return Promise.all(
    [...paid].map(async ([paymentIntentId, amount]) => ({
      paymentIntentId,
      ...(amount ? { paid: amount } : {}),
      rows: await totalReversalsOf(ctx, connectionId, paymentIntentId),
    })),
  );
}

/**
 * Full refunds and lost disputes of the payment, apart from its partial refunds (#1007). A charge
 * is refunded in full once and disputed once, so a few rows at most. A lost dispute known
 * to be of part of its payment is recorded with `total: false` and stays out.
 */
function totalReversalsOf(
  ctx: QueryCtx,
  connectionId: Id<"stripeConnections">,
  paymentIntentId: string,
) {
  return ctx.db
    .query("stripeEvents")
    .withIndex("by_connectionId_and_paymentIntentId_and_state_and_reversal_total", (q) =>
      q
        .eq("connectionId", connectionId)
        .eq("paymentIntentId", paymentIntentId)
        .eq("state", "refund")
        .eq("reversal.total", true),
    )
    .take(20);
}

/** Whether full refunds or lost disputes of the whole charge already arrived. */
async function reversed(ctx: QueryCtx, event: Doc<"stripeEvents">) {
  const { charge } = event;
  if (!charge) return false;
  const payments = await paymentsOf(ctx, event.connectionId, charge);
  return (
    coverageOf(
      charge,
      payments.map((p) => ({ ...p, reversals: p.rows.map((e) => e.reversal!) })),
    ) === "all"
  );
}

/**
 * Whether another connection of the company and environment, in any project, already issued this
 * payment: the same charge id, the same PaymentIntent under another id (`cs_…` and `in_…`), or the
 * invoice a Checkout created (`session.invoice`), which ties `cs_…` to `in_…` while the invoice
 * names no PaymentIntent yet (#811). An NFS-e the tax authority rejected does not count: the
 * payment still has no note, and the connection that issues next keeps it.
 *
 * Read by the payment's identity in the company and environment, never by listing connections: how
 * many there are depends on the plan (#1014). The index gives only `issued` rows, at most one per
 * connection, and it goes past the rejected ones until it finds a note that stands.
 *
 * Every issuance runs this in the same transaction that marks its own row `issued`, which puts the
 * row in the index range read here. So two connections issuing at once conflict and Convex reruns
 * the second one, which then reads the first `issued`.
 */
async function issuedElsewhere(
  ctx: QueryCtx,
  connection: Doc<"stripeConnections">,
  charge: StripeCharge,
) {
  const { companyId, environment } = connection;
  const holds = async (rows: AsyncIterable<Doc<"stripeEvents">>) => {
    for await (const e of rows) {
      if (e.connectionId === connection._id) continue;
      const issuance = e.issuanceId ? await ctx.db.get("issuances", e.issuanceId) : null;
      if (issuance?.state !== "rejected") return true;
    }
    return false;
  };
  const issuedAs = (chargeId: string) =>
    holds(
      ctx.db
        .query("stripeEvents")
        .withIndex("by_companyId_and_environment_and_chargeId_and_state", (q) =>
          q
            .eq("companyId", companyId)
            .eq("environment", environment)
            .eq("chargeId", chargeId)
            .eq("state", "issued"),
        ),
    );
  if (await issuedAs(charge.id)) return true;
  const { paymentIntentId, invoiceId } = charge;
  if (
    paymentIntentId &&
    (await holds(
      ctx.db
        .query("stripeEvents")
        .withIndex("by_companyId_and_environment_and_paymentIntentId_and_state", (q) =>
          q
            .eq("companyId", companyId)
            .eq("environment", environment)
            .eq("paymentIntentId", paymentIntentId)
            .eq("state", "issued"),
        ),
    ))
  )
    return true;
  // The checkout's invoice issued there, or there a checkout that created this invoice.
  if (charge.kind === "checkout") return !!invoiceId && issuedAs(invoiceId);
  return holds(
    ctx.db
      .query("stripeEvents")
      .withIndex("by_companyId_and_environment_and_charge_invoiceId_and_state", (q) =>
        q
          .eq("companyId", companyId)
          .eq("environment", environment)
          .eq("charge.invoiceId", charge.id)
          .eq("state", "issued"),
      ),
  );
}

/** IBGE code of a Brazilian customer's city, from the municipalities reference; none if unsure. */
async function municipalityOf(ctx: QueryCtx, city?: string, state?: string) {
  if (!city || !state) return undefined;
  const uf = state.trim().toUpperCase();
  try {
    const found = await readReferences(ctx, {
      dataset: "municipalities",
      date: hojeBrasilia(new Date()),
      q: city.slice(0, 100),
      limit: 50,
    });
    if (!("page" in found)) return undefined;
    const key = referenceSearch(city);
    const matches = found.page.filter(
      (m) => referenceSearch(m.description) === key && municipalityState(m.code) === uf,
    );
    return matches.length === 1 ? matches[0]!.code : undefined;
  } catch {
    return undefined;
  }
}

export const issueEvent = internalMutation({
  args: { eventId: v.id("stripeEvents") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const event = await ctx.db.get("stripeEvents", args.eventId);
    if (!event || event.state !== "queued" || !event.charge) return null;
    const connection = await ctx.db.get("stripeConnections", event.connectionId);
    const now = Date.now();
    if (!connection?.active) {
      await ctx.db.patch("stripeEvents", event._id, {
        state: nextStripeState(event.state, "failed"),
        code: "CONNECTION_DISABLED",
        updatedAt: now,
      });
      return null;
    }
    if (await reversed(ctx, event)) {
      await ctx.db.patch("stripeEvents", event._id, {
        state: nextStripeState(event.state, "ignored"),
        code: "CHARGE_REVERSED",
        missing: undefined,
        updatedAt: now,
      });
      return null;
    }
    // Checked here, not only when recorded: the scope may have changed, and a release goes through
    // here too (#745). Only a person who released a held charge vouches for an uncertain one.
    const scope = scopeOf(connection.config, event.charge);
    const excluded = scope === "OUT_OF_SCOPE" || scope === "SUBSCRIPTION_REQUIRED";
    if (excluded || (scope !== "in" && !event.scopeConfirmedBy)) {
      await ctx.db.patch("stripeEvents", event._id, {
        state: nextStripeState(event.state, excluded ? "ignored" : "failed"),
        code: scope,
        missing: undefined,
        updatedAt: now,
      });
      return null;
    }
    // One payment reaches every connection of the endpoints that receive it: two connections of
    // the company with no product scope, or a mixed invoice released in more than one. Each would
    // issue its own NFS-e (in another project, under another idempotency key). The first one
    // issued keeps it.
    if (await issuedElsewhere(ctx, connection, event.charge)) {
      await ctx.db.patch("stripeEvents", event._id, {
        state: nextStripeState(event.state, "ignored"),
        code: "DUPLICATE_CHARGE",
        missing: undefined,
        updatedAt: now,
      });
      return null;
    }
    const customer = event.charge.customer;
    const municipalityCode =
      !event.taker && connection.config.market !== "export" && (customer.country ?? "BR") === "BR"
        ? await municipalityOf(ctx, customer.city, customer.state)
        : undefined;
    // The invoice date goes only when the profile's exchange rule takes it (#381); the request
    // reads the same profile in this transaction, so the two never disagree.
    const profile = await nfseProfileOf(ctx, connection.companyId);
    const byInvoice = !!profile && exchangeRuleIn(profile).reference === "invoice";
    const useGrant =
      event.nifGrant &&
      !event.taker &&
      Object.values(connection.nifGrants ?? {}).includes(event.nifGrant);
    const plan = planIssuance({
      config: useGrant
        ? { ...connection.config, foreignWithoutNif: "not_required" }
        : connection.config,
      charge: event.charge,
      ...(municipalityCode ? { municipalityCode } : {}),
      ...(event.taker ? { taker: event.taker } : {}),
      ...(byInvoice ? { invoiceDate: invoiceDateOf(event.charge) } : {}),
    });
    if (plan.kind === "pending") {
      await ctx.db.patch("stripeEvents", event._id, {
        state: nextStripeState(event.state, "pending_data"),
        missing: plan.missing,
        updatedAt: now,
      });
      return null;
    }
    if (plan.kind !== "ready") {
      await ctx.db.patch("stripeEvents", event._id, {
        state: nextStripeState(event.state, plan.kind === "ignored" ? "ignored" : "failed"),
        code: plan.code,
        updatedAt: now,
      });
      return null;
    }
    // New work, so it waits for a person; the archived company says its own cause first (#1040).
    if (awaitsConfirmation(connection)) {
      refuseArchived((await ctx.db.get("companies", connection.companyId))!);
      deny("STRIPE_CONNECTION_UNCONFIRMED");
    }
    const { issuance } = await requestIssuance(
      ctx,
      {
        organizationId: connection.organizationId,
        projectId: connection.projectId,
        companyId: connection.companyId,
        environment: connection.environment,
      },
      issuanceKey(event.charge.id, event.attempt),
      plan.input,
      undefined,
      connection._id,
      useGrant && plan.input.taker.kind === "foreign" && plan.input.taker.nifAbsence === 2
        ? event.nifGrant
        : undefined,
    );
    await ctx.db.patch("stripeEvents", event._id, {
      state: nextStripeState(event.state, "issued"),
      issuanceId: issuance.id as Id<"issuances">,
      updatedAt: now,
    });
    // A reversal that did not prove to return the whole charge now finds its NFS-e (#1349).
    const payments = await paymentsOf(ctx, connection._id, event.charge);
    await settleWaiting(ctx, connection, { chargeId: event.charge.id, payments }, now);
    return null;
  },
});

export const cancelEvent = internalMutation({
  args: { eventId: v.id("stripeEvents") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const event = await ctx.db.get("stripeEvents", args.eventId);
    if (!event || event.code !== "CANCEL_QUEUED" || !event.issuanceId || !event.reversal)
      return null;
    const connection = await ctx.db.get("stripeConnections", event.connectionId);
    if (!connection) return null;
    const now = Date.now();
    const charged = await chargeRowOf(ctx, event);
    // The NFS-e may have changed since the reversal arrived: only an authorized one is cancelled,
    // and only once.
    const issuance = await ctx.db.get("issuances", event.issuanceId);
    const code = reversalCode(
      "cancel",
      issuance?.state,
      await cancellationInProgress(ctx, issuance),
    );
    if (code !== "CANCEL_QUEUED") {
      await ctx.db.patch("stripeEvents", event._id, { code, updatedAt: now });
      if (charged && code !== "ALREADY_CANCELLED")
        await ctx.db.patch("stripeEvents", charged._id, {
          refundAction: refundActionOf(code),
          updatedAt: now,
        });
      return null;
    }
    const what = event.reversal.kind === "refund" ? "Cobrança reembolsada" : "Disputa perdida";
    await requestCancellation(
      ctx,
      {
        organizationId: connection.organizationId,
        projectId: connection.projectId,
        companyId: connection.companyId,
        environment: connection.environment,
      },
      `stripe-cancel:${event.reversal.id}`,
      {
        issuanceId: event.issuanceId,
        reasonCode: "9",
        reason: `${what} no Stripe (${event.reversal.id}).`,
      },
      undefined,
      connection._id,
    );
    await ctx.db.patch("stripeEvents", event._id, { code: "CANCEL_REQUESTED", updatedAt: now });
    if (charged)
      await ctx.db.patch("stripeEvents", charged._id, {
        refundAction: "requested",
        updatedAt: now,
      });
    return null;
  },
});

async function chargeRowOf(ctx: QueryCtx, refund: Doc<"stripeEvents">) {
  if (!refund.issuanceId) return null;
  const rows = await ctx.db
    .query("stripeEvents")
    .withIndex("by_issuanceId", (q) => q.eq("issuanceId", refund.issuanceId))
    .take(MAX_CHARGE_ROWS);
  return rows.find((e) => e.state === "issued") ?? null;
}

/** A refused request leaves its code on the row; nothing was reserved (or it rolled back). */
export const failEvent = internalMutation({
  args: {
    eventId: v.id("stripeEvents"),
    step: v.union(v.literal("issue"), v.literal("cancel")),
    code: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const event = await ctx.db.get("stripeEvents", args.eventId);
    if (!event) return null;
    const now = Date.now();
    if (args.step === "issue") {
      if (event.state === "queued")
        await ctx.db.patch("stripeEvents", event._id, {
          state: nextStripeState(event.state, "failed"),
          code: args.code,
          updatedAt: now,
        });
      return null;
    }
    if (event.code !== "CANCEL_QUEUED") return null;
    // Both rows show the refusal: the refund row is where the person reads what to do.
    await ctx.db.patch("stripeEvents", event._id, {
      code: args.code,
      refundAction: "failed",
      updatedAt: now,
    });
    const charged = await chargeRowOf(ctx, event);
    if (charged)
      await ctx.db.patch("stripeEvents", charged._id, { refundAction: "failed", updatedAt: now });
    return null;
  },
});

function errorCode(error: unknown) {
  const data: unknown = error instanceof ConvexError ? error.data : null;
  const code =
    data && typeof data === "object" && "code" in data && typeof data.code === "string"
      ? data.code
      : null;
  return code && /^[A-Z0-9_]{1,80}$/.test(code) ? code : "STRIPE_PROCESSING_FAILED";
}

/**
 * What the step may consume: the transaction's own remaining budget minus a reserve, read at run
 * time rather than copied from Convex's limits. A step that runs out is refused like any other,
 * and the reserve lets `failEvent` (a few reads, two writes) still write its code.
 */
const STEP_RESERVE = {
  bytesRead: 1024 * 1024,
  bytesWritten: 1024 * 1024,
  databaseQueries: 100,
  documentsRead: 200,
  documentsWritten: 20,
  functionsScheduled: 10,
};
export async function stepLimits(ctx: Pick<MutationCtx, "meta">) {
  const m = await ctx.meta.getTransactionMetrics();
  const keep = (key: keyof typeof STEP_RESERVE) =>
    Math.max(0, m[key].remaining - STEP_RESERVE[key]);
  return {
    bytesRead: keep("bytesRead"),
    bytesWritten: keep("bytesWritten"),
    databaseQueries: keep("databaseQueries"),
    documentsRead: keep("documentsRead"),
    documentsWritten: keep("documentsWritten"),
    functionsScheduled: keep("functionsScheduled"),
  };
}

/**
 * Runs one step as a subtransaction, so a refusal rolls back everything the step wrote and only
 * the code is kept. Scheduled by `record`, by the console's release and by the NFS-e outcome.
 *
 * A mutation, not an action: Convex runs a scheduled mutation exactly once and retries it after
 * its own internal errors, while a scheduled action runs at most once. An action lost before it
 * wrote left a paid charge `queued` with no NFS-e, or a refund `CANCEL_QUEUED` with no
 * cancellation, and nothing would move it again.
 *
 * The `catch` takes every error the step throws, not only refusals: a defect rethrown here would
 * fail the scheduled mutation for good (Convex retries only its own errors) and leave the row
 * `queued` in silence. As `failed` with a code, a person sees it and releases it again.
 */
export const processEvent = internalMutation({
  args: { eventId: v.id("stripeEvents"), step: v.union(v.literal("issue"), v.literal("cancel")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    try {
      // Inside the `try`: a failure to read the budget also leaves a code, never a silent `queued`.
      const transactionLimits = await stepLimits(ctx);
      if (args.step === "issue")
        await ctx.runMutation(
          internal.stripe.issueEvent,
          { eventId: args.eventId },
          { transactionLimits },
        );
      else
        await ctx.runMutation(
          internal.stripe.cancelEvent,
          { eventId: args.eventId },
          { transactionLimits },
        );
    } catch (error) {
      await ctx.runMutation(internal.stripe.failEvent, { ...args, code: errorCode(error) });
    }
    return null;
  },
});
