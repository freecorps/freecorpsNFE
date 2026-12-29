import { decimal, multiply, normalizeCnpj, quantize, validCpf } from "@freecorps/fiscal-core";
import {
  buildDpsId,
  cnpjFitsLayout,
  dhBrasilia,
  hojeBrasilia,
  ibsCbsRequirement,
  isCalendarDate,
  resolveRoute,
  subitemFromCTribNac,
} from "@freecorps/fiscal-nfse/pure";
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { requirePlatformEnvironment } from "../environment";
import { baseEnvironment } from "./environmentAccess";
import { issuanceRelease, issuanceReleaseState } from "./issuanceRelease";
import { certificateHead, certificateUsable } from "./certificateAccess";
import { isAmount, isCompetence, isIssRate } from "./issuanceRules";
import {
  campinasSeries,
  hasControl,
  stripPunctuation,
  validEmail,
  validMunicipalityCode,
} from "./nfseProfileRules";
import { exchangeRuleIn } from "./nfseProfile";
import type { NfseActivity } from "./nfseProfileValues";
import { exchangeRuleOf } from "./issuanceExchange";
import { checkIssuance, municipalReadingOf, serviceCodeOf } from "./municipalParameters";
import { adhesionWorldOf } from "./municipalAdhesion";
import { deny } from "./organizationAccess";
import { publicError } from "./publicErrors";
import { currentRow } from "./coldArchiveCurrent";
import { originalId } from "./coldArchiveOrigin";
import { artifactOf, byKind } from "./issuanceOriginal";
import { authenticateKey, keyAccess, memberAccess } from "./operationAccess";
import { projectGrant } from "./projectAccess";
import { awaitsConfirmation, connectionAccess } from "./stripeAccess";
import {
  CANCEL_SCOPE,
  FOREIGN_CURRENCIES,
  ISSUE_SCOPE,
  SNAPSHOT_VERSION,
  cancelEventTask,
  cancelTask,
  dpsLayoutOf,
  issueTask,
  tpAmbOf,
  type IssuanceInput,
  type IssuanceListView,
  type IssuanceView,
  type SefinApi,
  type TransportMode,
} from "./issuanceValues";

export type IssuanceScope = {
  organizationId: Id<"organizations">;
  projectId: Id<"projects">;
  companyId: Id<"companies">;
  environment: "sandbox" | "production";
};
export const scopeOf = (scope: IssuanceScope): IssuanceScope => ({
  organizationId: scope.organizationId,
  projectId: scope.projectId,
  companyId: scope.companyId,
  environment: scope.environment,
});

function invalid(code: string, field?: string): never {
  throw new ConvexError(field ? { code, field } : { code });
}

export type IssuanceAction = "issue" | "cancel" | "read";
/** Reading accepts either issuance scope: `documents:issue` when held, else `documents:cancel`. */
export const readScopeOf = (held: readonly string[]) =>
  !held.includes(ISSUE_SCOPE) && held.includes(CANCEL_SCOPE) ? CANCEL_SCOPE : ISSUE_SCOPE;
/**
 * Task scope a read is checked against. Members hold what the project grant of the company holds;
 * a key holds only the scopes it shares with that grant, since `keyAccess` needs the scope in
 * both. The console listing and download tickets use it too, so they follow the same rule as `get`.
 */
export async function issuanceReadTask(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  companyId: Id<"companies">,
  keyScopes?: readonly string[],
) {
  const granted = (await projectGrant(ctx, projectId, companyId))?.scopes ?? [];
  const held = keyScopes ? granted.filter((scope) => keyScopes.includes(scope)) : granted;
  return { scope: readScopeOf(held) };
}
/** The console works on the company: its scope may omit the project. */
export type CompanyIssuanceScope = Omit<IssuanceScope, "projectId"> & {
  projectId?: Id<"projects">;
};
/**
 * Issuing needs `documents:issue`, cancelling `documents:cancel`; reading accepts either, so a key
 * that only cancels can still follow its request. API keys go through `keyAccess` (key scope,
 * environment, company and active project grant). Members go through `memberAccess`, with no
 * project or grant: access to the company, any reading role, and owner, admin or operator to
 * issue and cancel.
 */
export async function issuanceAccess(
  ctx: QueryCtx,
  scope: CompanyIssuanceScope,
  action: IssuanceAction,
  keyHash?: string,
  connectionId?: Id<"stripeConnections">,
) {
  if (connectionId !== undefined) {
    // Stripe connection (ADR 0006): issues and cancels under its project's grant, never reads.
    if (!scope.projectId || action === "read" || keyHash !== undefined) return deny("NOT_FOUND");
    const base = scopeOf({ ...scope, projectId: scope.projectId });
    await connectionAccess(ctx, connectionId, {
      ...base,
      task: { scope: action === "cancel" ? CANCEL_SCOPE : ISSUE_SCOPE },
    });
    return `stripe:${connectionId}`;
  }
  if (keyHash !== undefined) {
    if (!scope.projectId) return deny("NOT_FOUND");
    const base = scopeOf({ ...scope, projectId: scope.projectId });
    const task =
      action === "read"
        ? await issuanceReadTask(
            ctx,
            base.projectId,
            base.companyId,
            (await authenticateKey(ctx, keyHash)).scopes,
          )
        : { scope: action === "cancel" ? CANCEL_SCOPE : ISSUE_SCOPE };
    const key = await keyAccess(ctx, keyHash, { ...base, task });
    return `key:${key._id}`;
  }
  const { user } = await memberAccess(
    ctx,
    {
      organizationId: scope.organizationId,
      companyId: scope.companyId,
      environment: scope.environment,
      task: { scope: action === "cancel" ? CANCEL_SCOPE : ISSUE_SCOPE },
    },
    action !== "read",
  );
  return `user:${user._id}`;
}

/**
 * Real transport in the sandbox (ADR 0004 §8, phase 3): the deployment variable **and** the
 * company in the allowlist (`FNFE_NFSE_RESTRICTED_COMPANIES`), both read by the profile. The
 * hosted profile serves several organizations; one variable alone would send every company with
 * an A1 in the vault to the tax authority.
 */
export function restrictedTransportAllowed(companyId: string) {
  return requirePlatformEnvironment().restrictedCompanies.has(companyId);
}

/** Deployment choice for the environment. Production always talks to the real production. */
export function transportModeFor(
  scope: Pick<IssuanceScope, "environment" | "companyId">,
): TransportMode {
  if (scope.environment === "production") return "producao";
  return restrictedTransportAllowed(scope.companyId) ? "producao-restrita" : "simulated";
}

/**
 * Vault policy of the NFS-e purpose, read in the same transaction that audits the certificate
 * use. In the sandbox, only an issuance frozen with `producao-restrita` whose company is still
 * allowed by the deployment gets the certificate. In `production`, only an operation and an
 * issuance in `production`, frozen with `producao` for `sefin-nacional`, for which
 * `productionTransportAllowed` still says yes: the same answer the executor reads before each
 * attempt, so the two never disagree. The simulator never asks for a certificate.
 */
