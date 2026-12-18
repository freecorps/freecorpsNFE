/**
 * Pedidos e respostas dos web services da SEFAZ autorizadora (ADR 0016, §4 e §6), sem rede. Quem
 * chama o fisco é a plataforma, com o A1 do cofre, só para a origem da tabela de
 * `authorities.ts`. `soapResult` é genérico para que a #595 leia `retEnvEvento` e `retInutNFe`.
 */
import { NfeError } from "../errors.js";
import { NFE_NS, checkXml, child, dom, text, value } from "../xml.js";
import { readProtocol } from "./authorization.js";
import type { NfeConsultOutcome, NfeReceiptOutcome, NfeSubmitOutcome } from "./authorization.js";
import { nfeSoapRequest, type NfeAuthority } from "./authorities.js";

const PROLOG = /^\s*<\?xml[^?]*\?>\s*/;
const invalid = (field: string): never => {
  throw new NfeError("NFE_AUTHORITY_REQUEST_INVALID", field);
};

/** `consStatServ`: o serviço da UF está operando? */
export function statusRequest(authority: NfeAuthority) {
  return nfeSoapRequest(
    authority,
    "status",
    `<consStatServ xmlns="${NFE_NS}" versao="4.00"><tpAmb>2</tpAmb>` +
      `<cUF>${authority.stateCode}</cUF><xServ>STATUS</xServ></consStatServ>`,
  );
}

/**
 * `enviNFe` síncrono (`indSinc` 1) com o `NFe` assinado guardado, byte a byte depois do prólogo.
 * `lotId` é o `idLote` (1 a 15 dígitos), só controle do envio.
 */
export function authorizeRequest(authority: NfeAuthority, signedNfeXml: string, lotId: string) {
  if (!/^\d{1,15}$/.test(lotId)) invalid("idLote");
  const nfe = signedNfeXml.replace(PROLOG, "");
  if (!nfe.startsWith("<NFe ") || !nfe.endsWith("</NFe>")) invalid("NFe");
  return nfeSoapRequest(
    authority,
    "authorize",
    `<enviNFe xmlns="${NFE_NS}" versao="4.00"><idLote>${lotId}</idLote><indSinc>1</indSinc>${nfe}</enviNFe>`,
  );
}

/** `consReciNFe`: o resultado de um lote recebido com recibo (cStat 103). */
export function receiptRequest(authority: NfeAuthority, receipt: string) {
  if (!/^\d{15}$/.test(receipt)) invalid("nRec");
  return nfeSoapRequest(
    authority,
    "receipt",
    `<consReciNFe xmlns="${NFE_NS}" versao="4.00"><tpAmb>2</tpAmb><nRec>${receipt}</nRec></consReciNFe>`,
  );
}

/** `consSitNFe`: a situação da NF-e pela chave de acesso. */
export function consultRequest(authority: NfeAuthority, accessKey: string) {
  if (!/^\d{6}[A-Z0-9]{12}\d{26}$/.test(accessKey)) invalid("chNFe");
  return nfeSoapRequest(
    authority,
    "consult",
    `<consSitNFe xmlns="${NFE_NS}" versao="4.00"><tpAmb>2</tpAmb><xServ>CONSULTAR</xServ>` +
      `<chNFe>${accessKey}</chNFe></consSitNFe>`,
  );
}

/** Resposta lida do fisco: até 2 MiB, como o `certificateRequest` limita. */
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/**
 * O único elemento `root` da resposta, no namespace da NF-e, com `tpAmb` 2. Lança `NfeError`
 * (`NFE_AUTHORITY_RESPONSE_INVALID`) para resposta grande, ilegível, ambígua ou de outro ambiente.
 */
export function soapResult(body: Uint8Array | string, root: string) {
  const raw =
    typeof body === "string" ? body : new TextDecoder("utf-8", { fatal: true }).decode(body);
  if (raw.length > MAX_RESPONSE_BYTES) throw new NfeError("NFE_AUTHORITY_RESPONSE_INVALID", "size");
  let element: Element;
  try {
    const nodes = dom(checkXml(raw)).getElementsByTagNameNS(NFE_NS, root);
    if (nodes.length !== 1) throw 0;
    element = nodes[0]!;
  } catch {
    throw new NfeError("NFE_AUTHORITY_RESPONSE_INVALID", root);
  }
  if (value(element, "tpAmb", true) !== "2")
    throw new NfeError("NFE_AUTHORITY_RESPONSE_INVALID", "tpAmb");
  return { raw, element, status: text(element, "cStat"), reason: value(element, "xMotivo", true) };
}

/**
 * Os bytes do único `protNFe` da resposta, como o fisco os mandou: o `nfeProc` os repete, e o
 * `digVal` é conferido sobre eles. Só ganha o `xmlns` quando o herdava do elemento de fora.
 */
function protocolSlice(raw: string): string {
  const matches = raw.match(/<protNFe\b[^>]*>[\s\S]*?<\/protNFe>/g);
  if (matches?.length !== 1) throw new NfeError("NFE_AUTHORITY_RESPONSE_INVALID", "protNFe");
  const slice = matches[0];
  return /^<protNFe\b[^>]*\sxmlns=/.test(slice)
    ? slice
    : slice.replace(/^<protNFe\b/, `<protNFe xmlns="${NFE_NS}"`);
}

/**
 * Não analisou a nota por motivo do lado do fisco: serviço paralisado (108, 109), LCR do
 * certificado indisponível (286), consumo indevido (656), erro não catalogado (999).
 */
const NOT_PROCESSED = new Set(["108", "109", "286", "656", "999"]);
const DUPLICATE = "204";

