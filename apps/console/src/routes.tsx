import { lazy, type ReactNode } from "react";
import type { FunctionArgs, FunctionReference } from "convex/server";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  useNavigate,
  useParams,
} from "@tanstack/react-router";
import { api } from "../../../platform/convex/_generated/api";
import { membershipRoles, type MembershipRole } from "@freecorps/contracts/organizations";
import { convex } from "./lib/convex-client";
import { safeRedirect } from "./session/session-handoff";
import { adClickId } from "../../../platform/ad-click";
import { parseTask, planSearch, taskOnTheWay, type ConsoleTask } from "./console-task";
import {
  Unavailable,
  shownOrganizationScope,
  useOrganizationScope,
  type OrganizationScope,
  type OrganizationView,
} from "./organizations/organization-scope";
import {
  AUDIT_PAGE_SIZE,
  COMPANIES_PAGE_SIZE,
  EXPORTS_PAGE_SIZE,
  MEMBERS_PAGE_SIZE,
  PROJECTS_PAGE_SIZE,
  auditArgs,
  companiesListArgs,
  companyArgs,
  companyContextArgs,
  usageAsOf,
  plansOverviewArgs,
  billingOverviewArgs,
  auditFiltersFrom,
  exportsListArgs,
  firstPageArgs,
  alertsArgs,
  homeSummaryArgs,
  membersArgs,
  onboardingArgs,
  operationsOverviewArgs,
  readTotalsArgs,
  projectArgs,
  projectsListArgs,
  rememberedCompany,
  soleCompanyArgs,
  usageArgs,
} from "./lib/page-queries";
import { storedEnvironment } from "./lib/product-environment";
import { hourClock } from "./organizations/pending-items";
import type { ReferenceSearch } from "./documents/references";
import { Notice } from "./lib/route-errors";
import { HomeLink } from "./organizations/home-link";
import { RouteError } from "./session/route-error";
import { Frame, PagePending, SessionMessage } from "./session/session-layout";
import { reportError } from "./lib/error-report";
import { Login } from "./session/login";
import { buttonClass } from "./ui/button";
import { SandboxOnly } from "./lib/sandbox-only";
import { routeComponent } from "./lib/route-component";
import { notFoundTitle } from "./lib/screen";
import { projectSections } from "./projects/project-section-names";
import {
  isPrivacyPolicyVersion,
  isTermsOfUseVersion,
  privacyPolicyTitle,
  termsOfUseTitle,
} from "./terms/legal-pages";

const Prototype = import.meta.env.DEV
  ? lazy(() => import("./dev/prototype").then((m) => ({ default: m.Prototype })))
  : null;
/** Referência interna dos componentes, só no desenvolvimento (fora do build publicado). */
const ComponentReference = import.meta.env.DEV
  ? lazy(() => import("./dev/component-reference").then((m) => ({ default: m.ComponentReference })))
  : null;

/**
 * A page of an organization, in its own chunk. The router downloads it together with the
 * organization layout (and on hover or focus of a link, `defaultPreload: "intent"`), never after
 * the organization's query answered; the page reads the authorized organization from the layout.
 */
function organizationPage<M>(
  load: () => Promise<M>,
  render: (module: M, scope: OrganizationScope, params: PageParams) => ReactNode,
) {
  return routeComponent(
    () =>
      load().then((module) => ({
        default: function OrganizationPageRoute() {
          const scope = useOrganizationScope();
          const params: PageParams = useParams({ strict: false });
          return <>{render(module, scope, params)}</>;
        },
      })),
    "default",
  );
}
type PageParams = { companyId?: string; projectId?: string; developerSection?: string };

/**
 * Asks for a page's first queries while its code arrives. A route's `loader` runs on the
 * navigation and on hover or focus of a link (`defaultPreload: "intent"`), together with the
 * download of the chunk; the page used to subscribe only after its code ran. Only inside the
 * organization the layout is showing, with the authorized scope and its query key; the page then
 * subscribes to the same queries with the same arguments (`page-queries.ts`) and finds the
 * answers. The client closes an unclaimed subscription after 5 s; nothing is awaited, and the
 * server checks access on every query (docs/desenvolvimento/frontend.md, "Consultas antecipadas").
 */
