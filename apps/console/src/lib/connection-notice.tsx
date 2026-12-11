import { useState } from "react";
import { Button } from "../ui/button";
import { Callout } from "../ui/layout";
import {
  useClaimConnectionMessage,
  useConnectionMessageClaimed,
  useConnectionProblem,
  type ConnectionProblem,
} from "./connection";
import { useNewVersionPublished } from "./new-version";
import { Notice } from "./route-errors";

/** What happened and what the person can do, for each connection problem (#664). */
export function connectionCopy(problem: ConnectionProblem) {
  return problem.kind === "offline"
    ? {
        title: "Sem conexão com a internet.",
        description:
          "Confira sua conexão com a internet. O console volta sozinho quando ela voltar.",
      }
    : {
        title: "Não conseguimos falar com o servidor.",
        description:
          "Tentando de novo automaticamente: a tela volta sozinha quando ele responder. Se demorar, recarregue a página.",
      };
}

/**
 * Mutations the Convex client holds until the connection comes back: never shown as done. The
 * client sends them again on reconnect; the server's answer is what confirms each one.
 */
export function pendingWritesText({ pendingWrites, pendingActions }: ConnectionProblem) {
  const lines = [];
  if (pendingWrites > 0)
    lines.push(
      pendingWrites === 1
        ? "1 alteração aguarda a conexão para ser enviada e ainda não foi confirmada."
        : `${pendingWrites} alterações aguardam a conexão para serem enviadas e ainda não foram confirmadas.`,
    );
  // An action is not sent again by the client: no promise about when it goes.
  if (pendingActions > 0)
    lines.push(
      pendingActions === 1
        ? "1 pedido ainda não teve resposta do servidor e não foi confirmado."
        : `${pendingActions} pedidos ainda não tiveram resposta do servidor e não foram confirmados.`,
    );
  return lines.length ? lines.join(" ") : null;
}

/** Reloading needs the network: offline it would end on the browser's error page. */
function reloadAction(problem: ConnectionProblem, size?: "sm") {
  if (problem.kind === "offline") return undefined;
  return (
    <Button size={size} onClick={() => window.location.reload()}>
      Recarregar a página
    </Button>
  );
}

/**
 * In the place of a page that waits on the connection (the session check on the first load): the
 * problem instead of a skeleton that never ends. It claims the message, so the banner stays away.
 */
export function ConnectionNotice({ problem }: { problem: ConnectionProblem }) {
  useClaimConnectionMessage(true);
  const copy = connectionCopy(problem);
  const pending = pendingWritesText(problem);
  return (
    <Notice eyebrow="Conexão" title={copy.title} action={reloadAction(problem)}>
      {copy.description}
      {pending && ` ${pending}`}
    </Notice>
  );
}

/**
 * The connection problem while the console is in use, at the bottom of every screen, without
 * taking the page away: what is on screen stays, the subscriptions resume by themselves when the
 * WebSocket reconnects. The live region is always mounted, so the arrival is announced.
 *
 * Without a connection problem, the same place says that a new version of the console was
 * published since this tab opened (#682): one message at a time, the connection first.
 */
export function ConnectionBanner() {
  const problem = useConnectionProblem();
  const claimed = useConnectionMessageClaimed();
  const newVersion = useNewVersionPublished();
  const [versionDismissed, setVersionDismissed] = useState(false);
  const shown = problem && !claimed ? problem : null;
  const copy = shown && connectionCopy(shown);
  const pending = shown && pendingWritesText(shown);
  return (
    <div className="connection-banner" role="status">
      {shown && copy ? (
        <Callout tone="warning" title={copy.title} actions={reloadAction(shown, "sm")}>
          <p>{copy.description}</p>
          {pending && <p>{pending}</p>}
        </Callout>
      ) : (
        newVersion &&
        !versionDismissed && (
          <Callout
            tone="info"
            title="Uma versão nova do console foi publicada."
            actions={
              <Button size="sm" onClick={() => window.location.reload()}>
                Recarregar a página
              </Button>
            }
            onDismiss={() => setVersionDismissed(true)}
            dismissLabel="Fechar o aviso de versão nova"
          >
            <p>
              Esta aba ainda usa a versão anterior. Termine o que está fazendo e recarregue para
              usar a versão atual.
            </p>
          </Callout>
        )
      )}
    </div>
  );
}
