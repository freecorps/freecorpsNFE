import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ErrorBoundary } from "../lib/route-errors";
import { errorCode, messageForError } from "../lib/errors";
import { useMutation } from "convex/react";
import { useRecordTitle } from "../lib/screen";
import { usePaginatedQuery, useQuery } from "../lib/convex-query";
import { ConvexError } from "convex/values";
import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../platform/convex/_generated/api";
import { pendingCancellationLabel } from "../../../../platform/convex/lib/operationLabels";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import type { Organization } from "../organizations/organizations";
import { formatBytes } from "../billing/usage-format";
import { issuanceStatus } from "./issuance-status";
import { nfseCodeText } from "./nfse-codes";
import {
  CopyButton,
  SupportLink,
  DownloadFeedback,
  OriginLabel,
  originLabel,
  projectName,
  ScopeSteps,
  useListPosition,
  useTicketDownload,
} from "../lib/product-components";
import {
  CompanyContext,
  DemonstrationNotice,
  useCompanyChoice,
  type CompanyChoice,
} from "../companies/company-context";
import { usePrewarm } from "../lib/prewarm";
import {
  ISSUANCES_PAGE_SIZE,
  companyScope,
  firstPageArgs,
  issuanceContextArgs,
  issuanceListArgs,
  issuanceReleaseArgs,
  nfseProfileArgs,
  scopeSearch,
} from "../lib/page-queries";
import { IssuanceForm, SimulatorTip } from "./issuance-form";
import { CompetenceExport } from "./competence-export";
import { Rejections } from "./rejections";
import {
  ProductionNote,
  ProductionSummary,
  productionClosedNote,
  takerLabel,
  type ProductionSummaryItems,
} from "./issuance-production";
import { ConfirmDialog } from "../ui/dialog";
import { useFiscalRead } from "../documents/fiscal-read";
import { environmentNames, type ProductEnvironment } from "../lib/deployment";
import { IssuanceRelease } from "./issuance-release";
import {
  OtherEnvironment,
  useOtherEnvironment,
  useScreenEnvironment,
} from "../lib/screen-environment";
import { targetLabels, transportLabels, type Transport } from "./issuance-draft";
import { exchangeRuleText } from "./exchange-rule";
import type { IssuanceScope } from "./municipality";
import { cancelReasonsOf, type CancelReason } from "../../../../packages/fiscal-nfse/src/targets";
import {
  formatBRL,
  formatCnpj,
  formatCompetence,
  formatCompetenceLong,
  brasiliaDayEnd,
  brasiliaDayStart,
  formatCep,
  formatCpf,
  formatDateTime,
  formatDateTimeSeconds,
  formatDecimal,
  formatIsoDate,
  formatMoney,
  formatRate,
  groupKey,
} from "../lib/format";
import { More } from "../lib/load-more";
import { useOpenForm } from "../lib/open-form";
import { Button, buttonClass } from "../ui/button";
import { Icon } from "../ui/icons";
import { DataTable, type Column } from "../ui/data-table";
import { Disclosure } from "../ui/disclosure";
import { FormField, Input, Select, Textarea } from "../ui/form";
import {
  Callout,
  Card,
  DescriptionList,
  DisabledReason,
  EmptyState,
  Page,
  PageHeader,
  SkeletonBlock,
  StatusBadge,
} from "../ui/layout";

export type IssuanceSearch = {
  company?: string;
  issuance?: string;
  /** The issuance's environment, in the links to one: another tab opens in the Sandbox. */
  env?: ProductEnvironment;
  view?: string;
  /** The list's filters: a reload, a shared link or the way back keep them. */
  state?: string;
  from?: string;
  to?: string;
};
type Detail = FunctionReturnType<typeof api.issuanceConsole.detail>;
type View = Detail["issuance"];
type Row = FunctionReturnType<typeof api.issuanceConsole.list>["page"][number];

export { issuanceStatus };

function StatusLabel({ view }: { view: Parameters<typeof issuanceStatus>[0] }) {
  const status = issuanceStatus(view);
  return <StatusBadge tone={status.tone}>{status.label}</StatusBadge>;
}

const codeLabel = (code: string) => nfseCodeText(code) ?? code;
const eventLabels: Record<Detail["events"][number]["kind"], string> = {
  accepted: "Pedido aceito e número da DPS reservado",
  exchange_frozen: "Cotação PTAX congelada",
  dps_saved: "DPS montada e preservada",
  submitted: "DPS enviada",
  authorized: "NFS-e autorizada",
  rejected: "Emissão rejeitada",
  cancel_requested: "Cancelamento pedido",
  cancel_submitted: "Pedido de cancelamento enviado",
  cancelled: "Cancelamento registrado",
  cancel_rejected: "Cancelamento rejeitado",
  cancel_event_unread: "Evento de cancelamento não lido do fisco",
  cancel_event_read: "Evento de cancelamento lido do fisco",
  danfse_saved: "DANFSe gerado",
  danfse_failed: "DANFSe não gerado",
};
const artifactLabels: Record<View["artifacts"][number]["kind"], string> = {
  dps: "DPS",
  nfse: "NFS-e autorizada",
  "cancel-request": "Pedido de cancelamento",
  "cancel-event": "Evento de cancelamento",
  danfse: "DANFSe (PDF)",
};
export const cancelReasons = { "1": "Erro na emissão", "2": "Serviço não prestado", "9": "Outros" };
const issuanceName = (view: { nfseNumber?: string | null; number: string | number }) =>
  view.nfseNumber ? `NFS-e ${view.nfseNumber}` : `DPS ${view.number}`;
const targetShort: Record<string, string> = {
  "sefin-nacional": "Sefin Nacional",
  "campinas-adn": "Campinas (IMA)",
};
const transportShort: Record<Transport, string> = {
  simulated: "Simulada",
  "producao-restrita": "Homologação",
  producao: "Produção",
};

/** What the person can do with the issuance now, or why nothing. */
export function issuanceAction(
  view: Pick<View, "state" | "operationState" | "operationId" | "cancellation">,
  canCancel: boolean,
  origin?: Detail["origin"],
): { label: string; cancel: boolean } {
  if (view.state === "authorized") {
    if (view.cancellation?.state === "processing") {
      const stopped = view.cancellation.operationState;
      return {
        label:
          stopped === "paused"
            ? "Um Administrador ou Proprietário retoma o cancelamento em Operação e suporte; o pedido por uma integração, só ela retoma, pela API."
            : stopped === "failed"
              ? "Procure o suporte com a referência do cancelamento."
              : "Nenhuma: aguarde o registro do evento de cancelamento.",
        cancel: false,
      };
    }
    return canCancel
      ? { label: "Cancelar a NFS-e, na seção Cancelamento.", cancel: true }
      : {
          label:
            "Nenhuma para você: cancelar exige papel de Operador, Administrador ou Proprietário, com acesso à empresa.",
          cancel: false,
        };
  }
  if (view.state === "cancelled")
    return { label: "Nenhuma: o cancelamento é definitivo.", cancel: false };
  if (view.state === "rejected")
    return {
      label:
        "Nenhuma nesta nota. Para emitir, corrija os dados e peça de novo; o novo pedido recebe outro número de DPS.",
      cancel: false,
    };
  if (view.operationState === "paused")
    return {
      // The console resumes only what it asked for itself (`INTEGRATION_RECORD`).
      label: `${
        origin?.kind === "integration"
          ? `Quem cuida da integração retoma pela API, com uma chave do ${origin.integration ? projectName("projeto", origin.integration) : "projeto"} que possa emitir: POST /v1/operations/${view.operationId}/retry, com o expectedGeneration lido da operação.`
          : "Um Administrador ou Proprietário retoma em Operação e suporte."
      } Não peça outra emissão com os mesmos dados.`,
      cancel: false,
    };
  if (view.operationState === "failed")
    return { label: "Procure o suporte antes de emitir de novo.", cancel: false };
  return {
    label:
      "Nenhuma por enquanto: aguarde a resposta do fisco. Não peça outra emissão com os mesmos dados.",
    cancel: false,
  };
}

