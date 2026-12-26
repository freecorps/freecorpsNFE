import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from "react";
import { ExportDocument } from "../exports/export-request";
import { useMutation } from "convex/react";
import { useQuery } from "../lib/convex-query";
import { usePrewarm } from "../lib/prewarm";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type { FunctionReturnType } from "convex/server";
import type { DocumentModel } from "@freecorps/contracts/documents";
// The labels module has no zod: importing values from `documents` would bring the REST schemas.
import {
  fiscalStatuses,
  nfePaymentMeansLabelsSource,
  nfePaymentTypeLabelsSource,
  nfseNationalKeyPattern,
  type FiscalStatus,
} from "@freecorps/contracts/labels";
import { api } from "../../../../platform/convex/_generated/api";
import { useContent } from "./content";
import { ReadLimit, ReadLimited } from "./read-limit";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import type { Organization } from "../organizations/organizations";
import { environmentNames, useDeployment, type ProductEnvironment } from "../lib/deployment";
import { useProductEnvironment } from "../lib/product-environment";
import { companyScope } from "../lib/page-queries";
import { normalizeKeyInput } from "../lib/access-key-input";
import { useAsyncAction } from "../lib/async-action";
import { brasiliaDayEnd, brasiliaDayStart, plural } from "../lib/format";
import { errorCode } from "../lib/errors";
import { ErrorBoundary, RecordNotice } from "../lib/route-errors";
import { focusLost, pageHeading, personActed, useRecordTitle } from "../lib/screen";
import { Reprocess } from "./document-reprocess";
import { AwarenessPanel } from "./awareness";
import { documentError } from "./document-errors";
import { useFiscalRead } from "./fiscal-read";
import { kindLabels, Original } from "./document-original";
import { documentName, FiscalStatusLabel, modelLabels, statusLabels } from "./document-labels";
import { RefusedNotice } from "../imports/refused-files";
import { importCodeMessages } from "../imports/import-messages";
import {
  CopyButton,
  CursorPager,
  DownloadFeedback,
  NumberedPager,
  firstPage,
  type PageCursor,
  saveBlob,
  ScopeSteps,
  useListPosition,
  useTicketDownload,
} from "../lib/product-components";
import {
  CompanyContext,
  openCompany,
  useCompanyChoice,
  type CompanyScope,
  type ConsoleCompany,
} from "../companies/company-context";
import {
  formatBRL,
  formatBRLExact,
  formatCnpj,
  formatCpf,
  formatDateTime,
  formatDecimal,
  formatIsoDate,
  formatIsoDateTime,
  groupKey,
  shortKey,
} from "../lib/format";
import { Button, buttonClass } from "../ui/button";
import { CodeBlock } from "../ui/code-block";
import { DataTable } from "../ui/data-table";
import { Disclosure } from "../ui/disclosure";
import {
  controlProps,
  FormField,
  Input,
  invalidFields,
  Select,
  useFieldErrors,
  type FieldErrors,
} from "../ui/form";
import {
  Callout,
  Card,
  DescriptionList,
  EmptyState,
  Page,
  PageHeader,
  SkeletonBlock,
  StatusBadge,
} from "../ui/layout";
import { Tabs } from "../ui/tabs";

type Scope = CompanyScope;
type Search = {
  company?: string;
  document?: string;
  version?: string;
  status?: string;
  key?: string;
  from?: string;
  to?: string;
  source?: string;
  /**
   * The environment the links inside were written in (ADR 0007); one other than the shell's
   * says so and offers the switch.
   */
  env?: "sandbox" | "production";
  /** Only the NF-e that arrived as the summary, without items (#433). */
  completeness?: "summary";
  /** Rows per page of the list: 20 when absent; the server reads at most 50. */
  perPage?: "50";
  /** The page of the list, from 2 on. A number, never a cursor, which would grow old in a link. */
  page?: number;
  /** The open document's tab; absent on "Dados". */
  aba?: string;
};
type Change = (search: Search, options?: { resetScroll?: boolean; replace?: boolean }) => void;
type Detail = FunctionReturnType<typeof api.documentContentNode.documentDetailRead>;
type Listed = FunctionReturnType<typeof api.documents.list>["page"][number];
const sourceLabels = {
  "imported-xml": "Importação",
  "distribution-xml": "Distribuição",
  "issued-xml": "Emissão",
} as const;
/** Long form of the origin, shared by the filter and the document data. */
const sourceDescriptions = {
  "imported-xml": "XML importado",
  "distribution-xml": "Distribuição do fisco",
  "issued-xml": "Emitido pela plataforma",
} as const;
/**
 * The three origins of an NFS-e. The manual import of the national NFS-e is closed, so an imported
 * one is always a note of a legacy ABRASF batch, which the server never reprocesses.
 */
const nfseOrigins = {
  "imported-xml": {
    label: "Lote ABRASF importado",
    help: "Importada de um lote ABRASF, sem consulta ao fisco, validação de XSD ou verificação de assinatura. Fica só para leitura: o lote não pode ser reprocessado.",
  },
  "distribution-xml": {
    label: "Recebida pela captura nacional",
    help: "Recebida pela captura do Ambiente de Dados Nacional. A situação fiscal vem dos XML recebidos, a NFS-e e os eventos dela, sem nova consulta ao fisco.",
  },
  "issued-xml": {
    label: "Emitida pela plataforma",
    help: "Emitida pela plataforma. A situação fiscal vem dos XML preservados, a NFS-e autorizada e os eventos dela, sem nova consulta ao fisco.",
  },
} as const;
/** The import's words would contradict a note the platform issued or captured. */
const versionResults: Record<string, string> = {
  ...importCodeMessages,
  IMPORTED: "XML lido e aceito",
  DUPLICATE: "Já registrado antes; nada foi duplicado",
};
const sourceText = (model: DocumentModel, source: keyof typeof nfseOrigins) =>
  model === "nfse" ? nfseOrigins[source].label : sourceDescriptions[source];
/**
 * An NF-e that arrived only as the distribution summary (`resNFe`): no items, taxes per item,
 * transport or payment. The source releases the full XML once the recipient registers its
 * acknowledgement, which a person asks in `AwarenessPanel` or registers elsewhere.
 */
function SummaryOnly() {
  return (
    <Callout tone="info" title="Só o resumo da nota" headingLevel={3}>
      <p>
        A distribuição entregou o resumo: emitente, data, valor e situação, sem os itens, os
        impostos por item, o transporte e o pagamento. A Receita pode liberar o XML completo depois
        que a empresa destinatária registra a Ciência da Operação: pelo painel, quando disponível
        nesta página, pelo ERP ou pelo contador. Com a captura ativa, o XML completo pode chegar
        numa das consultas seguintes e substituir este resumo.
      </p>
    </Callout>
  );
}
export function Documents({ org, contextKey }: { org: Organization; contextKey: string }) {
  const search = useSearch({ strict: false }) as Search,
    navigate = useNavigate();
  function change(value: Search, options: Parameters<Change>[1] = {}) {
    void navigate({
      to: "/app/$organizationSlug/documents",
      params: { organizationSlug: org.slug },
      search: value,
      ...options,
    });
  }
  // A document opens on its own page: the list's title, steps and picker give way to it.
  const detail = !!search.document;
  const choice = useCompanyChoice(org, contextKey, search.company ?? "");
  const deployment = useDeployment();
  const chosen = useProductEnvironment().environment;
  // A production deployment (#50) already reads production only.
  const environment: ProductEnvironment =
    deployment.environment === "production" ? "production" : chosen;
  // The environment of the open company's list or document, for the title (#433); `null` while
  // no company's documents are shown.
  const shownEnvironment = openCompany(choice, deployment) ? environment : null;
  // The list waits for the server to confirm the company; its first page is asked meanwhile,
  // so both answers arrive together. A company the member cannot open answers only the
  // confirmation, which says so; the list is never shown for it.
  usePrewarm(
    api.documents.list,
    deployment.confirmed && choice.candidate && !detail && choice.company === undefined
      ? documentListArgs(
          companyScope(org.id, choice.candidate as Id<"companies">, environment),
          search,
          firstPage.current,
          search.page ?? 1,
        )
      : "skip",
  );
  return (
    <Page>
      {detail ? (
        <nav className="fiscal-back" aria-label="Voltar">
          <Button
            variant="link"
            icon="arrowLeft"
            // Filters and page stay in the URL; the document, its version and its tab leave it.
            // The list comes back where it was.
            onClick={() =>
              change(
                {
                  ...search,
                  // The list of the document's environment, whatever the tab rule would pick.
                  env: shownEnvironment ?? search.env,
                  document: undefined,
                  version: undefined,
                  aba: undefined,
                },
                { resetScroll: false },
              )
            }
          >
            Voltar à lista de documentos
          </Button>
        </nav>
      ) : (
        <div className="fiscal-stack">
          <PageHeader
            eyebrow={`Documentos / ${environmentNames[shownEnvironment ?? chosen]}`}
            title="Documentos fiscais"
            description="Consulte os XMLs importados, seus itens e as evidências fiscais preservadas."
            actions={
              <Link
                to="/app/$organizationSlug/imports/danfe"
                params={{ organizationSlug: org.slug }}
                className={buttonClass()}
              >
                Consultar pelo DANFE
              </Link>
            }
          />
          {/* The steps guide the choice of a company; once it is made they would only repeat
              the picker below. */}
          {choice.candidate && choice.company !== null ? null : (
            <ScopeSteps company={false} finalLabel="Consultar documentos" />
          )}
        </div>
      )}
      <CompanyContext
        org={org}
        contextKey={contextKey}
        selected={search.company ?? ""}
        onSelect={(company) => change({ company })}
        id="documents-company"
        label="Empresa dos documentos"
        picker={!detail}
        choice={choice}
      >
        {(company, scope) => (
          // Another company is another context: its list, document and readings start over.
          // Filters, pages and the open document are the same context and only re-render.
          <DocumentEnvironments
            key={`${contextKey}:${company.id}`}
            org={org}
            company={company}
            scope={scope}
            search={search}
            change={change}
            environment={environment}
          />
        )}
      </CompanyContext>
    </Page>
  );
}
/**
 * The documents of the environment chosen in the shell (ADR 0007, §1): Produção holds what the
 * captures received and what the real issuance published. Whether the company has it is the
 * server's answer (`documents.served`); a company without Produção says so and lists nothing. A
 * link that names the other environment (`env=`, written by every link inside, a bookmark or a
 * shared address) does not move the console by itself: it says which environment it is from and
 * offers the switch.
 */
