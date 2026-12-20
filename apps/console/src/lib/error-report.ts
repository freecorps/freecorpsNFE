import { ConvexError } from "convex/values";
import { bundleFrame, parseErrorReport, type ErrorReport } from "../../../../platform/error-report";
import { PageOfflineError } from "./connection";
import { version } from "./environment";

/**
 * Erros inesperados do console chegam ao operador (#665): uma tela que quebrou, uma exceção fora
 * do React, uma promessa rejeitada sem tratamento e uma função do Convex que falhou sem resposta
 * do domínio. O relato vai ao `/api/errors` do Worker (apps/console/error-relay.ts), saneado
 * aqui por `parseErrorReport`: rota-modelo, tipo, mensagem só quando é uma frase conhecida do
 * motor, quadro do bundle e revisão. Recusa do domínio (`ConvexError`), queda de rede e chunk que não
 * chegou não são defeito e não saem. No máximo cinco relatos distintos por carga da página.
 */
export const ERROR_PATH = "/api/errors";
const PAGE_LIMIT = 5;
const NETWORK =
  /failed to fetch|networkerror|network error|load failed|connection lost|dynamically imported module|importing a module script failed|chunkloaderror|loading chunk|resizeobserver loop/i;
const SERVER = /\[CONVEX [QMA]\(([\w/.-]+:\w+)\)\]/;

let currentRoute: () => string | undefined = () => undefined;
const sent = new Set<string>();

/** O relato de uma falha, ou `null` quando ela não é defeito a relatar. */
export function describeError(failure: unknown, where: string | undefined): ErrorReport | null {
  // Ao recuperar a renderização, o React publica o #520 com o quadro do próprio React.
  // Só a causa permite distinguir uma recusa esperada de um defeito na tela.
  const error =
    failure instanceof Error &&
    failure.message.startsWith("Minified React error #520;") &&
    failure.cause instanceof Error
      ? failure.cause
      : failure;
  if (error instanceof ConvexError || error instanceof PageOfflineError) return null;
  const message =
    error instanceof Error ? error.message : typeof error === "string" ? error : String(error);
  if (NETWORK.test(message) || message === "Script error.") return null;
  // Função do Convex que lançou algo que não é resposta do domínio: o defeito é do backend.
  const server = message.match(SERVER);
  if (server)
    return parseErrorReport({
      source: "convex",
      kind: "ServerError",
      where: server[1],
      sha: version,
    });
  return parseErrorReport({
    source: "console",
    kind: error instanceof Error ? error.name : "Error",
    where: where ?? "unknown",
    message,
    frame: error instanceof Error ? bundleFrame(error.stack) : undefined,
    sha: version,
  });
}

/** Relata uma falha uma vez por carga da página. Só no build publicado; nunca lança. */
export function reportError(error: unknown, send: (body: string) => void = beacon) {
  if (!import.meta.env.PROD && send === beacon) return;
  let report: ErrorReport | null;
  try {
    report = describeError(error, currentRoute());
  } catch {
    return;
  }
  if (!report) return;
  const key = [report.source, report.kind, report.where, report.message, report.frame].join("|");
  if (sent.has(key) || sent.size >= PAGE_LIMIT) return;
  sent.add(key);
  try {
    send(JSON.stringify(report));
  } catch {
    /* O relato é o melhor esforço: nunca vira outra falha da tela. */
  }
}

/**
 * `fetch` com `keepalive`, que sobrevive à saída da página, no modo `cors`: só assim o navegador
 * manda a origem verdadeira sob o `Referrer-Policy: no-referrer` do site. Um `sendBeacon` de
 * texto sai `no-cors`, com `Origin: null`, e o Worker o recusaria.
 */
function beacon(body: string) {
  void fetch(ERROR_PATH, {
    method: "POST",
    body,
    headers: { "Content-Type": "application/json" },
    keepalive: true,
    credentials: "omit",
    mode: "cors",
  }).catch(() => undefined);
}

/**
 * Liga os relatos de fora do React. `route` devolve a rota-modelo atual
 * (`/_authenticated/app/$organizationSlug/documents`), nunca o endereço, que leva o slug da
 * organização e ids. Um erro de script de outra origem (extensão do navegador) não é do console.
 */
export function installErrorReporting(
  route: () => string | undefined,
  target: Window = window,
  send: (body: string) => void = beacon,
) {
  currentRoute = route;
  target.addEventListener("error", (event) => {
    if (event.filename && !event.filename.startsWith(target.location.origin)) return;
    reportError(event.error ?? event.message, send);
  });
  target.addEventListener("unhandledrejection", (event) => reportError(event.reason, send));
}

/** Só para os testes: esquece os relatos já feitos nesta carga. */
export function resetErrorReporting() {
  sent.clear();
  currentRoute = () => undefined;
}
