/**
 * Monta o `NFe` 4.00 (sem assinatura) de um pedido já conferido por `checkNfeRequest` e da
 * numeração que a plataforma reservou. A ordem dos elementos segue o leiaute do PL 010i fixado em
 * `schemas/nfe-4.00-010i`; o XSD confere o resultado depois de assinado.
 */
import { randomInt } from "node:crypto";
import { accessKeyDigit } from "@freecorps/fiscal-core";
import { fail, NFE_NS, realDateTime } from "../xml.js";
import {
  checkNfeRequest,
  type NfeAddress,
  type NfeContribution,
  type NfeIssueRequest,
  type NfeItem,
  type NfeTotals,
} from "./request.js";

/** O que a plataforma decide e guarda no snapshot antes da primeira transmissão. */
export interface NfeAssignment {
  /** `homologation` sai com tpAmb 2 e os textos obrigatórios de homologação. */
  environment: "production" | "homologation";
  /** Série de 0 a 889 (ADR 0016, §4), sem zeros à esquerda. */
  series: string;
  /** Número de 1 a 999999999, sem zeros à esquerda. */
  number: string;
  /** `cNF`, oito dígitos; gere com `newNumericCode`. */
  numericCode: string;
  /** Instante da emissão, ISO 8601 com `Z` ou deslocamento; vira hora de Brasília. */
  issuedAt: string;
  /** `verProc`: versão do aplicativo emissor. */
  software: string;
}

export interface BuiltNfe {
  xml: string;
  accessKey: string;
  /** `dhEmi` como foi para o XML, em hora de Brasília. */
  issuedAt: string;
}

/** Literal da regra 598 (MOC 7.0, E03-10) para o nome do destinatário em homologação. */
export const HOMOLOGATION_RECIPIENT_NAME =
  "NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL";

/** Valores de `cNF` que a regra 897 (MOC 7.0, B09-20, NT 2019.001) recusa. */
const FORBIDDEN_NUMERIC_CODES = new Set([
  ...Array.from({ length: 10 }, (_, digit) => String(digit).repeat(8)),
  "12345678",
  "23456789",
  "34567890",
  "45678901",
  "56789012",
  "67890123",
  "78901234",
  "89012345",
  "90123456",
  "01234567",
]);

function validNumericCode(code: string, number: string): boolean {
  return (
    /^\d{8}$/.test(code) &&
    !FORBIDDEN_NUMERIC_CODES.has(code) &&
    code.replace(/^0+(?=.)/, "") !== number
  );
}

/** `cNF` aleatório que a regra 897 aceita para o número dado. */
export function newNumericCode(number: string, draw: () => number = () => randomInt(100_000_000)) {
  for (;;) {
    const code = String(draw()).padStart(8, "0");
    if (validNumericCode(code, number)) return code;
  }
}

const BRASILIA_OFFSET_MS = 3 * 60 * 60 * 1000;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
/** Hora de Brasília (-03:00 fixo, sem horário de verão desde 2019), sem frações de segundo. */
function brasilia(instant: string): string {
  if (!INSTANT.test(instant) || !realDateTime(instant))
    fail("NFE_ISSUE_ISSUED_AT_INVALID", "issuedAt");
  return new Date(Date.parse(instant) - BRASILIA_OFFSET_MS)
    .toISOString()
    .replace(/\.\d{3}Z$/, "-03:00");
}

const escape = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
const tag = (name: string, value: string | undefined) =>
  value === undefined ? "" : `<${name}>${escape(value)}</${name}>`;

function address(name: "enderEmit" | "enderDest", value: NfeAddress) {
  return (
    `<${name}>` +
    tag("xLgr", value.street) +
    tag("nro", value.number) +
    tag("xCpl", value.complement) +
    tag("xBairro", value.district) +
    tag("cMun", value.cityCode) +
    tag("xMun", value.cityName) +
    tag("UF", value.state) +
    tag("CEP", value.postalCode) +
    "<cPais>1058</cPais><xPais>BRASIL</xPais>" +
    tag("fone", value.phone) +
    `</${name}>`
  );
}

