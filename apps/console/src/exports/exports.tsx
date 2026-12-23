import { useEffect, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { usePaginatedQuery, useQuery } from "../lib/convex-query";
import { environmentNames, type ProductEnvironment } from "../lib/deployment";
import { downloadParts } from "./download-parts";
import { Refused, downloadFailure, useNow } from "../lib/product-components";
import { useProductEnvironment } from "../lib/product-environment";
import { Link, useParams } from "@tanstack/react-router";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../platform/convex/_generated/api";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import type { Organization } from "../organizations/organizations";
import { modelLabels } from "../documents/document-labels";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/dialog";
import { Disclosure } from "../ui/disclosure";
import {
  Callout,
  Card,
  DescriptionList,
  EmptyState,
  Page,
  PageHeader,
  SkeletonBlock,
  StatusBadge,
  type Tone,
} from "../ui/layout";
import { EXPORTS_PAGE_SIZE, exportsListArgs } from "../lib/page-queries";
import {
  formatBRL,
  formatCnpj,
  formatCompetenceLong,
  formatDateTime,
  formatInteger,
  formatMoney,
  plural,
} from "../lib/format";
import { messageForError } from "../lib/errors";
import { More } from "../lib/load-more";
import { usageAudience, usageMessagesFor, type UsageAudience } from "../billing/usage-messages";

/**
 * Recusas do pedido de exportação (`createExport` em `platform/convex/exports.ts`). Dois pedidos
 * no mesmo minuto ou duas exportações em preparo respondem `RATE_LIMITED`: esperar um minuto
 * resolve o primeiro caso, e o segundo pede o fim de uma delas, na lista. Uma organização
 * encerrada só exporta enquanto a janela de exportação está aberta, e é ela que recusa aqui.
 */
const exportMessages: Record<string, string> = {
  RATE_LIMITED:
    "A organização chegou ao limite de exportações: duas por minuto e duas em preparo ao mesmo tempo. Aguarde um minuto, ou o fim de uma exportação em preparo na lista, e solicite de novo.",
  SCOPE_DENIED: "Seu acesso a esta empresa mudou. Recarregue a página para ver o acesso atual.",
  ENVIRONMENT_DENIED:
    "Este ambiente não tem dados para exportar nesta organização. Escolha outro ambiente no topo da página.",
};
/**
 * Só a exportação da organização inteira é de gestores; a de um documento ou das NFS-e de uma
 * competência, de quem lê a empresa.
 */
type Selection = "organization" | "document" | "nfse";
const selectionMessages: Record<Selection, Record<string, string>> = {
  organization: {
    ACCESS_DENIED: "Só proprietários e administradores exportam a organização inteira.",
    // Only this selection admits a closed organization while its export window is open.
    ORGANIZATION_CLOSED: "O prazo para exportar os dados desta organização encerrada terminou.",
  },
  document: {
    NOT_FOUND: "Documento indisponível ou seu acesso a ele mudou. Recarregue a página.",
  },
  nfse: {
    NOT_FOUND: "Empresa indisponível ou seu acesso a ela mudou. Recarregue a página.",
    SCOPE_DENIED:
      "Seu papel não lê as emissões desta empresa. Proprietários, administradores, operadores e leitores com acesso à empresa exportam.",
    INVALID_REQUEST: "Escolha um mês de competência válido.",
    ENVIRONMENT_DENIED: "Este ambiente não tem emissões desta empresa para exportar.",
  },
};
/** Mensagem da recusa de um pedido de exportação, com a orientação de plano pelo papel. */
export function exportError(error: unknown, selection: Selection, audience?: UsageAudience) {
  return messageForError(
    error,
    { ...usageMessagesFor(audience), ...exportMessages, ...selectionMessages[selection] },
    // Sem resposta: a chave é preservada, e a retentativa devolve o pedido já aceito.
    "Não foi possível confirmar o pedido. Confira sua conexão e tente novamente: a mesma solicitação não cria duas exportações.",
    "O servidor recusou a exportação. Recarregue a página e tente novamente.",
  );
}

const states = {
  queued: "Na fila",
  running: "Processando",
  succeeded: "Pronta para baixar",
  failed: "Falhou",
  revoked: "Revogada",
  expired: "Expirada",
};
const stateTones: Record<keyof typeof states, Tone> = {
  queued: "neutral",
  running: "info",
  succeeded: "success",
  failed: "danger",
  revoked: "neutral",
  expired: "warning",
};
type ListedJob = FunctionReturnType<typeof api.exports.list>["page"][number];
export function ExportDocument({
  scope,
  documentId,
}: {
  /** The company's document; the export belongs to the organization's console project. */
  scope: {
    organizationId: Id<"organizations">;
    companyId: Id<"companies">;
    environment: ProductEnvironment;
  };
  documentId: string;
}) {
  const create = useMutation(api.exports.create);
  const { organizationSlug = "" } = useParams({ strict: false });
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [confirming, setConfirming] = useState(false),
    [requested, setRequested] = useState<Id<"documentExports"> | null>(null);
  async function request() {
    try {
      const job = await create({
        organizationId: scope.organizationId,
        environment: scope.environment,
        key,
        selection: {
          kind: "document",
          documentId: documentId as Id<"fiscalDocuments">,
          companyId: scope.companyId,
        },
      });
      setRequested(job.id);
      setKey(crypto.randomUUID());
      return "";
    } catch (error) {
      // The key is kept: a retry after a lost answer returns the request already accepted.
      return exportError(error, "document");
    }
  }
  return (
    <div className="fiscal-action">
      <Button icon="download" onClick={() => setConfirming(true)}>
        {requested ? "Solicitar nova exportação" : "Exportar documento e histórico"}
      </Button>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        tone="primary"
        title="Exportar este documento e o histórico?"
        description={
          <>
            O pacote reúne este documento, suas versões, itens, eventos e o XML original, em
            arquivos <code className="ui-mono">.jsonl.gz</code>. O preparo roda em segundo plano; o
            pacote aparece em Exportações e fica disponível por 24 horas.
          </>
        }
        confirmLabel="Confirmar exportação"
        busyLabel="Enviando…"
        onConfirm={request}
      />
      {requested ? (
        <DocumentExportFeedback
          exportId={requested}
          organizationId={scope.organizationId}
          organizationSlug={organizationSlug}
        />
      ) : null}
    </div>
  );
}
/** What happened to the request just made, live: queued, ready or failed. */
export function DocumentExportFeedback({
  exportId,
  organizationId,
  organizationSlug,
  label,
}: {
  exportId: Id<"documentExports">;
  organizationId: Id<"organizations">;
  organizationSlug: string;
  /** Nome da exportação no retorno, para quem troca de empresa ou pede outro mês na mesma tela. */
  label?: string;
}) {
  // Only the request just made, by id: the page does not subscribe to the whole list for it.
  const job = useQuery(api.exports.get, { organizationId, exportId });
  // The package expires while the page is open: the clock turns at `expiresAt`.
  const now = useNow(job?.expiresAt);
  // `null`: the export is no longer readable here (access lost or revoked authorization).
  if (job === null)
    return (
      <p role="status" className="ui-help">
        {label ? `${label}: não` : "Esta exportação não"} está mais disponível.
      </p>
    );
  const state = job ? stateOf(job, now) : "queued";
  const link = (
    <Link className="ui-link" to="/app/$organizationSlug/exports" params={{ organizationSlug }}>
      {state === "succeeded" ? "Baixar em Exportações" : "Acompanhar em Exportações"}
    </Link>
  );
  if (state === "failed" || state === "revoked" || state === "expired")
    return (
      <Callout tone="danger" role="alert">
        <p>
          {label ?? "A exportação"} {state === "failed" ? "falhou" : states[state].toLowerCase()}.
          Nenhuma parte incompleta ficou disponível; solicite outra. {link}
        </p>
      </Callout>
    );
  return (
    <p role="status" className="ui-help">
      {state === "succeeded"
        ? `${label ?? "Exportação"} pronta para baixar. `
        : `${label ?? "Exportação"} solicitada: ${states[state].toLowerCase()}. `}
      {link}
    </p>
  );
}
/** Estado legível: `running` sem parte publicada ainda aguarda o preparo na fila. */
function stateOf(job: ListedJob, clock: number) {
  const state = job.expiresAt <= clock ? "expired" : job.state;
  return state === "running" && job.parts === 0 ? "queued" : state;
}
const partCount = (n: number) => `${n} ${n === 1 ? "parte" : "partes"}`;
/** O que foi exportado, em termos do usuário; o id interno fica na referência de suporte. */
export function describeExport(job: ListedJob, organizationName: string) {
  if (job.selection.kind === "nfse-competence") {
    const d = job.description;
    const company =
      d && "cnpj" in d && d.cnpj ? `${d.companyName}, CNPJ ${formatCnpj(d.cnpj)}` : "";
    return {
      title: `XMLs das NFS-e de ${formatCompetenceLong(job.selection.competence)}`,
      detail: `${company || "Empresa"}: notas da competência, em ZIP, com o relatório de conferência.`,
    };
  }
  if (job.selection.kind === "organization")
    return {
      title: "Todos os documentos da organização",
      detail: `${organizationName}: documentos publicados até ${formatDateTime(job.createdAt)}.`,
    };
  const d = job.description;
  return d && "model" in d && d.model && d.fiscalKey
    ? {
        title: `${modelLabels[d.model]} e histórico`,
        detail: `${d.companyName}, chave ${d.fiscalKey}.`,
      }
    : { title: "Documento e histórico", detail: "Um documento fiscal com versões e originais." };
}
export function Exports({ org }: { org: Organization }) {
  const create = useMutation(api.exports.create);
  const manager = org.capabilities.manageOrganization;
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [confirming, setConfirming] = useState(false);
  const [requestedId, setRequestedId] = useState<Id<"documentExports"> | null>(null),
    [openId, setOpenId] = useState<Id<"documentExports"> | null>(null);
  const { results, status, loadMore } = usePaginatedQuery(
    api.exports.list,
    exportsListArgs({ org }),
    { initialNumItems: EXPORTS_PAGE_SIZE },
  );
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    const deadlines = results.map((job) => job.expiresAt).filter((at) => at > clock);
    if (!deadlines.length) return;
    const timer = setTimeout(
      () => setClock(Date.now()),
      Math.max(0, Math.min(...deadlines) - Date.now() + 1),
    );
    return () => clearTimeout(timer);
  }, [results, clock]);
  const requested = requestedId ? results.find((job) => job.id === requestedId) : undefined;
  // Produção appears for a manager once a company released the fiscal capture (ADR 0007).
  const environments = useQuery(
    api.exports.environments,
    manager ? { organizationId: org.id } : "skip",
  );
  // The package is of the environment chosen in the shell (ADR 0007, §1). The list keeps every
  // request of the person, each with its environment.
  // Sent as chosen: the server refuses an environment the organization does not serve.
  const environment = useProductEnvironment().environment;
  async function exportOrganization() {
    try {
      const job = await create({
        organizationId: org.id,
        key,
        selection: { kind: "organization" },
        environment,
      });
      setRequestedId(job.id);
      setKey(crypto.randomUUID());
      return "";
    } catch (error) {
      // A chave é preservada: a retentativa devolve o mesmo pedido se o servidor já o aceitou.
      return exportError(error, "organization", usageAudience(org));
    }
  }
  return (
    <Page>
      <PageHeader
        eyebrow="Seus documentos"
        title="Exportações"
        description="Originais, dados e histórico em partes verificáveis. Disponíveis por 24 horas após a solicitação."
        actions={
          manager ? (
            <Button variant="primary" icon="download" onClick={() => setConfirming(true)}>
              Exportar organização
            </Button>
          ) : null
        }
      />
      {manager ? (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          tone="primary"
          title="Exportar todos os documentos da organização?"
          description={`O pacote reúne os documentos fiscais de ${org.name} publicados até agora, com versões, itens, eventos e XML originais. O preparo roda em segundo plano e os arquivos ficam disponíveis por 24 horas. Certificados, senhas e chaves ficam fora.`}
          confirmLabel="Confirmar exportação"
          busyLabel="Enviando…"
          onConfirm={exportOrganization}
        >
          {environments && environments.length > 1 ? (
            <p className="ui-help">
              Ambiente: {environmentNames[environment]}.{" "}
              {environment === "production"
                ? "Documentos reais das empresas com captura fiscal, inclusive as já desativadas."
                : "Documentos importados no Sandbox e NFS-e do simulador."}
            </p>
          ) : null}
        </ConfirmDialog>
      ) : null}
      <div className="fiscal-stack">
        <p className="ui-help">
          O pacote contém os documentos fiscais da organização. Certificados, senhas e chaves ficam
          fora da exportação. Para exportar uma nota, abra o detalhe em Documentos. Os XMLs das
          NFS-e de uma competência, em ZIP e com relatório de conferência, são pedidos em Emissões.
        </p>
        <Disclosure summary="Como abrir os arquivos .jsonl.gz">
          <p>
            Cada parte é um arquivo de texto JSON Lines (um registro JSON por linha) comprimido com
            gzip. Descompacte com qualquer ferramenta gzip e leia linha a linha; o campo{" "}
            <code className="ui-mono">type</code> indica o registro (documento, versão, item,
            original). Os XML originais vêm em base64, com SHA-256 para conferência. Baixe todas as
            partes: uma parte isolada não representa o pacote inteiro.
          </p>
        </Disclosure>
        {requestedId ? (
          <RequestFeedback job={requested} clock={clock} onOpen={() => setOpenId(requestedId)} />
        ) : null}
      </div>
      {status === "LoadingFirstPage" ? (
        <SkeletonBlock label="Carregando exportações…" lines={4} />
      ) : results.length === 0 ? (
        <EmptyState
          icon="download"
          title={manager ? "Nenhuma exportação ainda" : "Você ainda não tem exportações"}
          description={
            manager
              ? "Use “Exportar organização” para gerar um pacote com todos os documentos, ou exporte uma nota pelo detalhe em Documentos."
              : "Exportar a organização inteira é restrito a proprietários e administradores. Você pode exportar uma nota que consegue consultar: abra o detalhe em Documentos e use “Exportar documento e histórico”. Suas exportações aparecem aqui."
          }
        />
      ) : (
        <div className="fiscal-stack">
          {!manager ? (
            <p className="ui-help">
              Exportar a organização inteira é restrito a proprietários e administradores. Esta
              lista mostra apenas as exportações que você solicitou.
            </p>
          ) : null}
          <ul className="fiscal-list" aria-label="Exportações solicitadas">
            {results.map((job) => (
              <ExportRow
                key={job.id}
                job={job}
                org={org}
                clock={clock}
                opened={openId === job.id}
                onToggle={() => setOpenId(openId === job.id ? null : job.id)}
              />
            ))}
          </ul>
          {/* Fora do fluxo sem botão, para não abrir um espaço vazio; o aviso da última página fica. */}
          <div className={status === "Exhausted" ? "ui-visually-hidden" : undefined}>
            <More
              list="exportações"
              status={status}
              results={results}
              loadMore={loadMore}
              count={10}
            />
          </div>
        </div>
      )}
    </Page>
  );
}
/** Retorno do pedido recém-feito, acompanhando o estado vivo da assinatura. */
function RequestFeedback({
  job,
  clock,
  onOpen,
}: {
  job: ListedJob | undefined;
  clock: number;
  onOpen: () => void;
}) {
  const state = job ? stateOf(job, clock) : "queued";
  if (state === "failed")
    return (
      <Callout tone="danger" role="alert">
        <p>
          A exportação solicitada falhou. Nenhuma parte incompleta ficou disponível; solicite outra.
        </p>
      </Callout>
    );
  return (
    <Callout
      tone={
        state === "succeeded"
          ? "success"
          : state === "queued" || state === "running"
            ? "info"
            : "warning"
      }
      role="status"
      actions={
        state === "succeeded" ? (
          <Button size="sm" onClick={onOpen}>
            Ver arquivos para download
          </Button>
        ) : undefined
      }
    >
      <p>
        {state === "queued"
          ? "Exportação solicitada e na fila. O preparo começa em instantes; você pode sair desta tela."
          : state === "running"
            ? `Processando: ${partCount(job!.parts)} ${plural(job!.parts, "pronta", "prontas")} até agora.`
            : state === "succeeded"
              ? `Exportação pronta: ${partCount(job!.parts)} para baixar.`
              : state === "revoked"
                ? "Exportação revogada. Os arquivos não podem mais ser baixados."
                : "O prazo de download desta exportação terminou."}
      </p>
    </Callout>
  );
}
function ExportRow({
  job,
  org,
  clock,
  opened,
  onToggle,
}: {
  job: ListedJob;
  org: Organization;
  clock: number;
  opened: boolean;
  onToggle: () => void;
}) {
  const revoke = useMutation(api.exports.revoke);
  const [confirming, setConfirming] = useState(false);
  const row = useRef<HTMLLIElement>(null);
  const state = stateOf(job, clock);
  const available = state === "succeeded";
  const { title, detail } = describeExport(job, org.name);
  // The company, the key and the environment tell apart two exports of the same minute. The
  // organization's detail has only its name and that same time.
  const what =
    job.selection.kind === "organization" ? title : `${title}, ${detail.replace(/\.$/, "")}`;
  const about = `${what}, ${environmentNames[job.environment]}, solicitada em ${formatDateTime(job.createdAt)}`;
  return (
    // The row takes the focus back when the revoked export loses its buttons.
    <li ref={row} tabIndex={-1} className="fiscal-export">
      <Card
        title={title}
        actions={
          <span role="status">
            <StatusBadge tone={stateTones[state]}>{states[state]}</StatusBadge>
          </span>
        }
      >
        <div className="fiscal-stack">
          <p>{detail}</p>
          <DescriptionList
            className="fiscal-figures"
            items={[
              { key: "environment", term: "Ambiente", value: environmentNames[job.environment] },
              { key: "created", term: "Solicitada em", value: formatDateTime(job.createdAt) },
              { key: "expires", term: "Disponível até", value: formatDateTime(job.expiresAt) },
              {
                key: "parts",
                term: "Partes preparadas",
                value: <span className="fiscal-num">{job.parts}</span>,
              },
              {
                key: "bytes",
                term: "Tamanho",
                value: <span className="fiscal-num">{formatInteger(job.bytes)} bytes</span>,
              },
            ]}
          />
          <Disclosure summary="Referência para suporte">
            <p className="ui-help">
              Exportação <code className="ui-mono">{job.id}</code>
              {job.selection.kind === "document" ? (
                <>
                  {" "}
                  · Documento <code className="ui-mono">{job.selection.documentId}</code>
                </>
              ) : null}
              {job.code ? (
                <>
                  {" "}
                  · Código <code className="ui-mono">{job.code}</code>
                </>
              ) : null}
            </p>
          </Disclosure>
          {job.conference && job.selection.kind === "nfse-competence" ? (
            <Conference conference={job.conference} competence={job.selection.competence} />
          ) : null}
          {state === "failed" ? (
            <Callout tone="danger" role="alert">
              <p>
                A exportação não foi concluída. Nenhuma parte incompleta está disponível. Solicite
                outra exportação após conferir o acesso e os originais.
              </p>
            </Callout>
          ) : null}
          {available || state === "queued" || state === "running" ? (
            <div className="ui-actions">
              {available ? (
                <Button icon="download" onClick={onToggle} aria-expanded={opened}>
                  {opened ? "Ocultar arquivos " : "Ver arquivos para download "}
                  <span className="ui-visually-hidden">de {about}</span>
                </Button>
              ) : null}
              <Button variant="ghost" onClick={() => setConfirming(true)}>
                {"Revogar exportação "}
                <span className="ui-visually-hidden">de {about}</span>
              </Button>
            </div>
          ) : null}
          <ConfirmDialog
            open={confirming}
            onOpenChange={setConfirming}
            title="Revogar esta exportação?"
            description={`${
              available
                ? "Os arquivos deixam de poder ser baixados imediatamente, inclusive downloads em andamento."
                : "O preparo é interrompido e nenhum arquivo será publicado."
            } Não é possível desfazer; para obter os dados de novo, solicite outra exportação.`}
            confirmLabel="Confirmar revogação"
            busyLabel="Revogando…"
            returnFocusTo={() => row.current}
            onConfirm={async () => {
              try {
                await revoke({ exportId: job.id });
                return "";
              } catch (error) {
                return messageForError(
                  error,
                  { NOT_FOUND: "Esta exportação não está mais disponível. Recarregue a página." },
                  "Não foi possível revogar. Confira sua conexão e tente novamente.",
                  "O servidor recusou a revogação. Recarregue a página e tente novamente.",
                );
              }
            }}
          />
          {opened && available ? (
            job.selection.kind === "nfse-competence" ? (
              <NfseParts exportId={job.id} competence={job.selection.competence} />
            ) : (
              <Parts exportId={job.id} />
            )
          ) : null}
        </div>
      </Card>
    </li>
  );
}
function Parts({ exportId }: { exportId: Id<"documentExports"> }) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.exports.parts,
    { exportId },
    { initialNumItems: 20 },
  );
  const { busy, feedback, download, cancel } = usePartsDownload();
  return (
    <Card flat title="Arquivos para download" headingLevel={3}>
      <div className="fiscal-stack">
        <p className="ui-help">
          Baixe todas as partes. Cada arquivo <code className="ui-mono">.jsonl.gz</code> é JSON
          Lines comprimido com gzip; os originais estão em base64. O download confere o SHA-256
          antes de salvar.
        </p>
        {status === "LoadingFirstPage" ? (
          <SkeletonBlock label="Carregando arquivos…" lines={2} />
        ) : null}
        {feedback}
        <ul className="fiscal-list">
          {results.map((part) => (
            <li key={part.id} className="fiscal-key">
              <DownloadButton
                loading={busy === part.id}
                disabled={busy !== null}
                onCancel={cancel}
                onClick={() =>
                  void download(
                    part.id,
                    [part],
                    "application/gzip",
                    `export-${exportId}-${part.sequence}.jsonl.gz`,
                  )
                }
              >
                {`Baixar parte ${part.sequence + 1}`}
              </DownloadButton>
              <code title="SHA-256">{part.sha256}</code>
            </li>
          ))}
        </ul>
        <div
          className={
            status === "CanLoadMore" || status === "LoadingMore" ? undefined : "ui-visually-hidden"
          }
        >
          <More list="arquivos" status={status} results={results} loadMore={loadMore} />
        </div>
      </div>
    </Card>
  );
}