function organizationLoader<Params extends { organizationSlug: string }>(
  ask: (scope: OrganizationScope, search: Record<string, unknown>, params: Params) => void,
) {
  return ({ params, location }: { params: Params; location: { search: unknown } }) => {
    const scope = shownOrganizationScope(params.organizationSlug);
    if (scope) ask(scope, (location.search ?? {}) as Record<string, unknown>, params);
  };
}
function prewarm<Query extends FunctionReference<"query">>(
  query: Query,
  args: FunctionArgs<Query>,
) {
  // Asking ahead is only a head start: it never fails the navigation.
  try {
    convex.prewarmQuery({ query, args });
  } catch {
    // The page subscribes on its own, as before.
  }
}
/** The company picker of the fiscal screens (`useCompanyChoice`): the list and the choice. */
function prewarmCompanyChoice(scope: OrganizationScope, search: Record<string, unknown>) {
  prewarm(api.companies.list, firstPageArgs(companiesListArgs(scope), COMPANIES_PAGE_SIZE));
  const selected = typeof search.company === "string" ? search.company : "";
  const candidate = selected || rememberedCompany(scope.org.id);
  if (candidate) prewarm(api.consoleCompany.context, companyContextArgs(scope, candidate));
  else prewarm(api.consoleCompany.sole, soleCompanyArgs(scope));
}
const companyChoiceLoader = organizationLoader(prewarmCompanyChoice);
function managersOnly(
  scope: OrganizationScope,
  title: string,
  description: string,
  page: ReactNode,
) {
  return scope.org.capabilities.manageOrganization ? (
    page
  ) : (
    <Unavailable title={title} description={description} />
  );
}

/**
 * Marks the page of an organization for the shell's menu (`OrganizationLayout`); the
 * `staticData` field is declared beside `OrganizationView` (`organization-scope.tsx`).
 */
const view = (organizationView: OrganizationView, title: Title) => ({
  staticData: { organizationView, title },
});
/** The screen's name in the browser tab (`lib/screen.tsx`, #657). */
type Title = string | ((params: Record<string, string>) => string);
const titled = (title: Title) => ({ staticData: { title } });
/** A section of an address: its name, or the missing page the screen shows for another one. */
const sectionTitle =
  (param: string, names: Record<string, string>): Title =>
  (params) => {
    const section = params[param] ?? "";
    return Object.hasOwn(names, section) ? (names[section] ?? notFoundTitle) : notFoundTitle;
  };
const settingsTitles = { members: "Membros", organization: "Configurações" };
// Without a project, a project section asks to choose one, inside the integrations.
const developerTitles = {
  ...Object.fromEntries(
    projectSections.map(([section, label]) => [section, `${label} · Projetos`]),
  ),
  projects: "Projetos",
  connect: "Conectar meu sistema",
};
const projectTitles = {
  ...Object.fromEntries(projectSections.map(([section, label]) => [section, `${label} · Projeto`])),
  connect: "Conectar meu sistema",
};

const rootRoute = createRootRoute({
  component: Frame,
  notFoundComponent: () => (
    <SessionMessage title="Página não encontrada">
      <p className="auth-card__description">Confira o endereço ou volte ao painel.</p>
      <HomeLink className={buttonClass({ variant: "primary", block: true })}>
        Voltar ao painel
      </HomeLink>
    </SessionMessage>
  ),
});
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  ...titled("Painel"),
  component: () => <Navigate to="/console" replace />,
});
/** Search of the login and account screens: where to return and the e-mail to fill. */
const accountSearch = (
  search: Record<string, unknown>,
): { redirect?: string; email?: string; gclid?: string } => ({
  redirect: safeRedirect(search.redirect),
  email: typeof search.email === "string" ? search.email : undefined,
  // #425: the Google Ads click of the signup, sent with the sign-in that follows it.
  gclid: adClickId(search.gclid) ?? undefined,
});
const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  ...titled("Entrar"),
  validateSearch: accountSearch,
  component: Login,
});
const accountTitles = {
  signup: "Criar conta",
  "verify-email": "Verificar e-mail",
  "forgot-password": "Recuperar acesso",
  "reset-password": "Nova senha",
} as const;
const accountRoutes = (
  ["signup", "verify-email", "forgot-password", "reset-password"] as const
).map((mode) =>
  createRoute({
    getParentRoute: () => rootRoute,
    path: `/${mode}` as const,
    ...titled(accountTitles[mode]),
    validateSearch: accountSearch,
    component: routeComponent(
      () =>
        import("./session/account-forms").then((m) => ({
          default: () => <m.AccountForm mode={mode} />,
        })),
      "default",
    ),
  }),
);
/**
 * Every authenticated page lives under one layout: the session check and the shell render once
 * and stay while the person navigates; only the page below them changes.
 */
const authenticatedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "authenticated",
  // The shell, its menu and the session check in their own chunk (#566): the login and the
  // account screens do not download them. console-entry.ts asks for it with main on the pages
  // behind the login.
  component: routeComponent(() => import("./session/protected-layout"), "ProtectedLayout"),
});
const consoleRoute = createRoute({
  getParentRoute: () => authenticatedRoute,
  path: "/console",
});
const overviewRoute = createRoute({
  getParentRoute: () => consoleRoute,
  path: "/",
  ...titled("Painel"),
  validateSearch: taskOnTheWay,
  component: routeComponent(() => import("./session/console-home"), "Overview"),
});
const diagnosticsRoute = createRoute({
  getParentRoute: () => consoleRoute,
  path: "/diagnostico",
  ...titled("Diagnóstico"),
  component: routeComponent(() => import("./session/console-home"), "Diagnostics"),
});
const componentsRoute = createRoute({
  getParentRoute: () => consoleRoute,
  path: "/componentes",
  ...titled("Componentes"),
  component: () =>
    ComponentReference ? (
      <ComponentReference />
    ) : (
      <Notice
        title="Página não encontrada"
        action={<HomeLink className={buttonClass()}>Voltar ao painel</HomeLink>}
      >
        A referência de componentes só existe no desenvolvimento.
      </Notice>
    ),
});
const prototypeRoute = createRoute({
  getParentRoute: () => consoleRoute,
  path: "/prototipo/$screen",
  ...titled("Demonstração"),
  validateSearch: (search: Record<string, unknown>): { role: MembershipRole } => ({
    role: membershipRoles.includes(search.role as MembershipRole)
      ? (search.role as MembershipRole)
      : "owner",
  }),
  component: PrototypeRoute,
});
function PrototypeRoute() {
  const { screen } = prototypeRoute.useParams();
  const { role } = prototypeRoute.useSearch();
  const navigate = useNavigate();
  if (!Prototype)
    return (
      <Notice
        title="Demonstração indisponível"
        action={
          <a className={buttonClass()} href="/docs/">
            Abrir documentação
          </a>
        }
      >
        Use o guia da primeira chamada com dados sintéticos.
      </Notice>
    );
  return (
    <Prototype
      key={screen}
      screen={screen}
      role={role}
      onRole={(role) => {
        void navigate({ to: "/console/prototipo/$screen", params: { screen }, search: { role } });
      }}
    />
  );
}
const invitationRoute = createRoute({
  getParentRoute: () => authenticatedRoute,
  path: "/accept-invitation",
  ...titled("Aceitar convite"),
  component: routeComponent(() => import("./organizations/accept-invitation"), "AcceptInvitation"),
});
const accountRoute = createRoute({
  getParentRoute: () => authenticatedRoute,
  path: "/account",
  ...titled("Minha conta"),
  component: routeComponent(() => import("./session/account-settings"), "AccountSettings"),
});
/**
 * The archived text of a version of the fiscal capture terms (#428), behind the login. `voltar` is
 * the console address the link was opened from, checked like a login return.
 */