export async function issuanceCertificateAllowed(ctx: QueryCtx, op: Doc<"operations">) {
  let issuance: Doc<"issuances"> | null = null;
  if (op.task.name === issueTask.name)
    issuance = await ctx.db
      .query("issuances")
      .withIndex("by_operationId", (q) => q.eq("operationId", op._id))
      .unique();
  else if (op.task.name === cancelTask.name) {
    const cancellation = await ctx.db
      .query("issuanceCancellations")
      .withIndex("by_operationId", (q) => q.eq("operationId", op._id))
      .unique();
    issuance = cancellation ? await ctx.db.get("issuances", cancellation.issuanceId) : null;
  } else if (op.task.name === cancelEventTask.name)
    issuance = (await cancelEventReadOf(ctx, op))?.issuance ?? null;
  if (
    !issuance ||
    issuance.organizationId !== op.organizationId ||
    issuance.companyId !== op.companyId ||
    issuance.environment !== op.environment
  )
    return false;
  if (op.environment === "production")
    return (
      transportModeFor(issuance) === "producao" &&
      (await productionTransportAllowed(
        ctx,
        issuance,
        op.task.name === issueTask.name ? "issue" : "cancel",
      ))
    );
  return (
    op.environment === "sandbox" &&
    issuance.transport === "producao-restrita" &&
    transportModeFor(issuance) === "producao-restrita"
  );
}

/** The cancellation whose event an operation of `cancelEventTask` reads, named by its request. */
export async function cancelEventReadOf(ctx: QueryCtx, op: Doc<"operations">) {
  if (op.task.name !== cancelEventTask.name) return null;
  const request = JSON.parse(op.request) as { cancellationId: string; round: number };
  const id = ctx.db.normalizeId("issuanceCancellations", request.cancellationId);
  const cancellation = id ? await ctx.db.get("issuanceCancellations", id) : null;
  const issuance = cancellation ? await ctx.db.get("issuances", cancellation.issuanceId) : null;
  return cancellation && issuance && issuance.organizationId === op.organizationId
    ? { cancellation, issuance, round: request.round }
    : null;
}

/** What a production transport is for: a new invoice, or the cancellation of a real one. */
export type ProductionPurpose = "issue" | "cancel";

/**
 * Why a request the issuance refuses before reading it would be refused, for the company and
 * environment (`GET /v1/issuance-readiness`). `refusal` is the code the request throws; the REST
 * answers it through `publicError`, which gives the reading its public `code`, so the two never
 * name different errors. The predicates behind the causes are the same functions the request calls
 * (`productionRequestRefusal`, `capacityAdmission`, `productionPlanMissing`, `issuerRefusals`,
 * `issuanceCertificate`, `activePlanRefusal`, `termsOfUseRefusal`). Whether the volume fits the
 * stock, the quotas and the rate depends on the request and the moment, and stays out.
 */
export const ISSUANCE_BLOCKERS = {
  COMPANY_ARCHIVED: {
    refusal: "COMPANY_ARCHIVED",
    message: "A empresa está arquivada e não recebe emissões novas.",
  },
  PRODUCTION_NOT_RELEASED: {
    refusal: "ISSUANCE_PRODUCTION_DISABLED",
    message:
      "A emissão em produção não está liberada para a empresa. Quem administra a empresa libera no painel.",
  },
  PRODUCTION_BLOCKED: {
    refusal: "ISSUANCE_PRODUCTION_DISABLED",
    message: "A Freecorps bloqueou a emissão em produção desta empresa.",
  },
  FISCAL_ISSUANCE_DISABLED: {
    refusal: "ISSUANCE_PRODUCTION_DISABLED",
    message: "A emissão com validade fiscal está desligada nesta instalação.",
  },
  PLAN_REQUIRED: {
    refusal: "PLAN_REQUIRED",
    message: "A organização não tem um plano atribuído com cotas explícitas.",
  },
  PLAN_INACTIVE: {
    refusal: "PLAN_INACTIVE",
    message: "O plano da organização está fora da vigência.",
  },
  CAPACITY_INVENTORY_REQUIRED: {
    refusal: "CAPACITY_INVENTORY_REQUIRED",
    message: "O inventário de capacidade da organização precisa ser concluído pela Freecorps.",
  },
  PLAN_WITHOUT_PRODUCTION: {
    refusal: "PLAN_REQUIRED",
    message: "O plano da organização não inclui produção; o plano Sandbox só inclui o Sandbox.",
  },
  DEMONSTRATION_COMPANY: {
    refusal: "ISSUANCE_DEMONSTRATION_DENIED",
    message: "Empresa de demonstração não emite NFS-e.",
  },
  PROFILE_MISSING: {
    refusal: "NFSE_PROFILE_REQUIRED",
    message: "A empresa não tem perfil NFS-e. Cadastre-o no painel antes de emitir.",
  },
  ISSUER_CNPJ_UNSUPPORTED: {
    refusal: "ISSUANCE_ISSUER_CNPJ_UNSUPPORTED",
    message:
      "O leiaute da NFS-e deste ambiente ainda só aceita CNPJ numérico, e o da empresa tem letras.",
  },
  MUNICIPALITY_NOT_ADHERENT: {
    refusal: "NFSE_ROUTE_UNSUPPORTED",
    message:
      "O município do prestador não aderiu ao Emissor Nacional, na leitura do ADN das últimas 24 horas: prestador não optante do Simples Nacional emite pelo emissor da prefeitura, que esta plataforma não suporta.",
  },
  CERTIFICATE_MISSING: {
    refusal: "CERTIFICATE_UNAVAILABLE",
    message: "A empresa não tem certificado A1 ativo no cofre.",
  },
  CERTIFICATE_EXPIRED: {
    refusal: "CERTIFICATE_UNAVAILABLE",
    message: "O certificado A1 ativo da empresa está vencido.",
  },
  CERTIFICATE_UNUSABLE: {
    refusal: "CERTIFICATE_UNAVAILABLE",
    message:
      "O certificado A1 ativo da empresa não pode ser usado agora: ainda não começou a valer ou não está completo no cofre.",
  },
  TERMS_OF_USE_REQUIRED: {
    refusal: "TERMS_OF_USE_REQUIRED",
    message:
      "A organização precisa aceitar os termos de uso em vigor. Um proprietário aceita no painel.",
  },
} as const;
export type IssuanceBlockerCause = keyof typeof ISSUANCE_BLOCKERS;
export type IssuanceBlocker = { code: string; cause: IssuanceBlockerCause; message: string };
export const issuanceBlocker = (cause: IssuanceBlockerCause): IssuanceBlocker => ({
  code: publicError(new ConvexError({ code: ISSUANCE_BLOCKERS[cause].refusal })).error.code,
  cause,
  message: ISSUANCE_BLOCKERS[cause].message,
});

