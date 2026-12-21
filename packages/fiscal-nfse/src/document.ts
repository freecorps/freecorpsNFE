/**
 * Leitura do XML da NFS-e nacional autorizada (`NFSe/infNFSe`, leiaute 1.01) para o documento
 * `service-invoice` do contrato `documents/1` (ADR 0018, §5). Só lê: não valida o XSD, não
 * confere assinatura e não consulta o fisco. Valores saem do texto declarado, sem ponto
 * flutuante.
 */
import { DOMParser } from "@xmldom/xmldom";
import { NFSE_NS } from "./dps.js";

/** Versão do leitor, gravada em cada versão de documento que ele produz. */
export const NFSE_PARSER_VERSION = "nfse-nacional-parser/1";

export interface NfseParty {
  kind: "CPF" | "CNPJ";
  document: string;
  name: string | null;
  stateRegistration: null;
}
/** O payload `service-invoice` com a chave nacional, no formato do contrato. */
export interface NationalNfse {
  kind: "service-invoice";
  key: string;
  number: string;
  municipality: string;
  municipalRegistration: string | null;
  verificationCode: null;
  issuedAt: string;
  competence: string;
  issuer: NfseParty;
  recipient: NfseParty | null;
  total: string;
  serviceCode: string;
  description: string;
  values: Array<{ name: string; value: string }>;
}
export type NfseRole = "issuer" | "taker" | "intermediary";
export type ParsedNfse =
  | {
      ok: true;
      document: NationalNfse;
      /** `tpAmb` da DPS: 1 produção, 2 produção restrita (e o simulador). */
      tpAmb: "1" | "2";
      /** Papéis do CNPJ consultado, na ordem emitente, tomador, intermediário. */
      roles: NfseRole[];
    }
  | { ok: false; code: "XML_INVALID" | "XML_NAMESPACE_UNSUPPORTED" | "NFSE_INVALID" };

type El = {
  getElementsByTagNameNS(ns: string, name: string): ArrayLike<El>;
  textContent: string | null;
  getAttribute(name: string): string | null;
  namespaceURI?: string | null;
  localName?: string | null;
  childNodes: ArrayLike<{ nodeType: number; localName?: string | null }>;
};
/** Filho direto no namespace da NFS-e: `valores` da NFS-e não se confunde com o da DPS. */
function child(scope: El | null | undefined, name: string): El | null {
  if (!scope) return null;
  for (let i = 0; i < scope.childNodes.length; i++) {
    const node = scope.childNodes[i] as unknown as El & { nodeType: number };
    if (node.nodeType === 1 && node.localName === name && node.namespaceURI === NFSE_NS)
      return node;
  }
  return null;
}
const path = (scope: El | null, ...names: string[]) =>
  names.reduce<El | null>((node, name) => child(node, name), scope);
const own = (scope: El | null, ...names: string[]) => {
  const value = path(scope, ...names)?.textContent?.trim();
  return value ? value : null;
};

const DECIMAL = /^\d+(?:\.\d+)?$/;
/**
 * Os campos decimais projetados, pelo caminho no leiaute (`TCValoresNFSe` da NFS-e e
 * `TCInfoValores` da DPS). Só tipos `TSDec*`: códigos e indicadores ficam no XML original.
 */
const NFSE_VALUES = ["vCalcDR", "vCalcBM", "vBC", "pAliqAplic", "vISSQN", "vTotalRet", "vLiq"];
const DPS_VALUES = [
  ["vServPrest", "vReceb"],
  ["vServPrest", "vServ"],
  ["vDescCondIncond", "vDescIncond"],
  ["vDescCondIncond", "vDescCond"],
  ["trib", "tribMun", "pAliq"],
];

function party(scope: El | null): NfseParty | null {
  const cnpj = own(scope, "CNPJ"),
    cpf = own(scope, "CPF");
  if (cnpj && /^\d{14}$/.test(cnpj))
    return { kind: "CNPJ", document: cnpj, name: own(scope, "xNome"), stateRegistration: null };
  if (cpf && /^\d{11}$/.test(cpf))
    return { kind: "CPF", document: cpf, name: own(scope, "xNome"), stateRegistration: null };
  return null;
}

