import { useEffect, useRef, useState, type ReactNode } from "react";
import type { FunctionReturnType } from "convex/server";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { api } from "../../../../platform/convex/_generated/api";
import {
  FAILED_NO_OUTCOME,
  operationLabels,
} from "../../../../platform/convex/lib/operationLabels";
import { formatIsoDateTime } from "../../../../packages/fiscal-core/src/display";
import { useQuery } from "../lib/convex-query";
import { errorCode } from "../lib/errors";
import { ErrorBoundary } from "../lib/route-errors";
import { formatBRL, formatCnpj, formatDateTime, formatIsoDate, groupKey } from "../lib/format";
import { CopyButton, SupportLink, useListPosition } from "../lib/product-components";
import { scopeSearch } from "../lib/page-queries";
import { focusLost, pageHeading, useRecordTitle } from "../lib/screen";
import {
  CompanyContext,
  DemonstrationNotice,
  useCompanyChoice,
  type CompanyChoice,
  type ConsoleCompany,
} from "../companies/company-context";
import type { Organization } from "../organizations/organizations";
import { Button } from "../ui/button";
import { DataTable, type Column } from "../ui/data-table";
import { FormField, Select } from "../ui/form";
import { Icon } from "../ui/icons";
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
import { CursorPager, firstPage, type PageCursor } from "../ui/pagination";
import { NfeArtifactDownload } from "./nfe-artifact-download";
import { nfeCodeLabel, refusalReasons } from "./nfe-codes";
import {
  NfeCancellationCard,
  NfeVoidingCard,
  NfeVoidings,
  heldNotice,
  NFE_VOIDINGS_PAGE_SIZE,
  rejectionLabel,
} from "./nfe-events";
import { NfeLogoCard, NfeNumbering, NfeProfileCard, type NfeScope } from "./nfe-profile";
import { Rejections } from "./rejections";
import { formatBytes } from "../billing/usage-format";
import { nfeIssuanceStatus } from "./nfe-issuance-status";

export type NfeIssuanceSearch = {
  company?: string;
  issuance?: string;
  state?: string;
  /** Only the held ones in the list of voidings (#1281). */
  voidings?: "held";
};
type View = FunctionReturnType<typeof api.nfeIssuanceConsole.detail>;
type State = View["state"];

const FILTER = "nfe-issuance-filter-state";
/** Rows per page of the list; the server accepts up to 50. */
export const NFE_ISSUANCES_PAGE_SIZE = 20;

/** The issuances whose cancellation waits for a person's decision (#1307): no state of theirs. */
const HELD = "cancellation_held";
type Filter = State | typeof HELD;
/** The filters of the list, by what the URL and the server call them. */
const filterLabels: Record<Filter, string> = {
  processing: "Processando",
  authorized: "Autorizada",
  rejected: "Rejeitada",
  denied: "Denegada",
  cancelled: "Cancelada",
  voided: "Inutilizada",
  [HELD]: "Com cancelamento retido",
};

export { nfeIssuanceStatus };

function StatusLabel({ view }: { view: Parameters<typeof nfeIssuanceStatus>[0] }) {
  const status = nfeIssuanceStatus(view);
  return <StatusBadge tone={status.tone}>{status.label}</StatusBadge>;
}

const artifactLabels: Record<View["artifacts"][number]["kind"], string> = {
  nfe: "NF-e assinada (enviada ao autorizador)",
  "nfe-proc": "nfeProc (NF-e com o protocolo do autorizador)",
  "cancel-event": "Evento de cancelamento assinado (enviado ao autorizador)",
  "cancel-proc": "procEventoNFe (cancelamento com o registro do autorizador)",
  "void-request": "Pedido de inutilização assinado (enviado ao autorizador)",
  "void-proc": "ProcInutNFe (inutilização com a homologação do autorizador)",
};
/**
 * The cancellation request ("Pedido N" on its card) of an XML whose kind repeats: each request
 * after a rejection preserves its own signed event. Null when the kind already tells it apart.
 */