/**
 * A query rejected by the server (access revoked, issuance of another scope) ends here. Another
 * address (`resetKey`) forgets the failure, without remounting what it wraps while nothing failed.
 */
function ScopeBoundary({
  children,
  onBack,
  resetKey,
}: {
  children: ReactNode;
  onBack: () => void;
  resetKey: string;
}) {
  return (
    <ErrorBoundary
      resetKey={resetKey}
      fallback={(error) => {
        const missing = errorCode(error) === "NOT_FOUND";
        return (
          <Callout
            tone="danger"
            role="alert"
            headingLevel={2}
            title={missing ? "Emissão indisponível" : "Não foi possível carregar as emissões"}
            actions={<Button onClick={onBack}>Voltar à lista</Button>}
          >
            <p>
              {missing
                ? "Ela não existe nesta empresa, ou seu acesso à empresa mudou."
                : "Confira sua conexão e o seu acesso à empresa."}
            </p>
          </Callout>
        );
      }}
    >
      {children}
    </ErrorBoundary>
  );
}

export function Issuances({ org, contextKey }: { org: Organization; contextKey: string }) {
  const search = useSearch({ strict: false }) as IssuanceSearch,
    navigate = useNavigate();
  // The list's "Nova emissão" depends on the company's profile, known only inside the company
  // context; it is rendered there, into the page header's action area.
  const [actions, setActions] = useState<HTMLSpanElement | null>(null);
  function change(value: IssuanceSearch, options: { resetScroll?: boolean } = {}) {
    void navigate({
      to: "/app/$organizationSlug/issuances",
      params: { organizationSlug: org.slug },
      search: value,
      ...options,
    });
  }
  const choice = useCompanyChoice(org, contextKey, search.company ?? "", { issuer: true });
  // On the site, Produção is the company's real issuance, released in the console (ADR 0013); a
  // production deployment serves only its own.
  const { environment, confirmed, own } = useScreenEnvironment();
  const other = useOtherEnvironment(search.env);
  // An issuance opens on its own page: the list's title, steps and picker give way to it.
  const detail = !!search.issuance && !other;
  // `IssuanceWork` waits for the server to confirm the company, then for the issuance context
  // before the list: each step was one more round trip (#564). Its first queries are asked here,
  // for the company of the URL, this browser or `sole`, so they travel with the confirmation. A
  // company the member cannot open answers only the confirmation, which says so; nothing below
  // is shown for it, and the server checks access on every query.
  // Not for a company refused (`null`) or that the role cannot read: the page shows no work then.
  const early =
    !other &&
    confirmed &&
    choice.candidate &&
    choice.company !== null &&
    choice.company?.canRead !== false
      ? companyScope(org.id, choice.candidate as Id<"companies">, environment)
      : null;
  const siteProduction = environment === "production" && !own;
  usePrewarm(api.issuanceConsole.context, early ? issuanceContextArgs(early) : "skip");
  // The first page the list will ask: with the filters of the URL, as a reload brings them.
  const filtered = filterArgs(filtersFrom(search));
  usePrewarm(
    api.issuanceConsole.list,
    // On the site's Produção the list waits for the release, which may say there is none.
    early && !detail && search.view !== "new" && !siteProduction && !filtered.invalid
      ? firstPageArgs(issuanceListArgs(early, filtered.args), ISSUANCES_PAGE_SIZE)
      : "skip",
  );
  usePrewarm(
    api.nfseProfiles.get,
    early && org.capabilities.operateDocuments
      ? nfseProfileArgs({ org, contextKey }, early.companyId)
      : "skip",
  );
  usePrewarm(
    api.issuanceFiscal.status,
    early && siteProduction ? issuanceReleaseArgs(early) : "skip",
  );
  return (
    <Page>
      {detail ? null : (
        <>
          <PageHeader
            eyebrow={`Emissões / ${environmentNames[environment]}`}
            title="Emissões NFS-e"
            description="Peça a emissão de notas de serviço, acompanhe a resposta do fisco e cancele quando necessário."
            actions={<span className="fiscal-header-actions" ref={setActions} />}
          />
          {/* The steps guide the choice of a company; once it is made they would only repeat
              the picker. */}
          {choice.candidate && choice.company !== null ? null : (
            <ScopeSteps company={!!choice.company} finalLabel="Emitir e acompanhar" />
          )}
        </>
      )}
      <CompanyContext
        org={org}
        contextKey={contextKey}
        selected={search.company ?? ""}
        onSelect={(company) =>
          change(scopeSearch({ companyId: company, environment: other ?? environment }))
        }
        id="issuances-company"
        label="Empresa prestadora"
        picker={!detail}
        choice={choice}
      >
        {(company, scope) =>
          other ? (
            <OtherEnvironment
              environment={other}
              what={search.issuance ? "uma emissão" : "emissões"}
            />
          ) : (
            <IssuanceWork
              // Another company or environment is another context: its list and form start over.
              key={`${contextKey}:${company.id}:${environment}`}
              org={org}
              contextKey={contextKey}
              scope={scope}
              archived={company.archived}
              onlyDeclared={choice.onlyDeclared}
              search={search}
              change={change}
              actions={actions}
            />
          )
        }
      </CompanyContext>
    </Page>
  );
}

/** Filters of the list: persisted state and the period in which the request was made. */
export type IssuanceFilters = { state: "" | View["state"]; from: string; to: string };
const noFilters: IssuanceFilters = { state: "", from: "", to: "" };
const stateFilterLabels: Record<View["state"], string> = {
  processing: "Em processamento",
  authorized: "Autorizada",
  rejected: "Rejeitada",
  cancelled: "Cancelada",
};
/**
 * The list's filters as the URL carries them. A state the list does not know, or a text that is
 * not a day, is no filter: the date field could not show it.
 */
