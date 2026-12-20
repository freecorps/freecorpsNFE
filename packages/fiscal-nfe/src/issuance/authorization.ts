/**
 * Autorização da NF-e emitida (ADR 0016, §4 a §6), sem rede: o contrato que todo autorizador
 * cumpre (o simulado do sandbox hoje, o web service da SEFAZ na #594), a leitura do `protNFe` e a
 * montagem do `nfeProc`. Quem fala com o autorizador é a plataforma; aqui só o formato.
 */
import { validateAccessKey } from "@freecorps/fiscal-core";
import { NFE_NS, checkXml, dom, fail, required, text, value } from "../xml.js";

/**
 * Resposta ao envio do `NFe` assinado. `protocol`: o fisco decidiu e devolveu o `protNFe`
 * (autorização ou denegação, lidas por `readProtocol`). `rejected`: rejeição definitiva, sem
 * protocolo. `duplicate`: o fisco já tem uma NF-e com esta chave ("Duplicidade de NF-e"), resolvida
 * pela consulta. `transient`: o fisco não processou (serviço paralisado, 5xx). `uncertain`: não se
 * sabe se chegou (timeout, conexão perdida, resposta ilegível).
 */
export type NfeSubmitOutcome =
  | { kind: "protocol"; protocolXml: string }
  | { kind: "rejected"; code: string; message: string }
  | { kind: "duplicate"; code: string }
  | { kind: "transient"; code: string }
  | { kind: "uncertain"; code: string };

/**
 * Consulta pela chave (`NFeConsultaProtocolo4`). Só `absent`, a resposta conclusiva de que a chave
 * não consta, libera o reenvio dos mesmos bytes; qualquer outra resposta mantém a reconciliação.
 */
export type NfeConsultOutcome =
  | { kind: "found"; protocolXml: string }
  | { kind: "absent" }
  | { kind: "uncertain"; code: string };

/**
 * Resultado de um lote recebido com recibo (`NFeRetAutorizacao4`): o desfecho do envio, `pending`
 * (ainda em processamento) ou `missing` (o fisco não acha o recibo; só a consulta pela chave diz
 * se a nota existe).
 */
export type NfeReceiptOutcome = NfeSubmitOutcome | { kind: "pending" } | { kind: "missing" };

/**
 * O ponto de troca do provedor: a plataforma escolhe um por transporte. `submit` pode devolver
 * `receipt` quando o autorizador processa depois (cStat 103). `status` e `receipt` só existem no
 * autorizador real: o status roda antes de marcar o envio, e o recibo guardado é consultado antes
 * da chave.
 */
export interface NfeAuthorizer {
  submit(
    signedNfeXml: string,
    accessKey: string,
  ): Promise<NfeSubmitOutcome | { kind: "receipt"; receipt: string }>;
  consult(accessKey: string): Promise<NfeConsultOutcome>;
  status?(): Promise<{ kind: "ready" } | { kind: "transient"; code: string }>;
  receipt?(receipt: string, accessKey: string): Promise<NfeReceiptOutcome>;
}

/** cStat de autorização (100 e 150, fora de prazo) e de denegação (110, 301, 302, 303). */
const AUTHORIZED = new Set(["100", "150"]);
const DENIED = new Set(["110", "301", "302", "303"]);

export interface NfeProtocol {
  kind: "authorized" | "denied" | "other";
  accessKey: string;
  environment: "1" | "2";
  status: string;
  reason: string | null;
  number: string | null;
  receivedAt: string | null;
  digest: string | null;
}

/** Lê um `protNFe` isolado (raiz `protNFe` no namespace da NF-e). Lança `NfeError` se ilegível. */
export function readProtocol(protocolXml: string): NfeProtocol {
  const root = dom(checkXml(protocolXml)).documentElement!;
  if (root.namespaceURI !== NFE_NS || root.localName !== "protNFe")
    fail("NFE_PROTOCOL_INVALID", "protNFe");
  const info = required(root, "infProt");
  const status = text(info, "cStat");
  const accessKey = text(info, "chNFe");
  // A chave alfanumérica (NT 2025.002) também vale: o formato é o do validador comum.
  if (!validateAccessKey(accessKey).ok) fail("NFE_PROTOCOL_INVALID", "chNFe");
  return {
    kind: AUTHORIZED.has(status) ? "authorized" : DENIED.has(status) ? "denied" : "other",
    accessKey,
    environment: tpAmbOf(info),
    status,
    reason: value(info, "xMotivo", true),
    number: value(info, "nProt", true),
    receivedAt: value(info, "dhRecbto", true),
    digest: value(info, "digVal", true),
  };
}

/**
 * Se o protocolo é o da nota guardada: mesma chave, mesmo ambiente e o `digVal` igual ao
 * `DigestValue` da assinatura guardada (ADR 0016, §4). Um protocolo de outro XML com a mesma
 * chave nunca vale para esta emissão.
 */
export function protocolMatches(
  protocol: NfeProtocol,
  expected: { accessKey: string; environment: "1" | "2"; digest: string },
) {
  return (
    protocol.accessKey === expected.accessKey &&
    protocol.environment === expected.environment &&
    protocol.digest === expected.digest
  );
}

const PROLOG = /^\s*<\?xml[^?]*\?>\s*/;

/** `nfeProc` 4.00: o `NFe` assinado guardado, byte a byte, seguido do `protNFe` do fisco. */
export function buildNfeProc(signedNfeXml: string, protocolXml: string): string {
  const nfe = signedNfeXml.replace(PROLOG, "");
  const protocol = protocolXml.replace(PROLOG, "");
  if (!nfe.startsWith("<NFe") || !protocol.startsWith("<protNFe"))
    fail("NFE_PROTOCOL_INVALID", "nfeProc");
  return `<?xml version="1.0" encoding="UTF-8"?><nfeProc xmlns="${NFE_NS}" versao="4.00">${nfe}${protocol}</nfeProc>`;
}

const escapeXml = (raw: string) => raw.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/**
 * Serializa um `protNFe` com os campos dados. Só o autorizador simulado do sandbox monta um
 * protocolo: o real vem pronto do fisco.
 */
export function protocolXml(fields: {
  environment: "1" | "2";
  appVersion: string;
  accessKey: string;
  receivedAt: string;
  number: string;
  digest: string;
  status: string;
  reason: string;
}): string {
  return (
    `<protNFe xmlns="${NFE_NS}" versao="4.00"><infProt>` +
    `<tpAmb>${fields.environment}</tpAmb><verAplic>${escapeXml(fields.appVersion)}</verAplic>` +
    `<chNFe>${fields.accessKey}</chNFe><dhRecbto>${fields.receivedAt}</dhRecbto>` +
    `<nProt>${fields.number}</nProt><digVal>${fields.digest}</digVal>` +
    `<cStat>${fields.status}</cStat><xMotivo>${escapeXml(fields.reason)}</xMotivo>` +
    `</infProt></protNFe>`
  );
}

function tpAmbOf(info: Element): "1" | "2" {
  const tpAmb = text(info, "tpAmb");
  return tpAmb === "1" || tpAmb === "2" ? tpAmb : fail("NFE_PROTOCOL_INVALID", "tpAmb");
}