type Ticket = ReturnType<typeof useMutation<typeof api.exportDownloads.ticket>>;
type PartFile = { id: Id<"exportParts">; sha256: string; size: number };
/** Bytes of one part, through a one-minute ticket, after checking its size and SHA-256. */
async function fetchPart(ticket: Ticket, part: PartFile, signal: AbortSignal) {
  const grant = await ticket({ partId: part.id });
  const response = await fetch(`${import.meta.env.VITE_API_URL}/v1/export-download`, {
    headers: { "X-Download-Token": grant.token },
    signal,
    cache: "no-store",
  });
  // The route charges the download quota and answers in the public vocabulary.
  if (!response.ok) throw await downloadFailure(response, "arquivo");
  const bytes = await response.arrayBuffer();
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  if (hash !== part.sha256 || bytes.byteLength !== part.size) throw new Error();
  return bytes;
}
/** The ticket answers with a code, the route with its JSON body; a corrupted transfer has neither. */
function downloadError(failure: unknown) {
  return failure instanceof Refused
    ? failure.message
    : messageForError(
        failure,
        {
          NOT_FOUND: "O prazo desta exportação terminou ou seu acesso mudou. Recarregue a página.",
          RATE_LIMITED: "Muitos downloads em sequência. Aguarde um minuto e tente novamente.",
        },
        "Download indisponível. O prazo ou seu acesso pode ter mudado. Tente novamente para obter um novo link de download.",
      );
}
/** One download at a time, of one or more parts; leaving the screen aborts it and saves nothing. */
function usePartsDownload() {
  const ticket = useMutation(api.exportDownloads.ticket);
  const [busy, setBusy] = useState<string | null>(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const current = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      current.current?.abort();
      current.current = null;
    },
    [],
  );
  async function download(id: string, parts: PartFile[], type: string, name: string) {
    const controller = new AbortController();
    current.current = controller;
    setBusy(id);
    setError("");
    setNotice("");
    let outcome = { error: "", notice: "" };
    try {
      const place = await downloadParts({
        parts,
        load: (part, signal) => fetchPart(ticket, part, signal),
        controller,
        type,
        name,
      });
      if (place === "disk") outcome = { error: "", notice: `Arquivo ${name} salvo.` };
    } catch (failure) {
      outcome =
        failure instanceof DOMException && failure.name === "AbortError"
          ? { error: "", notice: "Download cancelado. Nada foi salvo." }
          : { error: downloadError(failure), notice: "" };
    }
    // Another download, or none: this one no longer speaks for the screen.
    if (current.current !== controller) return;
    current.current = null;
    setBusy(null);
    setError(outcome.error);
    setNotice(outcome.notice);
  }
  return {
    busy,
    download,
    cancel: () => current.current?.abort(),
    feedback: (
      <>
        {error ? (
          <Callout tone="danger" role="alert">
            <p>{error}</p>
          </Callout>
        ) : null}
        <p role="status" className={notice ? "ui-help" : "ui-visually-hidden"}>
          {notice}
        </p>
      </>
    ),
  };
}
/** The download and, while it runs, its way out; cancelling gives the focus back to the download. */
function DownloadButton({
  children,
  loading,
  disabled,
  onClick,
  onCancel,
}: {
  children: string;
  loading: boolean;
  disabled: boolean;
  onClick: () => void;
  onCancel: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null),
    cancelled = useRef(false);
  useEffect(() => {
    if (loading || !cancelled.current) return;
    cancelled.current = false;
    button.current?.focus();
  }, [loading]);
  return (
    <>
      <Button
        ref={button}
        size="sm"
        icon="download"
        loading={loading}
        loadingLabel="Baixando e conferindo…"
        disabled={disabled}
        onClick={onClick}
      >
        {children}
      </Button>
      {loading ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            cancelled.current = true;
            onCancel();
          }}
        >
          Cancelar download
        </Button>
      ) : null}
    </>
  );
}