/**
 * Why the company may not ask for a new production invoice or the cancellation of one (ADR 0013),
 * or `null` when it may: only on the hosted site, a new invoice while the release holds, a
 * cancellation also after the company withdraws it, never after a Freecorps block or the general
 * cut. The request gate (`requireProductionGate`), the readiness reading and the console's
 * `canCancel` read it, so they cannot drift apart.
 */
export async function productionRequestRefusal(
  ctx: QueryCtx,
  company: Pick<Doc<"companies">, "_id" | "organizationId">,
  purpose: ProductionPurpose,
): Promise<"PRODUCTION_NOT_RELEASED" | "PRODUCTION_BLOCKED" | "FISCAL_ISSUANCE_DISABLED" | null> {
  if (baseEnvironment() !== "sandbox") return "PRODUCTION_NOT_RELEASED";
  const state = await issuanceReleaseState(ctx, company);
  if (state === "released" || (purpose === "cancel" && state === "withdrawn")) return null;
  if (state !== "cut") return "PRODUCTION_NOT_RELEASED";
  // `cut` is a Freecorps block of the company or the general switch of the deployment.
  return (await issuanceRelease(ctx, company))?.blocked
    ? "PRODUCTION_BLOCKED"
    : "FISCAL_ISSUANCE_DISABLED";
}
export async function productionRequestAllowed(
  ctx: QueryCtx,
  company: Pick<Doc<"companies">, "_id" | "organizationId">,
  purpose: ProductionPurpose,
) {
  return (await productionRequestRefusal(ctx, company, purpose)) === null;
}

/**
 * What the company itself lacks to issue, in the order the request refuses it: a demonstration
 * company never issues, and the request is checked against the NFS-e profile.
 */
export function issuerRefusals(
  company: Pick<Doc<"companies">, "kind">,
  profile: Doc<"nfseProfiles"> | null,
): IssuanceBlockerCause[] {
  return [
    ...(company.kind === "demonstration" ? (["DEMONSTRATION_COMPANY"] as const) : []),
    ...(profile ? [] : (["PROFILE_MISSING"] as const)),
  ];
}

/** The address of the Sefin a note accepted now goes to; only the real production has two. */
export const sefinApiFor = (target: string, transport: TransportMode): SefinApi | undefined =>
  transport === "producao" &&
  target === PRODUCTION_TARGET &&
  requirePlatformEnvironment().issuanceSefinApi === "v2"
    ? "v2"
    : undefined;

/** Whether the layout of the note's route takes the CNPJ, asked before a number is reserved. */
export const cnpjFitsRoute = (cnpj: string, target: string, transport: TransportMode) =>
  cnpjFitsLayout(cnpj, dpsLayoutOf(target, tpAmbOf(transport), sefinApiFor(target, transport)));

/**
 * The company's active A1 for a real transport, pinned by id and version, or why there is none
 * usable at `now`: the same `certificateUsable` the vault and the executor check again later.
 */
export async function issuanceCertificate(
  ctx: QueryCtx,
  scope: Pick<IssuanceScope, "organizationId" | "companyId">,
  now: number,
): Promise<
  | { pin: { id: Id<"certificates">; version: number } }
  | { cause: "CERTIFICATE_MISSING" | "CERTIFICATE_EXPIRED" | "CERTIFICATE_UNUSABLE" }
> {
  const head = await certificateHead(ctx, scope.companyId);
  const cert = head?.activeId ? await ctx.db.get("certificates", head.activeId) : null;
  if (!cert || cert.organizationId !== scope.organizationId || cert.companyId !== scope.companyId)
    return { cause: "CERTIFICATE_MISSING" };
  const pin = { id: cert._id, version: cert.version };
  if (await certificateUsable(ctx, scope, pin, now)) return { pin };
  // Expired only when the validity is the one thing missing: a revoked, incomplete or
  // not-yet-valid certificate past its date is still unusable, not merely expired.
  if (
    cert.state === "active" &&
    cert.envelope &&
    cert.metadata &&
    cert.metadata.notBefore <= now &&
    cert.metadata.notAfter <= now
  )
    return { cause: "CERTIFICATE_EXPIRED" };
  return { cause: "CERTIFICATE_UNUSABLE" };
}

/**
 * The target every activity of the profile routes to on `now`'s date in Brasília, or `null` when
 * they differ (Campinas sends some subitems to its own channel) or one has no route: what the
 * request's `resolveRoute` would pick whichever activity it names, issued today.
 */
export function profileTarget(profile: Doc<"nfseProfiles">, now: number) {
  const date = hojeBrasilia(new Date(now));
  const regime = profile.opSimpNac !== 1 ? "simples-nacional" : "nao-optante";
  const targets = new Set<string | null>();
  for (const activity of profile.activities) {
    try {
      const route = resolveRoute({
        municipioIbge: profile.municipalityCode,
        regime,
        formerSimples: profile.formerSimples,
        subitem: subitemFromCTribNac(activity.cTribNac),
        date,
      });
      targets.add(route.kind === "nacional" ? route.target : null);
    } catch {
      targets.add(null);
    }
  }
  const [only] = targets;
  return targets.size === 1 && only ? only : null;
}

/**
 * Whether a request carries `invoiceDate`: only an export in foreign currency whose profile
 * converts by the PTAX of the invoice date, and then it is required (#381); never otherwise.
 */
export const invoiceDateRule = (profile: Doc<"nfseProfiles">) =>
  exchangeRuleIn(profile).reference === "invoice"
    ? ("required-on-export" as const)
    : ("not-allowed" as const);
/**
 * E0604 and E0588 (Anexo I, Sefin): a special regime neither states a rate nor
 * withholds ISS. In the REST contract "when-withheld" therefore never requires
 * a rate for these profiles. Campinas has its own validator.
 */
const specialAtSefin = (profile: Doc<"nfseProfiles">, target: string | null) =>
  target === "sefin-nacional" && profile.regEspTrib !== 0;
export const issRateRule = (profile: Doc<"nfseProfiles">, target: string | null) =>
  profile.opSimpNac === 1 && !specialAtSefin(profile, target)
    ? ("always" as const)
    : ("when-withheld" as const);

/**
 * The only target with real production in the platform. The Campinas channel (`campinas-adn`)
 * has no authorization seen in production and is refused there (ADR 0004 §6, #198).
 */
export const PRODUCTION_TARGET = "sefin-nacional";

/**
 * Policy of the fiscal production (ADR 0013), the single source of truth of the production
 * transport. It holds for an issuance (or its cancellation) in `production`, frozen with
 * `producao` for `sefin-nacional`, on the hosted site, for a company of the same organization
 * whose fiscal issuance was released at least once and is neither blocked by Freecorps nor cut
 * for the deployment. A first submission needs the release to hold and, when a Stripe connection
 * asked for it, the same release that accepted it (`askedBefore`, #1355). A cancellation of an
 * authorized invoice, and the reconciliation of an issuance already submitted (a consultation,
 * never a resend: `productionResendAllowed`), go on after the company withdraws it. A block or the
 * general cut stops everything. Read by the executor before every attempt and by the vault when it
 * hands out the certificate; a `false` stops the attempt before anything is sent, definitively
 * when nothing was sent yet.
 */
