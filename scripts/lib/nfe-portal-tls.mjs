import tls from "node:tls";
import { ROOT_YR_BY_X1 } from "../../platform/convex/lib/nfePortalTrust.ts";

/**
 * `fetch` que conhece também o elo de `ROOT_YR_BY_X1`, com o TLS sempre verificado. No Node, a primeira chamada
 * acrescenta o elo à lista padrão do processo inteiro. Isso não aceita emissor novo: quem encadeia
 * na Root YR já é aceito pela X1 quando o servidor envia o elo.
 */
export function portalFetch(url, init) {
  const trusted = tls.getCACertificates("default");
  // O fetch do Node lê a lista padrão do processo; o do Bun a ignora e lê `tls.ca`.
  if (process.versions.bun)
    return fetch(url, { ...init, tls: { ca: [...trusted, ROOT_YR_BY_X1] } });
  if (!trusted.includes(ROOT_YR_BY_X1)) tls.setDefaultCACertificates([...trusted, ROOT_YR_BY_X1]);
  return fetch(url, init);
}

/** Mensagem de uma falha de `fetch` com o código da causa, que o Node deixa só em `cause`. */
export function fetchFailure(error) {
  const code = error.cause?.code ?? error.code;
  return typeof code === "string" ? `${error.message} (${code})` : error.message;
}