function artifactRequest(view: View, artifact: View["artifacts"][number]) {
  if (view.artifacts.filter((other) => other.kind === artifact.kind).length < 2) return null;
  return view.cancellations.find((item) => item.id === artifact.cancellationId)?.sequence ?? null;
}
const nfeLabel = (row: Pick<View, "series" | "number">) =>
  `NF-e série ${row.series} nº ${row.number}`;
/** A known filter of the URL, or none: an unknown one is no filter. */
export const stateFrom = (value: string | undefined): Filter | "" =>
  value && Object.hasOwn(filterLabels, value) ? (value as Filter) : "";

/**
 * The console of the NF-e 55 issuance (ADR 0016): the company's profile, its sandbox numbering
 * and the issuances of every project. No issuing form here: the API and the SDK issue. The
 * cancellation and the voiding (#595) are asked here too, as by the API. The route opens it only in
 * the Sandbox (`SandboxOnly`).
 */
export function NfeIssuances({ org, contextKey }: { org: Organization; contextKey: string }) {
  const search = useSearch({ strict: false }) as NfeIssuanceSearch,
    navigate = useNavigate();
  const change = (value: NfeIssuanceSearch, options: { resetScroll?: boolean } = {}) =>
    void navigate({
      to: "/app/$organizationSlug/nfe-issuances",
      params: { organizationSlug: org.slug },
      search: value,
      ...options,
    });
  const detail = !!search.issuance;
  const choice = useCompanyChoice(org, contextKey, search.company ?? "", { issuer: true });
  return (
    <Page>
      {detail ? null : (
        <PageHeader
          eyebrow="Emissões / Sandbox"
          title="Emissões NF-e"
          description="Acompanhe as NF-e modelo 55 que seu sistema pede pela API e configure o perfil de emissão da empresa."
        />
      )}
      <CompanyContext
        org={org}
        contextKey={contextKey}
        selected={search.company ?? ""}
        onSelect={(company) => change({ company })}
        id="nfe-issuances-company"
        label="Empresa emitente"
        picker={!detail}
        choice={choice}
      >
        {(company, scope) => (
          <NfeIssuanceWork
            key={`${contextKey}:${company.id}`}
            org={org}
            company={company}
            onlyDeclared={choice.onlyDeclared}
            scope={{ organizationId: scope.organizationId, companyId: scope.companyId }}
            search={search}
            change={change}
          />
        )}
      </CompanyContext>
    </Page>
  );
}

/** Says, before anything else, what this screen is and is not (ADR 0016, §7). */
export function SandboxNotice() {
  return (
    <div role="note">
      <Callout tone="warning" title="Só sandbox, sem validade fiscal">
        <p>
          A NF-e desta versão é emitida apenas no sandbox, por um autorizador simulado. Só uma
          empresa habilitada pela Freecorps vai à homologação da SEFAZ (tpAmb 2). Nos dois casos as
          notas não têm validade fiscal. Produção não emite NF-e nesta versão.
        </p>
        <p>
          Seu sistema emite pela API ou pelo SDK, com{" "}
          <code className="ui-mono">POST /v1/nfe-issuances</code> e uma chave com o escopo{" "}
          <code className="ui-mono">nfe:issue</code>. Esta tela acompanha as emissões e pede
          cancelamento e inutilização; ela não emite.
        </p>
      </Callout>
    </div>
  );
}

