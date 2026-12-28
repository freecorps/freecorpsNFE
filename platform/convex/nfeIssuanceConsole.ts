import { v, type Infer } from "convex/values";
import type { Id } from "./_generated/dataModel";
import {
  internalMutation,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { issueTicket } from "./documentDownloads";
import { paginateBound } from "./lib/boundCursor";
import { refuseArchived } from "./lib/companyArchive";
import { companyAudit, requireCompany } from "./lib/companyAccess";
import { eventDecision, isHeld, nfeVoidingView } from "./lib/nfeEventCore";
import {
  canonicalSeries,
  nfeIssuanceAccess,
  nfeIssuanceArtifact,
  nfeIssuanceListRow,
  nfeLogoOf,
  nfeProfileOf,
  nfeVoidingArtifact,
  normalizeNfeProfile,
  scopedNfeIssuance,
} from "./lib/nfeIssuanceCore";
import {
  MAX_NFE_NUMBER,
  MAX_NFE_SERIES,
  nfeEventDecisionView,
  nfeCancellationView,
  nfeIssuanceListView,
  nfeIssuanceState,
  nfeIssuanceView,
  nfeIssuanceVoidingView,
  nfeProfileFields,
  NFE_LOGOS_PER_MINUTE,
  nfeLogoFields,
  nfeLogoView,
  nfeProfileView,
  nfeSequenceView,
  nfeVoidingView as nfeVoidingViewValidator,
} from "./lib/nfeIssuanceValues";
import { operationStateOf, processingOperationState } from "./lib/issuanceCore";
import { deny, limitOrganizationAction, requireMembership } from "./lib/organizationAccess";
import { ensureConsoleProject } from "./lib/projectAccess";
import { releaseNfeEventHold, requestNfeCancellation, requestNfeVoiding } from "./nfeEvents";
import { getNfeIssuance, nfeIssuanceRows } from "./nfeIssuance";

/**
 * Console of the NF-e 55 issuance (ADR 0016, slice 3): the company's NF-e profile, its sandbox
 * numbering and the issuances of every project. Reading the profile, the logo and the numbering
 * needs access to the company; the issuances and voidings, also a reading role. Changing the profile
 * and the first number, owner or admin (ADR 0016, §8). Issuing stays with the REST and the SDK in
 * this delivery; production has no NF-e issuance and is refused by the helpers. Cancelling and
 * voiding one number (#595): owner, admin or operator; voiding a range, owner or admin. The
 * console generates the idempotency key per submit attempt.
 */

const scope = { organizationId: v.id("organizations"), companyId: v.id("companies") };

export const profile = query({
  args: scope,
  returns: v.union(v.null(), nfeProfileView),
  handler: async (ctx, { organizationId, companyId }) => {
    await requireCompany(ctx, organizationId, companyId);
    const row = await nfeProfileOf(ctx, companyId);
    return row
      ? {
          stateRegistration: row.stateRegistration,
          taxRegime: row.taxRegime,
          regularIbsCbs: row.regularIbsCbs ?? false,
          series: row.series,
          cityCode: row.cityCode,
          phone: row.phone ?? null,
          version: row.version,
          updatedAt: row.updatedAt,
        }
      : null;
  },
});

/** Creates (`expectedVersion` 0) or replaces the profile; owner or admin, never on demonstration. */
export const saveProfile = mutation({
  args: { ...scope, ...nfeProfileFields, expectedVersion: v.number() },
  returns: v.object({ version: v.number(), changed: v.boolean() }),
  handler: async (ctx, { organizationId, companyId, expectedVersion, ...input }) => {
    const { user, company } = await requireCompany(ctx, organizationId, companyId, true);
    if (company.kind === "demonstration") return deny("DEMONSTRATION_READ_ONLY");
    refuseArchived(company);
    const current = await nfeProfileOf(ctx, companyId);
    if ((current?.version ?? 0) !== expectedVersion) return deny("NFE_PROFILE_CHANGED");
    const fields = normalizeNfeProfile(input, company.address.state);
    const now = Date.now();
    if (!current) {
      await ctx.db.insert("nfeProfiles", {
        organizationId,
        companyId,
        ...fields,
        version: 1,
        updatedBy: user._id,
        createdAt: now,
        updatedAt: now,
      });
      await companyAudit(ctx, company, user._id, "company.nfe_profile_created");
      return { version: 1, changed: true };
    }
    const same =
      current.stateRegistration === fields.stateRegistration &&
      current.taxRegime === fields.taxRegime &&
      (current.regularIbsCbs ?? false) === (fields.regularIbsCbs ?? false) &&
      current.series === fields.series &&
      current.cityCode === fields.cityCode &&
      (current.phone ?? "") === (fields.phone ?? "");
    if (same) return { version: current.version, changed: false };
    // `replace` drops the phone when the new profile has none. Issuances already accepted keep
    // the issuer frozen in their snapshot.
    await ctx.db.replace("nfeProfiles", current._id, {
      organizationId,
      companyId,
      ...fields,
      version: current.version + 1,
      updatedBy: user._id,
      createdAt: current.createdAt,
      updatedAt: now,
    });
    await companyAudit(ctx, company, user._id, "company.nfe_profile_updated");
    return { version: current.version + 1, changed: true };
  },
});

/**
 * The company's DANFE logo (#1129): its bytes for the preview and what was checked. Every member
 * with access to the company reads it, as the profile.
 */
export const logo = query({
  args: scope,
  returns: v.union(v.null(), nfeLogoView),
  handler: async (ctx, { organizationId, companyId }) => {
    await requireCompany(ctx, organizationId, companyId);
    const row = await nfeLogoOf(ctx, organizationId, companyId);
    return row
      ? {
          bytes: row.bytes,
          sha256: row.sha256,
          format: row.format,
          width: row.width,
          height: row.height,
          size: row.size,
          updatedAt: row.updatedAt,
        }
      : null;
  },
});

/** The owner or admin of a declared, active company with an NF-e profile. */
async function logoManager(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  companyId: Id<"companies">,
) {
  const access = await requireCompany(ctx, organizationId, companyId, true);
  if (access.company.kind === "demonstration") return deny("DEMONSTRATION_READ_ONLY");
  refuseArchived(access.company);
  if (!(await nfeProfileOf(ctx, companyId))) return deny("NFE_PROFILE_REQUIRED");
  return access;
}

/** Before `nfeLogoWorker.setLogo` decodes anything: who sends, and a budget for the decoding. */
export const authorizeLogo = internalMutation({
  args: scope,
  returns: v.null(),
  handler: async (ctx, { organizationId, companyId }) => {
    await logoManager(ctx, organizationId, companyId);
    await limitOrganizationAction(ctx, "nfe-logo", organizationId, NFE_LOGOS_PER_MINUTE);
    return null;
  },
});

/**
 * Stores the logo `nfeLogoWorker.setLogo` decoded, checking the access again: it may have changed
 * meanwhile. The DANFE cache key takes its SHA-256, so a new logo renders a new PDF and the old
 * one is never served for it.
 */
export const storeLogo = internalMutation({
  args: { ...scope, ...nfeLogoFields },
  returns: v.object({ changed: v.boolean() }),
  handler: async (ctx, { organizationId, companyId, ...fields }) => {
    const { user, company } = await logoManager(ctx, organizationId, companyId);
    const current = await nfeLogoOf(ctx, organizationId, companyId);
    if (current?.sha256 === fields.sha256) return { changed: false };
    const row = {
      organizationId,
      companyId,
      ...fields,
      updatedBy: user._id,
      updatedAt: Date.now(),
    };
    if (current) await ctx.db.replace("nfeLogos", current._id, row);
    else await ctx.db.insert("nfeLogos", row);
    await companyAudit(ctx, company, user._id, "company.nfe_logo_updated");
    return { changed: true };
  },
});

/** Removes the logo: the next DANFE of each issued NF-e is rendered without it. */
export const removeLogo = mutation({
  args: scope,
  returns: v.object({ changed: v.boolean() }),
  handler: async (ctx, { organizationId, companyId }) => {
    const { user, company } = await logoManager(ctx, organizationId, companyId);
    const current = await nfeLogoOf(ctx, organizationId, companyId);
    if (!current) return { changed: false };
    await ctx.db.delete("nfeLogos", current._id);
    await companyAudit(ctx, company, user._id, "company.nfe_logo_removed");
    return { changed: true };
  },
});

/**
 * Sandbox numbering: the profile's series plus every series that already has a sequence. Read to
 * the end, which `canonicalSeries` bounds: a series left out would show as free (#1254).
 */
export const sequences = query({
  args: scope,
  returns: v.array(nfeSequenceView),
  handler: async (ctx, { organizationId, companyId }) => {
    await requireCompany(ctx, organizationId, companyId);
    const current = await nfeProfileOf(ctx, companyId);
    const rows = (
      await ctx.db
        .query("nfeSequences")
        .withIndex("by_companyId_and_environment_and_series", (q) =>
          q.eq("companyId", companyId).eq("environment", "sandbox"),
        )
        .take(MAX_NFE_SERIES + 1)
    ).filter((row) => row.organizationId === organizationId);
    const views: Array<Infer<typeof nfeSequenceView>> = rows.map((row) => {
      const start = row.start ?? 1;
      return {
        environment: row.environment,
        series: row.series,
        start,
        next: row.last < MAX_NFE_NUMBER ? row.last + 1 : null,
        locked: row.last >= start,
        startSetAt: row.startSetAt ?? null,
      };
    });
    if (current && !rows.some((row) => row.series === current.series))
      views.push({
        environment: "sandbox",
        series: current.series,
        start: 1,
        next: 1,
        locked: false,
        startSetAt: null,
      });
    return views.sort((a, b) => Number(a.series) - Number(b.series));
  },
});

/**
 * First NF-e number of a series in the sandbox, for a company that already issued with it
 * elsewhere. Only while no number of the series was reserved: afterwards the numbering never moves.
 * Owner or admin, never on demonstration; audited (`company.nfe_start_set`).
 */
export const setStart = mutation({
  args: { ...scope, series: v.string(), start: v.number() },
  returns: v.object({ series: v.string(), start: v.number(), changed: v.boolean() }),
  handler: async (ctx, { organizationId, companyId, series, start }) => {
    const { user, company } = await requireCompany(ctx, organizationId, companyId, true);
    if (company.kind === "demonstration") return deny("DEMONSTRATION_READ_ONLY");
    refuseArchived(company);
    const current = await nfeProfileOf(ctx, companyId);
    if (!current) return deny("NFE_PROFILE_REQUIRED");
    const normalized = canonicalSeries(series);
    if (normalized === null) return deny("NFE_PROFILE_INVALID", { field: "series" });
    if (!Number.isSafeInteger(start) || start < 1 || start > MAX_NFE_NUMBER)
      return deny("NFE_PROFILE_INVALID", { field: "start" });
    const row = await ctx.db
      .query("nfeSequences")
      .withIndex("by_companyId_and_environment_and_series", (q) =>
        q.eq("companyId", companyId).eq("environment", "sandbox").eq("series", normalized),
      )
      .unique();
    if (row && row.last >= (row.start ?? 1)) return deny("NFE_START_LOCKED");
    if ((row?.start ?? 1) === start) return { series: normalized, start, changed: false };
    // The same row the reservation patches: Convex serializes both, so no number is reserved
    // under the old start after this commits.
    const now = Date.now();
    const fields = {
      last: start - 1,
      start,
      startSetBy: user._id,
      startSetAt: now,
      updatedAt: now,
    };
    if (row) await ctx.db.patch("nfeSequences", row._id, fields);
    else
      await ctx.db.insert("nfeSequences", {
        organizationId,
        companyId,
        environment: "sandbox",
        series: normalized,
        ...fields,
      });
    await companyAudit(ctx, company, user._id, "company.nfe_start_set");
    return { series: normalized, start, changed: true };
  },
});

const listArgs = v.object({
  ...scope,
  cursor: v.union(v.string(), v.null()),
  limit: v.number(),
  /** A state, or the issuances whose cancellation waits for a person's decision (#1307). */
  state: v.optional(v.union(nfeIssuanceState, v.literal("cancellation_held"))),
});
/** Issuances of the company in the sandbox, every project's, newest first. */
export const list = query({
  args: listArgs.fields,
  returns: v.object({
    page: v.array(nfeIssuanceListView),
    nextCursor: v.union(v.string(), v.null()),
  }),
  handler: (ctx, args) => listConsoleNfeIssuances(ctx, args),
});

/** The page of `list`; exported for its read benchmark (`issuanceLists.benchmark.test.ts`). */
export async function listConsoleNfeIssuances(
  ctx: QueryCtx,
  { organizationId, companyId, cursor, limit, state }: Infer<typeof listArgs>,
) {
  const where = { organizationId, companyId, environment: "sandbox" as const };
  const { rows, nextCursor } =
    state === "cancellation_held"
      ? await heldCancellationRows(ctx, where, { cursor, limit })
      : await nfeIssuanceRows(ctx, where, { cursor, limit, ...(state ? { state } : {}) });
  return { page: await Promise.all(rows.map((row) => nfeIssuanceListRow(ctx, row))), nextCursor };
}

/** Each row reads its whole issuance (up to 256 KiB), and more than this held at once is rare. */
const HELD_CANCELLATIONS_PAGE = 10;

/**
 * The issuances with a held cancellation, the latest hold first, by the index of the held ones: the
 * console warns of them however old (#1307). An issuance has at most one request in progress, so
 * none repeats.
 */
async function heldCancellationRows(
  ctx: QueryCtx,
  where: {
    organizationId: Id<"organizations">;
    companyId: Id<"companies">;
    environment: "sandbox";
  },
  { cursor, limit }: { cursor: string | null; limit: number },
) {
  // Proves that the company is the organization's: the index starts at it.
  await nfeIssuanceAccess(ctx, where, "read");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) return deny("INVALID_PAGINATION");
  const binding = JSON.stringify([
    "nfe-cancellations-held",
    where.organizationId,
    where.companyId,
    where.environment,
  ]);
  const batch = await paginateBound(
    ctx.db
      .query("nfeCancellations")
      .withIndex("by_companyId_environment_state_protocol_status_hold_at", (q) =>
        q
          .eq("companyId", where.companyId)
          .eq("environment", where.environment)
          .eq("state", "processing")
          .eq("protocol.status", undefined)
          // Without a hold the field is absent, which the index orders before any number.
          .gte("hold.at", 0),
      )
      .order("desc"),
    binding,
    cursor,
    // A byte ceiling would count the cancellations, not the issuances read below: fewer rows do.
    { numItems: Math.min(limit, HELD_CANCELLATIONS_PAGE) },
  );
  const rows = await Promise.all(
    batch.page.map((row) => ctx.db.get("nfeIssuances", row.nfeIssuanceId)),
  );
  return {
    rows: rows.filter((row) => row !== null),
    nextCursor: batch.nextCursor,
  };
}

