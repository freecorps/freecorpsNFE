import { recordAudit } from "./operationalAudit";
import {
  companyCapabilities,
  companySearchLimit,
  companySearchMaxLength,
  normalizeCnpj,
  type CompanyAddress,
} from "@freecorps/contracts";
import type { Doc, Id } from "../_generated/dataModel";
import type { PaginationOptions, PaginationResult } from "convex/server";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import {
  boundedPagination,
  deny,
  requireManager,
  requireMembership,
  type CustodyOption,
} from "./organizationAccess";
import { companyArchived } from "./companyArchive";

export function cleanText(value: string, max: number, required = true) {
  const result = value.trim();
  if (
    (required && !result) ||
    result.length > max ||
    result.split("").some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  )
    deny("INVALID_COMPANY");
  return result;
}
export function declaredFields(name: string, value: CompanyAddress) {
  const address = {
    street: cleanText(value.street, 120),
    number: cleanText(value.number, 20),
    complement: cleanText(value.complement, 80, false),
    district: cleanText(value.district, 80),
    city: cleanText(value.city, 80),
    state: value.state.trim().toUpperCase(),
    postalCode: value.postalCode.trim().replace(/^(\d{5})-(\d{3})$/, "$1$2"),
  };
  if (
    !/^(AC|AL|AP|AM|BA|CE|DF|ES|GO|MA|MT|MS|MG|PA|PB|PR|PE|PI|RJ|RN|RS|RO|RR|SC|SP|SE|TO)$/.test(
      address.state,
    ) ||
    !/^\d{8}$/.test(address.postalCode)
  )
    deny("INVALID_ADDRESS");
  return { name: cleanText(name, 160), address };
}
export function companyCnpj(value: string) {
  const cnpj = normalizeCnpj(value);
  return cnpj ?? deny("INVALID_CNPJ");
}
export function summary(company: Doc<"companies">) {
  return {
    id: company._id,
    cnpj: company.cnpj,
    name: company.name,
    kind: company.kind,
    version: company.version,
    // Absent for an active company, as before the state existed (#1040).
    ...(companyArchived(company) ? { archived: true as const } : {}),
  };
}
export async function findCompany(
  ctx: QueryCtx,
  membership: Doc<"memberships">,
  companyId: Id<"companies">,
) {
  const company = await ctx.db.get("companies", companyId);
  if (
    !company ||
    company.organizationId !== membership.organizationId ||
    membership.state !== "active"
  )
    return null;
  if (companyCapabilities(membership.role).manage)
    return { company, accessVersion: `manager:${membership.version}` };
  const grant = await ctx.db
    .query("companyGrants")
    .withIndex("by_companyId_and_membershipId", (q) =>
      q.eq("companyId", companyId).eq("membershipId", membership._id),
    )
    .unique();
  if (
    !grant?.active ||
    grant.organizationId !== membership.organizationId ||
    grant.membershipEpoch !== (membership.companyAccessEpoch ?? 0)
  )
    return null;
  return { company, accessVersion: `grant:${grant.version}:${membership.version}` };
}
/**
 * As linhas que dizem quais empresas o membro alcança (#577): quem gere lê as empresas da
 * organização; os demais, as próprias concessões vivas, na época de acesso atual. Quem chama já
 * passou por `requireMembership`; cada concessão ainda passa por `reachedCompany`. As listas e
 * seletores mostram as empresas ativas, na ordem do cadastro, ou só as arquivadas (#1040). A
 * concessão não guarda esse estado: quem o confere é `reachedCompany`.
 */
function reachableRows(ctx: QueryCtx, membership: Doc<"memberships">, archived: boolean) {
  if (companyCapabilities(membership.role).manage)
    return ctx.db.query("companies").withIndex("by_organizationId_and_archivedAt", (q) => {
      const own = q.eq("organizationId", membership.organizationId);
      return archived ? own.gt("archivedAt", undefined) : own.eq("archivedAt", undefined);
    });
  return ctx.db
    .query("companyGrants")
    .withIndex("by_membershipId_and_membershipEpoch_and_active", (q) =>
      q
        .eq("membershipId", membership._id)
        .eq("membershipEpoch", membership.companyAccessEpoch ?? 0)
        .eq("active", true),
    );
}
/** A empresa de uma linha de `reachableRows`, pela mesma regra de `findCompany`, no estado pedido. */
async function reachedCompany(
  ctx: QueryCtx,
  membership: Doc<"memberships">,
  row: Doc<"companies"> | Doc<"companyGrants">,
  archived: boolean,
) {
  if (!("companyId" in row)) return row;
  if (row.organizationId !== membership.organizationId) return null;
  const company = (await findCompany(ctx, membership, row.companyId))?.company;
  return company && companyArchived(company) === archived ? company : null;
}
/**
 * As primeiras `limit` empresas que o membro alcança, para resumos limitados como o Início.
 * Quem gere lê até `limit + 1` empresas; os demais, até `scan + 1` concessões, conferidas uma a
 * uma até achar mais de `limit`. `truncated` quando havia mais empresas ou mais concessões que
 * `scan`: a resposta não é a lista inteira. A concessão de empresa arquivada gasta `scan`, então
 * quem passa um `limit` pequeno passa também um `scan` maior (`companySearchScan`).
 */