function Boundary({
  children,
  resetKey,
  onBack,
}: {
  children: ReactNode;
  resetKey: string;
  onBack?: () => void;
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
            title={missing ? "Emissão indisponível" : "Não foi possível carregar as emissões NF-e"}
            actions={onBack ? <Button onClick={onBack}>Voltar à lista</Button> : undefined}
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

export function NfeIssuanceWork({
  org,
  company,
  onlyDeclared = null,
  scope,
  search,
  change,
}: {
  org: Organization;
  company: Pick<ConsoleCompany, "name" | "kind" | "canManage" | "archived">;
  onlyDeclared?: CompanyChoice["onlyDeclared"];
  scope: NfeScope;
  search: NfeIssuanceSearch;
  change: (search: NfeIssuanceSearch, options?: { resetScroll?: boolean }) => void;
}) {
  const state = stateFrom(search.state);
  const heldOnly = search.voidings === "held";
  const heldSearch = heldOnly ? { voidings: "held" as const } : {};
  const kept = { ...(state ? { state } : {}), ...heldSearch };
  const detail = !!search.issuance;
  // The list stays mounted (hidden) under an open issuance, so its page, filter and scroll are
  // there when the person comes back, as in the NFS-e and in Documentos. Another company remounts
  // it (`key`), and another filter starts at the first page.
  const list = useListPosition(!detail);
  const filter = (next: Filter | "") =>
    change(
      { company: scope.companyId, ...(next ? { state: next } : {}), ...heldSearch },
      { resetScroll: false },
    );
  const back = () => filter(state);
  // Closing an issuance gives the focus back to its row, or to the page's title when the row is
  // not on the page shown (#657).
  const listRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const shown = useRef(search.issuance);
  useEffect(() => {
    const closed = shown.current;
    shown.current = search.issuance;
    if (!closed || search.issuance || !focusLost()) return;
    const row = listRef.current?.querySelector<HTMLElement>(
      `[data-nfe-issuance-row="${CSS.escape(closed)}"]`,
    );
    (row ?? pageHeading())?.focus({ preventScroll: true });
  }, [search.issuance]);
  const [heldRequest, setHeldRequest] = useState(0);
  const showHeld = () => {
    setHeldRequest((n) => n + 1);
    change({ company: scope.companyId, ...kept, voidings: "held" }, { resetScroll: false });
  };
  // Read when it is called: a request sent from the list may be accepted with an issuance already
  // open over it, which stays open.
  const latest = useRef(search);
  useEffect(() => {
    latest.current = search;
  }, [search]);
  const showAll = () => {
    const { voidings: _held, ...rest } = latest.current;
    change(rest, { resetScroll: false });
  };
  const demonstration = company.kind === "demonstration";
  // Owner or admin; the server checks it again on every change.
  const manage = company.canManage,
    archived = company.archived;
  const profile = useQuery(api.nfeIssuanceConsole.profile, scope);
  const resetKey = JSON.stringify(search);
  const setup = (
    <>
      <NfeProfileCard
        scope={scope}
        manage={manage}
        demonstration={demonstration}
        archived={archived}
      />
      <NfeLogoCard
        scope={scope}
        manage={manage}
        demonstration={demonstration}
        archived={archived}
      />
      <NfeNumbering
        scope={scope}
        manage={manage}
        demonstration={demonstration}
        archived={archived}
      />
    </>
  );
  // Without a profile the API refuses every issuance: the setup comes first then, and stays there
  // once saved, or the card would leave with its confirmation and the focus (#1256).
  const [setupFirst, setSetupFirst] = useState(false);
  if (profile === null && !setupFirst) setSetupFirst(true);
  return (
    <>
      {search.issuance ? (
        <>
          <nav className="fiscal-back" aria-label="Voltar">
            <Button ref={backRef} variant="link" icon="arrowLeft" onClick={back}>
              Voltar à lista de emissões NF-e
            </Button>
          </nav>
          <Boundary resetKey={resetKey} onBack={back}>
            <NfeIssuanceDetail
              key={search.issuance}
              org={org}
              scope={scope}
              issuanceId={search.issuance}
              companyName={company.name}
              showHeld={showHeld}
            />
          </Boundary>
        </>
      ) : null}
      {list.mounted ? (
        <div hidden={detail} ref={listRef}>
          <div className="fiscal-stack fiscal-stack--loose">
            <SandboxNotice />
            {demonstration ? (
              <DemonstrationNotice
                document="NF-e"
                onlyDeclared={onlyDeclared}
                onSelect={(company) => change({ company })}
              />
            ) : null}
            {setupFirst ? setup : null}
            <Boundary resetKey={resetKey}>
              <NfeIssuanceList
                scope={scope}
                state={state}
                setState={filter}
                showHeldVoidings={showHeld}
                open={(issuance) => {
                  list.leave();
                  change({ company: scope.companyId, issuance, ...kept });
                }}
              />
            </Boundary>
            {profile === null ? null : (
              <Boundary resetKey={resetKey}>
                <NfeVoidings
                  org={org}
                  scope={scope}
                  demonstration={demonstration}
                  held={heldOnly}
                  heldRequest={heldRequest}
                  showAll={showAll}
                  hidden={detail}
                  onInterrupted={() => backRef.current?.focus({ preventScroll: true })}
                />
              </Boundary>
            )}
            {setupFirst ? null : setup}
          </div>
        </div>
      ) : null}
    </>
  );
}

function NfeIssuanceList({
  scope,
  state,
  setState,
  showHeldVoidings,
  open,
}: {
  scope: NfeScope;
  state: Filter | "";
  setState: (state: Filter | "") => void;
  showHeldVoidings: () => void;
  open: (id: string) => void;
}) {
  // The filter lives in the URL; the page in memory, so a new filter starts at the first one. The
  // list is not remounted for that: the focus stays in the filter.
  const [cursor, setCursor] = useState<PageCursor>(firstPage);
  const [listed, setListed] = useState(state);
  if (listed !== state) {
    setListed(state);
    setCursor(firstPage);
  }
  const page = useQuery(api.nfeIssuanceConsole.list, {
    ...scope,
    cursor: cursor.current,
    limit: NFE_ISSUANCES_PAGE_SIZE,
    ...(state ? { state } : {}),
  });
  // However old the invoice is, and its row says only "Autorizada" (#1307).
  const held = useQuery(api.nfeIssuanceConsole.list, {
    ...scope,
    cursor: null,
    limit: NFE_ISSUANCES_PAGE_SIZE,
    state: HELD,
  });
  const heldVoidings = useQuery(api.nfeIssuanceConsole.voidings, {
    ...scope,
    cursor: null,
    limit: NFE_VOIDINGS_PAGE_SIZE,
    held: true,
  });
  type Row = NonNullable<typeof page>["page"][number];
  const columns: Array<Column<Row>> = [
    {
      key: "nfe",
      header: "NF-e",
      primary: true,
      cell: (row) => (
        <Button
          variant="link"
          className="fiscal-row-link"
          data-nfe-issuance-row={row.id}
          onClick={() => open(row.id)}
        >
          {nfeLabel(row)}
        </Button>
      ),
    },
    {
      key: "recipient",
      header: "Destinatário",
      cell: (row) => (
        <>
          <span className="fiscal-wrap">{row.recipient.name}</span>
          <span className="fiscal-note ui-mono">{formatCnpj(row.recipient.cnpj)}</span>
        </>
      ),
    },
    {
      key: "issued",
      header: "Emissão",
      cell: (row) => <span className="ui-mono fiscal-num">{formatIsoDate(row.issuedAt)}</span>,
    },
    {
      key: "state",
      header: "Situação",
      cell: (row) => (
        <>
          <StatusLabel view={row} />
          {row.rejections[0]?.code ? (
            <span className="fiscal-note ui-mono">{row.rejections[0].code}</span>
          ) : null}
        </>
      ),
    },
    {
      key: "amount",
      header: "Valor",
      align: "end",
      cell: (row) => <span className="fiscal-num">{formatBRL(row.invoiceAmount)}</span>,
    },
  ];
  return (
    <>
      {heldNotice(
        held,
        ["cancelamento retido", "cancelamentos retidos"],
        "A NF-e não aceita outro pedido de cancelamento",
        (only) => {
          // The hold ends in the invoice's detail.
          if (only) return open(only);
          setState(HELD);
          // From a later page, which the decisions may have emptied, too.
          setCursor(firstPage);
          document.getElementById(FILTER)?.focus();
        },
      )}
      {heldNotice(
        heldVoidings,
        ["inutilização retida", "inutilizações retidas"],
        "A numeração fica presa e não aceita outro pedido",
        showHeldVoidings,
      )}
      <Card label="Filtro de emissões NF-e">
        <form
          className="fiscal-filters fiscal-filters--issuances"
          aria-label="Filtrar emissões NF-e"
          onSubmit={(event) => event.preventDefault()}
        >
          <FormField id={FILTER} label="Situação">
            <Select id={FILTER} value={state} onChange={(e) => setState(stateFrom(e.target.value))}>
              <option value="">Todas</option>
              {Object.entries(filterLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </FormField>
        </form>
      </Card>
      {page === undefined ? (
        <SkeletonBlock label="Carregando emissões NF-e…" />
      ) : !page.page.length ? (
        <Card>
          <EmptyState
            icon={state ? "search" : "receipt"}
            title={
              cursor.previous.length
                ? "Nenhuma emissão nesta página"
                : state
                  ? `Nenhuma emissão ${filterLabels[state].toLocaleLowerCase("pt-BR")}`
                  : "Nenhuma NF-e emitida por esta empresa"
            }
            description={
              state
                ? "Escolha outra situação, ou Todas, para ver as demais emissões."
                : "Cada pedido do seu sistema aparece aqui assim que a API o aceita, com série e número reservados e a situação atualizada sozinha."
            }
          />
        </Card>
      ) : (
        <div className="fiscal-doc-table">
          <DataTable
            label="Emissões NF-e"
            columns={columns}
            rows={page.page}
            rowKey={(row) => row.id}
          />
        </div>
      )}
      {page ? (
        <CursorPager
          label="Páginas de emissões NF-e"
          cursor={cursor}
          nextCursor={page.nextCursor}
          onChange={setCursor}
        />
      ) : null}
    </>
  );
}

export function NfeIssuanceDetail({
  org,
  scope,
  issuanceId,
  companyName,
  showHeld,
}: {
  org: Organization;
  scope: NfeScope;
  issuanceId: string;
  companyName?: string;
  showHeld: () => void;
}) {
  const view = useQuery(api.nfeIssuanceConsole.detail, { ...scope, issuanceId });
  const ticket = useMutation(api.nfeIssuanceConsole.artifactTicket);
  useRecordTitle(view ? nfeLabel(view) : null);
  if (view === undefined) return <SkeletonBlock label="Carregando a emissão NF-e…" lines={4} />;
  const status = nfeIssuanceStatus(view);
  const processing = view.state === "processing";
  const protocol = view.protocol;
  const situation = [
    {
      term: "Estado",
      value: (
        <span className="fiscal-situation" aria-live="polite">
          <StatusLabel view={view} />
          <span className="fiscal-note">{status.note}</span>
        </span>
      ),
    },
    ...(view.rejections.length || (view.code && !processing)
      ? [
          {
            term: view.state === "denied" ? "Motivo da denegação" : "Motivo",
            value: (
              <>
                {view.code ? (
                  <span className="fiscal-note">{rejectionLabel(view.code)}</span>
                ) : null}
                <Rejections items={refusalReasons(view.rejections)} />
              </>
            ),
          },
        ]
      : []),
    ...(view.recoveredByConsult
      ? [
          {
            term: "Recuperada pela consulta",
            value:
              "Sim: o envio não trouxe o desfecho, que a plataforma encontrou ao consultar o autorizador.",
          },
        ]
      : []),
    {
      term: "Autorizador",
      value:
        view.transport === "sefaz-homologacao"
          ? "Homologação da SEFAZ (tpAmb 2), sem validade fiscal"
          : "Simulado do sandbox, sem validade fiscal",
    },
    {
      term: "Operação",
      value: (
        <span className="fiscal-key">
          <span>
            {processing && view.operationState === "failed"
              ? FAILED_NO_OUTCOME
              : (operationLabels[view.operationState as keyof typeof operationLabels]?.label ??
                "Situação não reconhecida")}
          </span>
          {processing && view.code ? (
            <span className="fiscal-note">{nfeCodeLabel(view.code)}</span>
          ) : null}
          <code>{view.operationId}</code>
          <CopyButton value={view.operationId} label="Copiar referência" />
          <SupportLink org={org} reference={view.operationId} />
        </span>
      ),
    },
  ];
  const identity = [
    { term: "Série", value: <span className="ui-mono">{view.series}</span> },
    { term: "Número", value: <span className="ui-mono">{view.number}</span> },
    {
      term: "Emitida em",
      value: <span className="ui-mono">{formatIsoDateTime(view.issuedAt)}</span>,
    },
    {
      term: "Chave de acesso",
      value: view.accessKey ? (
        <span className="fiscal-key">
          <code>{groupKey(view.accessKey)}</code>
          <CopyButton value={view.accessKey} label="Copiar chave de acesso" />
        </span>
      ) : (
        "—"
      ),
    },
    {
      term: "Destinatário",
      value: (
        <>
          {view.recipient.name}{" "}
          <span className="fiscal-note ui-mono">{formatCnpj(view.recipient.cnpj)}</span>
        </>
      ),
    },
    {
      term: "Valor da nota",
      value: <span className="fiscal-num">{formatBRL(view.invoiceAmount)}</span>,
    },
    { term: "Pedida em", value: formatDateTime(view.createdAt) },
  ];
  const protocolItems = protocol
    ? [
        { term: "cStat", value: <span className="ui-mono">{protocol.status}</span> },
        { term: "Motivo", value: protocol.reason ?? "—" },
        {
          term: "Protocolo (nProt)",
          value: <span className="ui-mono">{protocol.number ?? "—"}</span>,
        },
        {
          term: "Recebimento",
          value: protocol.receivedAt ? (
            <span className="ui-mono">{formatIsoDateTime(protocol.receivedAt)}</span>
          ) : (
            "—"
          ),
        },
      ]
    : null;
  return (
    <article className="fiscal-stack fiscal-stack--loose">
      <PageHeader
        eyebrow={`Emissões NF-e · Sandbox${companyName ? ` · ${companyName}` : ""}`}
        title={nfeLabel(view)}
        description={
          <span className="fiscal-meta">
            <StatusLabel view={view} />
          </span>
        }
      />
      <Card title="Situação">
        <DescriptionList items={situation} />
      </Card>
      <Card title="Identificação">
        <DescriptionList items={identity} />
      </Card>
      <NfeCancellationCard org={org} scope={scope} view={view} />
      <NfeVoidingCard org={org} scope={scope} view={view} showHeld={showHeld} />
      <Card title="Protocolo do autorizador">
        {protocolItems ? (
          <DescriptionList items={protocolItems} />
        ) : (
          <p className="ui-help">
            {processing
              ? "Sem protocolo: o autorizador ainda não respondeu."
              : "Esta emissão não tem protocolo registrado."}
          </p>
        )}
      </Card>
      <Card title="XML preservados">
        <div className="ui-stack">
          {view.artifacts.length ? (
            <ul className="company-rows company-rows--inset">
              {view.artifacts.map((artifact) => {
                const request = artifactRequest(view, artifact);
                const title = `${artifactLabels[artifact.kind]}${request ? `, pedido ${request}` : ""}`;
                const file = `${artifact.kind}-${view.series}-${view.number}`;
                return (
                  <li key={artifact.id} className="fiscal-artifact">
                    <div className="fiscal-artifact__text">
                      <p className="company-row__title">{title}</p>
                      <p className="company-row__meta">
                        {formatDateTime(artifact.createdAt)} · {formatBytes(artifact.size)}
                      </p>
                      <p className="company-row__meta ui-mono">SHA-256 {artifact.sha256}</p>
                    </div>
                    <NfeArtifactDownload
                      ticket={() =>
                        ticket({ ...scope, issuanceId: view.id, artifactId: artifact.id })
                      }
                      title={title}
                      name={`${file}${request ? `-pedido-${request}` : ""}.xml`}
                    />
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="ui-help">
              {processing ? "Nenhum XML preservado ainda." : "Esta emissão não preservou XML."}
            </p>
          )}
          {view.historyTruncated && (
            <p className="ui-help">
              A emissão tem mais pedidos de cancelamento do que esta tela lista. Os mais recentes
              estão aqui; os mais antigos seguem guardados.
            </p>
          )}
          {view.documentId ? (
            <p>
              <Link
                className="ui-link ui-link--action"
                to="/app/$organizationSlug/documents"
                params={{ organizationSlug: org.slug }}
                search={scopeSearch(view, { document: view.documentId })}
              >
                <Icon name="document" /> Abrir o documento publicado em Documentos
              </Link>
            </p>
          ) : view.state === "authorized" ? (
            <p className="ui-help">A NF-e autorizada está sendo publicada em Documentos.</p>
          ) : null}
        </div>
      </Card>
    </article>
  );
}