/**
 * The issuance as the REST serves it, plus what only the console shows (#919): the hold of each
 * cancellation request and its release, and whether the voiding of its number is held, kept out of
 * the public view. The held voiding's range and reason stay in `voidings`: it may cover issuances
 * of other projects.
 */
export const detail = query({
  args: { ...scope, issuanceId: v.string() },
  returns: v.object({
    ...nfeIssuanceView.fields,
    // Why a pending event does not move (#1518): its operation's state, null once the event ended.
    cancellations: v.array(
      v.object({ ...nfeCancellationView.fields, operationState: v.union(v.string(), v.null()) }),
    ),
    voiding: v.union(
      v.object({
        ...nfeIssuanceVoidingView.fields,
        operationState: v.union(v.string(), v.null()),
      }),
      v.null(),
    ),
    cancellationDecisions: v.array(
      v.object({ cancellationId: v.id("nfeCancellations"), ...nfeEventDecisionView.fields }),
    ),
    voidingHeld: v.boolean(),
  }),
  handler: async (ctx, { organizationId, companyId, issuanceId }) => {
    const view = await getNfeIssuance(
      ctx,
      { organizationId, companyId, environment: "sandbox" },
      issuanceId,
    );
    const cancellations = [];
    const cancellationDecisions = [];
    for (const item of view.cancellations) {
      const row = (await ctx.db.get("nfeCancellations", item.id))!;
      const pending = row.state === "processing";
      const decided = !!row.hold || !!row.release;
      const op = pending || decided ? await ctx.db.get("operations", row.operationId) : null;
      cancellations.push({ ...item, operationState: pending ? operationStateOf(op) : null });
      if (!decided) continue;
      cancellationDecisions.push({
        cancellationId: row._id,
        ...(await eventDecision(ctx, row, op)),
      });
    }
    const { voidingId } = (await ctx.db.get("nfeIssuances", view.id))!;
    const voiding = voidingId ? await ctx.db.get("nfeVoidings", voidingId) : null;
    return {
      ...view,
      cancellations,
      voiding: view.voiding && {
        ...view.voiding,
        operationState: voiding && (await processingOperationState(ctx, voiding)),
      },
      cancellationDecisions,
      voidingHeld: !!voiding && isHeld(voiding),
    };
  },
});

