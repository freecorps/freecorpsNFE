import { lazy, Suspense, useEffect, useMemo, type ReactNode } from "react";
import { Link, Outlet } from "@tanstack/react-router";
import { useConvexConnectionState } from "convex/react";
import { OrganizationQueryCache } from "../lib/convex-query";
import { formatDateTime } from "../lib/format";
import { buttonClass } from "../ui/button";
import { Callout, Page, PageHeader, PageSkeleton } from "../ui/layout";
import {
  forgetOrganization,
  rememberedOrganization,
  rememberOrganization,
} from "../session/session-handoff";
import {
  OrganizationScopeProvider,
  Unavailable,
  useShownOrganizationScope,
  type OrganizationView,
} from "./organization-scope";
import {
  pageContextKey,
  useOrganizationEntry,
  useRoutedOrganizationView,
  type OrganizationEntry,
} from "./organization-entry";
import { useNow } from "../lib/product-components";
import { ArchivedCallout, SandboxClosureCallout } from "./archive-notice";
import { DelinquencyCallout } from "./delinquency-notice";
import { useDelinquency } from "./use-delinquency";
import { claimDrafts, discardDrafts, useHasDrafts } from "../lib/form-drafts";
import { Pending } from "./organization-forms";
import type { Organization } from "./organizations";
import { PrivacyPolicyNotice } from "../terms/privacy-policy-notice";
/**
 * The notice of terms of use pending acceptance, with the archived text of every version (#566):
 * downloaded only when the server says the organization has a version to accept, never by the
 * pages of an organization that has none. The pending state still comes from the server.
 */
const TermsOfUseNotice = lazy(() =>
  import("../terms/terms-of-use").then((m) => ({ default: m.TermsOfUseNotice })),
);
/**
 * Layout of `/app/$organizationSlug`: shows the organization the shell's entry authorized once and
 * keeps it while the person moves between its pages, so the shell, the authorized context and its
 * query key stay mounted. The page below comes from the router (`<Outlet />`), with its own chunk.
 */
export function OrganizationLayout() {
  return (
    <OrganizationFrame view={useRoutedOrganizationView()}>
      <Outlet />
    </OrganizationFrame>
  );
}
/**
 * One entry of the organization context per address and per connection, opened by the shell
 * (`organization-entry.tsx`). Moving between pages of the same organization re-renders, without
 * remounting. A disconnect unmounts every form and private query, and the reconnect enters again
 * with a fresh query key (docs/desenvolvimento/frontend.md, "Entrada de contexto"). Eligible
 * unsaved edits wait in memory (form-drafts.ts) and come back only inside the new entry.
 */
export function OrganizationFrame({
  view,
  children,
}: {
  view: OrganizationView;
  children: ReactNode;
}) {
  const connection = useConvexConnectionState();
  const entry = useOrganizationEntry();
  if (!connection.isWebSocketConnected) return <Reconnecting />;
  if (!entry) return <Pending />;
  return (
    <OrganizationContext key={entry.key} entry={entry} view={view}>
      {children}
    </OrganizationContext>
  );
}