const captureTermsRoute = createRoute({
  getParentRoute: () => authenticatedRoute,
  path: "/termos/captura-fiscal/$version",
  ...titled("Termos da captura fiscal"),
  validateSearch: (search: Record<string, unknown>): { voltar?: string } => {
    const voltar = safeRedirect(search.voltar);
    return voltar ? { voltar } : {};
  },
  component: routeComponent(() => import("./terms/capture-terms"), "CaptureTermsPage"),
});
/** The archived text of a version of the NFS-e capture's terms (ADR 0018, §6), as the capture's. */
const nfseCaptureTermsRoute = createRoute({
  getParentRoute: () => authenticatedRoute,
  path: "/termos/captura-nfse/$version",
  ...titled("Termos da captura de NFS-e"),
  validateSearch: (search: Record<string, unknown>): { voltar?: string } => {
    const voltar = safeRedirect(search.voltar);
    return voltar ? { voltar } : {};
  },
  component: routeComponent(() => import("./terms/nfse-capture-terms"), "NfseCaptureTermsPage"),
});
/** The archived text of a version of the awareness event's terms (#590), as the capture's. */
const manifestTermsRoute = createRoute({
  getParentRoute: () => authenticatedRoute,
  path: "/termos/ciencia-operacao/$version",
  ...titled("Termos da Ciência da Operação"),
  validateSearch: (search: Record<string, unknown>): { voltar?: string } => {
    const voltar = safeRedirect(search.voltar);
    return voltar ? { voltar } : {};
  },
  component: routeComponent(() => import("./terms/manifestation-terms"), "ManifestTermsPage"),
});
/**
 * The legal texts the organization accepts or that apply to everyone (#428): public, outside the
 * login, so that anyone reads them before signing up. `/termos` and `/privacidade` show the
 * version in effect; the others, by version, stay for whoever accepted them.
 */
const termsOfUseRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/termos/uso/$version",
  ...titled(({ version }) =>
    isTermsOfUseVersion(version) ? termsOfUseTitle(version) : notFoundTitle,
  ),
  validateSearch: (search: Record<string, unknown>): { voltar?: string } => {
    const voltar = safeRedirect(search.voltar);
    return voltar ? { voltar } : {};
  },
  component: routeComponent(() => import("./terms/public-texts"), "TermsOfUsePage"),
});
const currentTermsOfUseRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/termos",
  ...titled(termsOfUseTitle()),
  component: routeComponent(() => import("./terms/public-texts"), "CurrentTermsOfUsePage"),
});
const currentPrivacyPolicyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/privacidade",
  ...titled(privacyPolicyTitle()),
  component: routeComponent(() => import("./terms/public-texts"), "CurrentPrivacyPolicyPage"),
});
const privacyPolicyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/privacidade/$version",
  ...titled(({ version }) =>
    isPrivacyPolicyVersion(version) ? privacyPolicyTitle(version) : notFoundTitle,
  ),
  component: routeComponent(() => import("./terms/public-texts"), "PrivacyPolicyPage"),
});
/** Whether the API, the panel and the login answer, and the incidents (#821): public. */
const statusRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/status",
  ...titled("Status do serviço"),
  component: routeComponent(() => import("./status/status-page"), "StatusPage"),
});
const appRoute = createRoute({
  getParentRoute: () => authenticatedRoute,
  path: "/app",
});
const organizationsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  ...titled("Organizações"),
  validateSearch: taskOnTheWay,
  component: routeComponent(() => import("./organizations/organization-list"), "OrganizationHome"),
});
/** The organization: authorized once by its layout, kept across its pages. */
const organizationRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "$organizationSlug",
  component: routeComponent(
    () => import("./organizations/organization-layout"),
    "OrganizationLayout",
  ),
});
const organizationHomeRoute = createRoute({
  getParentRoute: () => organizationRoute,
  path: "/",
  ...view("overview", "Início"),
  component: routeComponent(
    () => import("./organizations/organization-home"),
    "OrganizationOverviewRoute",
  ),
  // The task the Início guides (#510); an unknown value is ignored.
  validateSearch: (search: Record<string, unknown>): { tarefa?: ConsoleTask } => ({
    tarefa: parseTask(search.tarefa),
  }),
  // The summary, the pending items (the bell's subscription, usually open already) and the
  // company of "Recentes" (`usePrewarmRecent` asks the rest on the page).
  loader: organizationLoader((scope) => {
    // The bell's hour, which the page reads too (`useHourClock`).
    const now = hourClock();
    // With Produção chosen, the page asks another summary, once the server names its environment.
    if (storedEnvironment(scope.org.id) !== "production")
      prewarm(api.consoleHome.summary, homeSummaryArgs(scope, now));
    if (scope.org.capabilities.readDocuments) {
      prewarm(api.consoleHome.alerts, alertsArgs(scope, now));
      prewarmCompanyChoice(scope, {});
    }
  }),
});
const organizationSettingsRoute = createRoute({
  getParentRoute: () => organizationRoute,
  path: "settings/$section",
  ...view("settings", sectionTitle("section", settingsTitles)),
  component: routeComponent(
    () => import("./organizations/organization-settings"),
    "OrganizationSettingsRoute",
  ),
  loader: organizationLoader<{ organizationSlug: string; section: string }>((scope, _s, params) => {
    if (params.section === "members" && scope.org.capabilities.manageMembers)
      prewarm(api.organizations.members, firstPageArgs(membersArgs(scope), MEMBERS_PAGE_SIZE));
  }),
});
const companiesPage = organizationPage(
  () => import("./companies/companies"),
  (m, { org, contextKey }, { companyId }) => (
    <m.Companies org={org} companyId={companyId} contextKey={contextKey} />
  ),
);
const companiesRoute = createRoute({
  getParentRoute: () => organizationRoute,
  path: "companies",
  ...view("companies", "Empresas"),
  // The archived companies (#1040); an unknown value shows the active ones.
  validateSearch: (search: Record<string, unknown>): { ver?: "arquivadas" } =>
    search.ver === "arquivadas" ? { ver: "arquivadas" } : {},
  component: companiesPage,
  loader: organizationLoader((scope) =>
    prewarm(api.companies.list, firstPageArgs(companiesListArgs(scope), COMPANIES_PAGE_SIZE)),
  ),
});
const companyRoute = createRoute({
  getParentRoute: () => organizationRoute,
  path: "companies/$companyId",
  ...view("companies", "Empresa"),
  component: companiesPage,
  loader: organizationLoader<{ organizationSlug: string; companyId: string }>(
    (scope, _search, params) => prewarm(api.companies.get, companyArgs(scope, params.companyId)),
  ),
});
const onboardingRoute = createRoute({
  getParentRoute: () => organizationRoute,
  path: "onboarding",
  ...view("onboarding", "Primeiros passos"),
  component: organizationPage(
    () => import("./companies/onboarding"),
    (m, { org, contextKey }) => <m.Onboarding org={org} contextKey={contextKey} />,
  ),
  loader: organizationLoader((scope) => prewarm(api.onboarding.get, onboardingArgs(scope))),
});
const operationsRoute = createRoute({
  getParentRoute: () => organizationRoute,
  path: "operations",
  ...view("operations", "Operação e suporte"),
  component: organizationPage(
    () => import("./operations/operations"),
    (m, scope) =>
      managersOnly(
        scope,
        "Operação e suporte",
        "Suporte disponível aos administradores da organização.",
        <m.Operations org={scope.org} contextKey={scope.contextKey} />,
      ),
  ),
  loader: organizationLoader((scope, search) => {
    if (!scope.org.capabilities.manageOrganization) return;
    prewarm(api.observability.overview, operationsOverviewArgs(scope));
    // The audit's filters of the URL, on the console's hour, as the page reads them when it
    // mounts (its period then stays while it reaches the hour). Only an hour turning between the
    // loader and the mount asks something else, and the page's query is the one that counts.
    const { asOf } = hourClock();
    const filters = auditFiltersFrom(search, asOf);
    prewarm(api.observability.audit, firstPageArgs(auditArgs(scope, filters), AUDIT_PAGE_SIZE));
    prewarm(api.observability.readTotals, readTotalsArgs(scope, filters, asOf));
  }),
});
const usageRoute = createRoute({
  getParentRoute: () => organizationRoute,
  path: "usage",
  ...view("usage", "Uso e plano"),
  component: organizationPage(
    () => import("./billing/usage"),
    (m, scope) =>
      managersOnly(
        scope,
        "Uso e plano",
        "Consumo disponível aos administradores da organização.",
        <m.Usage org={scope.org} contextKey={scope.contextKey} />,
      ),
  ),
  loader: organizationLoader((scope) => {
    if (!scope.org.capabilities.manageOrganization) return;
    // The plans and billing cards ask at the same hour as the usage (#567).
    const asOf = usageAsOf();
    prewarm(api.usage.overview, usageArgs(scope, asOf));
    prewarm(api.plans.overview, plansOverviewArgs(scope, asOf));
    prewarm(api.billing.overview, billingOverviewArgs(scope, asOf));
  }),
});
/**
 * The contracting step after an organization created with a paid plan chosen in the signup
 * (`organizationEntry`): the plan, its price and the way to the Stripe Checkout, which comes back
 * here (`billing.checkout`, `back: "contratar"`). The menu keeps Uso e plano marked.
 */