/**
 * One-minute download ticket for a preserved XML of the issuance, redeemed at
 * `/v1/document-download` like the imported originals; `documentDownloads.authorize` checks the
 * member, its company access and the XML again. The voiding of a range across projects is not the
 * issuance's XML (`voidingOf`), here as in the REST.
 */
export const artifactTicket = mutation({
  args: { ...scope, issuanceId: v.string(), artifactId: v.string() },
  returns: v.object({ token: v.string(), expiresAt: v.number() }),
  handler: async (ctx, { issuanceId, artifactId, ...where }) => {
    const sandbox = { ...where, environment: "sandbox" as const };
    const { member } = await nfeIssuanceAccess(ctx, sandbox, "read");
    const issuance = await scopedNfeIssuance(ctx, sandbox, issuanceId);
    const artifact = await nfeIssuanceArtifact(ctx, issuance, artifactId);
    return issueTicket(ctx, sandbox, member!, artifact.id, { nfeIssuanceId: issuance._id });
  },
});

/** The console's requests run under the organization's console project, in the sandbox. */
async function consoleScope(
  ctx: MutationCtx,
  scope: { organizationId: Id<"organizations">; companyId: Id<"companies"> },
) {
  const { membership } = await requireMembership(ctx, scope.organizationId);
  return {
    ...scope,
    projectId: await ensureConsoleProject(ctx, membership),
    environment: "sandbox" as const,
  };
}