function DocumentEnvironments(props: {
  org: Organization;
  company: ConsoleCompany;
  scope: Scope;
  search: Search;
  change: Change;
  /** The environment read: the shell's choice, or Produção on a production deployment. */
  environment: ProductEnvironment;
}) {
  const { company, scope, search, environment, ...rest } = props;
  const { offered, choose } = useProductEnvironment();
  // The deployment's own environment is always served.
  const own = environment === scope.environment;
  const answer = useQuery(api.documents.served, own ? "skip" : { ...scope, environment });
  const served = own || answer;
  if (search.env && search.env !== environment && scope.environment !== "production")
    return (
      <Callout tone="info" title={`Endereço de ${environmentNames[search.env]}`} headingLevel={3}>
        <p>
          Este endereço abre documentos de {environmentNames[search.env]}, e o painel está em{" "}
          {environmentNames[environment]}.
        </p>
        {offered?.includes(search.env) ? (
          <Button onClick={() => choose(search.env!)}>
            Trocar para {environmentNames[search.env]}
          </Button>
        ) : null}
      </Callout>
    );
  // Neither environment is read before the server answers.
  if (served === undefined) return <SkeletonBlock label="Carregando documentos…" lines={4} />;
  if (!served)
    return (
      <Callout tone="info">
        <p>
          {company.kind === "demonstration"
            ? `${company.name} é uma empresa de demonstração, que só existe no Sandbox.`
            : `${company.name} ainda não usa Produção: nem uma captura nem a emissão real foram ativadas para ela.${company.archived ? "" : " Um Proprietário ou Administrador ativa a captura em Empresas › Captura e a emissão real em Emissões NFS-e."}`}{" "}
          Para ver os documentos de teste, troque para o Sandbox na lateral.
        </p>
      </Callout>
    );
  return (
    <DocumentScope
      {...rest}
      companyName={company.name}
      scope={{ ...scope, environment }}
      search={{ ...search, env: environment }}
    />
  );
}
function DocumentScope({
  org,
  companyName,
  scope,
  search,
  change,
}: {
  org: Organization;
  companyName: string;
  scope: Scope;
  search: Search;
  change: Change;
}) {
  const detail = !!search.document;
  const list = useListPosition(!detail);
  // Closing a document gives the focus back to its row, or to the list's title when the row is
  // not on the page shown (#657). The list stays mounted (hidden) under the document.
  const listRef = useRef<HTMLDivElement>(null);
  const shownDocument = useRef(search.document);
  useEffect(() => {
    const closed = shownDocument.current;
    shownDocument.current = search.document;
    if (!closed || search.document || !focusLost()) return;
    const row = listRef.current?.querySelector<HTMLElement>(
      `[data-document-row="${CSS.escape(closed)}"]`,
    );
    (row ?? pageHeading())?.focus({ preventScroll: true });
  }, [search.document]);
  return (
    <>
      {/* The list stays mounted under an open document, so its page, filters and scroll are
          there when the person comes back. */}
      {list.mounted ? (
        <div hidden={detail} ref={listRef}>
          <DocumentList
            org={org}
            scope={scope}
            search={search}
            change={change}
            open={(document) => {
              list.leave();
              change({ ...search, document, version: undefined, aba: undefined });
            }}
          />
        </div>
      ) : null}
      {detail ? (
        <ErrorBoundary
          // Another document or version is another record: its pages and readings start over. The
          // tab is in the URL and stays, so comparing versions does not go back to "Dados".
          // So is the same id in another company or environment, where it may exist.
          key={`${scope.companyId}:${scope.environment}:${search.document}:${search.version ?? ""}`}
          fallback={(error, reset) => {
            if (errorCode(error) === "RATE_LIMITED") return <ReadLimited onRetry={reset} />;
            // Any other failure goes on to the page's error, which can be retried.
            if (errorCode(error) !== "NOT_FOUND") throw error;
            return <MissingDocument environment={scope.environment} version={!!search.version} />;
          }}
        >
          <DocumentDetail
            org={org}
            scope={scope}
            companyName={companyName}
            search={search}
            change={change}
          />
        </ErrorBoundary>
      ) : null}
    </>
  );
}
/**
 * In the place of a document that does not exist here or that the person no longer reads; the
 * page's "Voltar à lista de documentos" stays above it.
 */
function MissingDocument({
  environment,
  version,
}: {
  environment: ProductEnvironment;
  version: boolean;
}) {
  // The row or the version button that opened it left the screen: as in a document that opens.
  useEffect(() => {
    if (personActed() && focusLost()) pageHeading()?.focus({ preventScroll: true });
  }, []);
  return (
    <RecordNotice title="Documento indisponível">
      {version ? "Esta versão do documento" : "Ele"} não existe nesta empresa em{" "}
      {environmentNames[environment]}, ou seu acesso à empresa mudou.
    </RecordNotice>
  );
}
const listSources = ["imported-xml", "distribution-xml", "issued-xml"] as const;
/** The list's filters and page size, as one value: another value is another list. */
const filterKey = (search: Search) =>
  JSON.stringify([
    search.status,
    search.key,
    search.from,
    search.to,
    search.source,
    search.completeness,
    search.perPage,
  ]);
const pageSizes = [20, 50] as const;
/** Where a filter's refusal shows, by the id of its field. */
const KEY_FIELD = "documents-filter-key",
  FROM_FIELD = "documents-filter-from",
  TO_FIELD = "documents-filter-to";
const INCOMPLETE_DATE = "Informe uma data completa e válida.";
/**
 * The identity as the server compares it. An access key copied from the DANFE comes in groups; only
 * what has the shape of a key once they are joined is changed. The identity of an ABRASF NFS-e
 * holds punctuation and lower case of its own, and goes as it was typed.
 */
function documentIdentity(typed: string) {
  const key = normalizeKeyInput(typed);
  return /^[0-9A-Z]{44}$/.test(key) || nfseNationalKeyPattern.test(key) ? key : typed;
}
/** The list's filters as the URL carries them; with `errors` the list cannot be asked. */
function listFilters(search: Search) {
  const status = fiscalStatuses.includes(search.status as FiscalStatus)
    ? (search.status as FiscalStatus)
    : undefined;
  // "Recebido" counts whole days of Brasília, whatever the browser's time zone.
  const from = search.from ? brasiliaDayStart(search.from) : undefined,
    to = search.to ? brasiliaDayEnd(search.to) : undefined;
  const key = search.key && documentIdentity(search.key);
  const errors: FieldErrors = {};
  if (
    key &&
    !(
      /^[0-9A-Z]{44}$/.test(key) ||
      nfseNationalKeyPattern.test(key) ||
      /^nfse:[0-9]{7}:[0-9]{14}:[A-Za-z0-9.%_-]*:[0-9]{1,15}$/.test(key)
    )
  )
    errors[KEY_FIELD] =
      "Use a chave de 44 caracteres da NF-e, a chave de 50 caracteres da NFS-e nacional ou a identidade da NFS-e importada, que começa com nfse:. A chave pode ter espaços e pontuação.";
  if (from !== undefined && !Number.isFinite(from)) errors[FROM_FIELD] = INCOMPLETE_DATE;
  if (to !== undefined && !Number.isFinite(to)) errors[TO_FIELD] = INCOMPLETE_DATE;
  else if (to !== undefined && to < (from ?? 0))
    errors[TO_FIELD] = "A data final não pode ser anterior à inicial.";
  return { status, from, to, key, errors, invalid: Object.keys(errors).length > 0 };
}
/**
 * `documents.list` for the company, filters and page. Shared by the list and by the page, which
 * asks for the first page ahead while the server confirms the company (`usePrewarm`). Without a
 * cursor the page goes by position (#39): the server answers it with the total. The summaries
 * have no count: only their first page is asked without a cursor.
 */
function documentListArgs(scope: Scope, search: Search, cursor: string | null, page: number) {
  const { status, from, to, key, invalid } = listFilters(search);
  if (invalid) return "skip" as const;
  const source = listSources.find((value) => value === search.source);
  return {
    ...scope,
    cursor,
    ...(cursor === null ? { page: search.completeness === "summary" ? 1 : page } : {}),
    limit: search.perPage === "50" ? 50 : 20,
    ...(status ? { status } : {}),
    ...(from !== undefined ? { from } : {}),
    ...(to !== undefined ? { to } : {}),
    ...(key ? { key } : {}),
    ...(source ? { source } : {}),
    ...(search.completeness === "summary" ? { completeness: "summary" as const } : {}),
  };
}
/**
 * The list's filters. The fields start from the URL: a filter applied or cleared elsewhere mounts
 * the form again and shows here. The key and the situation answer most searches; the rest folds away
 * and opens by itself when one of its filters is applied.
 */
