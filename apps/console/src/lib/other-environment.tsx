import { Button } from "../ui/button";
import { Callout } from "../ui/layout";
import { environmentNames, type ProductEnvironment } from "./deployment";
import { useProductEnvironment } from "./product-environment";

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