/** Cancellation (110111) of an authorized issuance of any project of the company. */
export const cancel = mutation({
  args: { ...scope, idempotencyKey: v.string(), issuanceId: v.string(), justification: v.string() },
  returns: v.object({ reused: v.boolean(), issuanceId: v.id("nfeIssuances") }),
  handler: async (ctx, { idempotencyKey, issuanceId, justification, ...where }) => {
    const result = await requestNfeCancellation(
      ctx,
      await consoleScope(ctx, where),
      idempotencyKey,
      {
        issuanceId,
        justification,
      },
    );
    return { reused: result.reused, issuanceId: result.issuance.id };
  },
});

/** Voiding of one rejected issuance's number (`issuanceId`) or of a range of rejected numbers. */
export const voidNumbers = mutation({
  args: {
    ...scope,
    idempotencyKey: v.string(),
    justification: v.string(),
    target: v.union(
      v.object({ issuanceId: v.string() }),
      v.object({ series: v.string(), first: v.number(), last: v.number() }),
    ),
  },
  returns: v.object({ reused: v.boolean(), voidingId: v.id("nfeVoidings") }),
  handler: async (ctx, { idempotencyKey, justification, target, ...where }) => {
    const result = await requestNfeVoiding(ctx, await consoleScope(ctx, where), idempotencyKey, {
      ...target,
      justification,
    });
    return { reused: result.reused, voidingId: result.voidingId };
  },
});