function DocumentFilters({
  scope,
  search,
  apply,
  clear,
}: {
  scope: Scope;
  search: Search;
  apply: (search: Search) => void;
  /** Absent while no filter is applied. */
  clear?: () => void;
}) {
  const { status, errors: wrong } = listFilters(search);
  const refused = useFieldErrors();
  // What the last submit refused; before any, what the address itself has wrong.
  const [fromAddress, setFromAddress] = useState(wrong);
  const errors = Object.keys(refused.errors).length ? refused.errors : fromAddress;
  const moreFilters = [search.source, search.completeness, search.from, search.to].filter(
    Boolean,
  ).length;
  function filter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const field = (name: string) => {
      const value = data.get(name);
      return typeof value === "string" ? value.trim() || undefined : undefined;
    };
    const next: Search = {
      company: scope.companyId,
      env: scope.environment,
      status: field("status"),
      key: documentIdentity(field("key") ?? "") || undefined,
      from: field("from"),
      to: field("to"),
      source: field("source"),
      completeness: field("completeness") === "summary" ? "summary" : undefined,
      perPage: search.perPage,
    };
    const errors = {
      ...invalidFields(event.currentTarget, {
        [FROM_FIELD]: INCOMPLETE_DATE,
        [TO_FIELD]: INCOMPLETE_DATE,
      }),
      ...listFilters(next).errors,
    };
    // A refused date takes the focus: its panel cannot be closed.
    if (errors[FROM_FIELD] || errors[TO_FIELD])
      event.currentTarget.querySelector("details")!.open = true;
    if (!refused.refuse(errors)) apply(next);
  }
  // A choice in a list applies at once by submitting the whole form, so a key or dates already
  // typed go along with it, as with "Aplicar filtros". Typing alone never filters: a half-typed key
  // or day waits for the button or for the next choice.
  function applyChoice(event: ChangeEvent<HTMLSelectElement>) {
    event.currentTarget.form?.requestSubmit();
  }
  return (
    <form
      className="fiscal-filters fiscal-filters--bar"
      onSubmit={filter}
      {...refused.props}
      onChange={(event) => {
        refused.props.onChange(event);
        const { id } = event.target as HTMLElement;
        setFromAddress((current) => ({ ...current, [id]: "" }));
      }}
    >
      <div className="fiscal-filters__wide">
        <FormField id={KEY_FIELD} label="Identidade do documento" error={errors[KEY_FIELD]}>
          <Input
            {...controlProps(KEY_FIELD, errors[KEY_FIELD])}
            name="key"
            maxLength={128}
            defaultValue={search.key}
            placeholder="Chave de acesso ou identidade nfse:..."
            className="ui-mono"
          />
        </FormField>
      </div>
      <FormField id="documents-filter-status" label="Situação fiscal">
        <Select
          id="documents-filter-status"
          name="status"
          defaultValue={status ?? ""}
          onChange={applyChoice}
        >
          <option value="">Todas</option>
          {fiscalStatuses.map((value) => (
            <option value={value} key={value}>
              {statusLabels[value]}
            </option>
          ))}
        </Select>
      </FormField>
      <div className="fiscal-filters__actions">
        <Button id="documents-filter-apply" type="submit" variant="primary">
          Aplicar filtros
        </Button>
        {clear && (
          <Button id="documents-filter-clear" onClick={clear}>
            Limpar filtros
          </Button>
        )}
      </div>
      <Disclosure
        className="fiscal-filters__more"
        defaultOpen={moreFilters > 0}
        summary={
          moreFilters
            ? `Mais filtros · ${moreFilters} ${plural(moreFilters, "ativo", "ativos")}`
            : "Mais filtros"
        }
      >
        <div className="fiscal-filters">
          <FormField id="documents-filter-source" label="Origem">
            <Select
              id="documents-filter-source"
              name="source"
              defaultValue={search.source ?? ""}
              onChange={applyChoice}
            >
              <option value="">Todas</option>
              <option value="imported-xml">{sourceDescriptions["imported-xml"]}</option>
              <option value="distribution-xml">{sourceDescriptions["distribution-xml"]}</option>
              <option value="issued-xml">{sourceDescriptions["issued-xml"]}</option>
            </Select>
          </FormField>
          <FormField id="documents-filter-completeness" label="Conteúdo">
            <Select
              id="documents-filter-completeness"
              name="completeness"
              defaultValue={search.completeness ?? ""}
              onChange={applyChoice}
            >
              <option value="">Todos</option>
              <option value="summary">Só resumo, sem itens</option>
            </Select>
          </FormField>
          {/* The server filters (and sorts) by the day the document entered the platform,
              by import or by capture; the emission date stays in the table. */}
          <FormField id={FROM_FIELD} label="Recebido desde" error={errors[FROM_FIELD]}>
            <Input
              {...controlProps(FROM_FIELD, errors[FROM_FIELD])}
              type="date"
              name="from"
              defaultValue={search.from}
            />
          </FormField>
          <FormField id={TO_FIELD} label="Recebido até" error={errors[TO_FIELD]}>
            <Input
              {...controlProps(TO_FIELD, errors[TO_FIELD])}
              type="date"
              name="to"
              defaultValue={search.to}
            />
          </FormField>
        </div>
      </Disclosure>
    </form>
  );
}
function DocumentList({
  org,
  scope,
  search,
  change,
  open,
}: {
  org: Organization;
  scope: Scope;
  search: Search;
  change: Change;
  open: (document: string) => void;
}) {
  const filters = filterKey(search);
  // The form starts over with other filters (`key={filters}`), and the field or button that
  // applied them would leave the focus on the body (#657): it comes back to the same control, or
  // to the first field when that control left (the "Limpar filtros" of a list with no filters).
  const refocus = useRef<string | null>(null);
  function applyFilters(next: Search) {
    if (filterKey(next) !== filters) refocus.current = document.activeElement?.id || KEY_FIELD;
    change(next);
  }
  useEffect(() => {
    const id = refocus.current;
    refocus.current = null;
    if (!id || !focusLost()) return;
    // A field of "Mais filtros" whose panel closed with the new filters cannot take the focus.
    const control = document.getElementById(id);
    const reachable = control && !control.closest("details:not([open])") ? control : null;
    (reachable ?? document.getElementById(KEY_FIELD))?.focus();
  }, [filters]);
  // The page is in the URL as a number. The server opens it by position when it counts the list
  // (#39). The summaries go by cursor: `trail` holds where each page already read starts, and a page
  // past it (a reload, a shared address) is reached by asking the ones before it, one by one.
  const page = search.page ?? 1;
  const list = `${scope.environment}:${filters}`;
  const [trails, setTrail] = useState({ list, starts: [firstPage.current] });
  const trail = trails.list === list ? trails.starts : [firstPage.current];
  const { invalid } = listFilters(search);
  const walking = search.completeness === "summary" && page > trail.length;
  const cursor: PageCursor = {
    current: trail[Math.min(page, trail.length) - 1] ?? null,
    previous: trail.slice(0, page - 1),
  };
  const goTo = (next: number, options: Parameters<Change>[1] = {}) =>
    change({ ...search, page: next > 1 ? next : undefined }, { resetScroll: false, ...options });
  /**
   * By cursor, the page before says where the next one starts. Going back keeps the trail: the
   * address changes only after this, and a page past the trail meanwhile would look missing.
   */
  const setCursor = (next: PageCursor) => {
    const target = next.previous.length + 1;
    if (target > page) setTrail({ list, starts: [...next.previous, next.current] });
    goTo(target);
  };
  const hasFilters = !!(
    search.status ||
    search.key ||
    search.from ||
    search.to ||
    search.source ||
    search.completeness
  );
  // Filters stay in the environment being read, named in the URL so the tab rule never moves
  // them (#433).
  const env = scope.environment;
  function clearFilters() {
    applyFilters({ company: scope.companyId, env, perPage: search.perPage });
  }
  const perPage = search.perPage === "50" ? 50 : 20;
  const importable = scope.environment === useDeployment().environment;
  // The refused files are listed where they came from. Outside the import page's environment is
  // only Produção of the site, whose refusals come from a capture: the Captura tab lists them for
  // every role that reads documents.
  const refusedPlace = importable ? "imports" : "capture";
  const tableTop = useRef<HTMLDivElement>(null);
  const answer = useQuery(
    api.documents.list,
    documentListArgs(scope, search, cursor.current, page),
  );
  // A page the list does not have (it shrank, or the address was made by hand) opens the first.
  const missing =
    !!answer &&
    (answer.position ? answer.position.page !== page : walking && answer.nextCursor === null);
  const following = walking ? answer?.nextCursor : null;
  const walk = useEffectEvent((next: string) => setTrail({ list, starts: [...trail, next] }));
  useEffect(() => {
    if (following) walk(following);
  }, [following]);
  const turned = useRef<{
    by: "pager" | "search";
    to: number;
    /** Whether the address already reached `to`: leaving it then gives the turn up. */
    opened: boolean;
    from: Element | null;
    filters: string;
  } | null>(null);
  const openFirst = useEffectEvent(() => {
    // The turn that asked for it ends in the first page, with the focus.
    if (turned.current) turned.current = { ...turned.current, to: 1, opened: false };
    goTo(1, { replace: true });
  });
  useEffect(() => {
    if (missing) openFirst();
  }, [missing, page]);
  const result = walking || missing ? undefined : answer;
  useFiscalRead(scope.organizationId, result !== undefined);
  // The new page starts at its first row, not where the last one was scrolled.
  const toTop = () => tableTop.current?.scrollIntoView?.({ block: "start" });
  // The control that turned the page leaves with it while the next one loads, or stops taking the
  // focus (the last page's "Próxima", the number now current). When the page arrives, the focus
  // goes to its number in the pager (#1033), which a screen reader then reads: the same place
  // whether the page was cached or not. After "Continuar a busca", it goes to the page's own
  // "Continuar a busca", to the first document found or, at the end with none, to the empty
  // state's "Limpar filtros"; so does a turn whose new page has no pager.
  const listed = useRef<HTMLDivElement>(null);
  const turnPage = (by: "pager" | "search", to: number) => {
    turned.current = { by, to, opened: false, from: document.activeElement, filters };
  };
  useEffect(() => {
    const turn = turned.current;
    if (!turn) return;
    // Other filters are another list: they drop the turn at once, before their answer, so coming
    // back to this one does not bring it back.
    // So does another page, as when the browser goes back before this one arrives.
    if (page === turn.to) turn.opened = true;
    const dropped = turn.filters !== filters || (turn.opened && page !== turn.to);
    if (!dropped && (!result || page !== turn.to)) return;
    turned.current = null;
    if (dropped) return;
    // A person who moved the focus meanwhile keeps it. `focusLost` also counts the content's
    // frame, which "Pular para o conteúdo" focuses on purpose.
    const active = document.activeElement;
    const left =
      turn.by === "pager"
        ? !active || active === document.body || active === turn.from
        : focusLost();
    if (!left) return;
    const find = (selector: string) => listed.current?.querySelector<HTMLElement>(selector);
    const number = turn.by === "pager" ? find('nav [aria-current="page"]') : null;
    (number ?? find("[data-continue-search], [data-document-row], [data-empty-clear]"))?.focus({
      preventScroll: true,
    });
  }, [result, filters, page]);
  const perPageChoice = (
    <>
      <label htmlFor="documents-per-page">Por página</label>
      <Select
        id="documents-per-page"
        value={String(perPage)}
        onChange={(event) =>
          applyFilters({
            ...search,
            perPage: event.currentTarget.value === "50" ? "50" : undefined,
            page: undefined,
          })
        }
      >
        {pageSizes.map((size) => (
          <option key={size} value={size}>
            {size}
          </option>
        ))}
      </Select>
    </>
  );
  return (
    // Filters, the refused notice and the table are separate blocks: the system's space between.
    <div className="fiscal-stack fiscal-stack--loose">
      <Card label="Filtros de documentos">
        <DocumentFilters
          key={filters}
          scope={scope}
          search={search}
          apply={applyFilters}
          clear={hasFilters ? clearFilters : undefined}
        />
      </Card>
      <RefusedNotice org={org} scope={scope} place={refusedPlace} />
      {invalid ? (
        <Callout tone="info">
          <p>Corrija o filtro marcado acima para consultar os documentos.</p>
        </Callout>
      ) : !result ? (
        <SkeletonBlock label="Carregando documentos…" lines={4} />
      ) : (
        <div className="fiscal-stack" ref={listed}>
          {!result.page.length && result.nextCursor && search.completeness === "summary" ? (
            // The summaries filter reads a bounded slice of the company's summaries and applies
            // period, origin and status to it (`documents.list`): an empty slice says nothing of
            // the older ones, so the list offers to keep reading instead of "none found".
            <EmptyState
              icon="search"
              title={`Nenhum documento na página ${page}`}
              description={`Os resumos são lidos do mais recente ao mais antigo, uma página por vez, e nenhum da página ${page} atende aos filtros. Continue a busca para ler os mais antigos.`}
              actions={
                <>
                  <Button
                    variant="primary"
                    data-continue-search
                    onClick={() => {
                      turnPage("search", page + 1);
                      setCursor({
                        current: result.nextCursor,
                        previous: [...cursor.previous, cursor.current],
                      });
                    }}
                  >
                    Continuar a busca
                  </Button>
                  <Button variant="ghost" onClick={clearFilters}>
                    Limpar filtros
                  </Button>
                </>
              }
            />
          ) : !result.page.length ? (
            <EmptyState
              icon={hasFilters ? "search" : "document"}
              title={
                hasFilters
                  ? "Nenhum documento encontrado"
                  : "Ainda não há documentos para consultar"
              }
              description={
                hasFilters
                  ? "Tente outro período, situação fiscal ou identidade. Você também pode limpar os filtros para ver todos os documentos."
                  : !importable
                    ? "Os documentos de Produção chegam pela captura e pela emissão real da empresa. Acompanhe em Empresas › Captura e em Emissões NFS-e."
                    : "Importe um XML para consultar seus itens e acompanhar a situação fiscal. Arquivos não reconhecidos ficam disponíveis no resultado da importação."
              }
              actions={
                hasFilters || (importable && org.role !== "developer") ? (
                  <>
                    {hasFilters && (
                      <Button data-empty-clear onClick={clearFilters}>
                        Limpar filtros
                      </Button>
                    )}
                    {importable && org.role !== "developer" && (
                      <Link
                        className={buttonClass({ variant: hasFilters ? "ghost" : "primary" })}
                        to="/app/$organizationSlug/imports"
                        params={{ organizationSlug: org.slug }}
                        search={{ company: scope.companyId }}
                      >
                        Abrir importações
                      </Link>
                    )}
                  </>
                ) : undefined
              }
            />
          ) : null}
          {result.page.length ? (
            // The whole row opens the document: the name's button stretches over it.
            <div className="fiscal-doc-table" ref={tableTop}>
              <DataTable<Listed>
                label="Documentos fiscais"
                rows={result.page}
                rowKey={(doc) => doc.id}
                columns={[
                  {
                    key: "document",
                    header: "Documento",
                    primary: true,
                    cell: (doc) => (
                      <>
                        <Button
                          variant="link"
                          className="fiscal-row-link"
                          data-document-row={doc.id}
                          onClick={() => open(doc.id)}
                        >
                          {documentName(doc)}
                        </Button>
                        {doc.kind === "summary" ? (
                          // Below the name, like the kind of the other rows.
                          <span className="fiscal-note">
                            <StatusBadge tone="info">Só resumo, sem itens</StatusBadge>
                          </span>
                        ) : (
                          <span className="fiscal-note">
                            {kindLabels[doc.kind] ?? doc.kind} ·{" "}
                            {doc.model === "nfse"
                              ? nfseOrigins[doc.source].label
                              : sourceLabels[doc.source]}
                          </span>
                        )}
                        {doc.storageTier === "cold" ? (
                          <span className="fiscal-note">Em guarda de longo prazo</span>
                        ) : null}
                      </>
                    ),
                  },
                  {
                    key: "issuer",
                    header: "Emitente",
                    cell: (doc) => (
                      <span className="fiscal-wrap">{doc.issuer ?? "Emitente não informado"}</span>
                    ),
                  },
                  {
                    key: "issued",
                    header: "Emissão",
                    cell: (doc) => (
                      <>
                        <span className="fiscal-num">{formatIsoDate(doc.issuedAt)}</span>
                        <span className="fiscal-note">
                          Recebido em {formatDateTime(doc.importedAt)}
                        </span>
                      </>
                    ),
                  },
                  {
                    key: "status",
                    header: "Situação",
                    cell: (doc) => (
                      <>
                        <FiscalStatusLabel
                          status={doc.fiscalStatus}
                          cancellationUnread={doc.cancellationUnread}
                        />
                        {doc.projectionState !== "ready" ? (
                          <span className="fiscal-note" role="status">
                            Reconstrução{" "}
                            {doc.projectionState === "pending" ? "em andamento" : "incompleta"}
                          </span>
                        ) : null}
                      </>
                    ),
                  },
                  {
                    key: "key",
                    header: "Chave",
                    cell: (doc) => (
                      <span className="ui-mono fiscal-key-tail" title={doc.key}>
                        {shortKey(doc.key)}
                      </span>
                    ),
                  },
                  {
                    key: "total",
                    header: "Total",
                    align: "end",
                    cell: (doc) => (
                      <span className="fiscal-num fiscal-total">{formatBRL(doc.total)}</span>
                    ),
                  },
                ]}
              />
            </div>
          ) : null}
          {result.position ? (
            <NumberedPager
              label="Páginas de documentos"
              page={result.position.page}
              pageCount={Math.ceil(result.position.total / perPage)}
              onChange={(next) => {
                turnPage("pager", next);
                goTo(next);
                toTop();
              }}
              sticky
            >
              {perPageChoice}
            </NumberedPager>
          ) : (
            <CursorPager
              label="Páginas de documentos"
              cursor={cursor}
              nextCursor={result.nextCursor}
              onChange={(next) => {
                turnPage("pager", next.previous.length + 1);
                setCursor(next);
                toTop();
              }}
              sticky
            >
              {perPageChoice}
            </CursorPager>
          )}
        </div>
      )}
    </div>
  );
}
/**
 * What the detail offers for each model, as on the server: the DANFE exists only for NF-e 55; the
 * rebuild from evidence, for NF-e 55, NFC-e 65 (#540), CT-e 57 and CT-e OS 67 (#560), whose
 * DACTE stays out. A model added to `documentModels` fails to compile here until it answers.
 * The NFS-e has no help of its own: what its situation means depends on the origin.
 */
