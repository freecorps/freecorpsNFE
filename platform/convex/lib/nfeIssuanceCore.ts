import { accessKeyStates, normalizeCnpj } from "@freecorps/fiscal-core";
import type { NfeIssueRequest, NfeIssuer } from "@freecorps/fiscal-nfe/issuance-request";
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { requirePlatformEnvironment } from "../environment";
import { currentRow } from "./coldArchiveCurrent";
import { originalId } from "./coldArchiveOrigin";
import { coveredIssuances, eachCovered } from "./nfeEventCore";
import {
  operationStateOf,
  processingOperationState,
  type CompanyIssuanceScope,
  type IssuanceScope,
} from "./issuanceCore";
import { byKind } from "./issuanceOriginal";
import { authenticateKey, keyAccess, memberAccess } from "./operationAccess";
import type { OriginalSource } from "./documentValues";
import { deny, requireMembership } from "./organizationAccess";
import { servedOriginal } from "./originalStore";
import { projectGrant } from "./projectAccess";
import {
  MAX_NFE_NUMBER,
  MAX_NFE_SERIES,
  NFE_CANCEL_SCOPE,
  NFE_HOMOLOGATION_TRANSPORT,
  NFE_ISSUE_SCOPE,
  nfeCancelTask,
  nfeIssueTask,
  nfeVoidTask,
  type NfeIssuanceInput,
  type NfeIssuanceListView,
  type NfeIssuanceView,
  type NfeTransport,
} from "./nfeIssuanceValues";

export type NfeScope = IssuanceScope;
/** `cancel` covers the cancellation and the voiding (#595), under `nfe:cancel`. */
export type NfeAction = "issue" | "cancel" | "read";

/**
 * Production has no NF-e issuance in this delivery (ADR 0016, §7). A global answer, the same for
 * every company, so it can come right after the caller is known and before any company check.
 */
const refuseProduction = (environment: string) => {
  if (environment !== "sandbox") deny("NFE_ISSUANCE_PRODUCTION_UNAVAILABLE");
};

/** Reading accepts either NF-e scope: `nfe:issue` when held, else `nfe:cancel`. */
export const readNfeScopeOf = (held: readonly string[]) =>
  !held.includes(NFE_ISSUE_SCOPE) && held.includes(NFE_CANCEL_SCOPE)
    ? NFE_CANCEL_SCOPE
    : NFE_ISSUE_SCOPE;

/**
 * Issuing needs `nfe:issue`; cancelling and voiding, `nfe:cancel`; reading, `nfe:issue` or
 * `nfe:cancel`. The NFS-e scopes never reach the NF-e (ADR 0016, §8). API keys go through `keyAccess` (key scope, environment, company and
 * active project grant); members through `memberAccess` (company access and role: owner, admin or
 * operator issue; viewer also reads). A Stripe connection has no NF-e issuance. Production is
 * refused once the caller is authenticated, before any company is looked at.
 */
export async function nfeIssuanceAccess(
  ctx: QueryCtx,
  scope: CompanyIssuanceScope,
  action: NfeAction,
  keyHash?: string,
) {
  if (keyHash !== undefined) {
    if (!scope.projectId) return deny("NOT_FOUND");
    const key = await authenticateKey(ctx, keyHash);
    if (key.organizationId !== scope.organizationId) return deny("NOT_FOUND");
    refuseProduction(scope.environment);
    let taskScope: string = action === "cancel" ? NFE_CANCEL_SCOPE : NFE_ISSUE_SCOPE;
    if (action === "read") {
      // A key holds only the scopes it shares with the project's grant (`keyAccess`).
      const granted = (await projectGrant(ctx, scope.projectId, scope.companyId))?.scopes ?? [];
      taskScope = readNfeScopeOf(granted.filter((held) => key.scopes.includes(held)));
    }
    const checked = await keyAccess(ctx, keyHash, {
      organizationId: scope.organizationId,
      projectId: scope.projectId,
      companyId: scope.companyId,
      environment: scope.environment,
      task: { scope: taskScope as typeof NFE_ISSUE_SCOPE },
    });
    return { actor: `key:${checked._id}`, company: null, role: null, member: null };
  }
  await requireMembership(ctx, scope.organizationId);
  refuseProduction(scope.environment);
  const member = await memberAccess(
    ctx,
    {
      organizationId: scope.organizationId,
      companyId: scope.companyId,
      environment: scope.environment,
      task: { scope: action === "cancel" ? NFE_CANCEL_SCOPE : NFE_ISSUE_SCOPE },
    },
    action !== "read",
  );
  const { user, company, membership } = member;
  return { actor: `user:${user._id}`, company, role: membership.role, member };
}

