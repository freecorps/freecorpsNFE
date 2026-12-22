import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { reserveKeyRecovery } from "./captures";
import { certificateHead } from "./lib/certificateAccess";
import { captureKeyTask } from "./lib/captureValues";
import { clockOf } from "./lib/clock";
import { companyArchived } from "./lib/companyArchive";
import { firstId } from "./lib/coldArchiveOrigin";
import { loadScopedDocument, readTask, type DocumentScope } from "./lib/documentCore";
import { environmentServed } from "./lib/environmentAccess";
import {
  ROW_SENDS,
  acceptedManifestTerms,
  companyBlock,
  manifestProfile,
  noteForAwareness,
  outcomeValue,
  sendsOf,
} from "./lib/manifestation";
import { MANIFEST_TERMS_SHA256, MANIFEST_TERMS_VERSION } from "./lib/manifestationTerms";
import {
  ALREADY_MANIFESTED,
  MANIFEST_HOUR,
  isRegistered,
  manifestTask,
  maySent,
  outcomeOf,
  type ManifestationOutcome,
} from "./lib/manifestationValues";
import { recordAudit } from "./lib/operationalAudit";
import { memberAccess } from "./lib/operationAccess";
import { companyScopeFields, operationState } from "./lib/operationValues";
import { deny, limitOrganizationAction } from "./lib/organizationAccess";
import { ensureConsoleProject, isConsoleProject } from "./lib/projectAccess";
import { siteCompanyRefusal } from "./lib/siteCapture";

/**
 * Ciência da Operação of one received NF-e in the console (#590; ADR 0007, amendment of
 * 10/12/2026): a person asks, note by note, and the worker sends one event. There is no REST route,
 * batch nor automatic request. Reading follows the document's own access; asking takes an owner or
 * admin. An awareness already asked is answered as it is before any other condition, so a repeated
 * click never opens a second one.
 */

const noteArgs = { ...companyScopeFields, documentId: v.string() };
type NoteArgs = DocumentScope & { documentId: string };
const manages = (membership: Doc<"memberships">) =>
  membership.role === "owner" || membership.role === "admin";

/** The person's access to the note, under the same rule as reading it, and its row, if any. */
async function noteAccess(ctx: QueryCtx, args: NoteArgs, write: boolean) {
  const scope = {
    organizationId: args.organizationId,
    companyId: args.companyId,
    environment: args.environment,
  };
  const access = await memberAccess(ctx, { ...scope, task: readTask }, write);
  const { doc } = await loadScopedDocument(ctx, scope, args.documentId);
  if (doc.model !== "55" || doc.direction) return deny("NOT_FOUND");
  const row = await ctx.db
    .query("nfeManifestations")
    .withIndex("by_organizationId_and_companyId_and_environment_and_accessKey", (q) =>
      q
        .eq("organizationId", scope.organizationId)
        .eq("companyId", scope.companyId)
        .eq("environment", scope.environment)
        .eq("accessKey", doc.fiscalKey),
    )
    .unique();
  return { ...access, scope, doc, row };
}
/** The same access, for an owner or admin. */
async function managedNote(ctx: MutationCtx, args: NoteArgs) {
  const note = await noteAccess(ctx, args, true);
  if (!manages(note.membership)) return deny("SCOPE_DENIED");
  return note;
}

/** Why the company cannot send now, in the order a person can solve it; no deadline in a query. */
async function companyRefusal(ctx: QueryCtx, scope: DocumentScope) {
  const profile = manifestProfile(scope.environment);
  if (!profile) return "MANIFESTATION_DISABLED";
  if (profile === "local") return null;
  const now = clockOf(ctx);
  const head = await certificateHead(ctx, scope.companyId);
  if (!head?.activeId) return "CERTIFICATE_UNAVAILABLE";
  return siteCompanyRefusal(ctx, scope, head.activeId, now);
}

/** A send whose answer is kept and was never read: the result is known without sending again. */
const isUnread = (send: Doc<"nfeManifestationSends">) =>
  send.answeredAt !== undefined && send.readAt === undefined;
const isLive = (op: Doc<"operations"> | null) =>
  !!op && !["succeeded", "failed", "paused"].includes(op.state);

