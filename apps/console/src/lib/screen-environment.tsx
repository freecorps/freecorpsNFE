import { Button } from "../ui/button";
import { Callout } from "../ui/layout";
import { environmentNames, useBaseEnvironment, type ProductEnvironment } from "./deployment";
import { useProductEnvironment } from "./product-environment";

/**
 * O ambiente que a tela mostra e opera: o escolhido na lateral, ou Produção num deployment de
 * produção, que só serve ela. É o do escopo que `CompanyContext` entrega. `confirmed` é falso
 * enquanto o servidor não disse o ambiente do deployment: nenhuma consulta com escopo fiscal sai
 * antes. `own` diz se é o ambiente do próprio deployment, que toda empresa tem; o outro, a empresa
 * só tem se o servidor disser. Produção com `own` falso é a do site, liberada por empresa.
 */
export function useScreenEnvironment() {
  const { environment: base, confirmed } = useBaseEnvironment();
  const { environment: chosen } = useProductEnvironment();
  const environment: ProductEnvironment = base === "production" ? base : chosen;
  return { environment, confirmed, own: environment === base };
}

/**
 * O ambiente do endereço (`env=`) quando não é o da tela; ausente, a tela abre. Com ele, a tela
 * mostra `OtherEnvironment` no lugar do conteúdo. Um deployment de produção só tem um ambiente.
 */
export function useOtherEnvironment(address: ProductEnvironment | undefined) {
  const { environment, own } = useScreenEnvironment();
  if (environment === "production" && own) return undefined;
  return address === environment ? undefined : address;
}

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