type Conference = NonNullable<ListedJob["conference"]>;
/** The report's summary, persisted when the NFS-e export ended (#746). */
function Conference({ conference, competence }: { conference: Conference; competence: string }) {
  const totals = conference.totals.filter((row) => row.situation === "authorized");
  if (conference.notes === 0)
    return (
      <Callout tone="info">
        <p>
          Nenhuma NFS-e com competência em {formatCompetenceLong(competence)} nesta empresa e
          ambiente.
        </p>
      </Callout>
    );
  return (
    <div className="fiscal-stack">
      <DescriptionList
        className="fiscal-figures"
        items={[
          { key: "notes", term: "Notas na competência", value: count(conference.notes) },
          { key: "authorized", term: "Autorizadas", value: count(conference.authorized) },
          { key: "cancelled", term: "Canceladas", value: count(conference.cancelled) },
          { key: "processing", term: "Aguardando o fisco", value: count(conference.processing) },
          { key: "rejected", term: "Rejeitadas", value: count(conference.rejected) },
          // Só aparecem quando há o que conferir; o aviso abaixo explica o lote incompleto.
          ...(conference.cancellationPending
            ? [
                {
                  key: "cancellationPending",
                  term: "Cancelamentos aguardando o fisco",
                  value: count(conference.cancellationPending),
                },
              ]
            : []),
          ...(conference.unavailable
            ? [
                {
                  key: "unavailable",
                  term: "Sem XML no ZIP",
                  value: count(conference.unavailable),
                },
              ]
            : []),
          ...totals.map((row) => ({
            key: `total-${row.currency}`,
            term:
              row.currency === "BRL" ? "Total autorizado" : `Total autorizado em ${row.currency}`,
            value: (
              <span className="fiscal-num">
                {row.currency === "BRL"
                  ? formatBRL(row.brl)
                  : `${formatMoney(row.amount, row.currency)} (${formatBRL(row.brl)})`}
              </span>
            ),
          })),
        ]}
      />
      {conference.complete ? null : (
        <Callout tone="warning">
          <p>
            Lote incompleto:{" "}
            {[
              conference.processing
                ? `${conference.processing} ${plural(conference.processing, "nota aguarda", "notas aguardam")} o fisco`
                : "",
              conference.cancellationPending
                ? `${conference.cancellationPending} ${plural(conference.cancellationPending, "cancelamento aguarda", "cancelamentos aguardam")} o fisco`
                : "",
              conference.unavailable
                ? `${conference.unavailable} ${plural(conference.unavailable, "nota está", "notas estão")} sem XML no ZIP`
                : "",
            ]
              .filter(Boolean)
              .join("; ")}
            . Confira as observações do relatório antes de enviar à contabilidade, ou solicite outra
            exportação depois que o fisco responder.
          </p>
        </Callout>
      )}
    </div>
  );
}
const count = (n: number) => <span className="fiscal-num">{formatInteger(n)}</span>;

