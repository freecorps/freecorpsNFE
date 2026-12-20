import { useState, type ReactNode } from "react";
import { ConvexError } from "convex/values";
import type { FunctionReturnType } from "convex/server";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { api } from "../../../../platform/convex/_generated/api";
import { formatIsoDateTime } from "../../../../packages/fiscal-core/src/display";
import { useQuery } from "../lib/convex-query";
import { ErrorBoundary } from "../lib/route-errors";
import { formatBRL, formatCnpj, formatDateTime, formatIsoDate, groupKey } from "../lib/format";
import { CopyButton } from "../lib/product-components";
import {
  CompanyContext,
  useCompanyChoice,
  type ConsoleCompany,
} from "../companies/company-context";
import { codeLabel } from "../operations/operation-codes";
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
import { NfeCancellationCard, NfeVoidingCard, NfeVoidings, rejectionLabel } from "./nfe-events";
import { NfeNumbering, NfeProfileCard, type NfeScope } from "./nfe-profile";

export type NfeIssuanceSearch = { company?: string; issuance?: string; state?: string };
type View = FunctionReturnType<typeof api.nfeIssuanceConsole.detail>;
type State = View["state"];

/** Rows per page of the list; the server accepts up to 50. */
export const NFE_ISSUANCES_PAGE_SIZE = 20;

export const nfeStateLabels: Record<State, string> = {
  processing: "Processando",
  authorized: "Autorizada",
  rejected: "Rejeitada",
  denied: "Denegada",
  cancelled: "Cancelada",
  voided: "Inutilizada",
};

type Tone = "success" | "warning" | "danger" | "neutral";
/**
 * The state shown to the person. "Autorizada" only once the simulated authority's answer was
 * persisted; while the operation runs, the label says what is pending, never success.
 */
export function nfeIssuanceStatus(
  view: Pick<View, "state" | "operationState"> & Partial<Pick<View, "transport">>,
): {
  label: string;
  tone: Tone;
  note: string;
} {
  switch (view.state) {
    case "authorized":
      return {
        label: "Autorizada",
        tone: "success",
        note:
          view.transport === "sefaz-homologacao"
            ? "Autorizada pela homologação da SEFAZ (tpAmb 2). Sem validade fiscal."
            : "Autorizada pelo autorizador simulado do sandbox. Sem validade fiscal.",
      };
    case "rejected":
      return {
        label: "Rejeitada",
        tone: "danger",
        note: "Série e número ficam consumidos. A correção sai em um novo pedido, com outro número.",
      };
    case "denied":
      return {
        label: "Denegada",
        tone: "danger",
        note: "O autorizador denegou o uso da NF-e. O número fica consumido e o XML da denegação é preservado.",
      };
    case "cancelled":
      return {
        label: "Cancelada",
        tone: "danger",
        note:
          view.transport === "sefaz-homologacao"
            ? "Evento de cancelamento registrado pela homologação da SEFAZ (tpAmb 2). Sem validade fiscal."
            : "Evento de cancelamento registrado pelo autorizador simulado. Sem validade fiscal.",
      };
    case "voided":
      return {
        label: "Inutilizada",
        tone: "neutral",
        note:
          view.transport === "sefaz-homologacao"
            ? "A emissão foi rejeitada e o número foi inutilizado pela homologação da SEFAZ (tpAmb 2)."
            : "A emissão foi rejeitada e o número foi inutilizado pelo autorizador simulado.",
      };
    case "processing":
      break;
  }
  switch (view.operationState) {
    case "queued":
      return {
        label: "Processando · na fila",
        tone: "neutral",
        note: "Pedido aceito, série e número reservados. A transmissão começa em seguida.",
      };
    case "running":
      return {
        label: "Processando · transmitindo",
        tone: "neutral",
        note: "A NF-e está sendo montada, assinada ou enviada. Aguardando a resposta do autorizador.",
      };
    case "retry_wait":
      return {
        label: "Processando · nova tentativa",
        tone: "warning",
        note: "O envio não terminou e será repetido automaticamente.",
      };
    case "reconciling":
      return {
        label: "Processando · em reconciliação",
        tone: "warning",
        note: "A resposta do autorizador não chegou. A plataforma consulta a NF-e antes de qualquer reenvio; não emita de novo.",
      };
    case "paused":
      return {
        label: "Processando · pausada",
        tone: "danger",
        note: "As tentativas foram suspensas. Um administrador pode retomar em Operação e suporte; a retomada consulta antes de reenviar.",
      };
    case "failed":
      return {
        label: "Processando · sem desfecho",
        tone: "danger",
        note: "A operação terminou sem resposta registrada do autorizador. Procure o suporte antes de emitir de novo.",
      };
    default:
      return {
        label: "Processando",
        tone: "neutral",
        note: "Pedido aceito. Aguardando a resposta do autorizador.",
      };
  }
}
function StatusLabel({ view }: { view: Pick<View, "state" | "operationState"> }) {
  const status = nfeIssuanceStatus(view);
  return <StatusBadge tone={status.tone}>{status.label}</StatusBadge>;
}