const view = v.object({
  /** Whether this deployment sends the event for the environment at all. */
  available: v.boolean(),
  canManage: v.boolean(),
  terms: v.object({
    version: v.string(),
    accepted: v.union(
      v.null(),
      v.object({ acceptedAt: v.number(), acceptedBy: v.union(v.string(), v.null()) }),
    ),
  }),
  /** Why a new event is not possible for this note now, as far as a query can tell. */
  refusal: v.union(v.string(), v.null()),
  manifestation: v.union(
    v.null(),
    v.object({
      outcome: outcomeValue,
      requestedAt: v.number(),
      requestedBy: v.union(v.string(), v.null()),
      /** The current operation, while it works or once it ended. */
      operation: v.union(
        v.null(),
        v.object({
          id: v.id("operations"),
          state: operationState,
          live: v.boolean(),
          generation: v.number(),
          nextAttemptAt: v.number(),
          code: v.union(v.string(), v.null()),
        }),
      ),
      /** From when an uncertain result can be checked or a new event asked; `null` when neither. */
      checkAt: v.union(v.number(), v.null()),
      retryAt: v.union(v.number(), v.null()),
      /** Why an uncertain result cannot be checked now, when the company is what prevents it. */
      checkRefusal: v.union(v.string(), v.null()),
    }),
  ),
  /**
   * The full XML: already here, being searched by key, offered as a search, or brought by the
   * integration that owns the capture; `withheld` while the company takes no new query, and `none`
   * before the awareness allows it.
   */
  xml: v.union(
    v.literal("available"),
    v.literal("searching"),
    v.literal("offered"),
    v.literal("integration"),
    v.literal("withheld"),
    v.literal("none"),
  ),
});

/** The key query is a read: an unknown result or an earlier manifestation also justifies it. */
const releasesXml = (outcome: ManifestationOutcome) =>
  isRegistered(outcome) ||
  outcome.state === "uncertain" ||
  (outcome.state === "rejected" && outcome.code === ALREADY_MANIFESTED);

async function xmlState(
  ctx: QueryCtx,
  doc: Doc<"fiscalDocuments">,
  row: Doc<"nfeManifestations"> | null,
  outcome: ManifestationOutcome | null,
) {
  if (doc.completeness === 2) return "available" as const;
  if (!row || !outcome || !releasesXml(outcome)) return "none" as const;
  if (isLive(row.xmlOperationId ? await ctx.db.get("operations", row.xmlOperationId) : null))
    return "searching" as const;
  const stream = await ctx.db
    .query("captureStreams")
    .withIndex("by_companyId_and_environment_and_service", (q) =>
      q
        .eq("companyId", row.companyId)
        .eq("environment", row.environment)
        .eq("service", "nfe-distribution"),
    )
    .first();
  const project = stream ? await ctx.db.get("projects", stream.projectId) : null;
  return project && !isConsoleProject(project) ? ("integration" as const) : ("offered" as const);
}

/**
 * Whether `fetchXml` would be refused for the company itself: archived (#1040), or with the capture
 * withdrawn, which keeps the reading of the note and not a new query. Only `get` asks: the mutation
 * answers with the refusal's own code.
 */
const xmlWithheld = async (
  ctx: QueryCtx,
  company: Doc<"companies">,
  { environment }: DocumentScope,
) =>
  companyArchived(company) ||
  !(await environmentServed(ctx, company, environment, captureKeyTask.scope));

const requested = {
  operationId: v.union(v.id("operations"), v.null()),
  reused: v.boolean(),
};

type Requested = { operationId: Id<"operations"> | null; reused: boolean };