function contribution(name: "PIS" | "COFINS", value: NfeContribution) {
  if (value.cst === "01" || value.cst === "02" || value.cst === "49" || value.cst === "99") {
    // 49 e 99 vão no grupo Outr, na escolha por alíquota (vBC e percentual), como o Aliq.
    const group = value.cst === "01" || value.cst === "02" ? "Aliq" : "Outr";
    return (
      `<${name}><${name}${group}>` +
      tag("CST", value.cst) +
      tag("vBC", value.base) +
      tag("p" + name, value.rate) +
      tag("v" + name, value.amount) +
      `</${name}${group}></${name}>`
    );
  }
  return `<${name}><${name}NT>${tag("CST", value.cst)}</${name}NT></${name}>`;
}

function icms(value: NfeItem["icms"]) {
  if (value.cst === "102" || value.cst === "103" || value.cst === "300" || value.cst === "400")
    return `<ICMS><ICMSSN102>${tag("orig", value.origin)}${tag("CSOSN", value.cst)}</ICMSSN102></ICMS>`;
  const head = tag("orig", value.origin) + tag("CST", value.cst);
  if (value.cst !== "00" && value.cst !== "20") return `<ICMS><ICMS40>${head}</ICMS40></ICMS>`;
  // modBC 3: valor da operação, a base da venda de mercadoria sem pauta nem preço tabelado.
  const reduction = value.cst === "20" ? tag("pRedBC", value.baseReduction) : "";
  return (
    `<ICMS><ICMS${value.cst}>${head}<modBC>3</modBC>${reduction}` +
    tag("vBC", value.base) +
    tag("pICMS", value.rate) +
    tag("vICMS", value.amount) +
    `</ICMS${value.cst}></ICMS>`
  );
}

function det(value: NfeItem, index: number) {
  const gtin = value.gtin ?? "SEM GTIN";
  const g = value.ibsCbs;
  return (
    `<det nItem="${index + 1}"><prod>` +
    tag("cProd", value.code) +
    tag("cEAN", gtin) +
    tag("xProd", value.description) +
    tag("NCM", value.ncm) +
    tag("CFOP", value.cfop) +
    tag("uCom", value.unit) +
    tag("qCom", value.quantity) +
    tag("vUnCom", value.unitPrice) +
    tag("vProd", value.total) +
    tag("cEANTrib", gtin) +
    tag("uTrib", value.unit) +
    tag("qTrib", value.quantity) +
    tag("vUnTrib", value.unitPrice) +
    tag("vFrete", value.freight) +
    tag("vSeg", value.insurance) +
    tag("vDesc", value.discount) +
    tag("vOutro", value.other) +
    "<indTot>1</indTot>" +
    tag("cAtivSN", value.simplesActivity) +
    "</prod><imposto>" +
    icms(value.icms) +
    contribution("PIS", value.pis) +
    contribution("COFINS", value.cofins) +
    (g === undefined ? "" : ibsCbs(g)) +
    (value.ibsCbsSimples === undefined ? "" : ibsCbsSimples(value.ibsCbsSimples)) +
    "</imposto></det>"
  );
}

function ibsCbs(g: NonNullable<NfeItem["ibsCbs"]>) {
  return (
    "<IBSCBS>" +
    tag("CST", g.cst) +
    tag("cClassTrib", g.classification) +
    "<gIBSCBS>" +
    tag("vBC", g.base) +
    `<gIBSUF>${tag("pIBSUF", g.stateRate)}${tag("vIBSUF", g.stateAmount)}</gIBSUF>` +
    `<gIBSMun>${tag("pIBSMun", g.municipalRate)}${tag("vIBSMun", g.municipalAmount)}</gIBSMun>` +
    tag("vIBS", g.ibsAmount) +
    `<gCBS>${tag("pCBS", g.cbsRate)}${tag("vCBS", g.cbsAmount)}</gCBS>` +
    "</gIBSCBS></IBSCBS>"
  );
}

