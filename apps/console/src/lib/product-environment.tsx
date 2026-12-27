import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "convex/react";
import { api } from "../../../../platform/convex/_generated/api";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import { environmentNames, type Deployment, type ProductEnvironment } from "./deployment";
import { Button } from "../ui/button";
import { NoticeDialog } from "../ui/dialog";
import { Callout } from "../ui/layout";

/**
 * O ambiente que o console inteiro mostra e opera (ADR 0007, §1): um seletor "Sandbox" /
 * "Produção" na lateral, como os modos de teste e de produção de um gateway de pagamento. Só muda
 * a visão; nenhum registro troca de ambiente, e toda função confere o ambiente contra a empresa
 * de novo.
 *
 * - Um deployment de produção só serve Produção, sem seletor.
 * - No deployment do site, Produção aparece para uma organização com alguma empresa que já teve a
 *   emissão real ativada, ou a um proprietário ou administrador quando o site oferece a emissão
 *   real ou uma captura (`deployment.environments`, ADR 0013). Sem isso, o Sandbox, sem
 *   seletor.
 * - A escolha vale por organização nesta aba do navegador (`sessionStorage`): outra aba, ou o
 *   console reaberto, começa no Sandbox. Ninguém abre o console já em Produção sem ter escolhido.
 * - Toda troca feita pelo usuário abre um aviso modal dizendo em que ambiente o console está agora.
 */
export type ProductEnvironmentValue = {
  environment: ProductEnvironment;
  /** Os ambientes que o seletor oferece; `null` enquanto o servidor não respondeu. */
  offered: readonly ProductEnvironment[] | null;
  choose: (environment: ProductEnvironment) => void;
};

const fallback: ProductEnvironmentValue = {
  environment: "sandbox",
  offered: null,
  choose: () => undefined,
};
const ProductEnvironmentContext = createContext<ProductEnvironmentValue>(fallback);

/** Só ids opacos na chave e o nome do ambiente no valor, como a escolha de empresa. */
const storageKey = (organizationId: string) => `fnfe:console-env:${organizationId}`;
function stored(organizationId: string | undefined): ProductEnvironment | null {
  if (!organizationId) return null;
  try {
    const value = sessionStorage.getItem(storageKey(organizationId));
    return value === "production" || value === "sandbox" ? value : null;
  } catch {
    return null;
  }
}
function store(organizationId: string, environment: ProductEnvironment) {
  try {
    sessionStorage.setItem(storageKey(organizationId), environment);
  } catch {
    // Sem armazenamento, a escolha dura enquanto a página fica aberta.
  }
}

/**
 * The choice, resolved against what the server offers. While the offer is on its way, a stored
 * Produção stays chosen: the screens wait for the company anyway, and the server refuses an
 * environment the company does not serve. Once the offer arrives without Produção, the Sandbox.
 */
export function resolveEnvironment({
  deployment,
  offered,
  chosen,
}: {
  deployment: ProductEnvironment;
  offered: readonly ProductEnvironment[] | null | undefined;
  chosen: ProductEnvironment | null;
}): ProductEnvironment {
  if (deployment === "production") return "production";
  if (!chosen) return "sandbox";
  if (!offered) return chosen;
  return offered.includes(chosen) ? chosen : "sandbox";
}

