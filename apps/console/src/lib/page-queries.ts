import type { Id } from "../../../../platform/convex/_generated/dataModel";
import { brasiliaDayEnd, brasiliaDayStart, todayInBrasilia } from "./format";

/**
 * Arguments of the first queries of the organization's pages, shared by the page and by its
 * route loader. The loader asks for them ahead (`convex.prewarmQuery`) while the page's code
 * arrives; the page then subscribes to the same query with the same arguments and finds the
 * answer already there. The Convex client tells two subscriptions apart by the serialized
 * arguments, key order included, so both sides build them here (docs/desenvolvimento/frontend.md,
 * "Consultas antecipadas").
 */

/**
 * The first page of a paginated query, as `usePaginatedQuery` of the query cache
 * (`convex-helpers/react/cache`) asks for it: the page's arguments, then `paginationOpts` with a
 * fixed id. Proved by `query-cache.test.tsx`; if the library changes it, the prewarm only misses.
 */
export function firstPageArgs<A extends object>(args: A, numItems: number) {
  return { ...args, paginationOpts: { numItems, cursor: null, id: 0 } };
}

type Scope = { org: { id: Id<"organizations"> }; contextKey: string };

/** `companies.list` on the companies page and on the fiscal screens' company picker. */
export const COMPANIES_PAGE_SIZE = 20;
export const companiesListArgs = ({ org, contextKey }: Scope) => ({
  organizationId: org.id,
  contextKey,
});

/** `companies.get` of `/companies/$companyId`; the segment is untrusted text, checked there. */
export const companyArgs = ({ org, contextKey }: Scope, companyId: string) => ({
  organizationId: org.id,
  companyId,
  contextKey,
});

/** Only the opaque company id is kept, per organization: never names, documents or secrets. */
export const storageKey = (organizationId: string) => `fnfe:console-company:${organizationId}`;
/** The company this browser last used in the organization; `""` when none. */
export function rememberedCompany(organizationId: string) {
  try {
    return globalThis.localStorage?.getItem(storageKey(organizationId)) ?? "";
  } catch {
    return "";
  }
}
export function rememberCompany(organizationId: string, companyId: string | null) {
  try {
    if (companyId) globalThis.localStorage?.setItem(storageKey(organizationId), companyId);
    else globalThis.localStorage?.removeItem(storageKey(organizationId));
  } catch {
    // Private mode or a full storage: the URL still carries the choice.
  }
}
/** `consoleCompany.context`: the company chosen by the URL, the screen or this browser. */
export const companyContextArgs = ({ org, contextKey }: Scope, company: string) => ({
  organizationId: org.id,
  company,
  contextKey,
});
/** `consoleCompany.sole`: the only company, when nothing was chosen. */
export const soleCompanyArgs = ({ org, contextKey }: Scope) => ({
  organizationId: org.id,
  contextKey,
});
/** The scope a fiscal screen hands to its company's queries, in the environment it shows. */
export const companyScope = (
  organizationId: Id<"organizations">,
  companyId: Id<"companies">,
  environment: "sandbox" | "production",
) => ({
  organizationId,
  companyId,
  environment,
});
/**
 * The parameters of a link to another screen: the record's company and environment, then its own.
 * Without `env`, the target opens in the tab's environment, where the record may not exist.
 */
export const scopeSearch = <Rest extends object = Record<never, never>>(
  scope: { companyId: string; environment: "sandbox" | "production" },
  rest?: Rest,
) => ({ company: scope.companyId, env: scope.environment, ...(rest as Rest) });

const HOUR = 3_600_000;

/**
 * The month and the clock of the Início come from the browser: the query does not read the time.
 * The hour is rounded so the subscription stays the same while the page is open, and the route's
 * prewarm and the page ask the same one. The month is Brasília's, as the day filters of the lists
 * the Início opens (`brasiliaDayStart`): in any time zone, both count the same period (#1511).
 */
export function clock() {
  const now = Date.now();
  const monthStart = brasiliaDayStart(`${todayInBrasilia(now).slice(0, 7)}-01`);
  return { monthStart, asOf: Math.max(monthStart, Math.floor(now / HOUR) * HOUR) };
}
/**
 * `consoleHome.alerts`, of the Início and of the shell's bell: the same arguments in both, so
 * they share one subscription (#569).
 */