/**
 * Ends a held cancellation or voiding by the decision of an owner or admin who checked the
 * authority (#919): the evidence is kept on the request, nothing is sent, and the invoice or the
 * numbers are free for a new request. Repeating it answers `reused`.
 */
export const releaseHold = mutation({
  args: {
    ...scope,
    target: v.union(v.object({ cancellationId: v.string() }), v.object({ voidingId: v.string() })),
    evidence: v.string(),
  },
  returns: v.object({ reused: v.boolean() }),
  handler: async (ctx, { target, evidence, ...where }) =>
    releaseNfeEventHold(ctx, await consoleScope(ctx, where), { ...target, evidence }),
});

/**
 * The company's voidings in the sandbox, newest first, with their range and preserved XML, for
 * whoever reads the issuances (`list`). Paginated to the end: a held voiding is only decided from
 * its row here (`releaseHold`), so none may fall out of reach (#1255). With `held`, only those
 * waiting for that decision, by their own index: the console warns of them however old (#1281).
 */
const voidingsArgs = v.object({
  ...scope,
  cursor: v.union(v.string(), v.null()),
  limit: v.number(),
  held: v.optional(v.boolean()),
});
export const voidings = query({
  args: voidingsArgs.fields,
  returns: v.object({
    page: v.array(nfeVoidingViewValidator),
    nextCursor: v.union(v.string(), v.null()),
  }),
  handler: (ctx, args) => listNfeVoidings(ctx, args),
});