const modelDetail: Record<
  DocumentModel,
  { danfe: boolean; rebuild: boolean; situationHelp: string | null }
> = {
  "55": {
    danfe: true,
    rebuild: true,
    situationHelp:
      "Essa situação vem das evidências preservadas. Reprocessar o XML não realiza uma nova consulta à SEFAZ.",
  },
  "65": {
    danfe: false,
    rebuild: true,
    situationHelp:
      "Essa situação vem das evidências preservadas. Reprocessar o XML não realiza uma nova consulta à SEFAZ.",
  },
  "57": {
    danfe: false,
    rebuild: true,
    situationHelp:
      "Essa situação vem do protocolo e do cancelamento preservados. Reprocessar o XML não realiza uma nova consulta à SEFAZ.",
  },
  "67": {
    danfe: false,
    rebuild: true,
    situationHelp:
      "Essa situação vem do protocolo e do cancelamento preservados. Reprocessar o XML não realiza uma nova consulta à SEFAZ.",
  },
  nfse: {
    danfe: false,
    rebuild: false,
    situationHelp: null,
  },
};
/**
 * An imported XML carries its own signature and protocol: the platform checks that the signature
 * matches the embedded certificate, not the ICP-Brasil chain nor who issued the protocol. Only
 * the distribution comes from the SEFAZ itself.
 */
const IMPORTED_TRUST_HELP =
  "No XML importado, a assinatura confere com o certificado embutido, mas a cadeia ICP-Brasil e a origem do protocolo não são verificadas.";