const hireRoute = createRoute({
  getParentRoute: () => organizationRoute,
  path: "contratar",
  ...view("usage", "Contratar plano"),
  validateSearch: (
    search: Record<string, unknown>,
  ): ReturnType<typeof planSearch> & { cobranca?: "retorno" | "cancelado" } => ({
    ...planSearch(search),
    ...(search.cobranca === "retorno" || search.cobranca === "cancelado"
      ? { cobranca: search.cobranca }
      : {}),
  }),
  component: organizationPage(
    () => import("./billing/hire"),
    (m, scope) =>
      managersOnly(
        scope,
        "Contratar plano",
        "Contratação disponível ao proprietário e aos administradores da organização.",
        <m.HirePage org={scope.org} contextKey={scope.contextKey} />,
      ),
  ),
  loader: organizationLoader((scope) => {
    if (!scope.org.capabilities.manageOrganization) return;
    prewarm(api.billing.overview, billingOverviewArgs(scope, usageAsOf()));
  }),
});
const exportsRoute = createRoute({
  getParentRoute: () => organizationRoute,
  path: "exports",
  ...view("exports", "Exportações"),
  component: organizationPage(
    () => import("./exports/exports"),
    // A new context entry (or membership version) drops the downloads of the previous one.
    (m, { org, contextKey }) => <m.Exports key={contextKey} org={org} />,
  ),
  loader: organizationLoader((scope) =>
    prewarm(api.exports.list, firstPageArgs(exportsListArgs(scope), EXPORTS_PAGE_SIZE)),
  ),
});
const referencesRoute = createRoute({
  getParentRoute: () => organizationRoute,
  path: "references",
  ...view("references", "Tabelas de referência"),
  component: organizationPage(
    () => import("./documents/references"),
    (m, { org, contextKey }) => <m.References org={org} contextKey={contextKey} />,
  ),
  loader: companyChoiceLoader,
  // The consultation, not the company (`References`); `filtersFrom` drops what no table accepts.
  validateSearch: (search: Record<string, unknown>): ReferenceSearch => ({
    table: typeof search.table === "string" ? search.table : undefined,
    // The router reads a code typed by hand in the address (`q=5102`) as a number.
    q: typeof search.q === "string" || typeof search.q === "number" ? String(search.q) : undefined,
    mode: search.mode === "exact" ? "exact" : undefined,
    date: typeof search.date === "string" ? search.date : undefined,
  }),
});
const developerPage = organizationPage(
  () => import("./projects/projects"),
  (m, { org, contextKey }, { projectId, developerSection }) => (
    <m.Projects
      org={org}
      contextKey={contextKey}
      projectId={projectId}
      section={developerSection}
    />
  ),
);
const developerRoute = createRoute({
  getParentRoute: () => organizationRoute,
  path: "developer/$developerSection",
  ...view("developer", sectionTitle("developerSection", developerTitles)),
  component: developerPage,
  // Only for those `Projects` opens the area to; "Conectar meu sistema" without a project lists
  // none. An unknown section only leaves the answer unclaimed.
  loader: organizationLoader<{ organizationSlug: string; developerSection: string }>(
    (scope, _search, { developerSection: section }) => {
      if (section !== "connect" && scope.org.capabilities.manageIntegrations)
        prewarm(api.projects.list, firstPageArgs(projectsListArgs(scope), PROJECTS_PAGE_SIZE));
    },
  ),
});
const projectRoute = createRoute({
  getParentRoute: () => organizationRoute,
  path: "developer/$developerSection/$projectId",
  ...view("developer", sectionTitle("developerSection", projectTitles)),
  component: developerPage,
  loader: organizationLoader<{
    organizationSlug: string;
    developerSection: string;
    projectId: string;
  }>((scope, _search, params) => {
    if (scope.org.capabilities.manageIntegrations)
      prewarm(api.projects.get, projectArgs(scope, params.projectId));
  }),
  validateSearch: (
    search: Record<string, unknown>,
  ): { company?: string; endpoint?: string; env?: "sandbox" | "production" } => ({
    company: typeof search.company === "string" ? search.company : undefined,
    endpoint: typeof search.endpoint === "string" ? search.endpoint : undefined,
    env: search.env === "production" || search.env === "sandbox" ? search.env : undefined,
  }),
});
const importsRoute = createRoute({
  getParentRoute: () => organizationRoute,
  path: "imports",
  ...view("imports", "Importar XML"),
  component: organizationPage(
    () => import("./imports/imports"),
    (m, { org, contextKey }) => (
      <SandboxOnly
        title="Importar XML"
        reason="Em Produção, os documentos chegam pela captura e pela emissão real da empresa. A importação de XML fica no Sandbox."
      >
        <m.Imports org={org} contextKey={contextKey} />
      </SandboxOnly>
    ),
  ),
  loader: companyChoiceLoader,
  validateSearch: (
    search: Record<string, unknown>,
  ): { company?: string; project?: string; batch?: string } => ({
    company: typeof search.company === "string" ? search.company : undefined,
    project: typeof search.project === "string" ? search.project : undefined,
    batch: typeof search.batch === "string" ? search.batch : undefined,
  }),
});
/**
 * The DANFE lookup (#296), reached from Importar XML, Documentos and the command palette:
 * client-side only, it reads no fiscal data, so every member may open it. No search parameters: the key never goes into the address.
 */