/** The page of `voidings`; exported for the proof of what `held` reads. */
export async function listNfeVoidings(
  ctx: QueryCtx,
  { organizationId, companyId, cursor, limit, held = false }: Infer<typeof voidingsArgs>,
) {
  // Proves that the company is the organization's: the index of the held ones starts at it.
  await nfeIssuanceAccess(ctx, { organizationId, companyId, environment: "sandbox" }, "read");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) return deny("INVALID_PAGINATION");
  const binding = JSON.stringify([
    held ? "nfe-voidings-held" : "nfe-voidings",
    organizationId,
    companyId,
    "sandbox",
  ]);
  const table = ctx.db.query("nfeVoidings");
  const rows = held
    ? table.withIndex("by_companyId_environment_state_protocol_status_hold_at", (q) =>
        q
          .eq("companyId", companyId)
          .eq("environment", "sandbox")
          .eq("state", "processing")
          .eq("protocol.status", undefined)
          // Without a hold the field is absent, which the index orders before any number.
          .gte("hold.at", 0),
      )
    : table.withIndex("by_organizationId_and_companyId_and_environment_and_createdAt", (q) =>
        q
          .eq("organizationId", organizationId)
          .eq("companyId", companyId)
          .eq("environment", "sandbox"),
      );
  const batch = await paginateBound(rows.order("desc"), binding, cursor, { numItems: limit });
  return {
    page: await Promise.all(batch.page.map((row) => nfeVoidingView(ctx, row))),
    nextCursor: batch.nextCursor,
  };
}

/**
 * One-minute download ticket for a preserved XML of a voiding of the list, as `artifactTicket`.
 * Here the range across projects and the released or rejected voiding have their download, which
 * no issuance serves (`voidingOf`).
 */
export const voidingTicket = mutation({
  args: { ...scope, voidingId: v.string(), artifactId: v.string() },
  returns: v.object({ token: v.string(), expiresAt: v.number() }),
  handler: async (ctx, { voidingId, artifactId, ...where }) => {
    const sandbox = { ...where, environment: "sandbox" as const };
    const { member } = await nfeIssuanceAccess(ctx, sandbox, "read");
    const { voiding, artifact } = await nfeVoidingArtifact(ctx, sandbox, voidingId, artifactId);
    return issueTicket(ctx, sandbox, member!, artifact._id, { nfeVoidingId: voiding._id });
  },
});
