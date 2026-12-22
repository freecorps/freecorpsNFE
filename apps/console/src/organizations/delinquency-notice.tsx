import { Link } from "@tanstack/react-router";
import { formatBrasiliaDate, formatBrasiliaInstant } from "../lib/format";
import { useNow } from "../lib/product-components";
import { buttonClass } from "../ui/button";
import { Callout } from "../ui/layout";
import type { Organization } from "./organizations";

type Standing = NonNullable<Organization["delinquency"]>;

/**
 * The unpaid plan above every page of the organization (ADR 0014, §2; #1041), in place of the
 * "Plano fora da vigência" of Uso e plano. The dates come from the server, only to whom may pay.
 * Past `closeAt` the closure may still wait for a payment, a day at a time, so the notice says the
 * deadline ended, never that the organization was closed.
 */
export function DelinquencyCallout({
  slug,
  standing,
  view,
}: {
  slug: string;
  standing: Standing;
  view: string;
}) {
  return (
    <div className="gestao-closure">
      {standing.canAct ? (
        <Deadline slug={slug} standing={standing} view={view} />
      ) : (
        <Callout tone="warning" role="status" title="Plano fora da vigência">
          <p>
            As operações novas estão bloqueadas. A leitura e a exportação autorizadas continuam
            disponíveis.
          </p>
          <p>Para regularizar o plano, fale com um proprietário ou administrador da organização.</p>
        </Callout>
      )}
    </div>
  );
}

function Deadline({
  slug,
  standing,
  view,
}: {
  slug: string;
  standing: Extract<Standing, { canAct: true }>;
  view: string;
}) {
  const { dueAt, closeAt } = standing;
  // The deadline may pass while the page is open.
  const past = useNow(closeAt) >= closeAt;
  const date = formatBrasiliaDate(closeAt);
  return (
    <Callout
      tone="warning"
      role="status"
      title={
        past
          ? `O prazo para regularizar o plano terminou em ${date}`
          : `Organização será encerrada em ${date} por falta de pagamento`
      }
      actions={
        <>
          <Link
            className={buttonClass({ variant: "primary" })}
            to="/app/$organizationSlug/usage"
            params={{ organizationSlug: slug }}
            hash="usage-plans"
          >
            Regularizar em Cobrança
          </Link>
          {view === "exports" ? null : (
            <Link
              className={buttonClass()}
              to="/app/$organizationSlug/exports"
              params={{ organizationSlug: slug }}
            >
              Exportar dados
            </Link>
          )}
        </>
      }
    >
      <p>
        O plano venceu em {formatBrasiliaDate(dueAt)} sem pagamento. As operações novas estão
        bloqueadas. A leitura e a exportação continuam até o encerramento.
      </p>
      <p>
        {past
          ? "A organização ainda não foi encerrada, mas isso pode acontecer a qualquer momento. Enquanto ela estiver aberta, pague a fatura em aberto, se houver, ou contrate um plano em Cobrança."
          : `Para evitar o encerramento, pague a fatura em aberto, se houver, ou contrate um plano em Cobrança antes de ${formatBrasiliaInstant(closeAt)}, no horário de Brasília.`}
      </p>
      <p>
        No encerramento, a Freecorps apaga os documentos fiscais e os cadastros da organização, sem
        novo prazo para exportar. Exporte antes os XMLs que precisar guardar: a guarda exigida em
        lei é do emitente e do destinatário das notas.
      </p>
    </Callout>
  );
}