export function filtersFrom(search: IssuanceSearch): IssuanceFilters {
  const state = search.state ?? "";
  const day = (value = "") => (Number.isFinite(brasiliaDayStart(value)) ? value : "");
  return {
    state: Object.hasOwn(stateFilterLabels, state) ? (state as View["state"]) : "",
    from: day(search.from),
    to: day(search.to),
  };
}
/** The filters in use as URL parameters, without the empty ones. */
function filterSearch({ state, from, to }: IssuanceFilters) {
  return { ...(state ? { state } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}) };
}
/** Calendar days of Brasília (UTC−3, no daylight saving) → the server's inclusive milliseconds. */
export function filterArgs(filters: IssuanceFilters) {
  const from = filters.from ? brasiliaDayStart(filters.from) : undefined,
    to = filters.to ? brasiliaDayEnd(filters.to) : undefined;
  const invalid =
    (from !== undefined && !Number.isFinite(from)) ||
    (to !== undefined && !Number.isFinite(to)) ||
    (from !== undefined && to !== undefined && to < from);
  return {
    invalid,
    args: {
      ...(filters.state ? { state: filters.state } : {}),
      ...(from !== undefined && Number.isFinite(from) ? { from } : {}),
      ...(to !== undefined && Number.isFinite(to) ? { to } : {}),
    },
  };
}
/** `true` while the viewport is narrow: the filters fold there, so the first issuance shows sooner. */
function useNarrow(query = "(max-width: 640px)") {
  const [narrow, setNarrow] = useState(() =>
    typeof window !== "undefined" && window.matchMedia ? window.matchMedia(query).matches : false,
  );
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const media = window.matchMedia(query);
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return narrow;
}

export function IssuanceWork({
  org,
  contextKey,
  scope,
  archived = false,
  onlyDeclared = null,
  search,
  change,
  actions,
}: {
  org: Organization;
  /** The organization's entry key, shared by the company's NFS-e profile everywhere (#567). */
  contextKey: string;
  scope: IssuanceScope;
  /** Archived company (#1040): it cancels what it issued and issues nothing new. */
  archived?: boolean;
  onlyDeclared?: CompanyChoice["onlyDeclared"];
  search: IssuanceSearch;
  change: (search: IssuanceSearch, options?: { resetScroll?: boolean }) => void;
  /** Action area of the list's page header. */
  actions: HTMLElement | null;
}) {
  const selection = useQuery(api.issuanceConsole.context, issuanceContextArgs(scope));
  // The filters live in the URL, so a reload keeps them; opening an issuance or the form carries
  // them along, and coming back finds them. The issuance being corrected lives here.
  const filters = filtersFrom(search),
    kept = filterSearch(filters);
  const setFilters = (next: IssuanceFilters) =>
    change(scopeSearch(scope, filterSearch(next)), { resetScroll: false });
  const [correction, setCorrection] = useState<{ issuanceId: string; label: string } | null>(null);
  const canIssue = !archived && (selection?.canIssue ?? false);
  const { own } = useScreenEnvironment();
  // Produção on the site: the company's release (ADR 0013), read by every member. Before the
  // first release there is nothing to list, and the server refuses reading that environment.
  const siteProduction = scope.environment === "production" && !own;
  const release = useQuery(
    api.issuanceFiscal.status,
    siteProduction ? issuanceReleaseArgs(scope) : "skip",
  );
  // With the release not holding (withdrawn, blocked or cut), "Nova emissão" and "Pedir emissão"
  // say so; the release card above says why.
  const productionClosed = siteProduction
    ? release !== undefined && release.state !== "released"
    : selection?.productionGate?.open === false;
  const list = useListPosition(!search.issuance);
  // The profile is asked together with the selection when the role can issue (same rule as the
  // server's `canIssue`), instead of after it; any member with access to the company may read
  // it, and the screen only uses it once the server confirmed `canIssue`.
  const mayIssue = selection ? canIssue : !archived && org.capabilities.operateDocuments;
  const profile = useQuery(
    api.nfseProfiles.get,
    mayIssue ? nfseProfileArgs({ org, contextKey }, scope.companyId) : "skip",
  );
  if (selection === undefined || (siteProduction && release === undefined))
    return <SkeletonBlock label="Carregando a empresa…" lines={2} />;
  const { transport } = selection;
  // Leaving an issuance returns to the list where it was; leaving the form, to its top.
  const back = () => change(scopeSearch(scope, kept), { resetScroll: !search.issuance });
  const open = (issuance: string) => {
    setCorrection(null);
    list.leave();
    change(scopeSearch(scope, { issuance, ...kept }));
  };
  const notes = (
    <>
      {transport === "simulated" && (
        <p className="fiscal-env-note" role="note">
          <Icon name="info" />
          <span>
            <strong>Ambiente simulado.</strong> Neste sandbox, um simulador responde no lugar do
            fisco. As notas não têm validade fiscal e nada é enviado à Receita ou à prefeitura.
          </span>
        </p>
      )}
      {transport === "producao-restrita" && (
        <div role="note">
          <Callout tone="warning">
            <p>
              <strong>Homologação.</strong> As DPS desta empresa vão ao fisco de verdade, na
              homologação (produção restrita), assinadas com o certificado A1 da empresa. As notas
              não têm validade fiscal, mas números e respostas ficam registrados no fisco.
            </p>
          </Callout>
        </div>
      )}
      {release ? (
        <IssuanceRelease
          organizationId={scope.organizationId}
          organizationSlug={org.slug}
          companyId={scope.companyId}
          status={release}
          archived={archived}
        />
      ) : null}
      {transport === "producao" && release?.state === "released" ? <ProductionNote /> : null}
      {selection.company?.demonstration ? (
        <DemonstrationNotice
          document="NFS-e"
          onlyDeclared={onlyDeclared}
          onSelect={(companyId) =>
            change(scopeSearch({ companyId, environment: scope.environment }))
          }
        />
      ) : null}
    </>
  );
  // The boundaries forget a failure when the address changes, without remounting their content.
  const resetKey = JSON.stringify(search);
  // Never released: only the release above, no list to read.
  if (release?.state === "none")
    return <div className="fiscal-stack fiscal-stack--loose">{notes}</div>;
  return (
    <>
      {search.issuance ? (
        <>
          <nav className="fiscal-back" aria-label="Voltar">
            <Button variant="link" icon="arrowLeft" onClick={back}>
              Voltar à lista de emissões
            </Button>
          </nav>
          <ScopeBoundary resetKey={resetKey} onBack={back}>
            <IssuanceDetail
              org={org}
              // Another issuance is another record: its readings and actions start over.
              key={search.issuance}
              scope={scope}
              issuanceId={search.issuance}
              onBack={back}
              companyName={selection.company?.name}
              canIssue={canIssue && !!profile}
              onCorrect={(issuanceId, label) => {
                setCorrection({ issuanceId, label });
                change(scopeSearch(scope, { view: "new", ...kept }));
              }}
            />
          </ScopeBoundary>
        </>
      ) : null}
      {/* The list stays mounted under an open issuance, so its loaded pages, filters and scroll
          are there when the person comes back. */}
      {list.mounted ? (
        <div hidden={!!search.issuance}>
          <div className="fiscal-stack fiscal-stack--loose">
            {notes}
            <ScopeBoundary resetKey={resetKey} onBack={back}>
              {search.view === "new" && canIssue ? (
                <IssuanceForm
                  scope={scope}
                  contextKey={contextKey}
                  transport={transport}
                  correction={correction}
                  org={org}
                  productionClosed={productionClosed}
                  onCancel={() => {
                    setCorrection(null);
                    back();
                  }}
                  onCreated={open}
                />
              ) : (
                <>
                  {search.view === "new" && (
                    <Callout tone="warning" role="alert">
                      {archived ? (
                        <p>Uma empresa arquivada não emite notas novas.</p>
                      ) : siteProduction && release?.state !== "released" ? (
                        <p>A emissão real não está ativa para esta empresa.</p>
                      ) : own && scope.environment === "production" ? (
                        <p>Este painel não emite NFS-e em Produção.</p>
                      ) : (
                        <p>
                          Seu papel não permite emitir NFS-e. Emitir exige papel de Operador,
                          Administrador ou Proprietário, com acesso à empresa.
                        </p>
                      )}
                    </Callout>
                  )}
                  <IssuanceList
                    org={org}
                    scope={scope}
                    canIssue={canIssue}
                    readOnlyRole={!canIssue && !archived && !selection.company?.demonstration}
                    productionClosed={productionClosed}
                    profileMissing={canIssue && profile === null}
                    profileLoading={canIssue && profile === undefined}
                    filters={filters}
                    setFilters={setFilters}
                    open={open}
                    create={() => {
                      setCorrection(null);
                      change(scopeSearch(scope, { view: "new", ...kept }));
                    }}
                    actions={actions}
                  />
                </>
              )}
            </ScopeBoundary>
          </div>
        </div>
      ) : null}
    </>
  );
}