export function ProductEnvironmentProvider({
  organizationId,
  deployment,
  enabled,
  children,
}: {
  organizationId: Id<"organizations"> | undefined;
  deployment: Deployment;
  /** Falso enquanto a sessão é conferida: nada é perguntado ao servidor. */
  enabled: boolean;
  children: ReactNode;
}) {
  const sandboxDeployment = deployment.confirmed && deployment.environment === "sandbox";
  const answer = useQuery(
    api.deployment.environments,
    enabled && organizationId && sandboxDeployment ? { organizationId } : "skip",
  );
  // Keyed by organization: another organization reads its own choice.
  const [choices, setChoices] = useState<Record<string, ProductEnvironment>>({});
  // Keyed by organization too: leaving the organization drops the notice, so
  // coming back to it does not reopen a switch already past.
  const [announced, setAnnounced] = useState<{
    organizationId: string;
    environment: ProductEnvironment;
  } | null>(null);
  if (announced && announced.organizationId !== organizationId) setAnnounced(null);
  const chosen = organizationId ? (choices[organizationId] ?? stored(organizationId)) : null;
  const hasOrganization = Boolean(organizationId);
  const offered = useMemo<readonly ProductEnvironment[] | null>(
    () =>
      !hasOrganization
        ? [deployment.environment]
        : deployment.environment === "production"
          ? ["production"]
          : (answer ?? null),
    [hasOrganization, deployment.environment, answer],
  );
  const environment = resolveEnvironment({
    deployment: deployment.environment,
    offered,
    chosen,
  });
  const choose = useCallback(
    (next: ProductEnvironment) => {
      if (!organizationId || next === environment) return;
      store(organizationId, next);
      setChoices((current) => ({ ...current, [organizationId]: next }));
      setAnnounced({ organizationId, environment: next });
    },
    [organizationId, environment],
  );
  const value = useMemo(() => ({ environment, offered, choose }), [environment, offered, choose]);
  return (
    <ProductEnvironmentContext.Provider value={value}>
      {children}
      <EnvironmentSwitchNotice
        environment={announced?.environment ?? null}
        onClose={() => setAnnounced(null)}
      />
    </ProductEnvironmentContext.Provider>
  );
}

/** O aviso depois de uma troca: o nome do ambiente e o que ele significa para as notas. */
export function EnvironmentSwitchNotice({
  environment,
  onClose,
}: {
  environment: ProductEnvironment | null;
  onClose: () => void;
}) {
  return (
    <NoticeDialog
      open={environment !== null}
      onClose={onClose}
      // The "Trocar para…" buttons leave with the environment they belonged to.
      returnFocusTo={() => document.getElementById("main")}
      title={
        environment === "production" ? "Você está agora em Produção" : "Você está agora no Sandbox"
      }
      description={
        environment === "production"
          ? "As notas deste ambiente são reais, com validade fiscal. O painel mostra e opera só os dados de Produção."
          : "A emissão aqui é simulada, sem validade fiscal. O painel mostra e opera só os dados do Sandbox."
      }
    />
  );
}

/** O ambiente escolhido na lateral; fora da casca, o Sandbox. */
export const useProductEnvironment = () => useContext(ProductEnvironmentContext);

/** An address of the environment not chosen (`env=`): it does not switch by itself, it offers to. */
export function OtherEnvironment({
  environment,
  what,
}: {
  environment: ProductEnvironment;
  what: string;
}) {
  const { environment: chosen, offered, choose } = useProductEnvironment();
  const name = environmentNames[environment];
  return (
    <Callout tone="info" title={`Endereço de ${name}`} headingLevel={3}>
      <p>
        Este endereço abre {what} de {name}, e o painel está em {environmentNames[chosen]}.
      </p>
      {offered?.includes(environment) ? (
        <Button onClick={() => choose(environment)}>Trocar para {name}</Button>
      ) : null}
    </Callout>
  );
}

/** Um ambiente fixo, sem servidor: os testes e a referência de componentes. */
export function FixedProductEnvironment({
  environment,
  offered = ["sandbox", "production"],
  onChoose = () => undefined,
  children,
}: {
  environment: ProductEnvironment;
  offered?: readonly ProductEnvironment[];
  onChoose?: (environment: ProductEnvironment) => void;
  children: ReactNode;
}) {
  const value = useMemo(
    () => ({ environment, offered, choose: onChoose }),
    [environment, offered, onChoose],
  );
  return (
    <ProductEnvironmentContext.Provider value={value}>
      {children}
    </ProductEnvironmentContext.Provider>
  );
}