/**
 * The transport of a new issuance (ADR 0016, §7): the SEFAZ homologation for the companies the
 * deployment lists (`nfeHomologationCompanies`: both variables, sandbox only), the synthetic
 * authority for every other company. A partial or malformed gate lists nobody, so it closes.
 */
export function nfeTransportFor(scope: Pick<NfeScope, "environment" | "companyId">): NfeTransport {
  refuseProduction(scope.environment);
  return requirePlatformEnvironment().nfeHomologationCompanies.has(scope.companyId)
    ? NFE_HOMOLOGATION_TRANSPORT
    : "simulated";
}

/**
 * Whether the deployment still serves the transport frozen at acceptance. The simulator never
 * leaves the platform, so it is always served in the sandbox: adding the company to the list
 * does not strand its simulated issuances. The homologation is read again, so removing the
 * company (or either variable) stops any new submission, consultation and certificate use.
 */
export function nfeTransportServed(
  issuance: Pick<Doc<"nfeIssuances">, "environment" | "companyId" | "transport">,
) {
  if (issuance.environment !== "sandbox") return false;
  if (issuance.transport === "simulated") return true;
  try {
    return nfeTransportFor(issuance) === issuance.transport;
  } catch {
    return false;
  }
}

/**
 * Vault policy of `nfe.issue`, `nfe.cancel` and `nfe.void`: the company's A1 opens only for the
 * request of this operation (the issuance, the cancellation or the voiding it created), and only
 * when every issuance it touches is of the operation's organization, company and environment,
 * frozen with the SEFAZ homologation, while the deployment still lists the company. Never throws,
 * so the vault always audits its answer.
 */
export async function nfeCertificateAllowed(ctx: QueryCtx, op: Doc<"operations">) {
  if (op.environment !== "sandbox") return false;
  let issuances: Array<Doc<"nfeIssuances"> | null>;
  if (op.task.name === nfeIssueTask.name)
    issuances = [
      await ctx.db
        .query("nfeIssuances")
        .withIndex("by_operationId", (q) => q.eq("operationId", op._id))
        .unique(),
    ];
  else if (op.task.name === nfeCancelTask.name) {
    const cancellation = await ctx.db
      .query("nfeCancellations")
      .withIndex("by_operationId", (q) => q.eq("operationId", op._id))
      .unique();
    issuances =
      cancellation && sameScope(cancellation, op)
        ? [await ctx.db.get("nfeIssuances", cancellation.nfeIssuanceId)]
        : [];
  } else if (op.task.name === nfeVoidTask.name) {
    const voiding = await ctx.db
      .query("nfeVoidings")
      .withIndex("by_operationId", (q) => q.eq("operationId", op._id))
      .unique();
    const covered = voiding && sameScope(voiding, op) ? await coveredIssuances(ctx, voiding) : [];
    // Every number of the range still held by this voiding, or none: a partial range never signs.
    issuances = voiding && covered.length === voiding.last - voiding.first + 1 ? covered : [];
  } else return false;
  return (
    issuances.length > 0 &&
    issuances.every(
      (issuance) =>
        !!issuance &&
        sameScope(issuance, op) &&
        issuance.transport === NFE_HOMOLOGATION_TRANSPORT &&
        nfeTransportServed(issuance),
    )
  );
}
const sameScope = (
  row: Pick<Doc<"nfeIssuances">, "organizationId" | "companyId" | "environment">,
  op: Doc<"operations">,
) =>
  row.organizationId === op.organizationId &&
  row.companyId === op.companyId &&
  row.environment === op.environment;