const operationLabels: Record<string, string> = {
  queued: "Na fila",
  running: "Em execução",
  retry_wait: "Aguardando nova tentativa",
  reconciling: "Em reconciliação",
  paused: "Pausada",
  failed: "Falhou",
  succeeded: "Concluída",
  cancelled: "Cancelada",
};
const artifactLabels: Record<View["artifacts"][number]["kind"], string> = {
  nfe: "NF-e assinada (enviada ao autorizador)",
  "nfe-proc": "nfeProc (NF-e com o protocolo do autorizador)",
  "cancel-event": "Evento de cancelamento assinado (enviado ao autorizador)",
  "cancel-proc": "procEventoNFe (cancelamento com o registro do autorizador)",
  "void-request": "Pedido de inutilização assinado (enviado ao autorizador)",
  "void-proc": "ProcInutNFe (inutilização com a homologação do autorizador)",
};
const nfeLabel = (row: Pick<View, "series" | "number">) =>
  `NF-e série ${row.series} nº ${row.number}`;
/** A known state of the URL, or none: an unknown one is no filter. */
export const stateFrom = (value: string | undefined): State | "" =>
  value && Object.hasOwn(nfeStateLabels, value) ? (value as State) : "";

/**
 * The console of the NF-e 55 issuance (ADR 0016): the company's profile, its sandbox numbering
 * and the issuances of every project. No issuing form here: the API and the SDK issue. The
 * cancellation and the voiding (#595) are asked here too, as by the API.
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
  const choice = useCompanyChoice(org, contextKey, search.company ?? "");
  return (
    <Page>
      {detail ? null : (
        <PageHeader
          eyebrow="Emissões / Sandbox"
          title="Emissão de NF-e"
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
        const data: unknown = error instanceof ConvexError ? error.data : null;
        const missing =
          !!data && typeof data === "object" && "code" in data && data.code === "NOT_FOUND";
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
  scope,
  search,
  change,
}: {
  org: Organization;
  company: Pick<ConsoleCompany, "name" | "kind" | "canManage">;
  scope: NfeScope;
  search: NfeIssuanceSearch;
  change: (search: NfeIssuanceSearch, options?: { resetScroll?: boolean }) => void;
}) {
  const state = stateFrom(search.state);
  const kept = state ? { state } : {};
  const back = () => change({ company: scope.companyId, ...kept });
  const demonstration = company.kind === "demonstration";
  // Owner or admin; the server checks it again on every change.
  const manage = company.canManage;
  const profile = useQuery(api.nfeIssuanceConsole.profile, scope);
  const resetKey = JSON.stringify(search);
  if (search.issuance)
    return (
      <>
        <nav className="fiscal-back" aria-label="Voltar">
          <Button variant="link" icon="arrowLeft" onClick={back}>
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
          />
        </Boundary>
      </>
    );
  const setup = (
    <>
      <NfeProfileCard scope={scope} manage={manage} demonstration={demonstration} />
      <NfeNumbering scope={scope} manage={manage} demonstration={demonstration} />
    </>
  );
  // Without a profile the API refuses every issuance: the setup comes first then.
  const setupFirst = profile === null;
  return (
    <div className="fiscal-stack fiscal-stack--loose">
      <SandboxNotice />
      {demonstration ? (
        <div role="note">
          <Callout tone="warning">
            <p>A empresa de demonstração não emite NF-e. Escolha uma empresa declarada.</p>
          </Callout>
        </div>
      ) : null}
      {setupFirst ? setup : null}
      <Boundary resetKey={resetKey}>
        <NfeIssuanceList
          key={state}
          scope={scope}
          state={state}
          setState={(next) =>
            change(
              { company: scope.companyId, ...(next ? { state: next } : {}) },
              { resetScroll: false },
            )
          }
          open={(issuance) => change({ company: scope.companyId, issuance, ...kept })}
        />
      </Boundary>
      {setupFirst ? null : (
        <>
          <Boundary resetKey={resetKey}>
            <NfeVoidings org={org} scope={scope} demonstration={demonstration} />
          </Boundary>
          {setup}
        </>
      )}
    </div>
  );
}

function NfeIssuanceList({
  scope,
  state,
  setState,
  open,
}: {
  scope: NfeScope;
  state: State | "";
  setState: (state: State | "") => void;
  open: (id: string) => void;
}) {
  // The filter lives in the URL; the page in memory, so a new filter starts at the first one.
  const [cursor, setCursor] = useState<PageCursor>(firstPage);
  const page = useQuery(api.nfeIssuanceConsole.list, {
    ...scope,
    cursor: cursor.current,
    limit: NFE_ISSUANCES_PAGE_SIZE,
    ...(state ? { state } : {}),
  });
  type Row = NonNullable<typeof page>["page"][number];
  const columns: Array<Column<Row>> = [
    {
      key: "nfe",
      header: "NF-e",
      primary: true,
      cell: (row) => (
        <Button variant="link" className="fiscal-row-link" onClick={() => open(row.id)}>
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
      <Card label="Filtro de emissões NF-e">
        <form
          className="fiscal-filters fiscal-filters--issuances"
          aria-label="Filtrar emissões NF-e"
          onSubmit={(event) => event.preventDefault()}
        >
          <FormField id="nfe-issuance-filter-state" label="Situação">
            <Select
              id="nfe-issuance-filter-state"
              value={state}
              onChange={(e) => setState(stateFrom(e.target.value))}
            >
              <option value="">Todas</option>
              {Object.entries(nfeStateLabels).map(([value, label]) => (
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
              state
                ? `Nenhuma emissão ${nfeStateLabels[state].toLocaleLowerCase("pt-BR")}`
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

function Rejections({ items }: { items: View["rejections"] }) {
  return items.length ? (
    <ul className="fiscal-rejections">
      {items.map((item, index) => (
        <li key={index}>
          {item.code && <code className="ui-mono">{item.code}</code>} {item.message}
        </li>
      ))}
    </ul>
  ) : null;
}

export function NfeIssuanceDetail({
  org,
  scope,
  issuanceId,
  companyName,
}: {
  org: Organization;
  scope: NfeScope;
  issuanceId: string;
  companyName?: string;
}) {
  const view = useQuery(api.nfeIssuanceConsole.detail, { ...scope, issuanceId });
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
                <Rejections items={view.rejections} />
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
              "Sim: a resposta do envio não chegou, e a consulta ao autorizador encontrou o desfecho, sem reenviar a NF-e.",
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
          <span>{operationLabels[view.operationState] ?? view.operationState}</span>
          {processing && view.code ? (
            <span className="fiscal-note">{codeLabel(view.code)}</span>
          ) : null}
          <code>{view.operationId}</code>
          <CopyButton value={view.operationId} label="Copiar referência" />
          <Link
            className="ui-link"
            to="/app/$organizationSlug/operations"
            params={{ organizationSlug: org.slug }}
            search={{ ref: view.operationId }}
          >
            Abrir em Operação e suporte
          </Link>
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
      <NfeVoidingCard org={org} scope={scope} view={view} />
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
              {view.artifacts.map((artifact) => (
                <li key={artifact.id}>
                  <p className="company-row__title">{artifactLabels[artifact.kind]}</p>
                  <p className="company-row__meta">
                    {formatDateTime(artifact.createdAt)} · {artifact.size} bytes
                  </p>
                  <p className="company-row__meta ui-mono">SHA-256 {artifact.sha256}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="ui-help">
              {processing ? "Nenhum XML preservado ainda." : "Esta emissão não preservou XML."}
            </p>
          )}
          <p className="ui-help">
            O download dos XML é pela API:{" "}
            <code className="ui-mono">
              GET /v1/nfe-issuances/{"{id}"}/artifacts/{"{artifactId}"}
            </code>
            .
          </p>
          {view.documentId ? (
            <p>
              <Link
                className="ui-link"
                to="/app/$organizationSlug/documents"
                params={{ organizationSlug: org.slug }}
                search={{ company: scope.companyId, document: view.documentId, env: "sandbox" }}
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
