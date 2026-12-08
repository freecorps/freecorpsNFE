import type { Deployment, ProductEnvironment } from "./deployment";
import { StatusBadge } from "../ui/layout";

const sandbox: Deployment = { environment: "sandbox", confirmed: true };

/**
 * O selo do ambiente, igual na casca e no login. O texto diz o ambiente; a cor só acompanha.
 * Sandbox (atenção): a emissão é simulada e não tem validade fiscal. O selo fala da emissão, não
 * das notas: uma NF-e real importada no Sandbox continua valendo (#108). Um deployment de
 * produção (alvos de captura, como o da #50), que não emite NFS-e, e a produção ainda não
 * confirmada pelo servidor: neutro, sem afirmar nada sobre validade.
 *
 * No site, que guarda também a captura e a emissão fiscal (ADR 0007, §1, e ADR 0013), o selo diz
 * o ambiente escolhido na lateral (`chosen`): Produção no tom `info`, a marcação permanente do
 * modo fiscal, com notas reais, ou o Sandbox de sempre.
 */
export function EnvironmentStamp({
  label,
  deployment = sandbox,
  chosen,
}: {
  /** Perfil técnico do console, quando há um a mostrar (`deploymentLabel`). */
  label?: string;
  deployment?: Deployment;
  /** O ambiente escolhido no seletor; ausente, o do deployment. */
  chosen?: ProductEnvironment;
}) {
  const profile = label ? ` · ${label}` : "";
  if (deployment.environment === "production" && !deployment.confirmed)
    return <StatusBadge>Produção</StatusBadge>;
  if (deployment.environment === "production")
    return (
      <>
        <StatusBadge>Produção</StatusBadge>
        <span>Sem emissão de NFS-e{profile}</span>
      </>
    );
  if (chosen === "production" && deployment.confirmed)
    return (
      <>
        <StatusBadge tone="info">Produção</StatusBadge>
        <span>Notas reais, com validade fiscal{profile}</span>
      </>
    );
  return (
    <>
      <StatusBadge tone="warning">Sandbox</StatusBadge>
      <span>Emissão sem validade fiscal{profile}</span>
    </>
  );
}