export async function reachableCompanies(
  ctx: QueryCtx,
  membership: Doc<"memberships">,
  limit: number,
  { scan = limit, archived = false }: { scan?: number; archived?: boolean } = {},
) {
  const manages = companyCapabilities(membership.role).manage;
  const rows: Array<Doc<"companies"> | Doc<"companyGrants">> = await reachableRows(
    ctx,
    membership,
    archived,
  ).take((manages ? limit : Math.max(limit, scan)) + 1);
  const companies: Doc<"companies">[] = [];
  for (const row of rows.slice(0, manages ? limit + 1 : scan)) {
    const company = await reachedCompany(ctx, membership, row, archived);
    if (company) companies.push(company);
    if (companies.length > limit) break;
  }
  const truncated = companies.length > limit || rows.length > (manages ? limit : scan);
  return { companies: companies.slice(0, limit), truncated };
}
/**
 * Uma página das empresas que o membro alcança, para listas paginadas. Uma concessão que não
 * passa em `findCompany`, ou de empresa no outro estado, sai da página sem mudar o cursor: a
 * página pode vir vazia com mais por carregar.
 */
export async function reachableCompaniesPage(
  ctx: QueryCtx,
  membership: Doc<"memberships">,
  paginationOpts: PaginationOptions,
  archived = false,
): Promise<PaginationResult<Doc<"companies">>> {
  const result: PaginationResult<Doc<"companies"> | Doc<"companyGrants">> = await reachableRows(
    ctx,
    membership,
    archived,
  ).paginate(boundedPagination(paginationOpts));
  const page = await Promise.all(
    result.page.map((row) => reachedCompany(ctx, membership, row, archived)),
  );
  return { ...result, page: page.filter((company) => company !== null) };
}
/**
 * Grants a member without the manager role has their companies searched through, at most, and
 * archived companies a manager's search of them reads. Past it the answer says the search did not
 * read them all (`partial`), and the picker says so.
 */
export const companySearchScan = 200;
/** The search's terms, split like the full text tokenizer (letters and digits), at most 16. */
function searchTerms(text: string) {
  return text
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, 16);
}
/**
 * Maybe the start of a CNPJ, after its punctuation: the alphanumeric CNPJ has twelve letters or
 * digits and two check digits, so a prefix of letters alone ("AB") may be one. A name like "3M"
 * or "Loja" fits too, so the name is searched as well.
 */
function cnpjPrefix(text: string) {
  const cnpj = text
    .trim()
    .replace(/[.\-/]/g, "")
    .toUpperCase();
  return /^(?=.{2,14}$)[0-9A-Z]{1,12}\d{0,2}$/.test(cnpj) ? cnpj : null;
}
const folded = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
type FoundCompanies = {
  companies: Doc<"companies">[];
  /** The matches passed `companySearchLimit`: the answer stops there; refining finds the rest. */
  more: boolean;
  /** Only where the search scans: more than `companySearchScan` rows, and the rest went unread. */
  partial: boolean;
};
/**
 * Companies by name or by the start of the CNPJ among those the member reaches, cut at
 * `companySearchLimit`. A manager reaches every company: the CNPJ index and the name's search
 * index read the organization. The other roles reach only their live grants: up to
 * `companySearchScan` of them are read and matched here, so a company of the organization outside
 * the grants never enters the answer. A whole CNPJ is also looked up by the index and checked by
 * `findCompany`, so it finds the company past the scan too.
 *
 * The name matches differ a little by role, on purpose: the search index of a manager matches
 * terms by its own tokenizer (the last one as a prefix, the others fuzzy), and the grants of the
 * other roles match each term as the start of a word of the name, without accents. Both find a
 * company by the start of each word of its name, which is what the picker asks.
 *
 * Active companies unless `archived` asks for the archived ones (#1040), never both. An index
 * takes a range only on its last field, so the archived ones, of any date, are scanned like the
 * grants, for managers too.
 */
