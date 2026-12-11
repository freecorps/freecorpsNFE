import { Button } from "../ui/button";
import { Callout } from "../ui/layout";
import {
  useClaimConnectionMessage,
  useConnectionMessageClaimed,
  useConnectionProblem,
  type ConnectionProblem,
} from "./connection";
import { Notice } from "./route-errors";

/** What happened and what the person can do, for each connection problem (#664). */
export function connectionCopy(problem: ConnectionProblem) {
  return problem.kind === "offline"
    ? {
        title: "Sem conexão com a internet.",
        description:
          "Confira o Wi-Fi ou o cabo de rede. O console volta sozinho quando a conexão voltar.",
      }
    : {
        title: "Não conseguimos falar com o servidor.",
        description:
          "Tentando de novo automaticamente: a tela volta sozinha quando ele responder. Se demorar, recarregue a página.",
      };
}

/**
 * Writes the Convex client holds until the connection comes back: never shown as done. The
 * client sends them again on reconnect; the server's answer is what confirms each one.
 */
export function pendingWritesText(count: number) {
  if (!(count > 0)) return null;
  return count === 1
    ? "1 alteração aguarda a conexão para ser enviada e ainda não foi confirmada."
    : `${count} alterações aguardam a conexão para serem enviadas e ainda não foram confirmadas.`;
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
  const pending = pendingWritesText(problem.pendingWrites);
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
 */
export function ConnectionBanner() {
  const problem = useConnectionProblem();
  const claimed = useConnectionMessageClaimed();
  const shown = problem && !claimed ? problem : null;
  const copy = shown && connectionCopy(shown);
  const pending = shown && pendingWritesText(shown.pendingWrites);
  return (
    <div className="connection-banner" role="status">
      {shown && copy && (
        <Callout tone="warning" title={copy.title} actions={reloadAction(shown, "sm")}>
          <p>{copy.description}</p>
          {pending && <p>{pending}</p>}
        </Callout>
      )}
    </div>
  );
}
