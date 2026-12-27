import { Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { useRecordTitle } from "../lib/screen";
import { usePaginatedQuery, useQuery } from "../lib/convex-query";
import type { FunctionReturnType } from "convex/server";
import { formatCnpj, type CompanyAddress } from "@freecorps/contracts/companies";
import { api } from "../../../../platform/convex/_generated/api";
import type { Organization } from "../organizations/organizations";
import { Registry } from "./registry";
import { ErrorSummary, focusField, invalidFields, useFieldErrors } from "../lib/field";
import { errorCode } from "../lib/errors";
import {
  Button,
  Callout,
  Card,
  DataTable,
  DescriptionList,
  EmptyState,
  FormField,
  Icon,
  Input,
  Page,
  PageHeader,
  Select,
  StatusBadge,
  buttonClass,
} from "../ui";
import {
  COMPANIES_PAGE_SIZE,
  companiesListArgs,
  companyArgs,
  rememberCompany,
} from "../lib/page-queries";
import { captureSituation } from "../../../../platform/convex/lib/captureMessages";
import { useNow } from "../lib/product-components";
import {
  OtherEnvironment,
  useOtherEnvironment,
  useScreenEnvironment,
} from "../lib/screen-environment";
import { useFilledPage } from "../lib/load-more";
import { eventPeople } from "../lib/audit-people";
import { TabNav, tabLinkClass } from "../ui/tabs";
import { pageSection } from "../lib/route-component";
import { preloadInTurn } from "../lib/when-idle";
import { ArchivedBadge, ArchivedNotice } from "./archived-notice";
import { ArchiveCompany, Arrival, Reactivated, ReactivateCompany } from "./company-archive";
import { Feedback, Loading, More, errorText } from "./company-feedback";
import {
  CREATE_ANCHOR,
  CompanyFields,
  addressLabels,
  type CompanyValues,
  companyErrors,
  companyFieldOrder,
  focusCreate,
  formValue,
  useCompanyForm,
} from "./company-form";
import { Grants } from "./company-grants";
import { CompanyStatus, useCertificatePage } from "./company-status";
import { formatCep, formatDateTimeSeconds } from "../lib/format";
import { Disclosure } from "../ui/disclosure";
import { SkeletonBlock } from "../ui/layout";
import { companyTabs, resolveTab, tabSearch, type CompanyTab } from "./company-tabs";
import {
  discardCompanyDrafts,
  draftDifferences,
  hasDraft,
  useFormDraft,
  type DraftScope,
} from "../lib/form-drafts";
import { DraftConflictNotice, DraftRecovered } from "./draft-notices";

// The list opens without the code of the registration form and of the company's tabs (#1022); each
// one travels with the first query of the page that shows it, or once the browser is idle.
const createCode = () => import("./company-create");
const CreateCompany = pageSection(createCode, "CreateCompany");
const tabCode = {
  fiscal: () => import("../issuance/nfse-profile"),
  certificado: () => import("./certificates"),
  captura: () => import("../captures/captures"),
};
const NfseProfile = pageSection(tabCode.fiscal, "NfseProfile");
const Certificates = pageSection(tabCode.certificado, "Certificates");
const ProductionPendings = pageSection(tabCode.captura, "ProductionPendings");
const Captures = pageSection(tabCode.captura, "Captures");
const NfseCaptures = pageSection(tabCode.captura, "NfseCaptures");
const CteCaptures = pageSection(tabCode.captura, "CteCaptures");
const codeOf = (tab: string) => Object.entries(tabCode).find(([id]) => id === tab)?.[1];

type Company = NonNullable<FunctionReturnType<typeof api.companies.get>>;
type ScopeProps = { org: Organization; contextKey: string };
/**
 * The company deleted a moment ago, on its way from its page to the list that says so. In memory
 * only: not in the address nor in the browser's history, where a reload would say it again.
 */
let deletedCompany: { organizationId: string; name: string } | undefined;
/** Tells the list on the screen, for whoever reached it before the server's answer. */
let tellList: ((name: string) => void) | undefined;
const kindLabel = (kind: Company["kind"]) =>
  kind === "demonstration" ? "Demonstração" : "Cadastro declarado";
/**
 * The production captures of the company, one badge each (#433, #1133), with the panel's words and
 * tone (`captureSituation`); nothing for one never released or turned off. Two badges, not the
 * worst of both: each capture is released and solved apart, and the badge names which one.
 */
function CaptureBadges({
  company,
}: {
  company: Pick<Company, "fiscalCapture" | "fiscalCaptureTermsDeadline" | "nfseCapture">;
}) {
  // An `active` badge reads `terms` from the deadline on: the server's query never reads the
  // clock (#45), so the console compares it with its own.
  const deadline = company.fiscalCaptureTermsDeadline;
  const now = useNow(deadline);
  const fiscal =
    company.fiscalCapture === "active" && deadline !== null && now >= deadline
      ? "terms"
      : company.fiscalCapture;
  const badge = fiscal && captureSituation(fiscal),
    nfse = company.nfseCapture && captureSituation(company.nfseCapture);
  return (
    <>
      {badge ? <StatusBadge tone={badge.tone}>{badge.fiscal}</StatusBadge> : null}
      {nfse ? <StatusBadge tone={nfse.tone}>{nfse.nfse}</StatusBadge> : null}
    </>
  );
}
function CompanyList({ org, contextKey }: ScopeProps) {
  const search: { ver?: unknown } = useSearch({ strict: false });
  const archived = search.ver === "arquivadas";
  const args = companiesListArgs({ org, contextKey }),
    page = { initialNumItems: COMPANIES_PAGE_SIZE };
  const active = useFilledPage(usePaginatedQuery(api.companies.list, args, page), !archived);
  // While the active ones show, only the first page is read, to know whether to offer the tabs. An
  // empty one with more to read may hide an archived company, so it offers them too.
  const kept = useFilledPage(
    usePaginatedQuery(api.companies.list, { ...args, archived: true }, page),
    archived,
  );
  const { results, status, loadMore } = archived ? kept : active;
  const openRef = useRef<HTMLButtonElement>(null),
    createRef = useRef<HTMLHeadingElement>(null);
  const manager = org.capabilities.manageOrganization;
  // The captures' column appears once a listed company has one to show.
  const captures = results.some((company) => company.fiscalCapture || company.nfseCapture);
  // Arriving from the first steps ("Cadastrar minha empresa") opens the form.
  const [creating, setCreating] = useState(() => window.location.hash === `#${CREATE_ANCHOR}`);
  useEffect(() => (manager ? preloadInTurn([createCode]) : undefined), [manager]);
  const [deleted, setDeleted] = useState(() =>
    deletedCompany?.organizationId === org.id ? deletedCompany.name : "",
  );
  const deletedRef = useRef<HTMLDivElement>(null);
  // The page of the company left with its button: the focus goes to what says it is gone.
  useEffect(() => {
    deletedCompany = undefined;
    deletedRef.current?.focus();
    tellList = setDeleted;
    return () => void (tellList = undefined);
  }, []);
  return (
    <Page>
      <PageHeader
        title="Empresas"
        description="Você vê apenas as empresas disponíveis para seu acesso atual."
        actions={
          manager ? (
            <Button
              ref={openRef}
              variant="primary"
              icon="plus"
              aria-expanded={creating}
              aria-controls={creating ? CREATE_ANCHOR : undefined}
              onClick={() => {
                setDeleted("");
                if (creating) focusCreate(createRef.current);
                else setCreating(true);
              }}
            >
              Cadastrar empresa
            </Button>
          ) : null
        }
      />
      {deleted ? (
        <div ref={deletedRef} tabIndex={-1}>
          <Callout tone="success" role="status">
            Empresa {deleted} excluída.
          </Callout>
        </div>
      ) : null}
      {manager && creating && (
        <Suspense
          fallback={
            <Card label="Cadastrar empresa">
              <Loading label="Carregando o formulário…" />
            </Card>
          }
        >
          <CreateCompany
            org={org}
            headingRef={createRef}
            onCancel={() => {
              setCreating(false);
              requestAnimationFrame(() => openRef.current?.focus());
            }}
          />
        </Suspense>
      )}
      {archived || kept.results.length || kept.status.endsWith("More") ? (
        <TabNav label="Situação das empresas">
          {[false, true].map((tab) => (
            <li key={String(tab)}>
              <Link
                className={tabLinkClass}
                to="/app/$organizationSlug/companies"
                params={{ organizationSlug: org.slug }}
                search={tab ? { ver: "arquivadas" } : {}}
                // Exact: by default the address without `ver` also matches the one with it.
                activeOptions={{ exact: true }}
                aria-current={tab === archived ? "page" : undefined}
              >
                {tab ? "Arquivadas" : "Ativas"}
              </Link>
            </li>
          ))}
        </TabNav>
      ) : null}
      {status === "LoadingFirstPage" ? (
        <Card label="Empresas">
          <Loading label="Carregando empresas…" />
        </Card>
      ) : archived && !results.length ? (
        <EmptyState
          icon="building"
          title="Nenhuma empresa arquivada"
          description="As empresas arquivadas disponíveis para seu acesso aparecem aqui."
        />
      ) : (
        <div className="ui-stack fiscal-doc-table">
          <DataTable
            label={archived ? "Empresas arquivadas" : "Empresas"}
            rowKey={(company) => company.id}
            rows={results}
            empty={
              <EmptyState
                icon="building"
                title="Nenhuma empresa disponível"
                description={
                  manager
                    ? "Cadastre sua primeira empresa pelo botão acima ou comece pela demonstração."
                    : "Solicite a um administrador acesso à empresa com a qual você precisa trabalhar."
                }
                actions={
                  manager ? (
                    <Link
                      className={buttonClass()}
                      to="/app/$organizationSlug/onboarding"
                      params={{ organizationSlug: org.slug }}
                    >
                      Ver primeiros passos
                    </Link>
                  ) : null
                }
              />
            }
            columns={[
              {
                key: "name",
                header: "Empresa",
                primary: true,
                cell: (company) => (
                  <span className="company-list-name">
                    <Link
                      className="ui-link fiscal-row-link"
                      to="/app/$organizationSlug/companies/$companyId"
                      params={{ organizationSlug: org.slug, companyId: company.id }}
                    >
                      {company.name}
                    </Link>
                    {archived ? <ArchivedBadge /> : null}
                    {/* Only the demonstration is marked: every other row is a declared company. */}
                    {company.kind === "demonstration" ? (
                      <StatusBadge tone="info">{kindLabel(company.kind)}</StatusBadge>
                    ) : null}
                  </span>
                ),
              },
              {
                key: "cnpj",
                header: "CNPJ",
                cell: (company) => <span className="ui-mono">{formatCnpj(company.cnpj)}</span>,
              },
              ...(captures
                ? [
                    {
                      key: "captures",
                      header: "Capturas em Produção",
                      cell: (company: (typeof results)[number]) => (
                        <span className="company-list-captures">
                          {company.fiscalCapture || company.nfseCapture ? (
                            <CaptureBadges company={company} />
                          ) : (
                            <span className="fiscal-note">Nenhuma ativa</span>
                          )}
                        </span>
                      ),
                    },
                  ]
                : []),
            ]}
          />
          <More status={status} loadMore={loadMore} label="Mais empresas" />
        </div>
      )}
    </Page>
  );
}
export function Companies({ org, contextKey, companyId }: ScopeProps & { companyId?: string }) {
  return companyId ? (
    <CompanyContext key={companyId} org={org} contextKey={contextKey} companyId={companyId} />
  ) : (
    <CompanyList org={org} contextKey={contextKey} />
  );
}
function CompanyContext({ org, contextKey, companyId }: ScopeProps & { companyId: string }) {
  const company = useQuery(api.companies.get, companyArgs({ org, contextKey }, companyId));
  const { aba }: { aba?: unknown } = useSearch({ strict: false });
  // The subscription loses the deleted company before the page leaves for the list: until then it is
  // on its way out, not unavailable.
  const [deleting, setDeleting] = useState(false);
  // With the company's own query, not after its answer; a failure shows when the tab renders.
  useEffect(() => {
    if (typeof aba === "string") codeOf(aba)?.().catch(() => undefined);
  }, [aba]);
  // The fiscal screens of the menu open on the company the person was working on (#1158).
  const active = company && !company.archived ? company.id : null;
  useEffect(() => {
    if (active) rememberCompany(org.id, active);
  }, [active, org.id]);
  // The server no longer opens this company to the person: unsaved edits of it go too.
  useEffect(() => {
    if (company === null) discardCompanyDrafts(companyId);
  }, [company, companyId]);
  if (company === undefined || (!company && deleting))
    return (
      <Page>
        <Card label="Empresa">
          <Loading />
        </Card>
      </Page>
    );
  if (!company)
    return (
      <Page>
        <div role="alert">
          <PageHeader
            title="Empresa indisponível"
            description="Confira o endereço ou solicite acesso à equipe responsável."
            actions={
              <Link
                className={buttonClass()}
                to="/app/$organizationSlug/companies"
                params={{ organizationSlug: org.slug }}
                activeOptions={{ exact: true }}
              >
                Voltar às empresas
              </Link>
            }
          />
        </div>
      </Page>
    );
  // A new access version remounts the page; a new cadastro version only refreshes the form.
  return (
    <CompanyDetail
      key={company.accessVersion}
      org={org}
      company={company}
      contextKey={contextKey}
      onDeleting={setDeleting}
    />
  );
}
function CompanySelector({
  org,
  company,
  contextKey,
  tab,
}: ScopeProps & { company: Company; tab: CompanyTab }) {
  const navigate = useNavigate();
  const { results, status, loadMore } = useFilledPage(
    usePaginatedQuery(
      api.companies.list,
      { organizationId: org.id, contextKey },
      { initialNumItems: 20 },
    ),
  );
  return (
    <div className="company-switcher">
      <FormField id="company-context" label="Empresa atual">
        <Select
          id="company-context"
          value={company.id}
          onChange={(event) => {
            // The same tab, when the other company has it; otherwise the page opens on Resumo.
            void navigate({
              to: "/app/$organizationSlug/companies/$companyId",
              params: { organizationSlug: org.slug, companyId: event.target.value },
              search: tabSearch(tab),
            });
          }}
        >
          {!results.some((c) => c.id === company.id) && (
            <option value={company.id}>{company.name}</option>
          )}
          {results.map((c) => (
            <option value={c.id} key={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </FormField>
      <More status={status} loadMore={loadMore} label="Mais empresas" />
    </div>
  );
}
/** Scope of the company's recoverable drafts: this membership and this company access. */
const draftScope = (org: Organization, company: Company): DraftScope => ({
  membershipId: org.membershipId,
  membershipVersion: org.membershipVersion,
  organizationId: org.id,
  companyId: company.id,
  accessVersion: company.accessVersion,
});
const companyValues = (company: Company): CompanyValues => ({
  name: company.name,
  address: { ...company.address },
});
function companyDifferences(theirs: CompanyValues, mine: CompanyValues) {
  return draftDifferences("company-registration", theirs, mine).map(({ path, ...values }) => ({
    field:
      path[0] === "address" && path.length === 2
        ? addressLabels[path[1] as keyof CompanyAddress]
        : "Nome da empresa",
    ...values,
  }));
}
function CompanyEditForm({
  org,
  company,
  focus,
  onClose,
}: {
  org: Organization;
  company: Company;
  /** Opened by the person (the focus goes to the first field), not recovered after a reconnect. */
  focus: boolean;
  onClose: (message: string) => void;
}) {
  const update = useMutation(api.companies.update);
  const form = useCompanyForm();
  // Edits survive a reconnect (in memory) and a newer version is a conflict, not an overwrite.
  const draft = useFormDraft("company-registration", draftScope(org, company), {
    version: company.version,
    values: companyValues(company),
  });
  useEffect(() => {
    if (focus) focusField("company-name");
  }, [focus]);
  function close(text: string) {
    form.clear();
    onClose(text);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (form.busy || draft.conflict || draft.saving) return;
    const input = draft.values;
    const found = companyErrors(input);
    if (Object.keys(found).length) return form.refuse(found);
    form.clear();
    form.setBusy(true);
    // The answer settles the draft even if a drop unmounts this form meanwhile.
    draft.submitting();
    try {
      await update({
        organizationId: org.id,
        companyId: company.id,
        expectedVersion: draft.baseVersion,
        ...input,
      });
      draft.saved();
      close("Cadastro salvo.");
    } catch (error) {
      draft.failed();
      form.reject(error);
    } finally {
      form.setBusy(false);
    }
  }
  // While saving, a new version may be this very save arriving before its answer.
  const blocked = !!draft.conflict && !form.busy;
  // A save sent before a reconnect, still without an answer: nothing to edit until it comes.
  const waiting = draft.saving && !form.busy;
  return (
    <Card
      title="Editar cadastro"
      description="O CNPJ identifica esta empresa e permanece fixo. Os campos só mudam depois que você salvar."
    >
      <form className="ui-form" onSubmit={submit} aria-busy={form.busy} noValidate>
        {blocked && draft.conflict ? (
          <DraftConflictNotice
            subject="o cadastro desta empresa"
            differences={companyDifferences(draft.conflict.theirs, draft.values)}
            onKeep={draft.keepMine}
            onDiscard={draft.takeTheirs}
          />
        ) : draft.restored ? (
          <DraftRecovered onDiscard={draft.discard} />
        ) : null}
        <ErrorSummary
          id="edit-company-errors"
          title="O cadastro não foi salvo"
          errors={form.errors}
          fields={companyFieldOrder}
          general={form.general}
          focusKey={form.attempt}
        />
        <div className="company-form-grid">
          <CompanyFields
            values={draft.values}
            onEdit={(key, value) =>
              draft.edit(
                key === "name"
                  ? { ...draft.values, name: value }
                  : { ...draft.values, address: { ...draft.values.address, [key]: value } },
              )
            }
            disabled={form.busy || waiting}
            errors={form.errors}
          />
        </div>
        <div className="ui-actions">
          <Button
            type="submit"
            variant="primary"
            loading={form.busy}
            loadingLabel="Salvando…"
            disabled={blocked || waiting}
            aria-describedby={blocked ? "company-conflict-reason" : undefined}
          >
            Salvar alterações
          </Button>
          <Button
            disabled={form.busy}
            onClick={() => {
              draft.close();
              close("");
            }}
          >
            Cancelar
          </Button>
        </div>
        {blocked && (
          <p id="company-conflict-reason" className="ui-help">
            Escolha entre manter suas alterações ou usar a versão salva antes de salvar.
          </p>
        )}
        {(form.busy || waiting) && (
          <p className="ui-help" role="status">
            Aguardando o servidor salvar o cadastro.
          </p>
        )}
      </form>
    </Card>
  );
}
function CompanyRegistration({ org, company }: { org: Organization; company: Company }) {
  // A draft recovered after a reconnect reopens the form with it, without moving the focus.
  const [editing, setEditing] = useState<false | "opened" | "recovered">(() =>
      hasDraft("company-registration", draftScope(org, company)) ? "recovered" : false,
    ),
    [message, setMessage] = useState("");
  const editRef = useRef<HTMLButtonElement>(null);
  const manage = company.capabilities.manage && company.kind === "declared" && !company.archived;
  function close(text: string) {
    setEditing(false);
    setMessage(text);
    requestAnimationFrame(() => editRef.current?.focus());
  }
  const fromRegistry = {
    name: company.fieldSources.name === "registry",
    address: company.fieldSources.address === "registry",
  };
  const origin =
    fromRegistry.name && fromRegistry.address
      ? "Razão social e endereço vieram da consulta CNPJ (OpenCNPJ) e foram confirmados pela equipe."
      : fromRegistry.name
        ? "Razão social da consulta CNPJ (OpenCNPJ), confirmada pela equipe; endereço preenchido à mão."
        : fromRegistry.address
          ? "Endereço da consulta CNPJ (OpenCNPJ), confirmado pela equipe; razão social preenchida à mão."
          : "Razão social e endereço preenchidos à mão.";
  if (editing && manage)
    return (
      <CompanyEditForm org={org} company={company} focus={editing === "opened"} onClose={close} />
    );
  return (
    <Card
      title="Cadastro"
      description={
        company.kind === "demonstration"
          ? "Dados sintéticos para explorar o sandbox. A demonstração não pode ser editada."
          : origin
      }
      actions={
        manage ? (
          <Button
            ref={editRef}
            size="sm"
            onClick={() => {
              setMessage("");
              setEditing("opened");
            }}
          >
            Editar cadastro
          </Button>
        ) : null
      }
    >
      <div className="ui-stack">
        {message && (
          <Callout tone="success" role="status">
            {message}
          </Callout>
        )}
        <DescriptionList
          items={[
            // The CNPJ sits under the page title, fixed; here, what can change.
            { term: "Nome", value: company.name },
            {
              term: "Endereço",
              value: (
                <>
                  {company.address.street}, {company.address.number}
                  {company.address.complement && ` · ${company.address.complement}`}
                </>
              ),
            },
            {
              term: "Bairro e município",
              value: `${company.address.district} · ${company.address.city}/${company.address.state}`,
            },
            {
              term: "CEP",
              value: <span className="ui-mono">{formatCep(company.address.postalCode)}</span>,
            },
          ]}
        />
        {!manage && company.kind === "declared" ? (
          <p className="ui-help">
            {company.archived
              ? "O cadastro de uma empresa arquivada não pode ser alterado."
              : "Somente proprietários e administradores alteram o cadastro."}
          </p>
        ) : null}
      </div>
    </Card>
  );
}
function Activity({ org, company, contextKey }: ScopeProps & { company: Company }) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.companies.activity,
    { organizationId: org.id, companyId: company.id, contextKey },
    { initialNumItems: 10 },
  );
  const labels = {
    "company.created": "Empresa cadastrada",
    "company.updated": "Cadastro atualizado",
    "company.registry_applied": "Sugestão cadastral confirmada",
    "company.granted": "Acesso concedido",
    "company.revoked": "Acesso revogado",
    "company.nfse_profile_created": "Perfil de emissão NFS-e criado",
    "company.nfse_profile_updated": "Perfil de emissão NFS-e atualizado",
    "company.nfse_dps_start_set": "Número inicial da DPS definido",
    "company.nfe_profile_created": "Perfil NF-e cadastrado",
    "company.nfe_profile_updated": "Perfil NF-e alterado",
    "company.nfe_start_set": "Número inicial da NF-e definido",
    "company.nfe_logo_updated": "Logomarca do DANFE enviada",
    "company.nfe_logo_removed": "Logomarca do DANFE retirada",
    "company.archived": "Empresa arquivada",
    "company.reactivated": "Empresa reativada",
  };
  return (
    <section className="ui-section" aria-labelledby="empresa-historico-titulo">
      <div className="ui-section__header">
        <h2 id="empresa-historico-titulo" className="ui-section__title">
          Histórico da empresa
        </h2>
        <p className="ui-section__description">
          Alterações de cadastro, acesso e perfil fiscal, da mais recente para a mais antiga.
        </p>
      </div>
      {status === "LoadingFirstPage" ? (
        <Card label="Histórico">
          <Loading label="Carregando histórico…" />
        </Card>
      ) : (
        <DataTable
          label="Eventos da empresa"
          rowKey={(event) => event.id}
          rows={results}
          empty={
            <EmptyState
              icon="layers"
              title="Nenhum evento registrado"
              description="As alterações desta empresa aparecem aqui."
            />
          }
          columns={[
            {
              key: "event",
              header: "Evento",
              primary: true,
              cell: (event) => (
                <span className="gestao-cell">
                  <span>{labels[event.action]}</span>
                  <span className="gestao-meta">{eventPeople(event)}</span>
                </span>
              ),
            },
            {
              key: "at",
              header: "Quando",
              align: "end",
              // Com segundos: eventos do mesmo minuto ficam em ordem legível.
              cell: (event) => formatDateTimeSeconds(event.createdAt),
            },
          ]}
        />
      )}
      <More status={status} loadMore={loadMore} label="Mais eventos" />
    </section>
  );
}

type OnDeleting = (deleting: boolean) => void;
function DeleteCompany({
  org,
  company,
  contextKey,
  onDeleting,
}: ScopeProps & { company: Company; onDeleting: OnDeleting }) {
  const deletion = useQuery(api.companies.deletion, {
      organizationId: org.id,
      companyId: company.id,
      contextKey,
    }),
    remove = useMutation(api.companies.remove),
    navigate = useNavigate();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const fields = useFieldErrors(busy);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError("");
    const missing = { "company-delete-confirmation": "Digite o CNPJ da empresa para confirmar." };
    if (fields.refuse(invalidFields(event.currentTarget, missing))) return;
    const page = window.location.pathname;
    setBusy(true);
    onDeleting(true);
    try {
      await remove({
        organizationId: org.id,
        companyId: company.id,
        expectedVersion: company.version,
        confirmation: formValue(new FormData(event.currentTarget), "confirmation"),
      });
      // Whoever left meanwhile stays where they are; on this organization's list, they are told.
      const { pathname } = window.location;
      const listing = pathname === page.slice(0, page.lastIndexOf("/"));
      if (listing && tellList) return tellList(company.name);
      if (!listing && pathname !== page) return;
      deletedCompany = { organizationId: org.id, name: company.name };
      if (listing) return;
      void navigate({
        to: "/app/$organizationSlug/companies",
        params: { organizationSlug: org.slug },
      });
    } catch (error) {
      setError(
        fields.place(
          errorCode(error) === "CONFIRMATION_MISMATCH" ? "company-delete-confirmation" : undefined,
          errorText(error),
        ),
      );
      setBusy(false);
      onDeleting(false);
    }
  }
  if (deletion === undefined) return null;
  // Rarely wanted and never undone: folded at the end, opened by whoever means it.
  return (
    <Disclosure summary="Excluir empresa" className="company-danger">
      <Card
        title="Excluir empresa"
        headingLevel={3}
        className="gestao-danger"
        description="Para corrigir um cadastro feito por engano, como um CNPJ errado. Só pode ser excluída a empresa que ainda não tem documentos, importações, emissões, captura, projetos, webhooks nem certificado aceito."
      >
        {deletion.allowed ? (
          <form className="ui-form" onSubmit={submit} aria-busy={busy} {...fields.props}>
            <FormField
              id="company-delete-confirmation"
              label={
                <>
                  Para confirmar, digite o CNPJ:{" "}
                  <span className="ui-mono">{formatCnpj(company.cnpj)}</span>
                </>
              }
              error={fields.errors["company-delete-confirmation"]}
            >
              <Input
                {...fields.control("company-delete-confirmation")}
                name="confirmation"
                className="ui-mono"
                autoComplete="off"
                required
                disabled={busy}
              />
            </FormField>
            <Feedback error={error} />
            <div>
              <Button type="submit" variant="danger" loading={busy} loadingLabel="Excluindo…">
                Excluir empresa
              </Button>
            </div>
          </form>
        ) : (
          <p className="ui-help">
            Esta empresa já tem histórico na plataforma e não pode ser excluída.
            {company.archived ? null : " Para deixar de usá-la, arquive a empresa."}
          </p>
        )}
      </Card>
    </Disclosure>
  );
}

function CompanyDetail({
  org,
  company,
  contextKey,
  onDeleting,
}: ScopeProps & { company: Company; onDeleting: OnDeleting }) {
  const certificates = useCertificatePage(org, company, contextKey);
  useRecordTitle(company.name);
  /** What was on when it was archived here, or off when reactivated. */
  const [moved, setMoved] = useState<React.ComponentProps<typeof Reactivated>["off"]>();
  const navigate = useNavigate();
  const search: { aba?: unknown; recuperacao?: unknown; env?: unknown } = useSearch({
    strict: false,
  });
  const { confirmed } = useScreenEnvironment();
  const other = useOtherEnvironment(
    search.env === "production" || search.env === "sandbox" ? search.env : undefined,
  );
  const tabs = companyTabs(company, org.role);
  const active = resolveTab(search.aba, tabs);
  const shown = tabs.map(({ id }) => id).join();
  useEffect(() => preloadInTurn(shown.split(",").flatMap((tab) => codeOf(tab) ?? [])), [shown]);
  const tablistRef = useRef<HTMLDivElement>(null),
    panelRef = useRef<HTMLDivElement>(null),
    previous = useRef(active);
  // A tab opened from outside the tab list (a summary shortcut, back/forward) moves the focus
  // to its panel; arrows in the tab list keep it on the tab. The first render never moves it.
  useEffect(() => {
    if (previous.current === active) return;
    previous.current = active;
    if (!tablistRef.current?.contains(document.activeElement))
      panelRef.current?.focus({ preventScroll: true });
  }, [active]);
  function select(tab: CompanyTab, focus = false) {
    void navigate({
      to: "/app/$organizationSlug/companies/$companyId",
      params: { organizationSlug: org.slug, companyId: company.id },
      search: tabSearch(tab),
      replace: true,
    });
    if (focus) document.getElementById(`empresa-aba-${tab}`)?.focus();
  }
  function keyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const index = tabs.findIndex((tab) => tab.id === active);
    const next =
      event.key === "ArrowRight"
        ? (index + 1) % tabs.length
        : event.key === "ArrowLeft"
          ? (index - 1 + tabs.length) % tabs.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? tabs.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    select(tabs[next]!.id, true);
  }
  const panel = (() => {
    switch (active) {
      case "fiscal":
        return (
          <NfseProfile
            key={`nfse-profile:${company.id}:${contextKey}`}
            org={org}
            company={company}
            contextKey={contextKey}
          />
        );
      case "certificado":
        return (
          <Certificates
            key={`certificates:${company.id}:${contextKey}`}
            org={org}
            company={company}
            certificates={certificates}
          />
        );
      case "consulta":
        return (
          <Registry
            key={`${company.id}:${contextKey}`}
            org={org}
            company={company}
            contextKey={contextKey}
          />
        );
      case "captura":
        // Only this tab changes with the environment; the others are the company's. Until the
        // server says which one it serves, nothing is asked: it would refuse the other (#1387).
        if (!confirmed) return <SkeletonBlock label="Carregando captura…" />;
        if (other) return <OtherEnvironment environment={other} what="a captura" />;
        return (
          <>
            <ProductionPendings
              key={`capture-pendings:${company.id}:${contextKey}`}
              org={org}
              companyId={company.id}
              contextKey={contextKey}
            />
            <Captures
              key={`capture:${company.id}:${contextKey}`}
              org={org}
              companyId={company.id}
              archived={company.archived}
              recovery={search.recuperacao}
              onRecovery={(recuperacao) =>
                void navigate({
                  to: "/app/$organizationSlug/companies/$companyId",
                  params: { organizationSlug: org.slug, companyId: company.id },
                  search: { ...tabSearch("captura"), ...(recuperacao ? { recuperacao } : {}) },
                  replace: true,
                })
              }
            />
            <NfseCaptures
              key={`capture-nfse:${company.id}:${contextKey}`}
              org={org}
              companyId={company.id}
              archived={company.archived}
            />
            <CteCaptures
              key={`capture-cte:${company.id}:${contextKey}`}
              org={org}
              companyId={company.id}
              archived={company.archived}
            />
          </>
        );
      case "acesso":
        return <Grants org={org} company={company} contextKey={contextKey} />;
      case "historico":
        return <Activity org={org} company={company} contextKey={contextKey} />;
      default:
        return (
          <>
            <CompanyStatus
              org={org}
              company={company}
              contextKey={contextKey}
              certificates={certificates}
              tabs={tabs}
            />
            <CompanyRegistration org={org} company={company} />
            {company.kind === "demonstration" && (
              <Registry org={org} company={company} contextKey={contextKey} />
            )}
            {company.capabilities.manage && company.kind === "declared" && (
              <>
                {company.archived ? null : (
                  <ArchiveCompany
                    org={org}
                    company={company}
                    contextKey={contextKey}
                    onDone={setMoved}
                  />
                )}
                <DeleteCompany
                  org={org}
                  company={company}
                  contextKey={contextKey}
                  onDeleting={onDeleting}
                />
              </>
            )}
          </>
        );
    }
  })();
  return (
    <Page>
      <div className="company-head">
        <div className="company-head__bar">
          <Link
            className={buttonClass({ variant: "ghost", size: "sm", className: "company-back" })}
            to="/app/$organizationSlug/companies"
            params={{ organizationSlug: org.slug }}
            // Sem `exact`, o router marcaria a lista como página atual no detalhe (#658).
            activeOptions={{ exact: true }}
          >
            <Icon name="arrowLeft" />
            Todas as empresas
          </Link>
          <CompanySelector org={org} company={company} contextKey={contextKey} tab={active} />
        </div>
        <PageHeader
          title={company.name}
          description={
            <span className="company-identity">
              <span className="ui-mono">CNPJ {formatCnpj(company.cnpj)}</span>
              {company.kind === "demonstration" ? (
                <StatusBadge tone="info">Demonstração sandbox</StatusBadge>
              ) : null}
              {company.archived ? <ArchivedBadge /> : null}
              <CaptureBadges company={company} />
            </span>
          }
        />
      </div>
      {company.archived ? (
        <Arrival key="archived" after={moved}>
          <ArchivedNotice
            at={company.archivedAt}
            actions={
              company.capabilities.manage ? (
                <ReactivateCompany
                  org={org}
                  company={company}
                  contextKey={contextKey}
                  onDone={setMoved}
                />
              ) : null
            }
          />
        </Arrival>
      ) : moved ? (
        <Arrival key="active" after={moved}>
          <Reactivated org={org} company={company} off={moved} />
        </Arrival>
      ) : null}
      <div className="company-body">
        {tabs.length > 1 && (
          <div
            ref={tablistRef}
            className="ui-tabs__list company-tabs"
            role="tablist"
            aria-label="Seções da empresa"
            onKeyDown={keyDown}
          >
            {tabs.map((tab) => (
              <button
                key={tab.id}
                id={`empresa-aba-${tab.id}`}
                type="button"
                role="tab"
                className="ui-tabs__tab"
                aria-selected={tab.id === active}
                // Only the active panel is mounted; the other tabs point at no element.
                aria-controls={tab.id === active ? `empresa-painel-${active}` : undefined}
                tabIndex={tab.id === active ? 0 : -1}
                onClick={() => select(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}
        <div
          ref={panelRef}
          className="company-panel"
          id={`empresa-painel-${active}`}
          role={tabs.length > 1 ? "tabpanel" : undefined}
          aria-labelledby={tabs.length > 1 ? `empresa-aba-${active}` : undefined}
          tabIndex={tabs.length > 1 ? 0 : undefined}
        >
          <Suspense
            key={active}
            fallback={
              <Card label="Seção da empresa">
                <Loading label="Carregando a seção…" />
              </Card>
            }
          >
            {panel}
          </Suspense>
        </div>
      </div>
    </Page>
  );
}