const danfeLookupRoute = createRoute({
  getParentRoute: () => organizationRoute,
  path: "imports/danfe",
  ...view("danfe", "Consultar DANFE"),
  component: organizationPage(
    () => import("./imports/danfe-lookup"),
    (m, { org }) => <m.DanfeLookup org={org} />,
  ),
});
const documentsRoute = createRoute({
  getParentRoute: () => organizationRoute,
  path: "documents",
  ...view("documents", "Documentos"),
  component: organizationPage(
    () => import("./documents/documents"),
    (m, { org, contextKey }) => <m.Documents org={org} contextKey={contextKey} />,
  ),
  loader: companyChoiceLoader,
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    company?: string;
    project?: string;
    document?: string;
    version?: string;
    status?: string;
    key?: string;
    from?: string;
    to?: string;
    source?: string;
    env?: "sandbox" | "production";
    completeness?: "summary";
    perPage?: "50";
    page?: number;
    aba?: string;
  } => ({
    company: typeof search.company === "string" ? search.company : undefined,
    project: typeof search.project === "string" ? search.project : undefined,
    document: typeof search.document === "string" ? search.document : undefined,
    env: search.env === "production" || search.env === "sandbox" ? search.env : undefined,
    completeness: search.completeness === "summary" ? "summary" : undefined,
    version: typeof search.version === "string" ? search.version : undefined,
    status: typeof search.status === "string" ? search.status : undefined,
    key: typeof search.key === "string" ? search.key : undefined,
    from: typeof search.from === "string" ? search.from : undefined,
    to: typeof search.to === "string" ? search.to : undefined,
    source: typeof search.source === "string" ? search.source : undefined,
    // The router reads a value typed by hand in the address (`perPage=50`) as a number.
    perPage: String(search.perPage) === "50" ? "50" : undefined,
    page:
      Number.isSafeInteger(search.page) && Number(search.page) > 1
        ? Number(search.page)
        : undefined,
    aba: typeof search.aba === "string" ? search.aba : undefined,
  }),
});
const issuancesRoute = createRoute({
  getParentRoute: () => organizationRoute,
  path: "issuances",
  ...view("issuances", "Emissões NFS-e"),
  component: organizationPage(
    () => import("./issuance/issuances"),
    // Produção is the company's real issuance, released inside the page (ADR 0013).
    (m, { org, contextKey }) => <m.Issuances org={org} contextKey={contextKey} />,
  ),
  loader: companyChoiceLoader,
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    company?: string;
    project?: string;
    issuance?: string;
    env?: "sandbox" | "production";
    view?: string;
    state?: string;
    from?: string;
    to?: string;
  } => ({
    company: typeof search.company === "string" ? search.company : undefined,
    project: typeof search.project === "string" ? search.project : undefined,
    issuance: typeof search.issuance === "string" ? search.issuance : undefined,
    env: search.env === "production" || search.env === "sandbox" ? search.env : undefined,
    view: search.view === "new" ? "new" : undefined,
    // The list's filters (`filtersFrom` drops a state it does not know).
    state: typeof search.state === "string" ? search.state : undefined,
    from: typeof search.from === "string" ? search.from : undefined,
    to: typeof search.to === "string" ? search.to : undefined,
  }),
});
const nfeIssuancesRoute = createRoute({
  getParentRoute: () => organizationRoute,
  path: "nfe-issuances",
  ...view("nfe-issuances", "Emissões NF-e"),
  component: organizationPage(
    () => import("./issuance/nfe-issuances"),
    // Sandbox only, with a simulated authority; the API and the SDK issue (ADR 0016).
    (m, { org, contextKey }) => (
      <SandboxOnly
        title="Emissões NF-e"
        reason="Produção não emite NF-e nesta versão. As emissões, o perfil, a numeração e a inutilização ficam no Sandbox."
        inNoProduction
      >
        <m.NfeIssuances org={org} contextKey={contextKey} />
      </SandboxOnly>
    ),
  ),
  loader: companyChoiceLoader,
  validateSearch: (
    search: Record<string, unknown>,
  ): { company?: string; issuance?: string; state?: string; voidings?: "held" } => ({
    company: typeof search.company === "string" ? search.company : undefined,
    issuance: typeof search.issuance === "string" ? search.issuance : undefined,
    // `stateFrom` drops a state the list does not know.
    state: typeof search.state === "string" ? search.state : undefined,
    voidings: search.voidings === "held" ? "held" : undefined,
  }),
});
export const router = createRouter({
  // A failure stays in the place of the route that failed: inside the shell for a page.
  defaultErrorComponent: RouteError,
  // ...and reaches the operator when it is a defect, not a domain answer (#665).
  defaultOnCatch: (error) => reportError(error),
  // A page whose code is still arriving: the previous page stays for a moment, then a skeleton
  // in its place (never the whole screen). The shell downloads the menu's pages while idle
  // (#605), so this is the exception; the skeleton leaves as soon as the page is ready, with no
  // minimum: on the cold load it continues the session's identical skeleton, and holding it
  // 300 ms only delayed the page.
  defaultPendingComponent: PagePending,
  defaultPendingMs: 150,
  defaultPendingMinMs: 0,
  // Hover or focus on a link downloads the page's code; the data stays in Convex subscriptions.
  defaultPreload: "intent",
  defaultPreloadStaleTime: 0,
  scrollRestoration: true,
  routeTree: rootRoute.addChildren([
    indexRoute,
    loginRoute,
    ...accountRoutes,
    termsOfUseRoute,
    currentTermsOfUseRoute,
    currentPrivacyPolicyRoute,
    privacyPolicyRoute,
    statusRoute,
    authenticatedRoute.addChildren([
      consoleRoute.addChildren([overviewRoute, diagnosticsRoute, prototypeRoute, componentsRoute]),
      invitationRoute,
      accountRoute,
      captureTermsRoute,
      nfseCaptureTermsRoute,
      manifestTermsRoute,
      appRoute.addChildren([
        organizationsRoute,
        organizationRoute.addChildren([
          organizationHomeRoute,
          organizationSettingsRoute,
          companiesRoute,
          companyRoute,
          onboardingRoute,
          operationsRoute,
          usageRoute,
          hireRoute,
          exportsRoute,
          referencesRoute,
          developerRoute,
          projectRoute,
          importsRoute,
          danfeLookupRoute,
          documentsRoute,
          issuancesRoute,
          nfeIssuancesRoute,
        ]),
      ]),
    ]),
  ]),
});
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