/**
 * Lê a NFS-e e os papéis de `cnpj` nela. Recusa XML ilegível, fora do namespace nacional ou sem
 * os campos que o contrato exige; o original fica preservado de qualquer forma.
 */
export function parseNfse(bytes: Uint8Array | string, cnpj: string): ParsedNfse {
  let root: El;
  try {
    const xml =
      typeof bytes === "string" ? bytes : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const doc = new DOMParser({
      errorHandler: {
        warning: () => undefined,
        error: (message: string) => {
          throw new Error(message);
        },
        fatalError: (message: string) => {
          throw new Error(message);
        },
      },
    }).parseFromString(xml, "text/xml") as unknown as { documentElement: El | null };
    if (!doc.documentElement) return { ok: false, code: "XML_INVALID" };
    root = doc.documentElement;
  } catch {
    return { ok: false, code: "XML_INVALID" };
  }
  if (root.namespaceURI !== NFSE_NS || root.localName !== "NFSe")
    return { ok: false, code: "XML_NAMESPACE_UNSUPPORTED" };
  const inf = child(root, "infNFSe");
  const infDps = path(inf, "DPS", "infDPS");
  const key = /^NFS(\d{50})$/.exec(inf?.getAttribute("Id") ?? "")?.[1];
  const tpAmb = own(infDps, "tpAmb");
  const emit = child(inf, "emit"),
    prest = child(infDps, "prest"),
    toma = child(infDps, "toma"),
    interm = child(infDps, "interm");
  const issuer = party(emit);
  const values: Array<{ name: string; value: string }> = [];
  for (const name of NFSE_VALUES) {
    const value = own(inf, "valores", name);
    if (value !== null) values.push({ name: `valores/${name}`, value });
  }
  for (const names of DPS_VALUES) {
    const value = own(infDps, "valores", ...names);
    if (value !== null) values.push({ name: `DPS/valores/${names.join("/")}`, value });
  }
  const fields = {
    number: own(inf, "nNFSe"),
    municipality: own(infDps, "cLocEmi"),
    issuedAt: own(inf, "dhProc"),
    competence: own(infDps, "dCompet"),
    total: own(infDps, "valores", "vServPrest", "vServ"),
    serviceCode: own(infDps, "serv", "cServ", "cTribNac"),
    description: own(infDps, "serv", "cServ", "xDescServ"),
  };
  if (
    !key ||
    (tpAmb !== "1" && tpAmb !== "2") ||
    !issuer ||
    Object.values(fields).some((value) => value === null) ||
    !/^\d{7}$/.test(fields.municipality!) ||
    !DECIMAL.test(fields.total!) ||
    values.some(({ value }) => !DECIMAL.test(value))
  )
    return { ok: false, code: "NFSE_INVALID" };
  // `emit` tem inscrição própria; a do prestador só vale quando ele é o emitente.
  const prestIsIssuer = party(prest)?.document === issuer.document;
  const roles: NfseRole[] = [];
  if (issuer.document === cnpj) roles.push("issuer");
  if (party(toma)?.document === cnpj) roles.push("taker");
  if (party(interm)?.document === cnpj) roles.push("intermediary");
  return {
    ok: true,
    tpAmb,
    roles,
    document: {
      kind: "service-invoice",
      key,
      number: fields.number!,
      municipality: fields.municipality!,
      municipalRegistration: own(emit, "IM") ?? (prestIsIssuer ? own(prest, "IM") : null),
      verificationCode: null,
      issuedAt: fields.issuedAt!,
      competence: fields.competence!,
      issuer,
      // Tomador no exterior (NIF) não cabe em `party`: fica só no original.
      recipient: party(toma),
      total: fields.total!,
      serviceCode: fields.serviceCode!,
      description: fields.description!,
      values,
    },
  };
}
