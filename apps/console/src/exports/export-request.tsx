import { useState } from "react";
import { useMutation } from "convex/react";
import { Link, useParams } from "@tanstack/react-router";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../platform/convex/_generated/api";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import { usageMessagesFor, type UsageAudience } from "../billing/usage-messages";
import { useQuery } from "../lib/convex-query";
import type { ProductEnvironment } from "../lib/deployment";
import { messageForError } from "../lib/errors";
import { useNow } from "../lib/product-components";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/dialog";
import { Callout, type Tone } from "../ui/layout";

// The request of one export and what happened to it, for the pages that ask for one without the
// code of the Exportações page (#1022).

const exportLimits =
  "A organização chegou ao limite de exportações: duas por minuto e duas em preparo ao mesmo tempo. Aguarde um minuto, ou o fim de uma exportação em preparo na lista, e solicite de novo.";
/**
 * Recusas do pedido de exportação (`createExport` em `platform/convex/exports.ts`). Dois pedidos
 * no mesmo minuto respondem `RATE_LIMITED`, que um minuto resolve, e duas exportações em preparo,
 * `EXPORTS_RUNNING`, que pede o fim de uma delas, na lista. Uma organização encerrada só exporta
 * enquanto a janela de exportação está aberta, e é ela que recusa aqui.
 */
const exportMessages: Record<string, string> = {
  RATE_LIMITED: exportLimits,
  EXPORTS_RUNNING: exportLimits,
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

export const states = {
  queued: "Na fila",
  running: "Processando",
  succeeded: "Pronta para baixar",
  failed: "Falhou",
  revoked: "Revogada",
  expired: "Expirada",
};
export const stateTones: Record<keyof typeof states, Tone> = {
  queued: "neutral",
  running: "info",
  succeeded: "success",
  failed: "danger",
  revoked: "neutral",
  expired: "warning",
};
export type ListedJob = FunctionReturnType<typeof api.exports.list>["page"][number];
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
/**
 * Estado legível: `running` sem parte publicada ainda aguarda o preparo na fila. O prazo só
 * encerra a exportação em andamento ou pronta, como `exportStateAt` no servidor.
 */
export function stateOf(job: ListedJob, clock: number) {
  if (job.expiresAt <= clock && (job.state === "running" || job.state === "succeeded"))
    return "expired";
  return job.state === "running" && job.parts === 0 ? "queued" : job.state;
}