/** Simples sem regime regular: `gTribSN` no lugar do `gIBSCBS` (NT 2026.005, 2.3). */
function ibsCbsSimples(g: NonNullable<NfeItem["ibsCbsSimples"]>) {
  return (
    "<IBSCBS>" +
    tag("CST", g.cst) +
    tag("cClassTrib", g.classification) +
    "<gTribSN>" +
    `<gIBSSN>${tag("pIBSSN", g.ibsRate)}${tag("vIBSSN", g.ibsAmount)}</gIBSSN>` +
    `<gCBSSN>${tag("pCBSSN", g.cbsRate)}${tag("vCBSSN", g.cbsAmount)}</gCBSSN>` +
    "</gTribSN></IBSCBS>"
  );
}

/** O total acompanha os itens: sem grupo neles, sem `IBSCBSTot` (W34-20). */
function ibsCbsTotal(mode: ReturnType<typeof checkNfeRequest>["ibsCbs"], totals: NfeTotals) {
  if (mode === "none") return "";
  if (mode === "simples")
    return (
      "<IBSCBSTot><gTribSN>" +
      tag("vIBSSN", totals.ibsSimples) +
      tag("vCBSSN", totals.cbsSimples) +
      "</gTribSN></IBSCBSTot>"
    );
  return (
    "<IBSCBSTot>" +
    tag("vBCIBSCBS", totals.ibsCbsBase) +
    "<gIBS><gIBSUF><vDif>0.00</vDif><vDevTrib>0.00</vDevTrib>" +
    tag("vIBSUF", totals.ibsState) +
    "</gIBSUF><gIBSMun><vDif>0.00</vDif><vDevTrib>0.00</vDevTrib>" +
    tag("vIBSMun", totals.ibsMunicipal) +
    "</gIBSMun>" +
    tag("vIBS", totals.ibs) +
    "<vCredPres>0.00</vCredPres><vCredPresCondSus>0.00</vCredPresCondSus></gIBS>" +
    "<gCBS><vDif>0.00</vDif><vDevTrib>0.00</vDevTrib>" +
    tag("vCBS", totals.cbs) +
    "<vCredPres>0.00</vCredPres><vCredPresCondSus>0.00</vCredPresCondSus></gCBS>" +
    "</IBSCBSTot>"
  );
}

/**
 * Confere o pedido e a numeração, calcula a chave de acesso e monta o `NFe` sem assinatura. A
 * mesma entrada produz os mesmos bytes: a plataforma guarda o XML assinado e nunca remonta o de um
 * número reservado.
 */