export async function productionTransportAllowed(
  ctx: QueryCtx,
  issuance: Doc<"issuances">,
  purpose: ProductionPurpose,
) {
  if (
    issuance.environment !== "production" ||
    issuance.transport !== "producao" ||
    issuance.target !== PRODUCTION_TARGET ||
    baseEnvironment() !== "sandbox"
  )
    return false;
  const state = await issuanceReleaseState(ctx, {
    _id: issuance.companyId,
    organizationId: issuance.organizationId,
  });
  if (state !== "released" && state !== "withdrawn") return false;
  if (purpose === "cancel" || issuance.submissions > 0) return true;
  return state === "released" && !(await askedBefore(ctx, issuance));
}

const stripeSource = async (ctx: QueryCtx, issuance: Doc<"issuances">) =>
  (await ctx.db.get("operations", issuance.operationId))?.sourceStripeConnectionId;

/**
 * Asked by a Stripe connection under a release that is over (#1355). Confirming the connection, or
 * turning it off and on, does not send it: a person releases the charge again. While a release
 * holds, its row was last written when it was turned on.
 */
async function askedBefore(ctx: QueryCtx, issuance: Doc<"issuances">) {
  if (!(await stripeSource(ctx, issuance))) return false;
  const release = await issuanceRelease(ctx, {
    _id: issuance.companyId,
    organizationId: issuance.organizationId,
  });
  return !release || issuance.createdAt < release.updatedAt;
}

/** Asked by a Stripe connection that waits for confirmation: what was sent is only consulted. */
async function sourceHeld(ctx: QueryCtx, issuance: Doc<"issuances">) {
  const id = await stripeSource(ctx, issuance);
  const connection = id && (await ctx.db.get("stripeConnections", id));
  return !!connection && awaitsConfirmation(connection);
}

/**
 * Whether an issuance already submitted may be sent again after the authority answered that the
 * DPS does not exist. Sending again is a new invoice as far as the release goes: in `production`
 * it needs the release to hold and its Stripe connection, if any, confirmed (#1355); elsewhere
 * nothing changes. Read right before the resend.
 */
export async function productionResendAllowed(ctx: QueryCtx, issuance: Doc<"issuances">) {
  return (
    issuance.environment !== "production" ||
    ((await productionGateOpen(ctx, issuance)) && !(await sourceHeld(ctx, issuance)))
  );
}

async function productionGateOpen(ctx: QueryCtx, issuance: Doc<"issuances">) {
  const state = await issuanceReleaseState(ctx, {
    _id: issuance.companyId,
    organizationId: issuance.organizationId,
  });
  return state === "released";
}

/**
 * `[simular:...]` chooses an outcome of the sandbox simulator. In production it would go to a
 * real invoice as text, so the request is refused before any number is reserved.
 */
export function hasSimulationMarker(description: string) {
  return description.toLowerCase().includes("[simular:");
}

// ---------------------------------------------------------------------------------------------
// Request normalization. Deterministic and independent of the clock and of the profile: the
// result is the idempotency identity of the request.

function text(value: string | undefined, max: number, field: string, required = true) {
  const result = (value ?? "").trim().replace(/\s+/g, " ");
  if ((required && !result) || result.length > max || hasControl(result))
    invalid("ISSUANCE_FIELD_INVALID", field);
  return result;
}
function optionalText(value: string | undefined, max: number, field: string) {
  const result = text(value, max, field, false);
  return result ? result : undefined;
}
function email(value: string | undefined, field: string, required: boolean) {
  const result = (value ?? "").trim();
  if (!result) return required ? invalid("ISSUANCE_FIELD_INVALID", field) : undefined;
  if (!validEmail(result)) invalid("ISSUANCE_FIELD_INVALID", field);
  return result;
}
function money(value: string, field: string) {
  const result = value.trim();
  if (!isAmount(result)) invalid("ISSUANCE_AMOUNT_INVALID", field);
  return quantize(decimal(result), 2, "reject");
}

/**
 * Address complement of the taker (`xCpl`, TSComplementoEndereco: 1 to 156 characters, #473).
 * Optional and absent from the normalized request when blank, so a request without it keeps the
 * bytes (and the idempotency comparison) it had before the field existed.
 */
function complementOf(value: string | undefined) {
  const complement = optionalText(value, 156, "taker.address.complement");
  return complement ? { complement } : {};
}