/** Canonical JSON: object keys sorted, arrays and values as they are. */
export function canonicalJson(value: unknown): string {
  const normalize = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(normalize);
    if (item && typeof item === "object")
      return Object.fromEntries(
        Object.entries(item as Record<string, unknown>)
          .filter(([, inner]) => inner !== undefined)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, inner]) => [key, normalize(inner)]),
      );
    return item;
  };
  return JSON.stringify(normalize(value));
}

export async function sha256Hex(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------------------------------------
// Profile

/** Canonical series: "1", never "001" (the sequence and the key read the same series). */
export function canonicalSeries(value: string) {
  const trimmed = value.trim();
  if (!/^\d{1,3}$/.test(trimmed) || Number(trimmed) > MAX_NFE_SERIES) return null;
  return String(Number(trimmed));
}

/**
 * The NF-e profile fields as stored: inscrição estadual (2 to 14 digits), CRT 1 or 3, series 0 to
 * 889, the IBGE code of a municipality of the company's UF and an optional phone (6 to 14 digits).
 */
export function normalizeNfeProfile(
  input: {
    stateRegistration: string;
    taxRegime: string;
    regularIbsCbs?: boolean;
    series: string;
    cityCode: string;
    phone?: string;
  },
  companyState: string,
) {
  const invalid = (field: string): never => {
    throw new ConvexError({ code: "NFE_PROFILE_INVALID", field });
  };
  const stateRegistration = input.stateRegistration.replace(/[.\-/\s]/g, "");
  if (!/^\d{2,14}$/.test(stateRegistration)) invalid("stateRegistration");
  const taxRegime = input.taxRegime.trim();
  if (taxRegime !== "1" && taxRegime !== "3") invalid("taxRegime");
  if (input.regularIbsCbs && taxRegime !== "1") invalid("regularIbsCbs");
  const series = canonicalSeries(input.series) ?? invalid("series");
  const cityCode = input.cityCode.trim();
  if (!/^\d{7}$/.test(cityCode)) invalid("cityCode");
  if (accessKeyStates[cityCode.slice(0, 2)] !== companyState.trim().toUpperCase())
    invalid("cityCode");
  const phone = input.phone?.replace(/\D/g, "");
  if (phone !== undefined && phone !== "" && !/^\d{6,14}$/.test(phone)) invalid("phone");
  return {
    stateRegistration,
    taxRegime,
    ...(input.regularIbsCbs ? { regularIbsCbs: true } : {}),
    series,
    cityCode,
    ...(phone ? { phone } : {}),
  };
}

export async function nfeProfileOf(ctx: QueryCtx, companyId: Id<"companies">) {
  return ctx.db
    .query("nfeProfiles")
    .withIndex("by_companyId", (q) => q.eq("companyId", companyId))
    .unique();
}

/** The company's DANFE logo (#1129), only inside the organization that owns the company. */
export async function nfeLogoOf(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  companyId: Id<"companies">,
) {
  const row = await ctx.db
    .query("nfeLogos")
    .withIndex("by_companyId", (q) => q.eq("companyId", companyId))
    .unique();
  return row?.organizationId === organizationId ? row : null;
}

/** What a company needs before a number is reserved, in the order the request meets it. */
export function nfeIssuerRefusal(company: Doc<"companies">, profile: Doc<"nfeProfiles"> | null) {
  if (company.kind === "demonstration") return "ISSUANCE_DEMONSTRATION_DENIED";
  if (!profile) return "NFE_PROFILE_REQUIRED";
  // The profile was checked against the company's UF when saved; the company may have moved.
  if (accessKeyStates[profile.cityCode.slice(0, 2)] !== company.address.state.trim().toUpperCase())
    return "NFE_PROFILE_INVALID";
  return null;
}

/** The issuer of the NF-e, from the company and its profile; the request never brings it. */
export function nfeIssuerOf(company: Doc<"companies">, profile: Doc<"nfeProfiles">): NfeIssuer {
  const address = company.address;
  const complement = address.complement.trim();
  return {
    cnpj: company.cnpj,
    name: company.name.trim(),
    stateRegistration: profile.stateRegistration,
    taxRegime: profile.taxRegime,
    ...(profile.regularIbsCbs ? { regularIbsCbs: true } : {}),
    address: {
      street: address.street.trim(),
      number: address.number.trim(),
      ...(complement ? { complement } : {}),
      district: address.district.trim(),
      cityCode: profile.cityCode,
      cityName: address.city.trim(),
      state: address.state.trim().toUpperCase(),
      postalCode: address.postalCode.replace(/\D/g, ""),
      ...(profile.phone ? { phone: profile.phone } : {}),
    },
  };
}

/**
 * The whole request the core checks and builds: the integrator's input plus the issuer. The
 * contract accepts the recipient's CNPJ with punctuation; an invalid one goes on as sent, for the
 * core to refuse.
 */
export function nfeRequestOf(input: NfeIssuanceInput, issuer: NfeIssuer): NfeIssueRequest {
  const cnpj = normalizeCnpj(input.recipient.cnpj) ?? input.recipient.cnpj;
  return {
    ...(input as unknown as Omit<NfeIssueRequest, "issuer">),
    recipient: { ...input.recipient, cnpj },
    issuer,
  };
}

// ---------------------------------------------------------------------------------------------
// Numbering

/**
 * Next number of the series, in the transaction that creates the issuance: Convex serializes it
 * with every other reservation and with `setNfeStart`, so a number is never handed out twice. A
 * number is never given back, whatever happens to its issuance (ADR 0016, §4).
 */
export async function reserveNfeNumber(ctx: MutationCtx, scope: NfeScope, series: string) {
  const row = await ctx.db
    .query("nfeSequences")
    .withIndex("by_companyId_and_environment_and_series", (q) =>
      q.eq("companyId", scope.companyId).eq("environment", scope.environment).eq("series", series),
    )
    .unique();
  const number = (row?.last ?? 0) + 1;
  if (number > MAX_NFE_NUMBER) return deny("NFE_NUMBER_EXHAUSTED");
  if (row) await ctx.db.patch("nfeSequences", row._id, { last: number, updatedAt: Date.now() });
  else
    await ctx.db.insert("nfeSequences", {
      organizationId: scope.organizationId,
      companyId: scope.companyId,
      environment: scope.environment,
      series,
      last: number,
      updatedAt: Date.now(),
    });
  return number;
}

// ---------------------------------------------------------------------------------------------
// Rows and view

export type NfeSnapshot = {
  version: string;
  request: NfeIssueRequest;
  assignment: {
    environment: "homologation";
    series: string;
    number: string;
    issuedAt: string;
    software: string;
  };
};

export async function nfeIssuanceEvent(
  ctx: MutationCtx,
  issuance: Doc<"nfeIssuances">,
  kind: Doc<"nfeIssuanceEvents">["kind"],
  code?: string,
  operationId?: Id<"operations">,
) {
  await ctx.db.insert("nfeIssuanceEvents", {
    organizationId: issuance.organizationId,
    nfeIssuanceId: issuance._id,
    kind,
    ...(code ? { code } : {}),
    ...(operationId ? { operationId } : {}),
    createdAt: Date.now(),
  });
}

/** The issuance by id within the scope; without `projectId` (console), any project's. */
export async function scopedNfeIssuance(ctx: QueryCtx, scope: CompanyIssuanceScope, id: string) {
  // An ID of before a rehydration resolves through the organization's map (ADR 0009, §6).
  const issuance = await currentRow(ctx, scope.organizationId, "nfeIssuances", id);
  if (
    !issuance ||
    issuance.organizationId !== scope.organizationId ||
    (scope.projectId !== undefined && issuance.projectId !== scope.projectId) ||
    issuance.companyId !== scope.companyId ||
    issuance.environment !== scope.environment
  )
    return deny("NOT_FOUND");
  return issuance;
}

/** The published document of the authorized `nfeProc`, once its processing published it. */
async function publishedDocument(ctx: QueryCtx, issuance: Doc<"nfeIssuances">) {
  if (!issuance.documentArtifactId) return null;
  const artifact = await ctx.db.get("documentArtifacts", issuance.documentArtifactId);
  const documentId = artifact?.documentId;
  if (!documentId || artifact.organizationId !== issuance.organizationId) return null;
  const document = await ctx.db.get("fiscalDocuments", documentId);
  return document?.publishedVersionId ? document._id : null;
}

/** The authorized `nfeProc`, kept among the documents' originals, of this issuance only. */
export async function authorizedOriginal(ctx: QueryCtx, issuance: Doc<"nfeIssuances">) {
  if (!issuance.documentArtifactId) return null;
  const row = await ctx.db.get("documentArtifacts", issuance.documentArtifactId);
  return row && row.organizationId === issuance.organizationId && row.source === "issued-xml"
    ? row
    : null;
}

type VoidingRange = {
  voiding: Doc<"nfeVoidings">;
  /** The projects of the numbers covered; the reading stops at the second one. */
  projects: Set<Id<"projects">>;
  artifacts: Array<Doc<"nfeIssuanceArtifacts">>;
};
/**
 * The voidings already read by one page, by id (#1412). It keeps what the database holds, never an
 * answer about access: `voidingOf` compares it with each issuance.
 */
export type VoidingRanges = Map<Id<"nfeVoidings">, VoidingRange | null>;

async function readVoidingRange(
  ctx: QueryCtx,
  id: Id<"nfeVoidings">,
): Promise<VoidingRange | null> {
  const voiding = await ctx.db.get("nfeVoidings", id);
  if (!voiding) return null;
  const projects = new Set<Id<"projects">>();
  for await (const row of eachCovered(ctx, voiding)) {
    projects.add(row.projectId);
    if (projects.size > 1) break;
  }
  const artifacts =
    projects.size > 1
      ? []
      : await ctx.db
          .query("nfeIssuanceArtifacts")
          .withIndex("by_voidingId", (q) => q.eq("voidingId", id))
          .take(10);
  return { voiding, projects, artifacts };
}

/**
 * The voiding holding the issuance's number. It is `own` when every number it covers is of the
 * issuance's project: only then its XML (`void-request`, `void-proc`) is the issuance's, in the
 * view and in the download. A console range across projects keeps it in the console's list.
 */
async function voidingOf(
  ctx: QueryCtx,
  issuance: Doc<"nfeIssuances">,
  ranges: VoidingRanges = new Map(),
) {
  if (!issuance.voidingId) return null;
  let range = ranges.get(issuance.voidingId);
  if (range === undefined) {
    range = await readVoidingRange(ctx, issuance.voidingId);
    ranges.set(issuance.voidingId, range);
  }
  if (!range || range.voiding.organizationId !== issuance.organizationId) return null;
  const own = [...range.projects].every((projectId) => projectId === issuance.projectId);
  return { voiding: range.voiding, own, artifacts: own ? range.artifacts : [] };
}

const LISTED_CANCELLATIONS = 50;
const LISTED_ARTIFACTS = 100;
/** The registered `procEventoNFe` of each cancellation of this issuance, among the originals. */
export async function cancellationOriginals(ctx: QueryCtx, issuance: Doc<"nfeIssuances">) {
  const rows = await ctx.db
    .query("nfeCancellations")
    .withIndex("by_nfeIssuanceId", (q) => q.eq("nfeIssuanceId", issuance._id))
    .order("desc")
    .take(LISTED_CANCELLATIONS + 1);
  const cancellations = rows.slice(0, LISTED_CANCELLATIONS);
  const found = [];
  for (const row of cancellations) {
    const original = row.documentArtifactId
      ? await ctx.db.get("documentArtifacts", row.documentArtifactId)
      : null;
    if (
      original &&
      original.organizationId === issuance.organizationId &&
      original.source === "issued-xml"
    )
      found.push({ cancellation: row, original });
  }
  return { cancellations, found, truncated: rows.length > LISTED_CANCELLATIONS };
}

/**
 * One preserved XML of the issuance, by an id its view lists: the authorized `nfeProc` and the
 * registered `procEventoNFe` among the documents' originals, or a file of the issuance. The REST
 * and the console ticket share it; the caller already proved access to the issuance.
 */
export async function nfeIssuanceArtifact(
  ctx: QueryCtx,
  issuance: Doc<"nfeIssuances">,
  artifactId: string,
): Promise<{
  id: Id<"documentArtifacts"> | Id<"nfeIssuanceArtifacts">;
  source: OriginalSource;
  kind: NfeIssuanceView["artifacts"][number]["kind"];
}> {
  // The caller may send the ID the original had before a reactivation (#1061).
  const requested = await currentRow(ctx, issuance.organizationId, "documentArtifacts", artifactId);
  const authorized = await authorizedOriginal(ctx, issuance);
  if (requested && authorized?._id === requested._id)
    return { id: authorized._id, source: await servedOriginal(ctx, authorized), kind: "nfe-proc" };
  const { found } = await cancellationOriginals(ctx, issuance);
  const cancelProc = found.find(({ original }) => original._id === requested?._id)?.original;
  if (cancelProc)
    return {
      id: cancelProc._id,
      source: await servedOriginal(ctx, cancelProc),
      kind: "cancel-proc",
    };
  const row = await currentRow(ctx, issuance.organizationId, "nfeIssuanceArtifacts", artifactId);
  if (!row || row.organizationId !== issuance.organizationId) return deny("NOT_FOUND");
  // The voiding's XML may name other projects' numbers: only the issuance's own voiding serves it.
  const voidXml = row.kind === "void-request" || row.kind === "void-proc";
  const held = voidXml ? await voidingOf(ctx, issuance) : null;
  if (
    voidXml ? !held?.own || row.voidingId !== held.voiding._id : row.nfeIssuanceId !== issuance._id
  )
    return deny("NOT_FOUND");
  return {
    id: row._id,
    source: { storageId: row.storageId, sha256: row.sha256, size: row.size },
    kind: row.kind,
  };
}

/**
 * One preserved XML of a voiding, by an id the console's list shows (`nfeVoidingView`). Only the
 * console asks: the range may cover numbers of several projects, and after a released hold or a
 * rejection no issuance points to the voiding any more. The caller already proved access to the
 * company; the voiding is a selector and proves its scope here.
 */
export async function nfeVoidingArtifact(
  ctx: QueryCtx,
  scope: Pick<CompanyIssuanceScope, "organizationId" | "companyId" | "environment">,
  voidingId: string,
  artifactId: string,
) {
  const voiding = await currentRow(ctx, scope.organizationId, "nfeVoidings", voidingId);
  const row = await currentRow(ctx, scope.organizationId, "nfeIssuanceArtifacts", artifactId);
  if (
    !voiding ||
    voiding.organizationId !== scope.organizationId ||
    voiding.companyId !== scope.companyId ||
    voiding.environment !== scope.environment ||
    !row ||
    row.organizationId !== scope.organizationId ||
    row.voidingId !== voiding._id
  )
    return deny("NOT_FOUND");
  return { voiding, artifact: row };
}

/** The console list's row (`nfeIssuanceListView`): the fields of `nfeIssuanceView` its table shows. */
export async function nfeIssuanceListRow(
  ctx: QueryCtx,
  issuance: Doc<"nfeIssuances">,
): Promise<NfeIssuanceListView> {
  return {
    id: issuance._id,
    state: issuance.state,
    operationState: await processingOperationState(ctx, issuance),
    series: issuance.series,
    number: issuance.number,
    issuedAt: issuance.summary.issuedAt,
    recipient: { cnpj: issuance.summary.recipientCnpj, name: issuance.summary.recipientName },
    invoiceAmount: issuance.summary.invoiceAmount,
    rejections: issuance.rejections ?? [],
  };
}

/** The whole view. A page passes the same `ranges` to every row, so each range is read once. */
export async function nfeIssuanceView(
  ctx: QueryCtx,
  issuance: Doc<"nfeIssuances">,
  ranges?: VoidingRanges,
): Promise<NfeIssuanceView> {
  const op = await ctx.db.get("operations", issuance.operationId);
  // The voiding's XML may cover other projects' numbers: it is the issuance's only when the
  // voiding is its project's alone (`voidingOf`); otherwise only the console lists it.
  const held = await voidingOf(ctx, issuance, ranges);
  // Read by kind, descending: the NF-e first, then the cancellation events, newest first (#1350).
  const files = await ctx.db
    .query("nfeIssuanceArtifacts")
    .withIndex("by_nfeIssuanceId_and_kind", (q) =>
      q.eq("nfeIssuanceId", issuance._id).lt("kind", "void-proc"),
    )
    .order("desc")
    .take(LISTED_ARTIFACTS + 1);
  const artifacts = [
    ...files.slice(0, LISTED_ARTIFACTS).sort(byKind),
    ...(held?.artifacts ?? []).filter((row) => row.organizationId === issuance.organizationId),
  ];
  const authorized = await authorizedOriginal(ctx, issuance);
  const { cancellations, found, truncated } = await cancellationOriginals(ctx, issuance);
  const cancelProcs = found.map(({ cancellation, original }) => ({
    id: original._id as string,
    ...originalId(original),
    kind: "cancel-proc" as const,
    cancellationId: cancellation._id,
    sha256: original.sha256,
    size: original.size,
    createdAt: original.importedAt,
  }));
  return {
    id: issuance._id,
    ...originalId(issuance),
    projectId: issuance.projectId,
    companyId: issuance.companyId,
    environment: issuance.environment,
    operationId: issuance.operationId,
    operationState: operationStateOf(op),
    state: issuance.state,
    transport: issuance.transport,
    series: issuance.series,
    number: issuance.number,
    issuedAt: issuance.summary.issuedAt,
    recipient: { cnpj: issuance.summary.recipientCnpj, name: issuance.summary.recipientName },
    invoiceAmount: issuance.summary.invoiceAmount,
    accessKey: issuance.accessKey ?? null,
    protocol: issuance.protocol ?? null,
    recoveredByConsult: issuance.recoveredByConsult ?? false,
    documentId: await publishedDocument(ctx, issuance),
    code: issuance.code ?? null,
    rejections: issuance.rejections ?? [],
    cancellations: cancellations.map((row) => ({
      id: row._id,
      ...originalId(row),
      operationId: row.operationId,
      sequence: row.sequence,
      state: row.state,
      justification: row.justification,
      requestedAt: row.requestedAt,
      protocol: row.protocol ?? null,
      recoveredByConsult: row.recoveredByConsult ?? false,
      code: row.code ?? null,
      rejections: row.rejections ?? [],
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
    voiding: held
      ? {
          state: held.voiding.state,
          protocol: held.voiding.protocol ?? null,
          code: held.voiding.code ?? null,
        }
      : null,
    artifacts: [
      ...artifacts.map((row) => ({
        id: row._id as string,
        ...originalId(row),
        kind: row.kind,
        cancellationId: row.cancellationId ?? null,
        sha256: row.sha256,
        size: row.size,
        createdAt: row.createdAt,
      })),
      ...(authorized
        ? [
            {
              id: authorized._id as string,
              ...originalId(authorized),
              kind: "nfe-proc" as const,
              cancellationId: null,
              sha256: authorized.sha256,
              size: authorized.size,
              createdAt: authorized.importedAt,
            },
          ]
        : []),
      ...cancelProcs,
    ],
    ...(truncated || files.length > LISTED_ARTIFACTS ? { historyTruncated: true as const } : {}),
    version: issuance.version,
    createdAt: issuance.createdAt,
    updatedAt: issuance.updatedAt,
  };
}