export function buildNfe(request: NfeIssueRequest, assignment: NfeAssignment): BuiltNfe {
  if (!assignment || typeof assignment !== "object") fail("NFE_ISSUE_FIELD_INVALID", "assignment");
  const issuedAt = brasilia(assignment.issuedAt);
  const { stateCode, ibsCbs: ibsCbsMode } = checkNfeRequest(request, issuedAt.slice(0, 10));
  const { series, number, numericCode, environment } = assignment;
  if (environment !== "production" && environment !== "homologation")
    fail("NFE_ISSUE_ENVIRONMENT_INVALID", "environment");
  if (typeof series !== "string" || !/^(?:0|[1-9]\d{0,2})$/.test(series) || Number(series) > 889)
    fail("NFE_ISSUE_SERIES_INVALID", "series");
  if (typeof number !== "string" || !/^[1-9]\d{0,8}$/.test(number))
    fail("NFE_ISSUE_NUMBER_INVALID", "number");
  if (typeof numericCode !== "string" || !validNumericCode(numericCode, number))
    fail("NFE_ISSUE_NUMERIC_CODE_INVALID", "numericCode");
  if (
    typeof assignment.software !== "string" ||
    !/^[!-~](?:[ -~]{0,18}[!-~])?$/.test(assignment.software)
  )
    fail("NFE_ISSUE_FIELD_INVALID", "software");
  const tpAmb = environment === "production" ? "1" : "2";

  const base =
    stateCode +
    issuedAt.slice(2, 4) +
    issuedAt.slice(5, 7) +
    request.issuer.cnpj +
    "55" +
    series.padStart(3, "0") +
    number.padStart(9, "0") +
    "1" +
    numericCode;
  const digit = accessKeyDigit(base);
  const accessKey = base + digit;
  const { issuer, recipient, totals } = request;
  const recipientName = tpAmb === "2" ? HOMOLOGATION_RECIPIENT_NAME : recipient.name;

  const xml =
    `<NFe xmlns="${NFE_NS}"><infNFe Id="NFe${accessKey}" versao="4.00"><ide>` +
    tag("cUF", stateCode) +
    tag("cNF", numericCode) +
    tag("natOp", request.operationNature) +
    "<mod>55</mod>" +
    tag("serie", series) +
    tag("nNF", number) +
    tag("dhEmi", issuedAt) +
    "<tpNF>1</tpNF><idDest>1</idDest>" +
    tag("cMunFG", issuer.address.cityCode) +
    "<tpImp>1</tpImp><tpEmis>1</tpEmis>" +
    tag("cDV", digit) +
    tag("tpAmb", tpAmb) +
    "<finNFe>1</finNFe><indFinal>0</indFinal>" +
    tag("indPres", request.presence) +
    // Sem intermediador nesta entrega; o grupo infIntermed fica de fora.
    "<indIntermed>0</indIntermed><procEmi>0</procEmi>" +
    tag("verProc", assignment.software) +
    "</ide><emit>" +
    tag("CNPJ", issuer.cnpj) +
    tag("xNome", issuer.name) +
    tag("xFant", issuer.tradeName) +
    address("enderEmit", issuer.address) +
    tag("IE", issuer.stateRegistration) +
    tag("CRT", issuer.taxRegime) +
    tag("tpRegimeIBSCBS", issuer.regularIbsCbs ? "1" : undefined) +
    "</emit><dest>" +
    tag("CNPJ", recipient.cnpj) +
    tag("xNome", recipientName) +
    address("enderDest", recipient.address) +
    "<indIEDest>1</indIEDest>" +
    tag("IE", recipient.stateRegistration) +
    tag("email", recipient.email) +
    "</dest>" +
    request.items.map(det).join("") +
    "<total><ICMSTot>" +
    tag("vBC", totals.icmsBase) +
    tag("vICMS", totals.icms) +
    "<vICMSDeson>0.00</vICMSDeson><vFCP>0.00</vFCP><vBCST>0.00</vBCST><vST>0.00</vST>" +
    "<vFCPST>0.00</vFCPST><vFCPSTRet>0.00</vFCPSTRet>" +
    tag("vProd", totals.products) +
    tag("vFrete", totals.freight) +
    tag("vSeg", totals.insurance) +
    tag("vDesc", totals.discount) +
    "<vII>0.00</vII><vIPI>0.00</vIPI><vIPIDevol>0.00</vIPIDevol>" +
    tag("vPIS", totals.pis) +
    tag("vCOFINS", totals.cofins) +
    tag("vOutro", totals.other) +
    tag("vNF", totals.invoice) +
    "</ICMSTot>" +
    ibsCbsTotal(ibsCbsMode, totals) +
    "</total>" +
    `<transp>${tag("modFrete", request.freightMode)}</transp><pag>` +
    request.payments
      .map(
        (payment) =>
          `<detPag>${tag("tPag", payment.method)}${tag("vPag", payment.amount)}</detPag>`,
      )
      .join("") +
    "</pag>" +
    (request.additionalInfo === undefined
      ? ""
      : `<infAdic>${tag("infCpl", request.additionalInfo)}</infAdic>`) +
    (request.technicalResponsible === undefined
      ? ""
      : "<infRespTec>" +
        tag("CNPJ", request.technicalResponsible.cnpj) +
        tag("xContato", request.technicalResponsible.contact) +
        tag("email", request.technicalResponsible.email) +
        tag("fone", request.technicalResponsible.phone) +
        "</infRespTec>") +
    "</infNFe></NFe>";
  return { xml, accessKey, issuedAt };
}