/** On a narrow screen the filters fold, so the first issuance shows sooner; open when in use. */
function FilterFrame({
  narrow,
  filtered,
  children,
}: {
  narrow: boolean;
  filtered: boolean;
  children: ReactNode;
}) {
  if (!narrow) return <>{children}</>;
  return (
    <Disclosure
      summary={filtered ? "Filtros aplicados" : "Filtrar por situação ou período"}
      defaultOpen={filtered || undefined}
    >
      {children}
    </Disclosure>
  );
}

/** Before "Nova emissão": without an NFS-e profile there is nothing to issue with. */
function ProfileMissing({ org, companyId }: { org: Organization; companyId: string }) {
  return (
    <Callout
      tone="warning"
      headingLevel={2}
      title="Configure o perfil NFS-e antes de emitir"
      actions={
        <Link
          className="ui-link"
          to="/app/$organizationSlug/companies/$companyId"
          params={{ organizationSlug: org.slug, companyId }}
          search={{ aba: "fiscal" }}
        >
          Abrir a aba Fiscal da empresa
        </Link>
      }
    >
      <p>
        A empresa ainda não tem perfil de emissão NFS-e (município, regime, série da DPS e
        atividades).{" "}
        {org.capabilities.manageOrganization
          ? "Configure-o na aba Fiscal da empresa."
          : "Um proprietário ou administrador o configura na aba Fiscal da empresa."}
      </p>
    </Callout>
  );
}

const integrationNote = (origin: Row["origin"]) =>
  origin.kind === "integration" ? originLabel(origin) : null;
function rejectionCode(row: Row) {
  if (row.state !== "rejected") return null;
  return row.rejections[0]?.code ?? (row.code ? codeLabel(row.code) : null);
}

function IssuanceList({
  org,
  scope,
  canIssue,
  readOnlyRole,
  productionClosed,
  profileMissing,
  profileLoading,
  filters,
  setFilters,
  open,
  create,
  actions,
}: {
  org: Organization;
  scope: IssuanceScope;
  canIssue: boolean;
  /** The role, not the company, keeps the person from issuing: the list says who can. */
  readOnlyRole: boolean;
  /** Owners and admins in fiscal production with the company's gate off. */
  productionClosed: boolean;
  profileMissing: boolean;
  /** The NFS-e profile is still loading: "Nova emissão" waits instead of guessing. */
  profileLoading: boolean;
  filters: IssuanceFilters;
  setFilters: (filters: IssuanceFilters) => void;
  open: (id: string) => void;
  create: () => void;
  actions: HTMLElement | null;
}) {
  const { invalid, args } = filterArgs(filters);
  const list = usePaginatedQuery(
    api.issuanceConsole.list,
    invalid ? "skip" : issuanceListArgs(scope, args),
    { initialNumItems: ISSUANCES_PAGE_SIZE },
  );
  useFiscalRead(scope.organizationId, list.status !== "LoadingFirstPage" && !invalid);
  const narrow = useNarrow();
  const filtered = !!(filters.state || filters.from || filters.to);
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text = (name: string) => {
      const value = data.get(name);
      return typeof value === "string" ? value : "";
    };
    setFilters({
      state: text("state") as IssuanceFilters["state"],
      from: text("from"),
      to: text("to"),
    });
  }
  const unavailable = profileMissing || profileLoading;
  const newIssuance = canIssue ? (
    <div className="fiscal-header-action">
      <Button
        variant="primary"
        icon="plus"
        onClick={create}
        disabled={unavailable}
        aria-describedby={
          unavailable
            ? "issuance-new-reason"
            : productionClosed
              ? "issuance-new-production"
              : undefined
        }
      >
        Nova emissão
      </Button>
      {productionClosed && !unavailable ? (
        <DisabledReason id="issuance-new-production">{productionClosedNote}</DisabledReason>
      ) : null}
      {unavailable ? (
        <DisabledReason id="issuance-new-reason">
          {profileMissing
            ? "Indisponível até a empresa ter perfil NFS-e."
            : "Conferindo o perfil NFS-e da empresa…"}
        </DisabledReason>
      ) : null}
    </div>
  ) : null;
  const columns: Array<Column<Row>> = [
    {
      key: "dps",
      header: "DPS",
      primary: true,
      cell: (row) => (
        <>
          <Button variant="link" className="fiscal-row-link" onClick={() => open(row.id)}>
            {row.nfseNumber
              ? `NFS-e ${row.nfseNumber}`
              : `DPS série ${row.series} nº ${row.number}`}
          </Button>
          <span className="fiscal-note">
            {row.nfseNumber ? `DPS série ${row.series} nº ${row.number} · ` : ""}
            {row.market === "export" ? "Exportação" : "Mercado interno"} ·{" "}
            {targetShort[row.target] ?? "Outro destino"}
          </span>
          {integrationNote(row.origin) ? (
            <span className="fiscal-note">{integrationNote(row.origin)}</span>
          ) : null}
        </>
      ),
    },
    {
      key: "taker",
      header: "Tomador",
      cell: (row) => <span className="fiscal-wrap">{row.takerName}</span>,
    },
    {
      key: "issued",
      header: "Emissão da DPS",
      cell: (row) => <span className="ui-mono fiscal-num">{formatIsoDate(row.issueDate)}</span>,
    },
    {
      key: "competence",
      header: "Competência",
      cell: (row) => <span className="ui-mono fiscal-num">{formatCompetence(row.competence)}</span>,
    },
    {
      key: "state",
      header: "Situação",
      cell: (row) => (
        <>
          <StatusLabel view={row} />
          {rejectionCode(row) ? (
            <span className="fiscal-note ui-mono">{rejectionCode(row)}</span>
          ) : null}
          <span className="fiscal-note">{transportShort[row.transport]}</span>
        </>
      ),
    },
    {
      key: "amount",
      header: "Valor",
      align: "end",
      cell: (row) => (
        <span className="fiscal-num">{formatMoney(row.amount.value, row.amount.currency)}</span>
      ),
    },
  ];
  return (
    <>
      {actions && newIssuance ? createPortal(newIssuance, actions) : null}
      {profileMissing ? <ProfileMissing org={org} companyId={scope.companyId} /> : null}
      {!readOnlyRole ? null : (
        <p className="ui-help">
          Somente leitura: proprietários, administradores e operadores pedem emissões e
          cancelamentos.
        </p>
      )}
      {/* A chave descarta o retorno de um pedido anterior ao trocar de empresa ou ambiente. */}
      {profileMissing ? null : (
        <CompetenceExport key={`${scope.companyId}:${scope.environment}`} scope={scope} />
      )}
      <Card label="Filtros de emissões">
        <FilterFrame narrow={narrow} filtered={filtered}>
          <form
            className="fiscal-filters fiscal-filters--issuances"
            onSubmit={apply}
            key={JSON.stringify(filters)}
            aria-label="Filtrar emissões"
          >
            <FormField id="issuance-filter-state" label="Situação">
              <Select id="issuance-filter-state" name="state" defaultValue={filters.state}>
                <option value="">Todas</option>
                {Object.entries(stateFilterLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField id="issuance-filter-from" label="Pedida desde">
              <Input
                id="issuance-filter-from"
                type="date"
                name="from"
                defaultValue={filters.from}
              />
            </FormField>
            <FormField id="issuance-filter-to" label="Pedida até">
              <Input id="issuance-filter-to" type="date" name="to" defaultValue={filters.to} />
            </FormField>
            <div className="fiscal-filters__actions">
              <Button type="submit">Filtrar</Button>
              {filtered ? (
                <Button variant="ghost" onClick={() => setFilters(noFilters)}>
                  Limpar filtros
                </Button>
              ) : null}
            </div>
          </form>
        </FilterFrame>
      </Card>
      {invalid ? (
        <Callout tone="danger" role="alert">
          <p>Confira o período: a data final não pode ser anterior à inicial.</p>
        </Callout>
      ) : list.status === "LoadingFirstPage" ? (
        <SkeletonBlock label="Carregando emissões…" />
      ) : !list.results.length ? (
        <Card>
          <EmptyState
            icon={filtered ? "search" : "receipt"}
            title={filtered ? "Nenhuma emissão com esses filtros" : "Nenhuma emissão desta empresa"}
            description={
              filtered
                ? "Tente outra situação ou outro período, ou limpe os filtros para ver todas as emissões."
                : "Cada pedido aparece aqui assim que o servidor o aceita, com o número da DPS reservado e a situação atualizada automaticamente."
            }
          />
        </Card>
      ) : (
        <div className="fiscal-doc-table">
          <DataTable
            label="Emissões"
            columns={columns}
            rows={list.results}
            rowKey={(row) => row.id}
          />
        </div>
      )}
      {invalid ? null : (
        <div className="ui-actions">
          <More key={JSON.stringify(filters)} list="emissões" {...list} />
        </div>
      )}
    </>
  );
}

const nfsePending = (state: View["state"]) =>
  state === "rejected" ? "Não emitida: a DPS foi rejeitada" : "Aguardando autorização";
/** A section of the issuance page: a card with its anchor, the target of the section index. */
function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <div id={id} className="fiscal-anchor">
      <Card title={title}>{children}</Card>
    </div>
  );
}
type Item = { term: string; value: ReactNode; key?: string };
const items = (rows: Array<[string, ReactNode]>): Item[] =>
  rows.map(([term, value]) => ({ term, value, key: term }));

