import { useRef, useState } from "react";
import { useMutation } from "convex/react";
import { useParams } from "@tanstack/react-router";
import { api } from "../../../../platform/convex/_generated/api";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import { DocumentExportFeedback, exportError } from "../exports/export-request";
import { formatCompetenceLong, todayInBrasilia } from "../lib/format";
import { environmentNames } from "../lib/deployment";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/dialog";
import { FormField, Input } from "../ui/form";
import type { IssuanceScope } from "./municipality";

/** O mês anterior ao de hoje em Brasília: o fechamento contábil costuma ser do mês que passou. */
export function previousCompetence(today = todayInBrasilia()) {
  const [year, month] = today.split("-").map(Number) as [number, number];
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
}

/**
 * Lote dos XMLs das NFS-e de uma competência (#746), para o fechamento contábil. O pedido vira
 * uma exportação da pessoa, gerada em segundo plano e baixada em Exportações; o servidor confere
 * o papel e o acesso à empresa no pedido, na geração e em cada download.
 */
export function CompetenceExport({ scope }: { scope: IssuanceScope }) {
  const create = useMutation(api.exports.create);
  const { organizationSlug = "" } = useParams({ strict: false });
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [confirming, setConfirming] = useState(false);
  // O mês é texto "AAAA-MM", do campo `month`: não passa por data nem pelo fuso do navegador.
  const [competence, setCompetence] = useState(previousCompetence);
  const [requested, setRequested] = useState<{
    id: Id<"documentExports">;
    competence: string;
  } | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const valid = /^\d{4}-(0[1-9]|1[0-2])$/.test(competence);
  async function request() {
    if (!valid) return "Use o formato AAAA-MM, por exemplo 2026-11.";
    try {
      const job = await create({
        organizationId: scope.organizationId,
        environment: scope.environment,
        key,
        selection: { kind: "nfse-competence", companyId: scope.companyId, competence },
      });
      setRequested({ id: job.id, competence });
      setKey(crypto.randomUUID());
      return "";
    } catch (error) {
      // A chave fica: a retentativa depois de uma resposta perdida devolve o pedido aceito.
      return exportError(error, "nfse");
    }
  }
  return (
    <div className="fiscal-action">
      <Button icon="download" onClick={() => setConfirming(true)}>
        Exportar XMLs da competência
      </Button>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        tone="primary"
        title="Exportar os XMLs das NFS-e de uma competência?"
        description={
          <>
            Um arquivo <code className="ui-mono">.zip</code> traz o XML original de cada NFS-e
            autorizada e, à parte, as canceladas com o evento de cancelamento. Um relatório{" "}
            <code className="ui-mono">.csv</code> confere quantidades, situações e valores, e aponta
            pendências. O preparo roda em segundo plano; os arquivos ficam em Exportações por 24
            horas.
          </>
        }
        confirmLabel="Confirmar exportação"
        busyLabel="Enviando…"
        confirmDisabled={!valid}
        initialFocus={() => field.current}
        onConfirm={request}
      >
        <FormField
          id="competence-export-month"
          label="Competência"
          help={`Mês de competência da nota (AAAA-MM), não o da emissão nem o do pagamento. Ambiente: ${environmentNames[scope.environment]}.`}
        >
          <Input
            id="competence-export-month"
            ref={field}
            type="month"
            value={competence}
            onChange={(event) => {
              setCompetence(event.currentTarget.value);
              // Outra competência é outro pedido; a mesma, depois de uma resposta perdida,
              // mantém a chave e devolve o pedido já aceito.
              setKey(crypto.randomUUID());
            }}
            required
          />
        </FormField>
      </ConfirmDialog>
      {requested ? (
        <DocumentExportFeedback
          exportId={requested.id}
          label={`Exportação de ${formatCompetenceLong(requested.competence)}`}
          organizationId={scope.organizationId}
          organizationSlug={organizationSlug}
        />
      ) : null}
    </div>
  );
}