function DocumentDetail({
  org,
  scope,
  companyName,
  search,
  change,
}: {
  org: Organization;
  scope: Scope;
  companyName: string;
  search: Search;
  change: Change;
}) {
  const detail = useContent(
    api.contentRead.documentDetailToken,
    api.documentContentNode.documentDetailRead,
    {
      ...scope,
      documentId: search.document!,
      ...(search.version ? { versionId: search.version } : {}),
    },
  );
  useFiscalRead(scope.organizationId, detail !== undefined);
  const canProcess = useQuery(api.documents.canProcess, scope);
  // Per document: a captured NF-e is reprocessed in production too, where imports stay closed.
  const canReprocess =
    useQuery(api.documents.canReprocess, { ...scope, documentId: search.document! }) === true;
  const rebuild = useMutation(api.documents.rebuild);
  const rebuilding = useAsyncAction((failure) =>
    documentError(
      failure,
      "rebuild",
      "Não foi possível pedir a reconstrução da situação. Confira sua conexão e tente novamente.",
    ),
  );
  // Opened from the list (whose row the screen hid) or on another version: the focus goes to the
  // document's name, which a screen reader then reads (#657).
  const heading = useRef<HTMLHeadingElement>(null);
  const loaded = detail !== undefined;
  // Without a number the heading names the issuer; the tab keeps only the model.
  useRecordTitle(
    detail
      ? detail.summary.number
        ? documentName(detail.summary)
        : modelLabels[detail.summary.model]
      : null,
  );
  useEffect(() => {
    if (loaded && personActed() && focusLost()) heading.current?.focus({ preventScroll: true });
  }, [loaded]);
  if (!detail) return <SkeletonBlock label="Carregando o documento…" lines={5} />;
  const select = (version: string) => change({ ...search, version });
  const rebuildPending = detail.summary.projectionState === "pending";
  const danfe =
    modelDetail[detail.model].danfe &&
    detail.payload.kind === "invoice" &&
    detail.version.originalAvailable &&
    !search.version;
  return (
    <>
      <div className="fiscal-stack">
        <PageHeader
          eyebrow={`Documentos / ${environmentNames[scope.environment]} · ${kindLabels[detail.payload.kind]} · ${companyName}`}
          title={documentName(detail.summary)}
          titleRef={heading}
          description={
            <span className="fiscal-meta">
              <FiscalStatusLabel
                status={detail.summary.fiscalStatus}
                cancellationUnread={detail.summary.cancellationUnread}
              />
              <span>
                {kindLabels[detail.payload.kind]} ·{" "}
                {sourceText(detail.model, detail.summary.source)}
              </span>
            </span>
          }
        />
        {detail.summary.cancellationUnread && (
          <Callout tone="warning" title="Cancelamento confirmado pelo fisco" headingLevel={2}>
            <p>
              O fisco confirmou o cancelamento desta nota, mas ainda não temos o XML do evento
              legível. Trate a nota como cancelada. A situação passa a Cancelada quando o evento for
              lido.
            </p>
          </Callout>
        )}
        {/* The four facts a person checks first, before any tab: who, when, how much. */}
        <dl className="fiscal-facts">
          <div className="fiscal-facts__item fiscal-facts__item--wide">
            <dt>Emitente</dt>
            <dd>{detail.summary.issuer ?? "Emitente não informado"}</dd>
          </div>
          <div className="fiscal-facts__item">
            <dt>Emissão</dt>
            <dd className="fiscal-num">{formatIsoDate(detail.summary.issuedAt)}</dd>
          </div>
          <div className="fiscal-facts__item">
            <dt>Recebido</dt>
            <dd className="fiscal-num">{formatDateTime(detail.summary.importedAt)}</dd>
          </div>
          <div className="fiscal-facts__item fiscal-facts__item--total">
            <dt>Total</dt>
            <dd className="fiscal-num">{formatBRL(detail.summary.total)}</dd>
          </div>
          <div className="fiscal-facts__item fiscal-facts__item--key">
            <dt>Chave de acesso</dt>
            <dd className="fiscal-key">
              <code>{groupKey(detail.summary.key)}</code>
              <CopyButton value={detail.summary.key} label="Copiar chave" />
            </dd>
          </div>
        </dl>
        <div className="fiscal-record-actions">
          {danfe ? (
            // Two siblings: each its own key, or React may drop or repeat one of them (#272).
            <Danfe
              key={`danfe:${detail.summary.id}`}
              scope={scope}
              documentId={detail.summary.id}
              fiscalKey={detail.summary.key}
            />
          ) : null}
          <ExportDocument
            key={`export:${detail.summary.id}`}
            scope={scope}
            documentId={detail.summary.id}
          />
          {(canProcess && modelDetail[detail.model].rebuild) || canReprocess ? (
            <span className="fiscal-record-actions__divider" aria-hidden="true" />
          ) : null}
          {canProcess && modelDetail[detail.model].rebuild ? (
            <div className="fiscal-action">
              <Button
                loading={rebuilding.busy}
                loadingLabel="Pedindo a reconstrução da situação…"
                aria-describedby={rebuildPending ? "document-rebuild-pending" : undefined}
                onClick={(event) => {
                  // The second click of a double click may land after a fast answer freed the
                  // button; the server replaces the pending rebuild instead of deduplicating.
                  if (event.detail > 1) return;
                  void rebuilding.run(() => rebuild({ ...scope, documentId: detail.summary.id }));
                }}
              >
                Reconstruir a situação pelos originais
              </Button>
              {rebuildPending ? (
                <p id="document-rebuild-pending" className="ui-help">
                  Já há uma reconstrução em andamento. Pedir de novo começa outra no lugar dela.
                </p>
              ) : null}
            </div>
          ) : null}
          {canReprocess ? (
            <Reprocess org={org} scope={scope} documentId={detail.summary.id} />
          ) : null}
        </div>
        {/* Below the whole row: under the button alone it broke into narrow lines (#647). */}
        {danfe ? (
          <p className="ui-help">
            O DANFE é gerado do XML preservado; a nota é o XML. A primeira geração leva alguns
            segundos.
          </p>
        ) : null}
        {rebuilding.error ? (
          <Callout tone="danger" role="alert">
            <p>{rebuilding.error}</p>
          </Callout>
        ) : null}
        <p className="ui-help">
          {modelDetail[detail.model].situationHelp ?? nfseOrigins[detail.summary.source].help}
          {detail.model !== "nfse" && detail.summary.source === "imported-xml"
            ? ` ${IMPORTED_TRUST_HELP}`
            : ""}
        </p>
        {detail.summary.projectionState !== "ready" ? (
          <Callout tone="info" role="status">
            <p>
              Reconstrução da situação {rebuildPending ? "em andamento" : "incompleta"}. O estado
              anterior permanece identificado.
            </p>
          </Callout>
        ) : null}
        {detail.previousFiscalSituation ? (
          <Callout tone="info">
            <p>
              Última situação concluída (histórica):{" "}
              {statusLabels[detail.previousFiscalSituation.reportedStatus]}.
            </p>
          </Callout>
        ) : null}
        {search.version ? (
          <Callout
            tone="warning"
            actions={
              <Button size="sm" onClick={() => change({ ...search, version: undefined })}>
                Abrir versão atual
              </Button>
            }
          >
            <p>Você está consultando uma versão histórica.</p>
          </Callout>
        ) : null}
      </div>
      {detail.model === "55" && !search.version ? (
        <AwarenessPanel
          org={org}
          scope={scope}
          documentId={detail.summary.id}
          issuer={detail.summary.issuer}
          receivedAt={detail.payload.kind === "summary" ? detail.payload.receivedAt : null}
        />
      ) : null}
      <ReprocessAvailable.Provider value={canReprocess}>
        <Tabs
          label="Detalhes do documento"
          // An unknown tab, or one this version does not have, opens the first.
          value={search.aba ?? "dados"}
          onValueChange={(id) =>
            change(
              { ...search, aba: id === "dados" ? undefined : id },
              { replace: true, resetScroll: false },
            )
          }
          tabs={[
            { id: "dados", label: "Dados", content: <DocumentData detail={detail} /> },
            { id: "itens", label: "Itens", content: <Items scope={scope} detail={detail} /> },
            {
              id: "eventos",
              label: "Eventos",
              content: (
                <Versions key="eventos" scope={scope} detail={detail} events select={select} />
              ),
            },
            {
              id: "arquivos",
              label: "Arquivos e histórico",
              content: <Versions key="arquivos" scope={scope} detail={detail} select={select} />,
            },
            { id: "json", label: "JSON", content: <PublicJson detail={detail} /> },
          ]}
        />
      </ReprocessAvailable.Provider>
    </>
  );
}
/**
 * The JSON tab shows the public DTO, the same body as `GET /v1/documents/{id}/json` (and the
 * `version` of a historical version), never the stored document: it is what an integration reads.
 */
function PublicJson({ detail }: { detail: Detail }) {
  const text = JSON.stringify(detail, null, 2);
  return (
    <Card
      title="JSON da API"
      description={
        <>
          O mesmo conteúdo que um sistema integrado recebe em{" "}
          <code className="ui-mono">GET /v1/documents/{"{id}"}/json</code>: o contrato público{" "}
          <code className="ui-mono">{detail.contractVersion}</code>, com valores decimais como texto
          exato. Não inclui dados internos de processamento nem o XML; o original fica em “Arquivos
          e histórico”.
        </>
      }
      actions={
        <>
          <CopyButton value={text} label="Copiar JSON" />
          <Button
            size="sm"
            icon="download"
            onClick={() =>
              saveBlob(
                new Blob([text + "\n"], { type: "application/json" }),
                `documento-${detail.summary.number ?? detail.summary.id}.json`,
              )
            }
          >
            Baixar JSON
          </Button>
        </>
      }
    >
      <CodeBlock label="JSON público do documento">{text}</CodeBlock>
    </Card>
  );
}
type Invoice = Extract<Detail["payload"], { kind: "invoice" }>;
type Transport = Extract<Detail["payload"], { kind: "transport" }>;
type CteParty = NonNullable<Transport["sender"]>;
/** `toma3/toma` and `toma4/toma` of the pinned CT-e 4.00 XSD. */
const takerRoles: Record<string, string> = {
  "0": "Remetente",
  "1": "Expedidor",
  "2": "Recebedor",
  "3": "Destinatário",
  "4": "Outro",
};
/** `tpCTe` of the pinned CT-e 4.00 XSD. */
const ctePurposes: Record<string, string> = {
  "0": "CT-e normal",
  "1": "CT-e complementar",
  "3": "CT-e substituto",
};
const partyDocument = (party: CteParty) =>
  party.kind === "CPF" ? formatCpf(party.document) : formatCnpj(party.document);
const partyText = (party: CteParty) =>
  `${party.name ?? "Nome não informado"} · ${partyDocument(party)}`;
/** The event by the name its XML declares, with the official code beside it. */
const eventText = (event: { description: string; type: string; sequence: string }) =>
  `${event.description} (${event.type}), sequência ${event.sequence}`;