function Reconnecting() {
  const drafts = useHasDrafts();
  return (
    <PageSkeleton label="Reconectando ao servidor…">
      {drafts && (
        <p className="ui-help" role="status">
          Suas alterações não salvas ficam guardadas nesta aba e voltam quando o acesso for
          confirmado.
        </p>
      )}
    </PageSkeleton>
  );
}
function OrganizationContext({
  entry,
  view,
  children,
}: {
  entry: OrganizationEntry;
  view: OrganizationView;
  children: ReactNode;
}) {
  const { slug, contextKey, org, leaving } = entry;
  const openedSlug = org?.slug;
  // Login and the brand return here: only the public address, checked again by the server.
  useEffect(() => {
    if (openedSlug) rememberOrganization(openedSlug);
  }, [openedSlug]);
  // An address that no longer opens is not where the brand should take the person next time, and
  // its unsaved drafts go (form-drafts.ts).
  useEffect(() => {
    if (org === null) discardDrafts();
    if (org === null && rememberedOrganization() === slug) forgetOrganization();
  }, [org, slug]);
  // Drafts belong to the membership the server just confirmed: another organization, membership
  // or role version leaves those of the previous one unreachable and drops them.
  const membershipId = org?.membershipId,
    membershipVersion = org?.membershipVersion;
  useEffect(() => {
    if (membershipId && membershipVersion !== undefined)
      claimDrafts({ membershipId, membershipVersion });
  }, [membershipId, membershipVersion]);
  const key = org ? pageContextKey(contextKey, org) : contextKey;
  const delinquency = useDelinquency(org);
  const scope = useMemo(
    () => (org ? { org: { ...org, delinquency }, contextKey: key } : null),
    [org, key, delinquency],
  );
  // The route loaders ask for a page's first queries with this scope while its code arrives.
  useShownOrganizationScope(leaving || org?.closure ? null : scope);
  if (leaving || org === undefined) return <Pending />;
  if (org === null || !scope)
    return (
      <Unavailable
        title="Organização indisponível"
        description="Confira o endereço ou solicite acesso a um administrador."
        action={
          <Link className={buttonClass()} to="/app" activeOptions={{ exact: true }}>
            Voltar às suas organizações
          </Link>
        }
      />
    );
  if (org.closure && view !== "exports")
    return (
      <Page>
        <PageHeader
          title="Organização encerrada"
          description="Só a exportação dos dados continua disponível."
        />
        <ClosureNotice org={org} closure={org.closure} view={view} />
      </Page>
    );
  // The pages' query cache lives and dies with this entry and this membership version: another
  // organization, a disconnect, a lost or changed membership or a logout close all of it.
  return (
    <div className="app-content" key={org.membershipVersion}>
      {org.closure && <ClosureNotice org={org} closure={org.closure} view={view} />}
      {!org.closure && org.termsOfUse && (
        <Suspense fallback={null}>
          <TermsOfUseNotice organizationId={org.id} role={org.role} pending={org.termsOfUse} />
        </Suspense>
      )}
      {/* These notices come with the context, so they draw with the layout and never push the
          page down after it (#621). */}
      {!org.closure && <PrivacyPolicyNotice />}
      {!org.closure && org.custody && <ArchivedCallout standing={org.custody} />}
      {!org.closure && org.idleClosure && (
        <SandboxClosureCallout organizationId={org.id} standing={org.idleClosure} />
      )}
      {!org.closure && delinquency && (
        <DelinquencyCallout slug={org.slug} standing={delinquency} view={view} />
      )}
      <OrganizationQueryCache>
        <OrganizationScopeProvider value={scope}>{children}</OrganizationScopeProvider>
      </OrganizationQueryCache>
    </div>
  );
}
/** What leaves after the window: D01 keeps the fiscal documents; without guard, they go too. */
const guardedPurge =
  "Depois desse prazo, cadastro, membros, certificados, projetos e chaves são excluídos em até 7 dias. Documentos fiscais, operações e registros de cobrança continuam guardados pelos prazos legais.";
const unguardedPurge =
  "Depois desse prazo, a organização e os dados dela, inclusive os documentos fiscais, são excluídos em até 7 dias. A guarda das notas exigida em lei é obrigação do emitente e do destinatário. A Freecorps conserva os registros comerciais, de cobrança e de acesso pelos prazos da política de privacidade.";
/** D01: after closing, only the export stays open until the window ends. */
function ClosureNotice({
  org,
  closure,
  view,
}: {
  org: Organization;
  closure: NonNullable<Organization["closure"]>;
  view: string;
}) {
  // The window ends while the page is open: the clock turns at `exportUntil`.
  const now = useNow(closure.exportUntil);
  const open = closure.state === "closing" && now < closure.exportUntil;
  return (
    <div className="gestao-closure">
      <Callout
        tone="warning"
        role="alert"
        title={view === "exports" ? "Organização encerrada" : undefined}
        actions={
          open && org.capabilities.manageOrganization && view !== "exports" ? (
            <Link
              className={buttonClass({ variant: "primary" })}
              to="/app/$organizationSlug/exports"
              params={{ organizationSlug: org.slug }}
            >
              Exportar dados
            </Link>
          ) : undefined
        }
      >
        <p>
          O encerramento foi solicitado em {formatDateTime(closure.requestedAt)}. Novas operações,
          chaves de API, webhooks, certificados e convites foram desativados.
        </p>
        <p>
          {open
            ? org.capabilities.manageOrganization
              ? `Exporte os dados da organização até ${formatDateTime(closure.exportUntil)}.`
              : `Proprietários e administradores podem exportar os dados até ${formatDateTime(closure.exportUntil)}.`
            : "O prazo de exportação terminou."}{" "}
          {closure.withoutGuard ? unguardedPurge : guardedPurge}
        </p>
      </Callout>
    </div>
  );
}