export function IssuanceDetail({
  org,
  scope,
  issuanceId,
  companyName,
  canIssue = false,
  onCorrect,
}: {
  org?: Organization;
  scope: IssuanceScope;
  issuanceId: string;
  /** Kept for the callers; the page's own "Voltar à lista" sits above the detail. */
  onBack?: () => void;
  companyName?: string;
  /** The person may ask a new issuance: a rejected one offers "Corrigir e emitir de novo". */
  canIssue?: boolean;
  onCorrect?: (issuanceId: string, label: string) => void;
}) {
  const detail = useQuery(api.issuanceConsole.detail, { ...scope, issuanceId });
  useFiscalRead(scope.organizationId, detail !== undefined);
  const { organizationSlug = "" } = useParams({ strict: false });
  useRecordTitle(detail ? issuanceName(detail.issuance) : null);
  if (detail === undefined) return <SkeletonBlock label="Carregando a emissão…" lines={4} />;
  const { issuance: view, snapshot } = detail;
  const status = issuanceStatus(view);
  const taker = snapshot.taker;
  const simulated = view.transport === "simulated";
  const action = issuanceAction(view, detail.canCancel, detail.origin);
  const correctable = view.state === "rejected" && canIssue && !!onCorrect;
  const sections: Array<[string, string]> = [
    ["issuance-identity-section", "Identificação"],
    ["issuance-service-section", "Prestador e serviço"],
    ["issuance-taker-section", "Tomador"],
    ["issuance-values-section", "Valores"],
    ...(view.cancellation || detail.canCancel
      ? [["issuance-cancellation-section", "Cancelamento"] as [string, string]]
      : []),
    ["issuance-artifacts-section", "Arquivos"],
    ["issuance-history-section", "Histórico"],
  ];
  const dpsLabel = `DPS série ${view.series} nº ${view.number}`;
  // The DANFSe is what most people came for: its download also sits beside the facts.
  const danfse = view.artifacts.find((artifact) => artifact.kind === "danfse");
  const situation: Item[] = [
    {
      // The card is already titled "Situação"; this row is the issuance state inside it.
      term: "Estado",
      value: (
        <span className="fiscal-situation" aria-live="polite">
          <StatusLabel view={view} />
          {status.note && <span className="fiscal-note">{status.note}</span>}
        </span>
      ),
    },
    ...(view.state === "rejected"
      ? [
          {
            term: "Motivo da rejeição",
            value: (
              <>
                {view.code && <span className="fiscal-note">{codeLabel(view.code)}</span>}
                <Rejections items={view.rejections} />
              </>
            ),
          },
        ]
      : []),
    {
      term: "Ação disponível",
      // The buttons sit beside the facts, above; here, what each one does.
      value: correctable ? (
        "Corrija os dados e peça de novo em Corrigir e emitir de novo, acima: o novo pedido recebe outro número de DPS, e esta emissão continua rejeitada."
      ) : action.cancel ? (
        <a className="ui-link ui-link--action" href="#issuance-cancellation-section">
          {action.label}
        </a>
      ) : (
        action.label
      ),
    },
    { term: "Destino", value: targetLabels[view.target] ?? view.target },
    { term: "Transporte", value: transportLabels[view.transport] },
    {
      term: "Referência da operação",
      value: (
        <span className="fiscal-key">
          <code>{view.operationId}</code>
          <CopyButton value={view.operationId} label="Copiar referência" />
          <SupportLink org={org} reference={view.operationId} />
        </span>
      ),
    },
  ];
  return (
    <article className="fiscal-stack fiscal-stack--loose">
      <div className="fiscal-stack">
        <PageHeader
          eyebrow={`Emissões · ${dpsLabel}${companyName ? ` · ${companyName}` : ""}`}
          title={issuanceName(view)}
          description={
            <span className="fiscal-meta">
              <span data-issuance-status>
                <StatusLabel view={view} />
              </span>
              <span>
                {view.market === "export" ? "Exportação" : "Mercado interno"} · pedida em{" "}
                {formatDateTime(view.createdAt)}
              </span>
              {detail.origin ? <OriginLabel origin={detail.origin} /> : null}
            </span>
          }
        />
        {/* What a person checks first, before any section: who, when, how much. */}
        <dl className="fiscal-facts">
          <div className="fiscal-facts__item fiscal-facts__item--wide">
            <dt>Tomador</dt>
            <dd>{taker.name}</dd>
          </div>
          <div className="fiscal-facts__item">
            <dt>Emissão da DPS</dt>
            <dd className="fiscal-num">{formatIsoDate(view.issueDate)}</dd>
          </div>
          <div className="fiscal-facts__item">
            <dt>Competência</dt>
            <dd className="fiscal-num">{formatCompetence(view.competence)}</dd>
          </div>
          <div className="fiscal-facts__item fiscal-facts__item--total">
            <dt>Valor</dt>
            <dd className="fiscal-num">{formatMoney(view.amount.value, view.amount.currency)}</dd>
          </div>
          {view.accessKey ? (
            <div className="fiscal-facts__item fiscal-facts__item--key">
              <dt>Chave de acesso</dt>
              <dd className="fiscal-key">
                <code>{groupKey(view.accessKey)}</code>
                <CopyButton value={view.accessKey} label="Copiar chave de acesso" />
              </dd>
            </div>
          ) : null}
        </dl>
        {danfse || correctable || action.cancel ? (
          <div className="fiscal-record-actions">
            {correctable ? (
              <Button variant="primary" onClick={() => onCorrect!(view.id, dpsLabel)}>
                Corrigir e emitir de novo
              </Button>
            ) : null}
            {danfse ? (
              <ArtifactDownload
                scope={scope}
                issuanceId={view.id}
                artifactId={danfse.id}
                kind={danfse.kind}
                name={`${danfse.kind}-${view.series}-${view.number}`}
                label="Baixar DANFSe"
              />
            ) : null}
            {action.cancel ? (
              <a
                className={buttonClass({ variant: "ghost" })}
                href="#issuance-cancellation-section"
              >
                Cancelar NFS-e
              </a>
            ) : null}
          </div>
        ) : null}
        {simulated && (
          <p className="fiscal-env-note" role="note">
            <Icon name="info" />
            <span>
              Emissão simulada no sandbox: chave e número sintéticos, sem validade fiscal.
            </span>
          </p>
        )}
      </div>
      <Card title="Situação">
        <DescriptionList items={situation} />
      </Card>
      <nav className="fiscal-index" aria-label="Seções da emissão">
        <ul>
          {sections.map(([id, label]) => (
            <li key={id}>
              <a className="ui-link ui-link--action" href={`#${id}`}>
                {label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <Section id="issuance-identity-section" title="Identificação">
        <DescriptionList
          items={items([
            [
              "Id da emissão",
              <span className="fiscal-key">
                <code>{view.id}</code>
                <CopyButton value={view.id} label="Copiar id" />
              </span>,
            ],
            ["Número da NFS-e", view.nfseNumber ?? nfsePending(view.state)],
            ["DPS", `Série ${view.series}, número ${view.number}`],
            ["Identificador da DPS", <code className="ui-mono">{view.dpsId}</code>],
            ["Data da emissão da DPS", formatIsoDate(view.issueDate)],
            ["Competência", formatCompetenceLong(view.competence)],
          ])}
        />
      </Section>
      <Section id="issuance-service-section" title="Prestador e serviço">
        <DescriptionList
          items={items([
            ["Prestador", `${snapshot.issuer.name} · ${formatCnpj(snapshot.issuer.cnpj)}`],
            ["E-mail do prestador", snapshot.issuer.email],
            [
              "Atividade",
              `${snapshot.activity.label} (${snapshot.activity.code}) · tributação nacional ${snapshot.activity.cTribNac}`,
            ],
            [
              "Perfil de emissão",
              `Versão ${snapshot.profileVersion}, município ${snapshot.municipalityCode}`,
            ],
            ["Descrição", snapshot.description],
          ])}
        />
      </Section>
      <Section id="issuance-taker-section" title="Tomador">
        {taker.kind === "national" ? (
          <DescriptionList
            items={items([
              ["Nome", taker.name],
              [
                taker.documentType,
                <span className="ui-mono">
                  {taker.documentType === "CNPJ"
                    ? formatCnpj(taker.document)
                    : formatCpf(taker.document)}
                </span>,
              ],
              ["E-mail", taker.email ?? "Não informado"],
              [
                "Endereço",
                `${taker.address.street}, ${taker.address.number}${taker.address.complement ? `, ${taker.address.complement}` : ""} · ${taker.address.district} · CEP ${formatCep(taker.address.postalCode)} · IBGE ${taker.address.municipalityCode}`,
              ],
            ])}
          />
        ) : (
          <DescriptionList
            items={items([
              ["Nome", taker.name],
              [
                "NIF",
                taker.nif ??
                  (taker.nifAbsence === 1 ? "Dispensado do NIF" : "Não exigência do NIF"),
              ],
              ["E-mail", taker.email ?? "Não informado"],
              [
                "Endereço",
                [
                  taker.address.street,
                  taker.address.number,
                  taker.address.complement,
                  taker.address.district,
                  taker.address.city,
                  taker.address.state,
                  taker.address.postalCode,
                  taker.address.country,
                ]
                  .filter(Boolean)
                  .join(" · "),
              ],
            ])}
          />
        )}
      </Section>
      <Section id="issuance-values-section" title="Valores">
        <DescriptionList
          items={items([
            [
              "Valor do serviço",
              <span className="fiscal-num">
                {formatMoney(view.amount.value, view.amount.currency)}
              </span>,
            ],
            [
              "Valor em reais",
              view.serviceBrl ? (
                <span className="fiscal-num">{formatBRL(view.serviceBrl)}</span>
              ) : (
                "Definido pela PTAX na primeira tentativa de envio"
              ),
            ],
            [
              "ISS",
              view.market === "export"
                ? "Não incide na exportação de serviços"
                : snapshot.iss.rate
                  ? `${formatRate(snapshot.iss.rate)}${snapshot.iss.amount ? ` · ${formatBRL(snapshot.iss.amount)}` : ""}${snapshot.iss.withheld ? " · retido pelo tomador" : ""}`
                  : "Sem alíquota na DPS",
            ],
            ...(view.exchangeRule
              ? ([
                  [
                    "Regra de câmbio",
                    `${exchangeRuleText(view.exchangeRule, view.exchangeRule.reference === "invoice" ? (view.invoiceDate ?? undefined) : view.issueDate)}. Congelada no pedido.`,
                  ],
                  ...(view.invoiceDate
                    ? [["Data da fatura", formatIsoDate(view.invoiceDate)] as [string, ReactNode]]
                    : []),
                ] as Array<[string, ReactNode]>)
              : []),
            ...(view.exchange
              ? ([
                  [
                    "PTAX usada",
                    `${formatDecimal(view.exchange.rate)} BRL por ${view.exchange.currency}${view.exchange.source === "simulated" ? " (cotação simulada do sandbox" : " (Banco Central"}, ${view.exchangeRule?.quote === "purchase" ? "compra" : "venda"})`,
                  ],
                  ["Data do boletim", formatIsoDate(view.exchange.quoteDate)],
                  [
                    "Conversão",
                    `${formatMoney(view.exchange.amount, view.exchange.currency)} → ${formatBRL(view.exchange.brlAmount)}`,
                  ],
                ] as Array<[string, ReactNode]>)
              : []),
          ])}
        />
      </Section>
      <Cancellation org={org} scope={scope} detail={detail} />
      <Section id="issuance-artifacts-section" title="Arquivos">
        <div className="ui-stack">
          {view.artifacts.length ? (
            <ul className="fiscal-list">
              {view.artifacts.map((artifact) => (
                <li className="fiscal-item fiscal-artifact" key={artifact.id}>
                  <div className="fiscal-artifact__text">
                    <p className="fiscal-item__title">{artifactLabels[artifact.kind]}</p>
                    <p className="fiscal-note">
                      {artifact.signed ? "Assinado" : "Sem assinatura"} ·{" "}
                      <span className="fiscal-num">{formatBytes(artifact.size)}</span> ·{" "}
                      {formatDateTime(artifact.createdAt)}
                    </p>
                    <p className="fiscal-note ui-mono" title={artifact.sha256}>
                      SHA-256 {artifact.sha256.slice(0, 16)}…
                    </p>
                  </div>
                  <ArtifactDownload
                    scope={scope}
                    issuanceId={view.id}
                    artifactId={artifact.id}
                    kind={artifact.kind}
                    name={`${artifact.kind}-${view.series}-${view.number}`}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <p className="ui-help">
              Nenhum XML preservado ainda. A DPS aparece antes do primeiro envio.
            </p>
          )}
          {view.historyTruncated && (
            <p className="ui-help">
              A lista mostra os arquivos da nota e os dos pedidos de cancelamento mais recentes. Os
              dos pedidos mais antigos seguem guardados.
            </p>
          )}
          {view.documentId ? (
            <p>
              <Link
                className="ui-link ui-link--action"
                to="/app/$organizationSlug/documents"
                params={{ organizationSlug }}
                search={{
                  company: scope.companyId,
                  document: view.documentId,
                  env: view.environment,
                }}
              >
                <Icon name="document" /> Abrir o documento publicado em Documentos
              </Link>
            </p>
          ) : view.state === "authorized" ? (
            // Also an invoice whose publication ended without a version, which only an operator's
            // migration publishes: nothing here says it is on its way.
            <p className="ui-help">O documento desta NFS-e ainda não está em Documentos.</p>
          ) : null}
        </div>
      </Section>
      <Section id="issuance-history-section" title="Histórico">
        <div className="ui-stack">
          {detail.eventsTruncated && (
            <p className="ui-help">
              Só os {detail.events.length} registros mais recentes. Os anteriores seguem guardados.
            </p>
          )}
          <ol className="fiscal-timeline">
            {detail.events.map((event, index) => (
              <li key={index}>
                <span className="ui-mono fiscal-num">{formatDateTimeSeconds(event.at)}</span>
                {eventLabels[event.kind]}
                {event.code ? ` · ${codeLabel(event.code)}` : ""}
              </li>
            ))}
          </ol>
          <p className="ui-help">Horários no fuso deste navegador.</p>
        </div>
      </Section>
    </article>
  );
}

/** What the production cancellation confirms: the note, its taker, value and destination. */
function cancellationSummary(detail: Detail): Omit<ProductionSummaryItems, "reason"> {
  const { issuance, snapshot } = detail;
  const taker = snapshot.taker;
  return {
    document: `${issuance.nfseNumber ? `NFS-e nº ${issuance.nfseNumber} · ` : ""}DPS série ${issuance.series} nº ${issuance.number}`,
    taker: takerLabel(
      taker.kind === "national"
        ? { kind: "national", name: taker.name, document: taker.document }
        : { kind: "foreign", name: taker.name, nif: taker.nif, country: taker.address.country },
    ),
    value: formatMoney(issuance.amount.value, issuance.amount.currency),
    target: targetLabels[issuance.target] ?? issuance.target,
  };
}

function Cancellation({
  org,
  scope,
  detail,
}: {
  org?: Organization;
  scope: IssuanceScope;
  detail: Detail;
}) {
  const cancellation = detail.issuance.cancellation;
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null),
    area = useRef<HTMLDivElement>(null);
  // The form takes the button's place. An accepted request takes the button away too.
  useOpenForm(open && detail.canCancel, "cancel-reason-code", () => opener.current ?? area.current);
  if (!cancellation && !detail.canCancel) return null;
  return (
    <Section id="issuance-cancellation-section" title="Cancelamento">
      <div ref={area} tabIndex={-1} className="fiscal-stack">
        {cancellation && (
          <>
            <DescriptionList
              items={items([
                [
                  "Situação",
                  cancellation.state === "processing"
                    ? pendingCancellationLabel(cancellation.operationState)
                    : cancellation.state === "registered"
                      ? cancellation.alreadyRegistered
                        ? "Registrado (o fisco já tinha o evento)"
                        : "Registrado"
                      : "Rejeitado",
                ],
                [
                  "Pedido",
                  `nº ${cancellation.sequence} · ${formatDateTime(cancellation.createdAt)}`,
                ],
                ["Motivo", `${cancelReasons[cancellation.reasonCode]}: ${cancellation.reason}`],
                // The reference above is the issuance's: a stopped cancellation has its own.
                ...(cancellation.state === "processing"
                  ? [
                      [
                        "Referência do cancelamento",
                        <span className="fiscal-key">
                          <code>{cancellation.operationId}</code>
                          <CopyButton value={cancellation.operationId} label="Copiar referência" />
                          <SupportLink org={org} reference={cancellation.operationId} />
                        </span>,
                      ] as [string, ReactNode],
                    ]
                  : []),
              ])}
            />
            {cancellation.state === "registered" &&
              (detail.cancelEventRefused ? (
                // Kept, but the reader refused it (#1373): the later reads open the kept XML.
                <Callout tone="warning" title="Evento de cancelamento recusado na leitura">
                  <p>
                    O fisco confirmou o cancelamento e devolveu o XML do evento, mas o leitor o
                    recusou. O original está em Arquivos e é lido de novo automaticamente por até 38
                    dias depois do cancelamento, sem novo pedido ao fisco. Trate a nota como
                    cancelada, mesmo que Documentos mostre Cancelamento confirmado.
                  </p>
                </Callout>
              ) : detail.issuance.artifacts.some(
                  (artifact) => artifact.kind === "cancel-event",
                ) ? null : (
                // "Evento já registrado" without the event served by the read (#1001).
                <Callout tone="warning" title="Evento de cancelamento não lido do fisco">
                  <p>
                    O fisco confirmou o cancelamento, mas não veio um XML do evento que desse para
                    ler. O evento é consultado de novo automaticamente por até 38 dias. Enquanto ele
                    não é lido, a nota aparece em Documentos como Cancelamento confirmado.
                  </p>
                </Callout>
              ))}
            {cancellation.state === "rejected" && (
              <Callout tone="danger" title="Cancelamento rejeitado">
                {cancellation.code && <p>{codeLabel(cancellation.code)}</p>}
                <Rejections items={cancellation.rejections} />
              </Callout>
            )}
          </>
        )}
        {detail.canCancel &&
          (open ? (
            <CancelForm
              scope={scope}
              issuanceId={detail.issuance.id}
              target={detail.issuance.target}
              simulated={detail.issuance.transport === "simulated"}
              production={
                detail.issuance.transport === "producao" ? cancellationSummary(detail) : null
              }
              onClose={() => setOpen(false)}
            />
          ) : (
            <div className="ui-actions">
              <Button ref={opener} onClick={() => setOpen(true)}>
                {cancellation?.state === "rejected" ? "Pedir novo cancelamento" : "Cancelar NFS-e"}
              </Button>
            </div>
          ))}
      </div>
    </Section>
  );
}

const cancelMessages: Record<string, string> = {
  CANCEL_REASON_INVALID: "Descreva o motivo com 15 a 255 caracteres.",
  ISSUANCE_NOT_CANCELLABLE: "Só uma NFS-e autorizada pode ser cancelada.",
  ISSUANCE_TRANSPORT_CHANGED:
    "O transporte deste ambiente mudou desde a autorização. O cancelamento precisa sair pelo mesmo canal.",
  SCOPE_DENIED:
    "Seu papel não permite cancelar. Peça a um proprietário, administrador ou operador.",
  NOT_FOUND: "Emissão indisponível ou acesso revogado.",
  IDEMPOTENCY_CONFLICT: "Esta tentativa já foi usada para outro pedido. Revise e envie novamente.",
  CERTIFICATE_UNAVAILABLE: "A empresa não tem certificado A1 ativo e válido para este envio.",
  RATE_LIMITED: "Muitas tentativas. Aguarde um minuto e tente novamente.",
  ISSUANCE_PRODUCTION_DISABLED:
    "A emissão real desta empresa está suspensa ou interrompida: nenhum cancelamento é enviado.",
};
export function cancelError(error: unknown) {
  const data: unknown = error instanceof ConvexError ? error.data : null;
  const code = data && typeof data === "object" && "code" in data ? String(data.code) : "";
  // Sessão, acesso e plano vêm da tabela comum; um código fora dela aparece para o suporte.
  return code
    ? messageForError(error, cancelMessages, "", `O servidor recusou o cancelamento (${code}).`)
    : "Não foi possível confirmar o pedido. Envie de novo: a mesma tentativa não cancela duas vezes.";
}

function CancelForm({
  scope,
  issuanceId,
  target,
  simulated,
  production,
  onClose,
}: {
  scope: IssuanceScope;
  issuanceId: Id<"issuances">;
  target: Detail["issuance"]["target"];
  simulated: boolean;
  /** Summary confirmed before a production cancellation; `null` elsewhere, with no extra step. */
  production: Omit<ProductionSummaryItems, "reason"> | null;
  onClose: () => void;
}) {
  const cancel = useMutation(api.issuanceConsole.cancel);
  const reasons = cancelReasonsOf(target);
  const [reasonCode, setReasonCode] = useState<CancelReason>(reasons[0]!);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const attempt = useRef<{ key: string; payload: string } | null>(null);
  const length = reason.trim().replace(/\s+/g, " ").length;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (length < 15 || length > 255) {
      setError("Descreva o motivo com 15 a 255 caracteres.");
      return;
    }
    if (production) {
      setError("");
      setConfirming(true);
      return;
    }
    setBusy(true);
    setError("");
    const failure = await send();
    setBusy(false);
    if (failure) setError(failure);
    else onClose();
  }
  /** Sends the cancellation; resolves with the refusal message, or empty when accepted. */
  async function send() {
    const payload = JSON.stringify({ issuanceId, reasonCode, reason: reason.trim() });
    if (attempt.current?.payload !== payload)
      attempt.current = { key: `console-cancel-${crypto.randomUUID()}`, payload };
    try {
      await cancel({
        ...scope,
        issuanceId,
        reasonCode,
        reason: reason.trim(),
        idempotencyKey: attempt.current.key,
      });
      return "";
    } catch (failure) {
      return cancelError(failure);
    }
  }
  return (
    <form onSubmit={submit} aria-busy={busy} className="ui-form fiscal-cancel-form" noValidate>
      <fieldset className="fiscal-fieldset" disabled={busy}>
        <legend className="fiscal-legend">Pedir cancelamento</legend>
        <FormField
          id="cancel-reason-code"
          label="Motivo"
          help={
            target === "campinas-adn"
              ? "Para emissão em duplicidade, escolha Outros. Campinas não aceita erro na emissão."
              : undefined
          }
        >
          <Select
            id="cancel-reason-code"
            value={reasonCode}
            aria-describedby={target === "campinas-adn" ? "cancel-reason-code-help" : undefined}
            onChange={(e) => setReasonCode(e.target.value as CancelReason)}
          >
            {reasons.map((value) => (
              <option key={value} value={value}>
                {cancelReasons[value]}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField
          id="cancel-reason"
          label="Justificativa"
          help={
            <>
              <span className="fiscal-num">{length}/255</span> caracteres, mínimo 15. O cancelamento
              é um evento fiscal e não pode ser desfeito.
              {simulated && (
                <SimulatorTip>
                  <code>[simular:rejeicao]</code> na justificativa ensaia uma recusa.
                </SimulatorTip>
              )}
            </>
          }
        >
          <Textarea
            id="cancel-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={255}
            rows={3}
            aria-describedby="cancel-reason-help"
          />
        </FormField>
      </fieldset>
      {error && (
        <Callout tone="danger" role="alert">
          <p>{error}</p>
        </Callout>
      )}
      <div className="ui-actions">
        <Button
          type="submit"
          variant="danger"
          loading={busy}
          loadingLabel="Enviando…"
          disabled={busy}
        >
          {production ? "Revisar cancelamento" : "Confirmar cancelamento"}
        </Button>
        <Button disabled={busy} onClick={onClose}>
          Voltar
        </Button>
      </div>
      {production && (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title="Cancelar esta NFS-e em produção?"
          description="O evento de cancelamento vai ao fisco e não pode ser desfeito. A nota perde a validade fiscal quando o fisco registrar o evento."
          confirmLabel="Confirmar cancelamento"
          busyLabel="Enviando…"
          cancelLabel="Revisar"
          settleMs={350}
          onConfirm={async () => {
            const failure = await send();
            if (!failure) onClose();
            return failure;
          }}
        >
          <ProductionSummary
            {...production}
            reason={`${cancelReasons[reasonCode]}: ${reason.trim().replace(/\s+/g, " ")}`}
          />
        </ConfirmDialog>
      )}
    </form>
  );
}

function ArtifactDownload({
  scope,
  issuanceId,
  artifactId,
  kind,
  name,
  label,
}: {
  scope: IssuanceScope;
  issuanceId: Id<"issuances">;
  artifactId: Id<"issuanceArtifacts">;
  kind: View["artifacts"][number]["kind"];
  name: string;
  /** The button's words when not "Baixar PDF"/"Baixar XML", as beside the facts. */
  label?: string;
}) {
  // O DANFSe é o único artefato em PDF; os demais são XML.
  const format = kind === "danfse" ? "PDF" : "XML";
  const ticket = useMutation(api.issuanceConsole.artifactTicket);
  const download = useTicketDownload();
  const start = () =>
    void download.start(() => ticket({ ...scope, issuanceId, artifactId }), {
      name: `${name}.${format.toLowerCase()}`,
      label: format,
    });
  return (
    <div className="fiscal-download">
      <Button icon="download" disabled={download.busy} onClick={start}>
        {download.state.phase === "preparing"
          ? "Preparando…"
          : download.state.phase === "downloading"
            ? "Baixando…"
            : (label ?? `Baixar ${format}`)}
      </Button>
      <DownloadFeedback state={download.state} onRetry={start} />
    </div>
  );
}