/** CT-e 57 and CT-e OS 67 (#560): the service, its values and IBS/CBS as declared. */
function transportFields(data: Transport) {
  const missing = <span className="fiscal-absent">Não informado no XML</span>;
  const place = (value: Transport["start"]) =>
    value ? `${value.municipality} / ${value.state}` : missing;
  return [
    {
      key: "operation",
      term: <FieldTerm label="Natureza da operação" tag="natOp" />,
      value: data.operation,
    },
    {
      key: "purpose",
      term: <FieldTerm label="Tipo do CT-e" tag="tpCTe" />,
      value: codeValue({ code: data.purpose, label: ctePurposes[data.purpose] ?? null }),
    },
    { key: "cfop", term: <FieldTerm label="CFOP" tag="CFOP" />, value: data.cfop },
    {
      key: "taker",
      term: <FieldTerm label="Tomador do serviço" tag="toma" />,
      value: data.taker.party
        ? `${partyText(data.taker.party)}${data.taker.role ? ` (${takerRoles[data.taker.role]})` : ""}`
        : missing,
    },
    {
      key: "start",
      term: <FieldTerm label="Início da prestação" tag="xMunIni" />,
      value: place(data.start),
    },
    {
      key: "end",
      term: <FieldTerm label="Fim da prestação" tag="xMunFim" />,
      value: place(data.end),
    },
    {
      key: "total",
      term: <FieldTerm label="Valor total da prestação" tag="vTPrest" />,
      value: <span className="fiscal-num">{formatBRL(data.values.total)}</span>,
    },
    {
      key: "receivable",
      term: <FieldTerm label="Valor a receber" tag="vRec" />,
      value: <span className="fiscal-num">{formatBRL(data.values.receivable)}</span>,
    },
    ...declaredValues([
      ["Valor total líquido da prestação", "vTPrestLiq", data.values.net],
      ["Base de cálculo do IBS/CBS", "vBC", data.ibsCbs?.base],
      ["Valor do IBS", "vIBS", data.ibsCbs?.ibs],
      ["Valor da CBS", "vCBS", data.ibsCbs?.cbs],
      ["Valor total do documento fiscal", "vTotDFe", data.documentTotal],
    ]),
    ...(data.nfeKeys.length
      ? [
          {
            key: "nfe",
            term: <FieldTerm label="NF-e transportadas" tag="infNFe/chave" />,
            value: (
              <ul className="fiscal-key-choices">
                {data.nfeKeys.map((key, index) => (
                  // A key may repeat: the XSD does not forbid it.
                  <li key={index} className="fiscal-key">
                    <code>{groupKey(key)}</code>
                  </li>
                ))}
              </ul>
            ),
          },
        ]
      : []),
  ];
}
/**
 * A field read from the XML: the official description in pt-BR, and the tag under it as quiet
 * mono text, always in the same place, so a wrapped label never moves the tag or the value.
 */
function FieldTerm({ label, tag }: { label: string; tag: string }) {
  return (
    <>
      <span className="fiscal-term">{label}</span>
      <span className="fiscal-tag">{tag}</span>
    </>
  );
}
/** What each NT 2025.002 combination rule means for the person reading the document. */
const inconsistencyMessages: Record<string, string> = {
  "B25.1-10": "O XML informa tipo de nota de débito, mas a finalidade não é Nota de débito.",
  "B25.1-20": "A finalidade é Nota de débito, mas o XML não informa o tipo de nota de débito.",
  "B25.2-10": "O XML informa tipo de nota de crédito, mas a finalidade não é Nota de crédito.",
  "B25.2-20": "A finalidade é Nota de crédito, mas o XML não informa o tipo de nota de crédito.",
};
function codeValue(
  entry: { code: string; label: string | null },
  unlisted = "Código não previsto no schema",
) {
  return (
    <>
      {entry.label ?? unlisted} · <span className="ui-mono">{entry.code}</span>
    </>
  );
}
/**
 * NT 2026.008 values, under the official field descriptions (NT 2026.008 v1.00, page 6), only when
 * the XML declares them: the older layout has none, and a row
 * saying so on every NF-e would be noise. The JSON keeps the exact value and the absence.
 */
function declaredValues(
  entries: Array<[string, string, string | null | undefined, ((value: string) => string)?]>,
) {
  return entries.flatMap(([term, tag, value, format = formatBRL]) =>
    value === null || value === undefined
      ? []
      : [
          {
            key: tag,
            term: <FieldTerm label={term} tag={tag} />,
            value: <span className="fiscal-num">{format(value)}</span>,
          },
        ],
  );
}
/** Whether the person can reprocess the open document: only then a missing field asks for it. */
const ReprocessAvailable = createContext(false);
function NotExtracted({ absent, reread }: { absent: string; reread: string }) {
  const available = useContext(ReprocessAvailable);
  return (
    <span className="fiscal-absent">
      {absent}
      {available ? ` Reprocesse o documento para ${reread} do XML original.` : null}
    </span>
  );
}
type Item = FunctionReturnType<typeof api.documentContentNode.documentItemsRead>["page"][number];
/**
 * `cEAN` and `cEANTrib` as declared, never checked against the Cadastro Centralizado de GTIN.
 * `SEM GTIN` and the empty value are what the XML says; a version from before nfe-parser/10 says
 * nothing about the codes, so it asks for reprocessing, as for the purpose.
 */
function gtinFields(gtin: Item["gtin"]) {
  if (gtin === null)
    return [
      {
        key: "gtin",
        term: <FieldTerm label="GTIN" tag="cEAN · cEANTrib" />,
        value: <NotExtracted absent="Não extraído nesta versão." reread="lê-lo" />,
      },
    ];
  const code = (value: string | null) =>
    value === null ? (
      <span className="fiscal-absent">Não informado no XML</span>
    ) : value === "" ? (
      <span className="fiscal-absent">Vazio no XML</span>
    ) : (
      <span className="ui-mono">{value}</span>
    );
  return [
    {
      key: "cEAN",
      term: <FieldTerm label="GTIN da unidade comercial" tag="cEAN" />,
      value: code(gtin.commercial),
    },
    {
      key: "cEANTrib",
      term: <FieldTerm label="GTIN da unidade tributável" tag="cEANTrib" />,
      value: code(gtin.tributary),
    },
  ];
}
/** Purpose apart from the operation nature and the fiscal situation; both totals as declared. */
function invoiceFields(data: Invoice) {
  const purpose = data.purpose;
  const missing = <span className="fiscal-absent">Não informado no XML</span>;
  return [
    {
      key: "operation",
      term: <FieldTerm label="Natureza da operação" tag="natOp" />,
      value: data.operation,
    },
    {
      key: "purpose",
      term: <FieldTerm label="Finalidade" tag="finNFe" />,
      value: !purpose ? (
        <NotExtracted absent="Não extraída nesta versão." reread="lê-la" />
      ) : purpose.code === null ? (
        missing
      ) : (
        codeValue({ code: purpose.code, label: purpose.label })
      ),
    },
    ...(purpose?.creditNoteType
      ? [
          {
            key: "credit",
            term: <FieldTerm label="Tipo de nota de crédito" tag="tpNFCredito" />,
            value: codeValue(purpose.creditNoteType),
          },
        ]
      : []),
    ...(purpose?.debitNoteType
      ? [
          {
            key: "debit",
            term: <FieldTerm label="Tipo de nota de débito" tag="tpNFDebito" />,
            value: codeValue(purpose.debitNoteType),
          },
        ]
      : []),
    {
      key: "total",
      term: <FieldTerm label="Valor total da NF-e" tag="vNF" />,
      value: <span className="fiscal-num">{formatBRL(data.declaredTotals.vNF)}</span>,
    },
    {
      key: "total-taxes",
      term: <FieldTerm label="Valor total da NF-e com IBS/CBS/IS" tag="vNFTot" />,
      value:
        data.declaredTotals.vNFTot === null ? (
          missing
        ) : (
          <span className="fiscal-num">{formatBRL(data.declaredTotals.vNFTot)}</span>
        ),
    },
    ...declaredValues([
      [
        "Valor total líquido dos produtos ou serviços (sem tributos)",
        "vProdLiqTot",
        data.nt2026008?.vProdLiqTot,
      ],
    ]),
    // Before nfe-parser/9 the payment group was not read: say so, as for the purpose.
    ...(data.payment === null
      ? [
          {
            key: "payment",
            term: <FieldTerm label="Informações de pagamento" tag="pag" />,
            value: <NotExtracted absent="Não extraídas nesta versão." reread="lê-las" />,
          },
        ]
      : []),
    // A version from before nfe-parser/6 cannot say whether the XML has the group: say so, as
    // for the purpose. An XML without the group shows nothing; one with it gets its own card.
    ...(data.nt2026006 === null
      ? [
          {
            key: "payment-link",
            term: <FieldTerm label="Vinculação com a transação de pagamento" tag="gPgtoVinc" />,
            value: <NotExtracted absent="Não extraída nesta versão." reread="lê-la" />,
          },
        ]
      : []),
  ];
}
type PaymentLink = NonNullable<NonNullable<Invoice["nt2026006"]>["gPgtoVinc"]>[number];
/** CNPJ base (eight positions, alphanumeric since the 2026 CNPJ) in the CNPJ punctuation. */
const formatCnpjBase = (value: string) =>
  value.replace(/^([A-Z0-9]{2})([A-Z0-9]{3})([A-Z0-9]{3})$/, "$1.$2.$3");
/**
 * NT 2026.006 `gPgtoVinc`, only when the XML declares the group. Terms are the PL_010g
 * descriptions, except the payment means: it reads "Meio de pagamento" and shows the IT DFe
 * 2026.001 description with the code. A code outside that table keeps its value, and the card says
 * once that the IT provides for its rejection, a rule the platform does not evaluate; it never
 * states the rejection as a fact, since the NF-e may be authorized or the IT may add the code.
 */