export const alertsArgs = (
  { org, contextKey }: Scope,
  { monthStart, asOf }: ReturnType<typeof clock>,
) => ({ organizationId: org.id, monthStart, asOf, contextKey });
/**
 * `consoleHome.summary` of the Início. Without `environment`, the server counts the deployment's
 * own: what the route asks ahead, before it knows which one that is.
 */
export const homeSummaryArgs = (
  scope: Scope,
  now: ReturnType<typeof clock>,
  environment?: "sandbox" | "production",
) => ({ ...alertsArgs(scope, now), ...(environment ? { environment } : {}) });
/** How many rows of each list "Recentes" of the Início shows; the full list is one click away. */
export const RECENT_ROWS = 5;
/** `documents.list` of "Recentes"; `imports.recent` takes the company scope as it is. */
export const recentDocumentsArgs = (scope: ReturnType<typeof companyScope>) => ({
  ...scope,
  cursor: null,
  limit: RECENT_ROWS,
});

/** `issuanceConsole.context`: the company of Emissões, in the environment of the screen. */
export const issuanceContextArgs = (scope: ReturnType<typeof companyScope>) => ({
  organizationId: scope.organizationId,
  company: scope.companyId,
  environment: scope.environment,
});
export const ISSUANCES_PAGE_SIZE = 20;
/** `issuanceConsole.list` of Emissões, with the filters already turned into the server's. */
export const issuanceListArgs = <F extends object = Record<never, never>>(
  scope: ReturnType<typeof companyScope>,
  filters?: F,
) => ({ ...scope, ...filters });
/**
 * `nfseProfiles.get` of a company, with the organization's entry key: Emissões, its form,
 * Empresa › Fiscal and the Stripe settings ask the same subscription, so going from one to
 * another finds the profile already there (#567).
 */
export const nfseProfileArgs = (
  { org, contextKey }: Scope,
  companyId: Id<"companies"> | string,
) => ({
  organizationId: org.id,
  companyId: companyId as Id<"companies">,
  contextKey,
});
/** `issuanceFiscal.status`: the company's real issuance release, on the site's Produção. */
export const issuanceReleaseArgs = (scope: {
  organizationId: Id<"organizations">;
  companyId: Id<"companies">;
}) => ({ organizationId: scope.organizationId, companyId: scope.companyId });

/** `organizations.members` of the members' settings. */
export const MEMBERS_PAGE_SIZE = 20;
export const membersArgs = ({ org, contextKey }: Scope) => ({ organizationId: org.id, contextKey });
/** `onboarding.get` of the first steps. */
export const onboardingArgs = ({ org, contextKey }: Scope) => ({
  organizationId: org.id,
  contextKey,
});
/** `exports.list` of Exportações: only the organization (the page remounts per context). */
export const EXPORTS_PAGE_SIZE = 10;
export const exportsListArgs = ({ org }: Pick<Scope, "org">) => ({ organizationId: org.id });
/** `projects.list` of the developer's area. */
export const PROJECTS_PAGE_SIZE = 20;
export const projectsListArgs = ({ org, contextKey }: Scope) => ({
  organizationId: org.id,
  contextKey,
});
/** `projects.get` of a project; the segment is untrusted text, checked there. */
export const projectArgs = ({ org, contextKey }: Scope, projectId: string) => ({
  organizationId: org.id,
  projectId,
  contextKey,
});
/**
 * `projects.companies` and `keys.list` of an open project. The key carries the project's
 * `accessVersion`, so they only leave after `projects.get` answers.
 */
export const projectListArgs = ({ org, contextKey }: Scope, projectId: Id<"projects">) => ({
  organizationId: org.id,
  projectId,
  contextKey,
});
export const KEYS_PAGE_SIZE = 20;
/** `stripe.listConnections` of a project. */
export const STRIPE_CONNECTIONS_PAGE_SIZE = 20;
export const stripeConnectionsArgs = ({ org }: Pick<Scope, "org">, projectId: Id<"projects">) => ({
  organizationId: org.id,
  projectId,
});