/**
 * The files of an NFS-e export: one ZIP per prepared part, with the XMLs, and the conference
 * report, whose fragments are joined in sequence into one CSV after each one is checked.
 */
function NfseParts({
  exportId,
  competence,
}: {
  exportId: Id<"documentExports">;
  competence: string;
}) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.exports.parts,
    { exportId },
    { initialNumItems: 50 },
  );
  // The report needs every fragment: the list keeps loading until the last one.
  useEffect(() => {
    if (status === "CanLoadMore") loadMore(50);
  }, [status, loadMore]);
  const { busy, feedback, download, cancel } = usePartsDownload();
  // In sequence, whatever order the query returns: the report's fragments join only this way.
  const inOrder = [...results].sort((a, b) => a.sequence - b.sequence);
  const zips = inOrder.filter((part) => part.format === "zip");
  const report = inOrder.filter((part) => part.format === "csv");
  const loaded = status === "Exhausted";
  return (
    <Card flat title="Arquivos para download" headingLevel={3}>
      <div className="fiscal-stack">
        <p className="ui-help">
          O relatório lista cada nota da competência, com a situação, os valores e o arquivo no ZIP.
          Os XMLs são os originais preservados, sem alteração; o download confere o SHA-256 de cada
          arquivo antes de salvar.
        </p>
        {!loaded ? <SkeletonBlock label="Carregando arquivos…" lines={2} /> : null}
        {feedback}
        {loaded ? (
          <ul className="fiscal-list">
            <li className="fiscal-key">
              <DownloadButton
                loading={busy === "report"}
                onCancel={cancel}
                disabled={busy !== null || !report.length}
                onClick={() =>
                  void download(
                    "report",
                    report,
                    "text/csv;charset=utf-8",
                    `nfse-${competence}-conferencia.csv`,
                  )
                }
              >
                Baixar relatório de conferência (.csv)
              </DownloadButton>
            </li>
            {zips.map((part, index) => (
              <li key={part.id} className="fiscal-key">
                <DownloadButton
                  loading={busy === part.id}
                  onCancel={cancel}
                  disabled={busy !== null}
                  onClick={() =>
                    void download(
                      part.id,
                      [part],
                      "application/zip",
                      zips.length === 1
                        ? `nfse-${competence}-xml.zip`
                        : `nfse-${competence}-xml-parte-${index + 1}.zip`,
                    )
                  }
                >
                  {zips.length === 1
                    ? "Baixar XMLs (.zip)"
                    : `Baixar XMLs, parte ${index + 1} de ${zips.length} (.zip)`}
                </DownloadButton>
                <code title="SHA-256">{part.sha256}</code>
              </li>
            ))}
          </ul>
        ) : null}
        {loaded && !zips.length ? (
          <p className="ui-help">Nenhum XML nesta competência: o relatório mostra o que houve.</p>
        ) : null}
      </div>
    </Card>
  );
}