export type NormalizedRequest = ReturnType<typeof normalizeIssuanceInput>;
export function normalizeIssuanceInput(input: IssuanceInput) {
  const activityCode = text(input.activityCode, 40, "activityCode");
  if (!isCompetence(input.competence.trim())) invalid("ISSUANCE_COMPETENCE_INVALID", "competence");
  const issueDate = input.issueDate?.trim();
  if (issueDate !== undefined && !isCalendarDate(issueDate))
    invalid("ISSUANCE_DATE_INVALID", "issueDate");
  const invoiceDate = input.invoiceDate?.trim();
  if (invoiceDate !== undefined && !isCalendarDate(invoiceDate))
    invalid("ISSUANCE_DATE_INVALID", "invoiceDate");
  // Only an export converts by PTAX; whether its rule takes the date, the profile says later.
  if (invoiceDate !== undefined && input.market !== "export")
    invalid("ISSUANCE_INVOICE_DATE_NOT_ALLOWED", "invoiceDate");
  const currency = input.amount.currency.trim().toUpperCase();
  if (currency !== "BRL" && !(FOREIGN_CURRENCIES as readonly string[]).includes(currency))
    invalid("ISSUANCE_CURRENCY_UNSUPPORTED", "amount.currency");
  const value = money(input.amount.value, "amount.value");
  const issRate = input.issRate?.trim();
  if (issRate !== undefined && !isIssRate(issRate)) invalid("ISSUANCE_ISS_RATE_INVALID", "issRate");
  const t = input.taker;
  let taker:
    | {
        kind: "national";
        documentType: "CPF" | "CNPJ";
        document: string;
        name: string;
        email?: string;
        address: {
          municipalityCode: string;
          postalCode: string;
          street: string;
          number: string;
          complement?: string;
          district: string;
        };
      }
    | {
        kind: "foreign";
        nif?: string;
        nifAbsence?: 1 | 2;
        name: string;
        email?: string;
        address: {
          country: string;
          city: string;
          postalCode: string;
          state: string;
          street: string;
          number: string;
          complement?: string;
          district: string;
        };
      };
  if (t.kind === "national") {
    const document = stripPunctuation(t.document);
    const documentType = document.length === 11 ? "CPF" : "CNPJ";
    if (documentType === "CPF" ? !validCpf(document) : normalizeCnpj(document) !== document)
      invalid("ISSUANCE_TAKER_DOCUMENT_INVALID", "taker.document");
    const municipalityCode = t.address.municipalityCode.trim();
    if (!validMunicipalityCode(municipalityCode))
      invalid("ISSUANCE_FIELD_INVALID", "taker.address.municipalityCode");
    const postalCode = stripPunctuation(t.address.postalCode);
    if (!/^\d{8}$/.test(postalCode)) invalid("ISSUANCE_FIELD_INVALID", "taker.address.postalCode");
    taker = {
      kind: "national",
      documentType,
      document,
      name: text(t.name, 300, "taker.name"),
      ...(t.email?.trim() ? { email: email(t.email, "taker.email", false) } : {}),
      address: {
        municipalityCode,
        postalCode,
        street: text(t.address.street, 255, "taker.address.street"),
        number: text(t.address.number, 60, "taker.address.number"),
        ...complementOf(t.address.complement),
        district: text(t.address.district, 60, "taker.address.district"),
      },
    };
  } else {
    const nif = optionalText(t.nif, 40, "taker.nif");
    if (nif ? t.nifAbsence !== undefined : t.nifAbsence === undefined)
      invalid("ISSUANCE_TAKER_NIF_INVALID", "taker.nif");
    const country = t.address.country.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(country) || country === "BR")
      invalid("ISSUANCE_FIELD_INVALID", "taker.address.country");
    // The DPS XSD requires every part of the foreign address (TCEnderExt: cEndPost, xCidade,
    // xEstProvReg; TCEndereco: xLgr, nro, xBairro), with these maximum lengths. Without a
    // district in the address abroad, the taker informs the region or "N/A".
    const address = {
      country,
      city: text(t.address.city, 60, "taker.address.city"),
      postalCode: text(t.address.postalCode, 11, "taker.address.postalCode"),
      state: text(t.address.state, 60, "taker.address.state"),
      street: text(t.address.street, 255, "taker.address.street"),
      number: text(t.address.number, 60, "taker.address.number"),
      ...complementOf(t.address.complement),
      district: text(t.address.district, 60, "taker.address.district"),
    };
    taker = {
      kind: "foreign",
      ...(nif ? { nif } : { nifAbsence: t.nifAbsence! }),
      name: text(t.name, 300, "taker.name"),
      ...(t.email?.trim() ? { email: email(t.email, "taker.email", false) } : {}),
      address,
    };
  }
  const market = input.market;
  if (market === "export") {
    // Export of services: ISS not levied (LC 116/2003, art. 2º, I), foreign taker and currency.
    if (taker.kind !== "foreign") invalid("ISSUANCE_EXPORT_TAKER_REQUIRED", "taker");
    if (currency === "BRL") invalid("ISSUANCE_EXPORT_CURRENCY_REQUIRED", "amount.currency");
    if (issRate !== undefined) invalid("ISSUANCE_ISS_NOT_LEVIED", "issRate");
    if (input.issWithheld) invalid("ISSUANCE_WITHHOLDING_INVALID", "issWithheld");
  } else {
    if (taker.kind !== "national") invalid("ISSUANCE_TAKER_INVALID", "taker");
    if (currency !== "BRL") invalid("ISSUANCE_CURRENCY_INVALID", "amount.currency");
    if (input.issWithheld && taker.documentType !== "CNPJ")
      invalid("ISSUANCE_WITHHOLDING_INVALID", "issWithheld");
  }
  // Without an e-mail in the request, the snapshot takes the one of the profile.
  const issuerEmail = email(input.issuerEmail, "issuerEmail", false);
  return {
    activityCode,
    competence: input.competence.trim(),
    ...(issueDate ? { issueDate } : {}),
    ...(invoiceDate ? { invoiceDate } : {}),
    ...(issuerEmail ? { issuerEmail } : {}),
    market,
    taker,
    description: text(input.description, 2000, "description"),
    amount: { currency, value },
    ...(issRate !== undefined ? { issRate: quantize(decimal(issRate), 4, "reject") } : {}),
    issWithheld: input.issWithheld,
  };
}

// ---------------------------------------------------------------------------------------------
// Snapshot: the request checked against the profile in force, frozen at acceptance.

/**
 * What the Campinas validator (IMA) requires beyond the national layout, as observed in its
 * homologation by the legacy engine on 29/08/2026: `cTribMun` (L0017/E0314), `cNBS` (E0316), the
 * group `IBSCBS` (L9999) and an integration series between 10001 and 49999 (L0022); since
 * December 2026, also the issuer's `IM` (E0116, ADR 0004 §6). Missing pieces refuse the request
 * before any number is reserved, naming what the profile lacks.
 */
function campinasSeriesOf(profile: Doc<"nfseProfiles">, activity: NfseActivity) {
  const series = profile.campinasDpsSeries ?? profile.dpsSeries;
  const missing = [
    ...(profile.municipalRegistration ? [] : ["municipalRegistration"]),
    ...(activity.cTribMun ? [] : ["cTribMun"]),
    ...(activity.nbs ? [] : ["nbs"]),
    ...(activity.ibsCbs ? [] : ["ibsCbs"]),
    ...(campinasSeries(series) ? [] : ["campinasDpsSeries"]),
  ];
  if (missing.length)
    throw new ConvexError({
      code: "NFSE_ROUTE_PROFILE_INCOMPLETE",
      missing,
      message: `O canal de Campinas exige no perfil fiscal: ${missing
        .map((field) => PROFILE_FIELDS[field])
        .join(", ")}.`,
    });
  return series;
}
const PROFILE_FIELDS: Record<string, string> = {
  municipalRegistration: "inscrição municipal",
  cTribMun: "código de tributação municipal da atividade",
  nbs: "código NBS da atividade",
  ibsCbs: "classificação IBS/CBS da atividade",
  campinasDpsSeries: "série da DPS de Campinas, entre 10001 e 49999",
};

/** Rule id frozen when the group goes only because the Campinas validator requires it (L9999). */
const CAMPINAS_IBSCBS_RULE = "campinas-ima";

const brDate = (iso: string) => iso.split("-").reverse().join("/");

/**
 * Whether the DPS carries the group `IBSCBS`, decided once at acceptance and frozen in the
 * snapshot. The obligation comes from `ibsCbsRequirement` (Ato Conjunto RFB/CGIBS 4/2026, as
 * amended by the 7/2026 and the 27/2026), by regime, subitem and the taxable event, which
 * the DPS declares in `dCompet`: the route keeps the issue date, as the municipal guide does, but
 * the Ato counts the facts that occur from each date. On any target, a required group needs the
 * activity's classification. The Campinas channel sends the group even before the Ato, because
 * its validator requires it.
 *
 * An export with the group required is refused: its `cIndOp`, CST and `cClassTrib` are not the
 * domestic activity's (Anexo VII, 100501 is the taker's address in Brazil) and no official
 * answer gives them yet (#198, #338). The Simples keeps exporting until the Ato reaches it,
 * on 01/03/2027.
 */
