import { Link } from "@tanstack/react-router";
import { useNow } from "../lib/product-components";
import { formatBrasiliaDate, formatBrasiliaInstant } from "../lib/format";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "../lib/support";
import { buttonClass } from "../ui/button";
import { Callout } from "../ui/layout";
import type { Organization } from "./organizations";

/**
 * The unpaid plan above every page of the organization (ADR 0014, §2; #1041), in place of the
 * "Plano fora da vigência" of Uso e plano. The dates come from the server, only to whom may pay.
 * Past `closeAt` the closure may still wait for a payment, a day at a time, so the notice says the
 * deadline ended, never that the organization was closed. It promises no payment brings the plan
 * back: one for a period already over is held for review (`LATE_PAYMENT`).
 */
export function DelinquencyCallout({
  slug,
  standing,
  view,
}: {
  slug: string;
  standing: NonNullable<Organization["delinquency"]>;
  view: string;
}) {
  const closeAt = standing.canAct ? standing.closeAt : null;
  // The deadline may pass while the page is open.
  const now = useNow(closeAt);
  if (!standing.canAct || closeAt === null)
    return (
      <div className="gestao-closure">
        <Callout tone="warning" role="status" title="Plano fora da vigência">
          <p>
            As operações novas estão bloqueadas. A leitura e a exportação autorizadas continuam
            disponíveis.
          </p>
          <p>Para regularizar o plano, fale com um proprietário ou administrador da organização.</p>
        </Callout>
      </div>
    );
  const { dueAt } = standing;
  const late = now >= closeAt;
  const date = formatBrasiliaDate(closeAt);
  const params = { organizationSlug: slug };
  return (
    <div className="gestao-closure">
      <Callout
        tone="warning"
        role="status"
        title={
          late
            ? `O prazo para regularizar o plano terminou em ${date}`
            : `Organização será encerrada em ${date} por falta de pagamento`
        }
        actions={
          <>
            <Link
              className={buttonClass({ variant: "primary" })}
              to="/app/$organizationSlug/usage"
              params={params}
              hash="usage-plans"
            >
              Ver opções em Cobrança
            </Link>
            {view === "exports" ? null : (
              <Link className={buttonClass()} to="/app/$organizationSlug/exports" params={params}>
                Exportar dados
              </Link>
            )}
          </>
        }
      >
        <p>
          O plano venceu em {formatBrasiliaDate(dueAt)} e as operações novas estão bloqueadas.{" "}
          {late
            ? "A organização ainda está aberta, mas pode ser encerrada a qualquer momento."
            : `Regularize antes de ${formatBrasiliaInstant(closeAt)}, no horário de Brasília.`}{" "}
          Se um pagamento estiver em análise, fale com o suporte em{" "}
          <a className="ui-link" href={SUPPORT_MAILTO}>
            {SUPPORT_EMAIL}
          </a>
          .
        </p>
        <p>
          O encerramento acaba com o acesso para exportar. Depois, os documentos fiscais e os
          cadastros são excluídos, salvo retenção exigida por lei. Exporte antes os XMLs que
          precisar guardar.
        </p>
      </Callout>
    </div>
  );
}