export async function searchReachableCompanies(
  ctx: QueryCtx,
  membership: Doc<"memberships">,
  text: string,
  archived = false,
): Promise<FoundCompanies> {
  if (text.length > companySearchMaxLength) deny("INVALID_SEARCH");
  const terms = searchTerms(text);
  if (!terms.length) return { companies: [], more: false, partial: false };
  const cnpj = cnpjPrefix(text);
  const organizationId = membership.organizationId;
  if (archived || !companyCapabilities(membership.role).manage) {
    const reached = await reachableCompanies(ctx, membership, companySearchScan, { archived });
    // Each term starts a word of the name, as the search index matches a term by its prefix.
    const typed = terms.map(folded);
    const found = reached.companies.filter((company) => {
      if (cnpj !== null && company.cnpj.startsWith(cnpj)) return true;
      const words = searchTerms(folded(company.name));
      return typed.every((term) => words.some((word) => word.startsWith(term)));
    });
    // A whole valid CNPJ is one company: by the index, whatever the number of rows scanned.
    const whole = cnpj?.length === 14 ? normalizeCnpj(cnpj) : null;
    const exact = whole
      ? await companyByCnpj(ctx, organizationId, whole).then((company) =>
          company ? findCompany(ctx, membership, company._id) : null,
        )
      : null;
    if (
      exact &&
      companyArchived(exact.company) === archived &&
      !found.some((company) => company._id === exact.company._id)
    )
      found.unshift(exact.company);
    // The CNPJ matches first, as for a manager.
    const byCnpj = found.filter((company) => cnpj !== null && company.cnpj.startsWith(cnpj));
    const ordered = [...byCnpj, ...found.filter((company) => !byCnpj.includes(company))];
    return {
      companies: ordered.slice(0, companySearchLimit),
      more: ordered.length > companySearchLimit,
      // A whole valid CNPJ was looked up by the index, found or not: the scan missed nothing.
      partial: reached.truncated && !whole,
    };
  }
  // One more than the answer, to tell a full answer from a cut one.
  const byCnpj = cnpj
    ? await ctx.db
        .query("companies")
        .withIndex("by_organizationId_and_archivedAt_and_cnpj", (q) =>
          // "~" sorts after every digit and capital letter: the range is the prefix.
          q
            .eq("organizationId", organizationId)
            .eq("archivedAt", undefined)
            .gte("cnpj", cnpj)
            .lt("cnpj", `${cnpj}~`),
        )
        .take(companySearchLimit + 1)
    : [];
  const byName = await ctx.db
    .query("companies")
    .withSearchIndex("search_name", (q) =>
      q
        .search("name", terms.join(" "))
        .eq("organizationId", organizationId)
        .eq("archivedAt", undefined),
    )
    .take(companySearchLimit + 1);
  const seen = new Set(byCnpj.map((company) => company._id));
  const all = [...byCnpj, ...byName.filter((company) => !seen.has(company._id))];
  return {
    companies: all.slice(0, companySearchLimit),
    more: all.length > companySearchLimit,
    partial: false,
  };
}
export async function requireCompany(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  companyId: Id<"companies">,
  manage = false,
  options: CustodyOption = {},
) {
  const access = await requireMembership(ctx, organizationId, options);
  if (manage) requireManager(access.membership);
  const result = await findCompany(ctx, access.membership, companyId);
  if (!result) return deny();
  return { ...access, ...result };
}
export async function companyAudit(
  ctx: MutationCtx,
  company: Doc<"companies">,
  actorUserId: string,
  action: Doc<"companyAudit">["action"],
  targetMembershipId?: Id<"memberships">,
) {
  await recordAudit(ctx, {
    organizationId: company.organizationId,
    companyId: company._id,
    actor: actorUserId,
    action,
    target: targetMembershipId ?? company._id,
  });
  await ctx.db.insert("companyAudit", {
    organizationId: company.organizationId,
    companyId: company._id,
    actorUserId,
    action,
    ...(targetMembershipId ? { targetMembershipId } : {}),
    createdAt: Date.now(),
  });
}
export async function onboardingState(ctx: QueryCtx, organizationId: Id<"organizations">) {
  return ctx.db
    .query("onboarding")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
    .unique();
}
export function companyByCnpj(ctx: QueryCtx, organizationId: Id<"organizations">, cnpj: string) {
  return ctx.db
    .query("companies")
    .withIndex("by_organizationId_and_cnpj", (q) =>
      q.eq("organizationId", organizationId).eq("cnpj", cnpj),
    )
    .unique();
}
/**
 * The first reason a company cannot be deleted, or null. Documents, imports, issuance, capture,
 * projects (and through them keys, operations and exports), webhooks, Stripe and any
 * certificate that is not a rejected attempt keep the company. A certificate still being
 * uploaded or validated also keeps it, so the worker never finishes on a removed company.
 */