function ibsCbsGroupOf(args: {
  simples: boolean;
  activity: NfseActivity;
  dCompet: string;
  market: NormalizedRequest["market"];
  campinas: boolean;
}) {
  const subitem = subitemFromCTribNac(args.activity.cTribNac);
  const requirement = ibsCbsRequirement({
    regime: args.simples ? "simples-nacional" : "nao-optante",
    subitem,
    date: args.dCompet,
  });
  const what = `${args.simples ? "optante do Simples Nacional" : "não optante"} no subitem ${subitem}`;
  const since = `Para fato gerador desde ${brDate(requirement.since)} (Ato Conjunto RFB/CGIBS 4/2026, com as alterações do 7/2026 e do 27/2026)`;
  if (requirement.required && args.market === "export")
    throw new ConvexError({
      code: "ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED",
      message: `${since}, a exportação de ${what} leva o grupo IBS/CBS. A classificação da exportação ainda não tem fonte oficial, e a da atividade nacional não serve ao tomador no exterior.`,
    });
  // On the Campinas channel, `campinasSeriesOf` names `ibsCbs` with the channel's other fields.
  if (requirement.required && !args.campinas && !args.activity.ibsCbs)
    throw new ConvexError({
      code: "NFSE_ROUTE_PROFILE_INCOMPLETE",
      missing: ["ibsCbs"],
      message: `${since}, a NFS-e de ${what} exige no perfil fiscal: ${PROFILE_FIELDS.ibsCbs}.`,
    });
  if (requirement.required) return { required: true, ruleId: requirement.ruleId };
  if (args.campinas) return { required: true, ruleId: CAMPINAS_IBSCBS_RULE };
  return { required: false, ruleId: requirement.ruleId };
}

const lastDay = (competence: string) => {
  const [year, month] = competence.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
};

/** The activity a request names, matched without case. */
export const activityOf = (profile: Doc<"nfseProfiles">, activityCode: string) =>
  profile.activities.find((item) => item.code.toUpperCase() === activityCode.toUpperCase());
/**
 * Readings of the municipal parameters an acceptance may use, by full service code: the code
 * with the activity's `cTribMun` and the one with the complement `000`. Read before the snapshot,
 * which is pure.
 */
export async function municipalReadingsFor(
  ctx: QueryCtx,
  profile: Doc<"nfseProfiles">,
  activityCode: string,
  transport: TransportMode,
) {
  const activity = activityOf(profile, activityCode);
  if (!activity) return {};
  // The transport's world, as the adhesion (#814): the simulated sandbox rehearses production.
  const world = adhesionWorldOf(transport);
  const codes = [
    ...new Set([
      serviceCodeOf(activity.cTribNac, activity.cTribMun),
      serviceCodeOf(activity.cTribNac),
    ]),
  ];
  const readings: Record<string, Doc<"nfseMunicipalParameters"> | null> = {};
  for (const code of codes)
    readings[code] = await municipalReadingOf(ctx, world, profile.municipalityCode, code);
  return readings;
}

/**
 * The Sefin refuses a `dhEmi` later than its own clock (E0008), and that clock was measured 9 s
 * behind on 28/12/2026, while the DPS may leave within a second of the acceptance.
 */
const TAX_CLOCK_MARGIN_MS = 60_000;

/**
 * `dhEmi` of a DPS issued today: the acceptance less the margin, never before the day starts. The
 * issue date stays the civil date of the acceptance, which the exchange rate, the route and the
 * competence follow; so in the first seconds of a day the margin is shorter.
 */
function emissionTimeOf(now: number) {
  const midnight = `${hojeBrasilia(new Date(now))}T00:00:00-03:00`;
  const withMargin = dhBrasilia(new Date(now - TAX_CLOCK_MARGIN_MS));
  return withMargin < midnight ? midnight : withMargin;
}

