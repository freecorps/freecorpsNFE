import type { ReactNode } from "react";
import { useProductEnvironment } from "./product-environment";
import { useScreenEnvironment } from "./screen-environment";
import { Button } from "../ui/button";
import { Callout, Page, PageHeader } from "../ui/layout";

/**
 * Uma seção sem Produção no site: a importação de XML (ADR 0007, §1) e a emissão NF-e (ADR 0016,
 * §7). A emissão NFS-e tem Produção desde a ADR 0013. Com Produção escolhida na lateral, a seção
 * diz por quê e oferece a volta ao Sandbox, em vez de mostrar dados de outro ambiente. O endereço
 * fica: depois da troca, abre o registro que ele pede. Num deployment de produção, a importação
 * existe; a emissão NF-e não (`inNoProduction`), e ali não há Sandbox a oferecer.
 */
export function SandboxOnly({
  title,
  reason,
  inNoProduction = false,
  children,
}: {
  title: string;
  reason: string;
  /** Nem um deployment de produção serve a seção. */
  inNoProduction?: boolean;
  children: ReactNode;
}) {
  const { choose } = useProductEnvironment();
  const { environment, confirmed, own } = useScreenEnvironment();
  const served = own && !(inNoProduction && confirmed);
  if (served || environment !== "production") return children;
  return (
    <Page>
      <PageHeader eyebrow={`${title} / Produção`} title={title} />
      <Callout
        tone="info"
        title="Disponível só no Sandbox"
        headingLevel={2}
        actions={
          own ? undefined : <Button onClick={() => choose("sandbox")}>Trocar para o Sandbox</Button>
        }
      >
        <p>{reason}</p>
      </Callout>
    </Page>
  );
}