/**
 * The usage page opens on the quota period holding `asOf`, which the server resolves from the
 * plan (ADR 0012): the console no longer computes the period key. `asOf` moves by the hour, so the
 * route's prewarm and the page share one subscription; the page moves it to the period's end
 * when that end passes. The plans and billing cards of the same page start at the same hour and
 * move only to the `changesAt` their answer names (#567).
 */
export const usageAsOf = (now = Date.now()) => now - (now % HOUR);
/** `plans.overview` of Uso e plano. */
export const plansOverviewArgs = ({ org, contextKey }: Scope, asOf: number) => ({
  organizationId: org.id,
  contextKey,
  asOf,
});
/** `billing.overview` of Uso e plano: only the organization; the card remounts per context. */
export const billingOverviewArgs = ({ org }: Pick<Scope, "org">, asOf: number) => ({
  organizationId: org.id,
  asOf,
});
/** A past period is asked by its key, as the server listed it in `recent`. */
export const usageArgs = ({ org, contextKey }: Scope, asOf: number, period?: string) => ({
  organizationId: org.id,
  ...(period === undefined ? {} : { period }),
  asOf,
  contextKey,
});

export const operationsOverviewArgs = ({ org, contextKey }: Scope) => ({
  organizationId: org.id,
  contextKey,
});

const DAY = 24 * HOUR;
export type AuditFilters = { actor: string; action: string; from: number; until: number };
export const AUDIT_PAGE_SIZE = 20;
/**
 * The audit opens on the last 7 days. The period moves by the hour, not by the millisecond:
 * coming back within the hour (or the loader asking a moment before the page) is the same query.
 */
export function defaultAuditFilters(now = Date.now()): AuditFilters {
  const hour = Math.floor(now / HOUR) * HOUR;
  return { actor: "", action: "", from: hour - 7 * DAY, until: hour + DAY };
}
/** Actor and action as the audit's filters accept them: the technical code, without spaces. */
export const auditReference = /^[A-Za-z0-9_.:/-]{1,120}$/;
/**
 * A period of whole days of Brasília ("AAAA-MM-DD") the audit accepts, as the server's inclusive
 * milliseconds: the end not before the start, at most 366 days. `null` otherwise.
 */
export function auditPeriod(from: string, until: string) {
  const start = brasiliaDayStart(from),
    end = brasiliaDayEnd(until);
  return Number.isFinite(start) && Number.isFinite(end) && end >= start && end - start <= 366 * DAY
    ? { from: start, until: end }
    : null;
}
/**
 * The audit's filters as the URL carries them (`actor`, `action`, `from` and `until`, in days of
 * Brasília), so a reload keeps them. A period missing or refused falls back to the default, and
 * an actor or action outside `auditReference` to none. The router may hand a number for a value
 * of digits only.
 */
export function auditFiltersFrom(search: Record<string, unknown>, now: number): AuditFilters {
  const text = (key: string) => {
    const value = search[key];
    return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
  };
  const reference = (key: string) => (auditReference.test(text(key)) ? text(key) : "");
  return {
    ...defaultAuditFilters(now),
    ...auditPeriod(text("from"), text("until")),
    actor: reference("actor"),
    action: reference("action"),
  };
}
/**
 * The successful REST reads (#641) of the audit's period, up to the start of the current hour; the
 * actor and action filters do not apply. Every REST read writes a total of the current minute: a
 * period that stops at the hour keeps those writes out of the subscription, so the page does not
 * run the query again on each read, and the arguments move only by the hour.
 */
export function readTotalsArgs({ org, contextKey }: Scope, filters: AuditFilters, now: number) {
  const until = Math.min(filters.until, Math.floor(now / HOUR) * HOUR - 1);
  return { organizationId: org.id, contextKey, from: Math.min(filters.from, until), until };
}
export const auditArgs = ({ org, contextKey }: Scope, filters: AuditFilters) => ({
  organizationId: org.id,
  contextKey,
  ...filters,
  actor: filters.actor || undefined,
  action: filters.action || undefined,
});