export type IssuanceSnapshot = ReturnType<typeof buildSnapshot>;
export function buildSnapshot(args: {
  request: NormalizedRequest;
  company: Doc<"companies">;
  profile: Doc<"nfseProfiles">;
  environment: IssuanceScope["environment"];
  transport: TransportMode;
  now: number;
  /** `municipalReadingsFor`; absent or empty, no municipal parameter is checked. */
  municipalReadings?: Record<string, Doc<"nfseMunicipalParameters"> | null>;
}) {
  const { request, company, profile } = args;
  const activity = activityOf(profile, request.activityCode);
  if (!activity) return invalid("NFSE_ACTIVITY_NOT_FOUND", "activityCode");
  const today = hojeBrasilia(new Date(args.now));
  const issueDate = request.issueDate ?? today;
  if (issueDate > today) invalid("ISSUANCE_DATE_FUTURE", "issueDate");
  // dCompet cannot be after the issue date (E0015): the competence month is closed by the
  // earlier of its last day and the issue date.
  if (request.competence > issueDate.slice(0, 7))
    invalid("ISSUANCE_COMPETENCE_FUTURE", "competence");
  const dCompet = lastDay(request.competence) < issueDate ? lastDay(request.competence) : issueDate;
  const dhEmi = issueDate === today ? emissionTimeOf(args.now) : `${issueDate}T12:00:00-03:00`;
  // The profile's exchange rule (#369), frozen so a later profile change never moves the value.
  const exchangeRule = request.amount.currency === "BRL" ? null : exchangeRuleIn(profile);
  // The invoice date goes with the request exactly when the rule takes it (#381).
  const invoiceTaken = exchangeRule !== null && invoiceDateRule(profile) === "required-on-export";
  const invoiceDate = invoiceTaken ? request.invoiceDate : undefined;
  if (invoiceTaken && !invoiceDate) invalid("ISSUANCE_INVOICE_DATE_REQUIRED", "invoiceDate");
  if (!invoiceTaken && request.invoiceDate !== undefined)
    invalid("ISSUANCE_INVOICE_DATE_NOT_ALLOWED", "invoiceDate");
  if (invoiceDate && invoiceDate > today) invalid("ISSUANCE_DATE_FUTURE", "invoiceDate");
  const simples = profile.opSimpNac !== 1;
  const route = resolveRoute({
    municipioIbge: profile.municipalityCode,
    regime: simples ? "simples-nacional" : "nao-optante",
    formerSimples: profile.formerSimples,
    subitem: subitemFromCTribNac(activity.cTribNac),
    date: issueDate,
  });
  if (route.kind === "unsupported")
    throw new ConvexError({
      code: "NFSE_ROUTE_UNSUPPORTED",
      reason: route.code,
      message: route.message,
    });
  const sefinApi = sefinApiFor(route.target, args.transport);
  if (!cnpjFitsRoute(company.cnpj, route.target, args.transport))
    deny("ISSUANCE_ISSUER_CNPJ_UNSUPPORTED");
  const { taker } = request;
  if (
    taker.kind === "national" &&
    taker.documentType === "CNPJ" &&
    !cnpjFitsRoute(taker.document, route.target, args.transport)
  )
    invalid("ISSUANCE_TAKER_CNPJ_UNSUPPORTED", "taker.document");
  const campinas = route.target === "campinas-adn";
  const ibsCbsGroup = ibsCbsGroupOf({
    simples,
    activity,
    dCompet,
    market: request.market,
    campinas,
  });
  const series = campinas ? campinasSeriesOf(profile, activity) : profile.dpsSeries;
  const issuerEmail = request.issuerEmail ?? profile.issuerEmail;
  if (!issuerEmail) invalid("ISSUANCE_ISSUER_EMAIL_REQUIRED", "issuerEmail");
  // The foreign postal code is required on every target by `normalizeIssuanceInput` (XSD).
  // The Simples provider without withholding omits the rate (E0625); a non-opting provider and
  // any withholding state it. Campinas follows the same rule: on 09/10/2026 its homologation
  // (Simples ME/EPP, service 01.05.01.001 at 2,00% in the ADN and in the IMA table) rejected
  // pAliq 2.00 without withholding with L0006 (rate does not match the municipal rule) and the
  // same rate with withholding with L0009 (service not subject to withholding). The old IMA
  // endpoint's "alíquota 0,0000% fora dos limites" no longer applies.
  if (request.market === "domestic") {
    if (request.issWithheld && specialAtSefin(profile, route.target))
      invalid("ISSUANCE_WITHHOLDING_INVALID", "issWithheld");
    const rateRequired = issRateRule(profile, route.target) === "always" || request.issWithheld;
    if (rateRequired && request.issRate === undefined)
      invalid("ISSUANCE_ISS_RATE_REQUIRED", "issRate");
    if (!rateRequired && request.issRate !== undefined)
      invalid("ISSUANCE_ISS_RATE_NOT_ALLOWED", "issRate");
  }
  // The municipal parameters the probe read (#815), before any number is reserved. The DPS
  // declares `cTribMun` on the Campinas channel and when the activity sends it to the Sefin.
  const carriesCTribMun = !!activity.cTribMun && (campinas || !!activity.cTribMunAtSefin);
  const serviceCode = serviceCodeOf(
    activity.cTribNac,
    carriesCTribMun ? activity.cTribMun : undefined,
  );
  const municipalParameters = checkIssuance({
    reading: args.municipalReadings?.[serviceCode] ?? null,
    serviceCode,
    carriesCTribMun,
    dCompet,
    issRate: request.market === "domestic" ? request.issRate : undefined,
    // The municipal rate applies outside the Simples and to the ME/EPP whose ISSQN is outside it
    // (`regApTribSN` 2 or 3); in the Simples, the rate stated with withholding is its own. A
    // special regime (`regEspTrib`) has its own municipal rules, which the probe reads but the
    // platform does not interpret yet, so its rate is not compared.
    municipalRate:
      profile.regEspTrib === 0 &&
      (profile.opSimpNac === 1 ||
        (profile.opSimpNac === 3 && (profile.regApTribSN === 2 || profile.regApTribSN === 3))),
  });
  const serviceBrl = request.amount.currency === "BRL" ? request.amount.value : null;
  const issAmount =
    serviceBrl !== null && request.issRate !== undefined
      ? quantize(
          multiply(multiply(decimal(serviceBrl), decimal(request.issRate)), decimal("0.01")),
          2,
          "half-up",
        )
      : null;
  return {
    version: SNAPSHOT_VERSION,
    acceptedAt: args.now,
    environment: args.environment,
    tpAmb: tpAmbOf(args.transport),
    transport: args.transport,
    target: route.target,
    ...(sefinApi ? { sefinApi } : {}),
    route: { ruleId: route.ruleId, source: route.source },
    issuer: {
      cnpj: company.cnpj,
      name: company.name,
      email: issuerEmail,
    },
    profile: {
      version: profile.version,
      municipalityCode: profile.municipalityCode,
      ...(profile.municipalRegistration
        ? { municipalRegistration: profile.municipalRegistration }
        : {}),
      opSimpNac: profile.opSimpNac,
      ...(profile.regApTribSN !== undefined ? { regApTribSN: profile.regApTribSN } : {}),
      regEspTrib: profile.regEspTrib,
      dpsSeries: series,
    },
    activity,
    ibsCbsGroup,
    issueDate,
    dhEmi,
    competence: request.competence,
    dCompet,
    market: request.market,
    taker: request.taker,
    description: request.description,
    amount: request.amount,
    serviceBrl,
    ...(exchangeRule ? { exchangeRule } : {}),
    ...(invoiceDate ? { invoiceDate } : {}),
    iss: {
      ...(request.issRate !== undefined ? { rate: request.issRate } : {}),
      withheld: request.issWithheld,
      amount: issAmount,
    },
    // Only when a reading existed: snapshots without it read as before #815.
    ...(municipalParameters ? { municipalParameters } : {}),
  };
}

/**
 * Hands out the next DPS number of the company, environment and series. Convex serializes
 * concurrent mutations on the same row, so two requests never get the same number. A number is
 * never returned to the pool: rejection leaves a gap, which the national standard accepts.
 */
export async function reserveDpsNumber(ctx: MutationCtx, scope: IssuanceScope, series: string) {
  const row = await ctx.db
    .query("dpsSequences")
    .withIndex("by_companyId_and_environment_and_series", (q) =>
      q.eq("companyId", scope.companyId).eq("environment", scope.environment).eq("series", series),
    )
    .unique();
  const number = (row?.last ?? 0) + 1;
  if (number > 999_999_999_999_999) return deny("DPS_NUMBER_EXHAUSTED");
  if (row) await ctx.db.patch("dpsSequences", row._id, { last: number, updatedAt: Date.now() });
  else
    await ctx.db.insert("dpsSequences", {
      organizationId: scope.organizationId,
      companyId: scope.companyId,
      environment: scope.environment,
      series,
      last: number,
      updatedAt: Date.now(),
    });
  return number;
}
export const dpsIdOf = (snapshot: IssuanceSnapshot, number: number) =>
  buildDpsId({
    cLocEmi: snapshot.profile.municipalityCode,
    serie: Number(snapshot.profile.dpsSeries),
    nDPS: number,
    prest: { cnpj: snapshot.issuer.cnpj },
  });

export async function issuanceEvent(
  ctx: MutationCtx,
  issuance: Doc<"issuances">,
  kind: Doc<"issuanceEvents">["kind"],
  code?: string,
  operationId?: Id<"operations">,
) {
  await ctx.db.insert("issuanceEvents", {
    organizationId: issuance.organizationId,
    issuanceId: issuance._id,
    kind,
    ...(code ? { code } : {}),
    ...(operationId ? { operationId } : {}),
    createdAt: Date.now(),
  });
}