/** What the note's page shows about its awareness: any reader of the document sees the result. */
export const get = query({
  args: noteArgs,
  returns: view,
  handler: async (ctx, args) => {
    const { membership, company, scope, doc, row } = await noteAccess(ctx, args, false);
    const canManage = manages(membership);
    const nameOf = async (id: Id<"memberships">) => {
      const person = canManage ? await ctx.db.get("memberships", id) : null;
      return person?.organizationId === scope.organizationId ? person.name : null;
    };
    const accepted = await acceptedManifestTerms(ctx, scope.companyId, MANIFEST_TERMS_VERSION);
    const note = await noteForAwareness(ctx, {
      ...scope,
      accessKey: doc.fiscalKey,
      documentId: doc._id,
    });
    const sends = row ? await sendsOf(ctx, row._id) : [];
    const outcome = row ? outcomeOf(sends) : null;
    const op = row?.operationId ? await ctx.db.get("operations", row.operationId) : null;
    const live = isLive(op);
    const last = sends.findLast(maySent);
    const waitUntil = Math.max(
      last ? last.startedAt + MANIFEST_HOUR : 0,
      await companyBlock(ctx, scope, 0),
    );
    const full = sends.length >= ROW_SENDS;
    const refused = await companyRefusal(ctx, scope);
    const uncertain = outcome?.state === "uncertain" && !live;
    // `check` reads a kept answer before any refusal or wait, since nothing is sent.
    const unread = sends.some(isUnread);
    const xml = await xmlState(ctx, doc, row, outcome);
    return {
      available: manifestProfile(scope.environment) !== null,
      canManage,
      terms: {
        version: MANIFEST_TERMS_VERSION,
        accepted: accepted && {
          acceptedAt: accepted.createdAt,
          acceptedBy: await nameOf(accepted.membershipId),
        },
      },
      // An archived company takes no new event under any profile (`operations.reserve`), and still
      // checks the one it sent.
      refusal: note.code ?? (companyArchived(company) ? "COMPANY_ARCHIVED" : refused),
      manifestation:
        row && outcome
          ? {
              outcome,
              requestedAt: row.requestedAt,
              requestedBy: await nameOf(row.membershipId),
              operation: op && {
                id: op._id,
                state: op.state,
                live,
                generation: op.generation,
                nextAttemptAt: op.nextAttemptAt,
                code: op.code ?? null,
              },
              checkAt: !uncertain ? null : unread ? 0 : refused || full ? null : waitUntil,
              retryAt:
                ["not-sent", "not-processed"].includes(outcome.state) && !live && !full
                  ? waitUntil
                  : null,
              checkRefusal: uncertain && !unread ? refused : null,
            }
          : null,
      xml:
        xml === "offered" && (await xmlWithheld(ctx, company, scope)) ? ("withheld" as const) : xml,
    };
  },
});

/**
 * An owner or admin accepts the current terms for the company. Insert only, with the person, the
 * version and the SHA-256 of its archived text; accepting them again changes nothing.
 */
export const acceptTerms = mutation({
  args: { ...noteArgs, terms: v.string() },
  returns: v.object({ terms: v.string() }),
  handler: async (ctx, { terms, ...args }) => {
    const { membership, scope } = await managedNote(ctx, args);
    await limitOrganizationAction(ctx, "manifestation", scope.organizationId, 30);
    if (!manifestProfile(scope.environment)) return deny("MANIFESTATION_DISABLED");
    if (terms !== MANIFEST_TERMS_VERSION) return deny("MANIFESTATION_TERMS_REQUIRED");
    if (!(await acceptedManifestTerms(ctx, scope.companyId, terms))) {
      await ctx.db.insert("nfeManifestationTerms", {
        organizationId: scope.organizationId,
        companyId: scope.companyId,
        membershipId: membership._id,
        version: terms,
        sha256: MANIFEST_TERMS_SHA256,
        createdAt: Date.now(),
      });
      await recordAudit(ctx, {
        organizationId: scope.organizationId,
        companyId: scope.companyId,
        environment: scope.environment,
        actor: `membership:${membership._id}`,
        action: "manifestation.terms_accepted",
        target: scope.companyId,
      });
    }
    return { terms };
  },
});

/** Opens the operation of a new request of the row, in the console's project. */
async function open(
  ctx: MutationCtx,
  note: Awaited<ReturnType<typeof managedNote>>,
  checking: boolean,
): Promise<Requested> {
  const { scope, doc, membership, row } = note;
  const request = (row?.request ?? 0) + 1;
  const fields = {
    documentId: doc._id,
    membershipId: membership._id,
    // Checking repeats what the previous request sent, under the terms that request had.
    terms: checking && row ? row.terms : MANIFEST_TERMS_VERSION,
    request,
    requestedAt: Date.now(),
    checking,
  };
  if (row) await ctx.db.patch("nfeManifestations", row._id, fields);
  const manifestationId =
    row?._id ??
    (await ctx.db.insert("nfeManifestations", {
      ...scope,
      ...fields,
      accessKey: doc.fiscalKey,
      createdAt: Date.now(),
    }));
  const { operationId }: { operationId: Id<"operations"> } = await ctx.runMutation(
    internal.operations.reserve,
    {
      ...scope,
      projectId: await ensureConsoleProject(ctx, membership),
      // The idempotency namespace names no company: the row's first ID and the request number,
      // both made here, are unique in it.
      key: `manifest:${row ? firstId(row) : manifestationId}:${request}`,
      task: manifestTask,
      request: JSON.stringify({ manifestationId }),
    },
  );
  await ctx.db.patch("nfeManifestations", manifestationId, { operationId });
  return { operationId, reused: false };
}
const waitFor = (until: number) =>
  until > Date.now() ? deny("MANIFESTATION_WAIT", { availableAt: until }) : null;