export async function companyHistory(ctx: QueryCtx, company: Doc<"companies">) {
  const companyId = company._id,
    organizationId = company.organizationId;
  const found = await Promise.all([
    ctx.db
      .query("fiscalDocuments")
      .withIndex("by_companyId_environment_listedAt", (q) => q.eq("companyId", companyId))
      .first(),
    ctx.db
      .query("documentArtifacts")
      .withIndex("by_companyId_environment_documentId_importedAt", (q) =>
        q.eq("companyId", companyId),
      )
      .first(),
    ctx.db
      .query("documentListings")
      .withIndex("by_companyId_environment_filterKey_date", (q) => q.eq("companyId", companyId))
      .first(),
    ctx.db
      .query("imports")
      .withIndex("by_organizationId_and_companyId_and_environment", (q) =>
        q.eq("organizationId", organizationId).eq("companyId", companyId),
      )
      .first(),
    ctx.db
      .query("issuances")
      .withIndex("by_companyId_and_environment_and_series_and_number", (q) =>
        q.eq("companyId", companyId),
      )
      .first(),
    ctx.db
      .query("dpsSequences")
      .withIndex("by_companyId_and_environment_and_series", (q) => q.eq("companyId", companyId))
      .first(),
    ctx.db
      .query("issuanceSimulations")
      .withIndex("by_companyId_and_environment_and_dpsId", (q) => q.eq("companyId", companyId))
      .first(),
    ctx.db
      .query("nfeIssuances")
      .withIndex("by_companyId_and_environment_and_series_and_number", (q) =>
        q.eq("companyId", companyId),
      )
      .first(),
    ctx.db
      .query("nfeSequences")
      .withIndex("by_companyId_and_environment_and_series", (q) => q.eq("companyId", companyId))
      .first(),
    ctx.db
      .query("nfeIssuanceSimulations")
      .withIndex("by_companyId_and_environment_and_accessKey", (q) => q.eq("companyId", companyId))
      .first(),
    ctx.db
      .query("issuanceGateEvents")
      .withIndex("by_companyId_and_version", (q) => q.eq("companyId", companyId))
      .first(),
    ctx.db
      .query("captureReleaseEvents")
      .withIndex("by_companyId_and_version", (q) => q.eq("companyId", companyId))
      .first(),
    ctx.db
      .query("nfseCaptureReleaseEvents")
      .withIndex("by_companyId_and_version", (q) => q.eq("companyId", companyId))
      .first(),
    ctx.db
      .query("nfeManifestationTerms")
      .withIndex("by_companyId_and_version", (q) => q.eq("companyId", companyId))
      .first(),
    ctx.db
      .query("captureStreams")
      .withIndex("by_companyId_and_environment_and_service", (q) => q.eq("companyId", companyId))
      .first(),
    ctx.db
      .query("projectCompanies")
      .withIndex("by_organizationId_and_companyId", (q) =>
        q.eq("organizationId", organizationId).eq("companyId", companyId),
      )
      .first(),
    ctx.db
      .query("webhookEndpoints")
      .withIndex("by_companyId_and_environment_and_deletedAt_and_active", (q) =>
        q.eq("companyId", companyId),
      )
      .first(),
    ctx.db
      .query("stripeConnections")
      .withIndex("by_companyId_and_environment", (q) => q.eq("companyId", companyId))
      .first(),
  ]);
  if (found.some(Boolean)) return "COMPANY_HAS_HISTORY" as const;
  for await (const certificate of ctx.db
    .query("certificates")
    .withIndex("by_companyId", (q) => q.eq("companyId", companyId)))
    if (certificate.state !== "rejected") return "COMPANY_HAS_HISTORY" as const;
  return null;
}