/** The caller authorized the scope; the row still proves it belongs to it. */
/** Without a project (the console), any issuance of the company; with one, only that project's. */
export async function scopedIssuance(ctx: QueryCtx, scope: CompanyIssuanceScope, id: string) {
  // An ID of before a rehydration resolves through the organization's map (ADR 0009, §6).
  const issuance = await currentRow(ctx, scope.organizationId, "issuances", id);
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

/** A missing operation shows as failed: no outcome was recorded for it. */
export const operationStateOf = (op: Doc<"operations"> | null) => op?.state ?? "failed";

/**
 * The operation's state for a list row: read only while the issuance (or its cancellation) is
 * processing, the one state whose label depends on it; null once the state is final.
 */
export async function processingOperationState(
  ctx: QueryCtx,
  issuance: { state: string; operationId: Id<"operations"> },
) {
  return issuance.state === "processing"
    ? operationStateOf(await ctx.db.get("operations", issuance.operationId))
    : null;
}

/**
 * The issued document once a version is published, which is when `GET /v1/documents/{id}` opens
 * it. `issuances.documentId` exists from the authorization on, before that publication.
 */
export async function publishedDocumentId(
  ctx: QueryCtx,
  issuance: { organizationId: Id<"organizations">; documentId?: Id<"fiscalDocuments"> | null },
) {
  if (!issuance.documentId) return null;
  const document = await ctx.db.get("fiscalDocuments", issuance.documentId);
  return document?.publishedVersionId && document.organizationId === issuance.organizationId
    ? document._id
    : null;
}

const LISTED_ARTIFACTS = 20;
type StoredArtifact = Doc<"issuanceArtifacts">;
/** An NFS-e the reader refused is evidence, not a file of the invoice (#1373). */
const listable = (
  row: StoredArtifact,
): row is StoredArtifact & { kind: Exclude<StoredArtifact["kind"], "nfse-refused"> } =>
  row.kind !== "nfse-refused";
/**
 * The files the view lists. Read by kind, descending, the invoice's own (`nfse`, `dps`, `danfse`)
 * come before those of the cancellation requests, newest first, so only the oldest requests are cut
 * (#1350). `cancel-event` is the last kind read: past the cut, the current request's files are
 * read by the request.
 */
async function listedArtifacts(ctx: QueryCtx, issuance: Doc<"issuances">) {
  const stored = await ctx.db
    .query("issuanceArtifacts")
    .withIndex("by_issuanceId_and_kind", (q) => q.eq("issuanceId", issuance._id))
    .order("desc")
    // The current request may put back two of the cut ones: a third tells that something is left out.
    // One more for the only row not listed (`listable`).
    .take(LISTED_ARTIFACTS + 4);
  const rows = stored.filter(listable);
  const artifacts = rows.slice(0, LISTED_ARTIFACTS);
  if (rows.length > LISTED_ARTIFACTS && issuance.cancellationId)
    for (const kind of ["cancel-request", "cancel-event"] as const) {
      const row = await artifactOf(ctx, issuance._id, kind, issuance.cancellationId);
      if (row && listable(row) && !artifacts.some((listed) => listed._id === row._id))
        artifacts.push(row);
    }
  const truncated = rows.some((row) => !artifacts.some((listed) => listed._id === row._id));
  return { artifacts: artifacts.sort(byKind), truncated };
}

export async function issuanceView(
  ctx: QueryCtx,
  issuance: Doc<"issuances">,
): Promise<IssuanceView> {
  const snapshot = JSON.parse(issuance.snapshot) as IssuanceSnapshot;
  const op = await ctx.db.get("operations", issuance.operationId);
  const cancellation = issuance.cancellationId
    ? await ctx.db.get("issuanceCancellations", issuance.cancellationId)
    : null;
  const { artifacts, truncated } = await listedArtifacts(ctx, issuance);
  return {
    id: issuance._id,
    ...originalId(issuance),
    organizationId: issuance.organizationId,
    projectId: issuance.projectId,
    companyId: issuance.companyId,
    environment: issuance.environment,
    operationId: issuance.operationId,
    operationState: operationStateOf(op),
    state: issuance.state,
    transport: issuance.transport,
    target: issuance.target,
    series: issuance.series,
    number: issuance.number,
    dpsId: issuance.dpsId,
    issueDate: snapshot.issueDate,
    competence: snapshot.competence,
    market: snapshot.market,
    amount: snapshot.amount,
    serviceBrl: snapshot.serviceBrl ?? issuance.exchange?.brlAmount ?? null,
    exchangeRule: exchangeRuleOf(snapshot),
    invoiceDate: snapshot.invoiceDate ?? null,
    exchange: issuance.exchange ?? null,
    accessKey: issuance.accessKey ?? null,
    nfseNumber: issuance.nfseNumber ?? null,
    documentId: issuance.documentId ?? null,
    code: issuance.code ?? null,
    rejections: issuance.rejections ?? [],
    artifacts: artifacts.map((row) => ({
      id: row._id,
      ...originalId(row),
      kind: row.kind,
      sha256: row.sha256,
      size: row.size,
      signed: row.signed,
      createdAt: row.createdAt,
    })),
    ...(truncated ? { historyTruncated: true as const } : {}),
    cancellation: cancellation
      ? {
          id: cancellation._id,
          operationId: cancellation.operationId,
          state: cancellation.state,
          sequence: cancellation.sequence,
          reasonCode: cancellation.reasonCode,
          reason: cancellation.reason,
          code: cancellation.code ?? null,
          rejections: cancellation.rejections ?? [],
          alreadyRegistered: cancellation.alreadyRegistered ?? false,
          createdAt: cancellation.createdAt,
          updatedAt: cancellation.updatedAt,
        }
      : null,
    version: issuance.version,
    createdAt: issuance.createdAt,
    updatedAt: issuance.updatedAt,
  };
}

/** The console list's row (`issuanceListView`): the fields of `issuanceView` its table shows. */
export async function issuanceListRow(
  ctx: QueryCtx,
  issuance: Doc<"issuances">,
): Promise<IssuanceListView> {
  const snapshot = JSON.parse(issuance.snapshot) as IssuanceSnapshot;
  const cancellation =
    issuance.state === "authorized" && issuance.cancellationId
      ? await ctx.db.get("issuanceCancellations", issuance.cancellationId)
      : null;
  return {
    id: issuance._id,
    state: issuance.state,
    operationState: await processingOperationState(ctx, issuance),
    cancellation: cancellation
      ? {
          state: cancellation.state,
          operationState: await processingOperationState(ctx, cancellation),
        }
      : null,
    transport: issuance.transport,
    target: issuance.target,
    series: issuance.series,
    number: issuance.number,
    issueDate: snapshot.issueDate,
    competence: snapshot.competence,
    market: snapshot.market,
    amount: snapshot.amount,
    nfseNumber: issuance.nfseNumber ?? null,
    code: issuance.code ?? null,
    rejections: issuance.rejections ?? [],
    takerName: snapshot.taker.name,
  };
}

/** Bounded copy of the rejections returned by the tax authority. */
export function boundedRejections(
  items: ReadonlyArray<{ code: string | null; message: string; complement?: string | null }>,
) {
  return items.slice(0, 20).map((item) => ({
    code: item.code && /^[A-Za-z0-9_.-]{1,20}$/.test(item.code) ? item.code : null,
    message: [item.message, item.complement].filter(Boolean).join(" — ").slice(0, 500),
  }));
}