/** O desfecho de um `protNFe` desta chave. Outra chave ou outro ambiente: incerto. */
function protocolOutcome(raw: string, accessKey: string): NfeSubmitOutcome {
  let slice: string;
  let protocol: ReturnType<typeof readProtocol>;
  try {
    slice = protocolSlice(raw);
    protocol = readProtocol(slice);
  } catch {
    return { kind: "uncertain", code: "NFE_PROTOCOL_INVALID" };
  }
  if (protocol.accessKey !== accessKey || protocol.environment !== "2")
    return { kind: "uncertain", code: "NFE_PROTOCOL_MISMATCH" };
  if (protocol.kind !== "other") return { kind: "protocol", protocolXml: slice };
  if (protocol.status === DUPLICATE) return { kind: "duplicate", code: "NFE_DUPLICATE" };
  if (NOT_PROCESSED.has(protocol.status))
    return { kind: "transient", code: "NFE_AUTHORITY_UNAVAILABLE" };
  // 539 (duplicidade com diferença na chave) também: outra nota ocupa o número, e reenviar não
  // muda isso.
  return {
    kind: "rejected",
    code: protocol.status,
    message: protocol.reason ?? "Rejeição do autorizador.",
  };
}

/** Rejeição do lote inteiro, sem `protNFe`: a nota não foi aceita para análise. */
function batchOutcome(status: string, reason: string | null): NfeSubmitOutcome {
  if (NOT_PROCESSED.has(status) || !/^[2-8]\d\d$/.test(status))
    return { kind: "transient", code: "NFE_AUTHORITY_UNAVAILABLE" };
  return { kind: "rejected", code: status, message: reason ?? "Rejeição do autorizador." };
}

export type NfeAuthorizationReply = NfeSubmitOutcome | { kind: "receipt"; receipt: string };

/**
 * `retEnviNFe` do envio síncrono. 104: o `protNFe` decide (autorização, denegação, duplicidade ou
 * rejeição). 103: o fisco processa depois, com recibo. Ilegível: incerto, porque a nota pode ter
 * chegado.
 */
export function readAuthorization(
  body: Uint8Array | string,
  accessKey: string,
): NfeAuthorizationReply {
  let result: ReturnType<typeof soapResult>;
  try {
    result = soapResult(body, "retEnviNFe");
  } catch {
    return { kind: "uncertain", code: "NFE_RESPONSE_INVALID" };
  }
  if (result.status === "104") return protocolOutcome(result.raw, accessKey);
  if (result.status === "103") {
    const receipt = value(child(result.element, "infRec", true) ?? result.element, "nRec", true);
    return receipt && /^\d{15}$/.test(receipt)
      ? { kind: "receipt", receipt }
      : { kind: "uncertain", code: "NFE_RESPONSE_INVALID" };
  }
  return batchOutcome(result.status, result.reason);
}

export type NfeReceiptReply = NfeReceiptOutcome;

/**
 * `retConsReciNFe`. 104: o `protNFe` decide. 105: ainda em processamento. 106: o fisco não acha o
 * lote, e só a consulta pela chave diz se a nota existe.
 */
export function readReceipt(body: Uint8Array | string, accessKey: string): NfeReceiptReply {
  let result: ReturnType<typeof soapResult>;
  try {
    result = soapResult(body, "retConsReciNFe");
  } catch {
    return { kind: "uncertain", code: "NFE_RESPONSE_INVALID" };
  }
  if (result.status === "104") return protocolOutcome(result.raw, accessKey);
  if (result.status === "105") return { kind: "pending" };
  if (result.status === "106") return { kind: "missing" };
  return { kind: "uncertain", code: "NFE_RECEIPT_UNCERTAIN" };
}

const FOUND = new Set(["100", "150", "110", "301", "302", "303"]);

/**
 * `retConsSitNFe` da chave. Só a 217 ("NF-e não consta na base de dados da SEFAZ") com o
 * `chNFe` ecoado igual é inexistência conclusiva. Autorizada ou denegada com o `protNFe` desta
 * chave: `found`. Cancelada (101, 151, 155) fica incerta até a #595: nada aqui cancela, então é
 * um cancelamento de fora que alguém precisa ver. O resto (562, 613, 656, paralisação): incerto.
 */
export function readConsult(body: Uint8Array | string, accessKey: string): NfeConsultOutcome {
  let result: ReturnType<typeof soapResult>;
  try {
    result = soapResult(body, "retConsSitNFe");
  } catch {
    return { kind: "uncertain", code: "NFE_RESPONSE_INVALID" };
  }
  if (value(result.element, "chNFe", true) !== accessKey)
    return { kind: "uncertain", code: "NFE_PROTOCOL_MISMATCH" };
  if (result.status === "217") return { kind: "absent" };
  if (!FOUND.has(result.status)) return { kind: "uncertain", code: "NFE_CONSULT_UNCERTAIN" };
  const outcome = protocolOutcome(result.raw, accessKey);
  return outcome.kind === "protocol"
    ? { kind: "found", protocolXml: outcome.protocolXml }
    : { kind: "uncertain", code: "NFE_CONSULT_UNCERTAIN" };
}

/** `retConsStatServ`: 107 é "Serviço em Operação"; qualquer outra coisa, espere. */
export function readStatus(
  body: Uint8Array | string,
): { kind: "ready" } | { kind: "transient"; code: string } {
  try {
    if (soapResult(body, "retConsStatServ").status === "107") return { kind: "ready" };
  } catch {
    // Ilegível: nada foi enviado, então só espera.
  }
  return { kind: "transient", code: "NFE_AUTHORITY_UNAVAILABLE" };
}