/** "Dar ciência": the first event of the note, or a new one once the last provably registered nothing. */
export const request = mutation({
  args: noteArgs,
  returns: v.object(requested),
  handler: async (ctx, args): Promise<Requested> => {
    const note = await managedNote(ctx, args);
    const { row, scope, doc } = note;
    const sends = row ? await sendsOf(ctx, row._id) : [];
    const op = row?.operationId ? await ctx.db.get("operations", row.operationId) : null;
    if (row && (isLive(op) || !["not-sent", "not-processed"].includes(outcomeOf(sends).state)))
      return { operationId: op?._id ?? null, reused: true };
    await limitOrganizationAction(ctx, "manifestation", scope.organizationId, 30);
    const refused = await companyRefusal(ctx, scope);
    if (refused) return deny(refused);
    const eligible = await noteForAwareness(ctx, {
      ...scope,
      accessKey: doc.fiscalKey,
      documentId: doc._id,
    });
    if (eligible.code) return deny(eligible.code);
    if (!(await acceptedManifestTerms(ctx, scope.companyId, MANIFEST_TERMS_VERSION)))
      return deny("MANIFESTATION_TERMS_REQUIRED");
    if (sends.length >= ROW_SENDS) return deny("MANIFESTATION_ATTEMPTS_EXHAUSTED");
    const last = sends.findLast(maySent);
    if (last) waitFor(last.startedAt + MANIFEST_HOUR);
    waitFor(await companyBlock(ctx, scope, Date.now()));
    return open(ctx, note, false);
  },
});

/**
 * "Conferir resultado" of an uncertain awareness: sends the same signed event again, which either
 * finds the registration (`573`) or makes it now. An answer kept and never read is read instead,
 * with nothing sent. It needs no deadline, plan nor summary: it finishes what was already asked.
 */
export const check = mutation({
  args: noteArgs,
  returns: v.object(requested),
  handler: async (ctx, args): Promise<Requested> => {
    const note = await managedNote(ctx, args);
    const { row, scope } = note;
    if (!row) return deny("NOT_FOUND");
    const sends = await sendsOf(ctx, row._id);
    const op = row.operationId ? await ctx.db.get("operations", row.operationId) : null;
    if (isLive(op) || outcomeOf(sends).state !== "uncertain")
      return { operationId: op?._id ?? null, reused: true };
    await limitOrganizationAction(ctx, "manifestation", scope.organizationId, 30);
    const unread = sends.findLast(isUnread);
    if (unread) {
      await ctx.scheduler.runAfter(0, internal.manifestationWorker.read, { sendId: unread._id });
      return { operationId: op?._id ?? null, reused: true };
    }
    const refused = await companyRefusal(ctx, scope);
    if (refused) return deny(refused);
    if (sends.length >= ROW_SENDS) return deny("MANIFESTATION_ATTEMPTS_EXHAUSTED");
    waitFor(sends.findLast(maySent)!.startedAt + MANIFEST_HOUR);
    waitFor(await companyBlock(ctx, scope, Date.now()));
    return open(ctx, note, true);
  },
});

/** "Buscar XML completo": the key query of the capture, again, for a note that is still a summary. */
export const fetchXml = mutation({
  args: noteArgs,
  returns: v.object(requested),
  handler: async (ctx, args): Promise<Requested> => {
    const { row, scope, doc, membership } = await managedNote(ctx, args);
    const outcome = row ? outcomeOf(await sendsOf(ctx, row._id)) : null;
    const state = await xmlState(ctx, doc, row, outcome);
    if (!row || state === "none") return deny("MANIFESTATION_XML_NOT_RELEASED");
    if (state === "available" || state === "searching")
      return { operationId: row.xmlOperationId ?? null, reused: true };
    if (state === "integration") return deny("INTEGRATION_RECORD");
    const { operationId, reused } = await reserveKeyRecovery(
      ctx,
      { ...scope, projectId: await ensureConsoleProject(ctx, membership) },
      row.accessKey,
      `manifest-xml:${firstId(row)}:${row.xmlOperationId ?? "0"}`,
    );
    await ctx.db.patch("nfeManifestations", row._id, { xmlOperationId: operationId });
    return { operationId, reused };
  },
});