function PaymentLinks({ links }: { links: PaymentLink[] }) {
  const unlisted = `Fora da tabela do ${nfePaymentMeansLabelsSource}`;
  return (
    <Card
      title="Vinculação com a transação de pagamento"
      description={
        <>
          Grupo <span className="ui-mono">gPgtoVinc</span> da NT 2026.006, como declarado no XML.
          {links.some((link) => link.tpMeioPgtoLabel === null)
            ? ` O ${nfePaymentMeansLabelsSource} prevê a rejeição, na autorização, de um meio de pagamento fora da sua tabela; a plataforma não avalia essa regra e mostra o código como declarado.`
            : null}
        </>
      }
    >
      {links.length ? (
        <ul className="fiscal-list">
          {links.map((link, index) => (
            // nPag may repeat: the XSD declares it unique but does not enforce it.
            <li key={index} className="fiscal-item">
              <h3 className="fiscal-item__title">Pagamento {link.nPag}</h3>
              <DescriptionList
                className="fiscal-figures"
                items={[
                  {
                    key: "transaction",
                    term: (
                      <FieldTerm label="Identificador da transação financeira" tag="idTransacao" />
                    ),
                    value: <span className="ui-mono">{link.idTransacao}</span>,
                  },
                  {
                    key: "means",
                    term: <FieldTerm label="Meio de pagamento" tag="tpMeioPgto" />,
                    value: codeValue(
                      { code: link.tpMeioPgto, label: link.tpMeioPgtoLabel },
                      unlisted,
                    ),
                  },
                  {
                    key: "receiver",
                    term: <FieldTerm label="CNPJ do recebedor do pagamento" tag="CNPJReceb" />,
                    value: <span className="ui-mono">{formatCnpj(link.CNPJReceb)}</span>,
                  },
                  {
                    key: "institution",
                    term: (
                      <FieldTerm
                        label="CNPJ base da instituição financeira ou de pagamento"
                        tag="CNPJBasePSP"
                      />
                    ),
                    value: <span className="ui-mono">{formatCnpjBase(link.CNPJBasePSP)}</span>,
                  },
                ]}
              />
            </li>
          ))}
        </ul>
      ) : (
        <p className="ui-help">O XML declara o grupo sem nenhum pagamento.</p>
      )}
    </Card>
  );
}
type Payment = NonNullable<Invoice["payment"]>;
const paymentTerms: Record<"0" | "1", string> = { "0": "À vista", "1": "A prazo" };
/**
 * `infNFe/pag` as declared: one entry per `detPag`, in the XML order, with the national table's
 * description beside the code. Optional elements the XML omits are left out, not shown as zero.
 */
function Payments({ payment }: { payment: Payment }) {
  const unlisted = `Fora da ${nfePaymentTypeLabelsSource}`;
  const optional = (key: string, label: string, tag: string, value: ReactNode | null) =>
    value === null ? [] : [{ key, term: <FieldTerm label={label} tag={tag} />, value }];
  const mono = (value: string | null) =>
    value === null ? null : <span className="ui-mono">{value}</span>;
  const cnpj = (value: string | null) =>
    value === null ? null : <span className="ui-mono">{formatCnpj(value)}</span>;
  return (
    <Card
      title="Informações de pagamento"
      description={
        <>
          Grupo <span className="ui-mono">pag</span> da NF-e, como declarado no XML. Não confirma
          pagamento nem liquidação.
        </>
      }
    >
      {payment.detPag.length ? (
        <ul className="fiscal-list">
          {payment.detPag.map((detail, index) => (
            <li key={index} className="fiscal-item">
              <h3 className="fiscal-item__title">Forma de pagamento {index + 1}</h3>
              <DescriptionList
                className="fiscal-figures"
                items={[
                  {
                    key: "type",
                    term: <FieldTerm label="Forma de pagamento" tag="tPag" />,
                    value: codeValue({ code: detail.tPag, label: detail.tPagLabel }, unlisted),
                  },
                  ...optional("description", "Descrição do meio de pagamento", "xPag", detail.xPag),
                  {
                    key: "amount",
                    term: <FieldTerm label="Valor do pagamento" tag="vPag" />,
                    value: <span className="fiscal-num">{formatBRL(detail.vPag)}</span>,
                  },
                  ...optional(
                    "term",
                    "Indicador da forma de pagamento",
                    "indPag",
                    detail.indPag === null ? null : paymentTerms[detail.indPag],
                  ),
                  ...optional(
                    "date",
                    "Data do pagamento",
                    "dPag",
                    detail.dPag === null ? null : formatIsoDate(detail.dPag),
                  ),
                  ...optional(
                    "transactional",
                    "CNPJ transacional do pagamento",
                    "CNPJPag",
                    detail.CNPJPag === null ? null : (
                      <>
                        {cnpj(detail.CNPJPag)} · {detail.UFPag}
                      </>
                    ),
                  ),
                  ...(detail.card
                    ? [
                        {
                          key: "integration",
                          term: <FieldTerm label="Tipo de integração" tag="tpIntegra" />,
                          value:
                            detail.card.tpIntegra === "1"
                              ? "Integrado ao sistema de automação"
                              : "Não integrado ao sistema de automação",
                        },
                        ...optional(
                          "institution",
                          "CNPJ da instituição de pagamento",
                          "CNPJ",
                          cnpj(detail.card.CNPJ),
                        ),
                        ...optional(
                          "brand",
                          "Bandeira da operadora de cartão",
                          "tBand",
                          mono(detail.card.tBand),
                        ),
                        ...optional(
                          "authorization",
                          "Número de autorização",
                          "cAut",
                          mono(detail.card.cAut),
                        ),
                        ...optional(
                          "beneficiary",
                          "CNPJ do beneficiário do pagamento",
                          "CNPJReceb",
                          cnpj(detail.card.CNPJReceb),
                        ),
                        ...optional(
                          "terminal",
                          "Identificador do terminal de pagamento",
                          "idTermPag",
                          mono(detail.card.idTermPag),
                        ),
                      ]
                    : []),
                ]}
              />
            </li>
          ))}
        </ul>
      ) : (
        <p className="ui-help">O XML não declara nenhuma forma de pagamento.</p>
      )}
      {payment.vTroco === null ? null : (
        <DescriptionList
          className="fiscal-figures"
          items={[
            {
              key: "change",
              term: <FieldTerm label="Valor do troco" tag="vTroco" />,
              value: <span className="fiscal-num">{formatBRL(payment.vTroco)}</span>,
            },
          ]}
        />
      )}
    </Card>
  );
}
function DocumentData({ detail }: { detail: Detail }) {
  const data = detail.payload;
  const common = [
    { key: "source", term: "Origem", value: sourceText(detail.model, detail.version.source) },
    {
      key: "reader",
      term: "Versão da leitura do XML",
      value: (
        <>
          <span className="ui-mono">
            {[
              detail.version.processorVersion,
              detail.version.parserVersion,
              detail.version.normalizerVersion,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          <span className="fiscal-note">
            Diz ao suporte quais programas leram o original nesta versão.
          </span>
        </>
      ),
    },
    {
      key: "sha",
      term: "SHA-256 do original",
      value: <code className="ui-mono">{detail.version.sha256}</code>,
    },
  ];
  const specific =
    data.kind === "transport"
      ? [
          {
            key: "issuer",
            term: "Emitente",
            value: partyText(data.issuer),
          },
          { key: "issued", term: "Data de emissão", value: formatIsoDate(data.issuedAt) },
          ...transportFields(data),
        ]
      : data.kind === "invoice" || data.kind === "summary" || data.kind === "service-invoice"
        ? [
            {
              key: "issuer",
              term: "Emitente",
              value: (
                <>
                  {data.issuer.name} · <span className="ui-mono">{partyDocument(data.issuer)}</span>
                </>
              ),
            },
            { key: "issued", term: "Data de emissão", value: formatIsoDate(data.issuedAt) },
            ...(data.kind === "invoice"
              ? invoiceFields(data)
              : [
                  {
                    key: "total",
                    term: "Total declarado",
                    value: <span className="fiscal-num">{formatBRL(data.total)}</span>,
                  },
                ]),
            ...(data.kind === "service-invoice"
              ? [
                  // Both layouts declare a day, which the month alone would drop.
                  { key: "competence", term: "Competência", value: formatIsoDate(data.competence) },
                  { key: "municipality", term: "Município emissor", value: data.municipality },
                  // The national NFS-e has no verification code: its access key plays that role.
                  ...(data.verificationCode === null
                    ? []
                    : [
                        {
                          key: "verification",
                          term: "Código de verificação",
                          value: <span className="ui-mono">{data.verificationCode}</span>,
                        },
                      ]),
                  {
                    key: "recipient",
                    term: "Tomador",
                    // Null also for a taker abroad, known by a NIF the contract does not carry.
                    value: data.recipient ? (
                      partyText(data.recipient)
                    ) : (
                      <span className="fiscal-absent">
                        Sem CNPJ ou CPF no XML. Se for do exterior, os dados estão no original.
                      </span>
                    ),
                  },
                  {
                    key: "service",
                    term: "Serviço",
                    value: `${data.serviceCode} · ${data.description}`,
                  },
                ]
              : []),
          ]
        : [
            { key: "event", term: "Evento", value: eventText(data) },
            { key: "occurred", term: "Ocorrência", value: formatIsoDateTime(data.occurredAt) },
            {
              key: "author",
              term: "Autor",
              value: <span className="ui-mono">{partyDocument(data.author)}</span>,
            },
            ...(data.kind === "service-invoice-event"
              ? [
                  {
                    key: "registered",
                    term: "Registro no fisco",
                    value: formatIsoDateTime(data.registeredAt),
                  },
                  ...(data.reason
                    ? [
                        {
                          key: "reason",
                          term: "Motivo declarado",
                          value: [data.reason.code, data.reason.text].filter(Boolean).join(" · "),
                        },
                      ]
                    : []),
                  ...(data.replacementKey
                    ? [
                        {
                          key: "replacement",
                          term: "NFS-e substituta",
                          value: <span className="ui-mono">{groupKey(data.replacementKey)}</span>,
                        },
                      ]
                    : []),
                ]
              : []),
          ];
  const paymentLinks = data.kind === "invoice" ? data.nt2026006?.gPgtoVinc : null;
  const card = (
    <Card title="Dados do documento">
      <div className="fiscal-stack">
        {data.kind === "summary" ? <SummaryOnly /> : null}
        <DescriptionList items={[...specific, ...common]} />
        {data.kind === "invoice" && data.purpose?.inconsistencies.length ? (
          <Callout tone="warning" role="status" title="Finalidade inconsistente" headingLevel={3}>
            {data.purpose.inconsistencies.map((rule) => (
              <p key={rule}>{inconsistencyMessages[rule]}</p>
            ))}
            <p className="fiscal-note">
              Os códigos aparecem como foram declarados, e a situação fiscal não muda. Referência:{" "}
              {plural(data.purpose.inconsistencies.length, "regra", "regras")}{" "}
              {data.purpose.inconsistencies.join(", ")} da NT 2025.002.
            </p>
          </Callout>
        ) : null}
        {detail.fiscalSituation?.conflicts.length ? (
          <Callout tone="warning" role="status" title="Conflitos preservados" headingLevel={3}>
            <ul>
              {detail.fiscalSituation.conflicts.map((value) => (
                <li key={value}>{value}</li>
              ))}
            </ul>
          </Callout>
        ) : null}
        {/* Null: not consulted, or the projection is not ready; the header already says which. */}
        {detail.fiscalSituation ? (
          <Disclosure summary="Evidências da situação fiscal">
            <CodeBlock label="Evidências da situação fiscal">
              {JSON.stringify(detail.fiscalSituation, null, 2)}
            </CodeBlock>
          </Disclosure>
        ) : null}
      </div>
    </Card>
  );
  const payment = data.kind === "invoice" ? data.payment : null;
  return payment || paymentLinks ? (
    <div className="fiscal-stack">
      {card}
      {payment ? <Payments payment={payment} /> : null}
      {paymentLinks ? <PaymentLinks links={paymentLinks} /> : null}
    </div>
  ) : (
    card
  );
}
type Paging = { cursor: PageCursor; setCursor: (cursor: PageCursor) => void };
/** The page outlives a refused read, so trying again answers the one the person asked for. */
function Items(props: { scope: Scope; detail: Detail }) {
  const [cursor, setCursor] = useState(firstPage);
  return (
    <ReadLimit>
      <ItemsPage {...props} cursor={cursor} setCursor={setCursor} />
    </ReadLimit>
  );
}
function ItemsPage({
  scope,
  detail,
  cursor,
  setCursor,
}: { scope: Scope; detail: Detail } & Paging) {
  const items = useContent(
    api.contentRead.documentItemsToken,
    api.documentContentNode.documentItemsRead,
    // Only an invoice has items to read: anything else would spend a read on nothing.
    detail.payload.kind === "invoice"
      ? {
          ...scope,
          documentId: detail.summary.id,
          versionId: detail.version.id,
          cursor: cursor.current,
          limit: 10,
        }
      : "skip",
  );
  if (detail.payload.kind !== "invoice")
    return (
      <Card title="Itens">
        {detail.payload.kind === "summary" ? (
          <SummaryOnly />
        ) : detail.payload.kind === "transport" || detail.payload.kind === "transport-event" ? (
          <p className="ui-help">
            O CT-e não tem itens: os valores da prestação e as NF-e transportadas estão em Dados.
          </p>
        ) : (
          <p className="ui-help">Este artefato não contém os itens de uma NF-e completa.</p>
        )}
      </Card>
    );
  return (
    <Card
      title="Itens"
      description="Valores e tributos declarados no XML, sem cálculo tributário pelo sistema."
    >
      {!items ? (
        <SkeletonBlock label="Carregando itens…" lines={4} />
      ) : (
        <div className="fiscal-stack">
          <ul className="fiscal-list">
            {items.page.map((item) => (
              <li key={item.item} className="fiscal-item">
                <h3 className="fiscal-item__title">
                  {item.item}. {item.description}
                </h3>
                <DescriptionList
                  className="fiscal-figures"
                  items={[
                    {
                      key: "codes",
                      term: "Código · NCM · CFOP",
                      value: (
                        <span className="ui-mono">
                          {item.code} · {item.ncm} · {item.cfop}
                        </span>
                      ),
                    },
                    ...gtinFields(item.gtin),
                    {
                      key: "quantity",
                      term: "Quantidade",
                      value: (
                        <span className="fiscal-num">
                          {formatDecimal(item.quantity)} {item.unit}
                        </span>
                      ),
                    },
                    {
                      key: "unit",
                      term: "Unitário",
                      value: <span className="fiscal-num">{formatBRLExact(item.unitPrice)}</span>,
                    },
                    {
                      key: "total",
                      term: "Total",
                      value: <span className="fiscal-num">{formatBRL(item.total)}</span>,
                    },
                    ...declaredValues([
                      [
                        "Valor líquido unitário (sem tributos)",
                        "vUnComLiq",
                        item.nt2026008?.vUnComLiq,
                        formatBRLExact,
                      ],
                      ["Valor líquido (sem tributos)", "vProdLiq", item.nt2026008?.vProdLiq],
                      ["Valor do ICMS previsto", "vICMSPrevisto", item.nt2026008?.vICMSPrevisto],
                    ]),
                  ]}
                />
                <Disclosure summary={`Campos e tributos declarados do item ${item.item}`}>
                  <CodeBlock label={`Campos e tributos declarados do item ${item.item}`}>
                    {JSON.stringify(item, null, 2)}
                  </CodeBlock>
                </Disclosure>
              </li>
            ))}
          </ul>
          <CursorPager
            label="Páginas de itens"
            cursor={cursor}
            nextCursor={items.nextCursor}
            onChange={setCursor}
          />
        </div>
      )}
    </Card>
  );
}
type VersionsProps = {
  scope: Scope;
  detail: Detail;
  events?: boolean;
  select: (id: string) => void;
};
function Versions(props: VersionsProps) {
  const [cursor, setCursor] = useState(firstPage),
    [kind, setKind] = useState("event");
  return (
    <ReadLimit>
      <VersionsPage {...props} {...{ cursor, setCursor, kind, setKind }} />
    </ReadLimit>
  );
}
function VersionsPage({
  scope,
  detail,
  events = false,
  select,
  cursor,
  setCursor,
  kind,
  setKind,
}: VersionsProps & Paging & { kind: string; setKind: (kind: string) => void }) {
  const versions = useContent(
    api.contentRead.documentVersionsToken,
    api.documentContentNode.documentVersionsRead,
    {
      ...scope,
      documentId: detail.summary.id,
      cursor: cursor.current,
      limit: 10,
      ...(events ? { kind } : {}),
    },
  );
  return (
    <Card title={events ? "Eventos" : "Arquivos e histórico"}>
      <div className="fiscal-stack">
        {events ? (
          <div className="fiscal-narrow-field">
            <FormField id="document-event-kind" label="Representação do evento">
              <Select
                id="document-event-kind"
                value={kind}
                onChange={(event) => {
                  setKind(event.target.value);
                  setCursor(firstPage);
                }}
              >
                <option value="event">Evento completo</option>
                {/* Event summaries come only from the NF-e distribution. */}
                {detail.model === "55" ? (
                  <option value="event-summary">Resumo de evento</option>
                ) : null}
              </Select>
            </FormField>
          </div>
        ) : null}
        {!versions ? (
          <SkeletonBlock label="Carregando documentos…" lines={3} />
        ) : (
          <>
            {versions.page.length ? (
              <ul className="fiscal-list">
                {versions.page.map(({ version, payload }) => {
                  const event =
                    payload.kind === "event" ||
                    payload.kind === "event-summary" ||
                    payload.kind === "transport-event" ||
                    payload.kind === "service-invoice-event"
                      ? payload
                      : null;
                  return (
                    <li key={version.id} className="fiscal-item">
                      <div className="fiscal-item__head">
                        <h3 className="fiscal-item__title">
                          {kindLabels[payload.kind]} · leitura {version.processorVersion}
                        </h3>
                        <Button size="sm" onClick={() => select(version.id)}>
                          {"Consultar esta versão "}
                          <span className="ui-visually-hidden">
                            de {kindLabels[payload.kind]}, {event ? `${eventText(event)}, ` : null}
                            {version.processorVersion}, publicada em{" "}
                            {formatDateTime(version.publishedAt)}
                          </span>
                        </Button>
                      </div>
                      <DescriptionList
                        items={[
                          {
                            key: "published",
                            term: "Publicado em",
                            value: formatDateTime(version.publishedAt),
                          },
                          {
                            key: "code",
                            term: "Resultado",
                            value: codeValue(
                              { code: version.code, label: versionResults[version.code] ?? null },
                              "Resultado sem descrição",
                            ),
                          },
                          {
                            key: "sha",
                            term: "SHA-256",
                            value: <code className="ui-mono">{version.sha256}</code>,
                          },
                        ]}
                      />
                      {event ? (
                        <p>
                          {eventText(event)}, em {formatIsoDateTime(event.occurredAt)}.
                        </p>
                      ) : null}
                      {!events ? (
                        <Original
                          scope={scope}
                          artifactId={version.artifactId}
                          available={version.originalAvailable}
                          kind={payload.kind}
                          source={version.source}
                        />
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="ui-help">Nenhum registro nesta página.</p>
            )}
            <CursorPager
              label={events ? "Páginas de eventos" : "Páginas do histórico"}
              cursor={cursor}
              nextCursor={versions.nextCursor}
              onChange={setCursor}
            />
          </>
        )}
      </div>
    </Card>
  );
}
/**
 * DANFE of the current NF-e (#402), through the same one-minute ticket as the original. The
 * first download renders the PDF on the server, which can take a few seconds.
 */
function Danfe({
  scope,
  documentId,
  fiscalKey,
}: {
  scope: Scope;
  documentId: string;
  fiscalKey: string;
}) {
  const ticket = useMutation(api.documentDownloads.danfeTicket);
  const download = useTicketDownload();
  const start = () =>
    void download.start(() => ticket({ ...scope, documentId }), {
      name: `danfe-${fiscalKey}.pdf`,
      label: "DANFE",
      conflict:
        "Não há DANFE para esta nota: o gerador não aceitou o XML, ou ela tem mais eventos do que o DANFE comporta. O XML original continua disponível em “Arquivos e histórico”.",
    });
  return (
    <div className="fiscal-action">
      {/* The document's main action: the other ones archive or maintain it (#647). */}
      <Button variant="primary" icon="download" disabled={download.busy} onClick={start}>
        Baixar DANFE (PDF)
      </Button>
      <DownloadFeedback state={download.state} onRetry={start} />
    </div>
  );
}
