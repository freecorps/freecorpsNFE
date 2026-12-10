import { readFileSync } from "node:fs";
import { SignedXml } from "xml-crypto";
import { accessKeyDigit } from "@freecorps/fiscal-core";

/**
 * Synthetic CT-e, CT-e OS and events of leiaute 4.00, signed with the fixture key of the NF-e
 * corpus (self-signed, "SYNTHETIC FIXTURE ONLY - NOT ICP BRASIL"). Every CNPJ, key and value is
 * fictitious; nothing here comes from a real document.
 */
const corpus = new URL("../../../tests/fixtures/nfe/4.00/", import.meta.url);
const key = readFileSync(new URL("synthetic-signing-key.pem", corpus), "utf8");
const cert = readFileSync(new URL("synthetic-certificate.pem", corpus), "utf8");
export const CTE = "http://www.portalfiscal.inf.br/cte";
const DS = "http://www.w3.org/2000/09/xmldsig#";
const C14N = "http://www.w3.org/TR/2001/REC-xml-c14n-20010315";

export const issuerCnpj = "11222333000181";
export const takerCnpj = "11444777000161";
export const nfeKey = "35260911444777000161550010000000691123456786";

export function cteKey(model: "57" | "67", cnpj = issuerCnpj, emission = "1") {
  const base = "352609" + cnpj + model + "001" + "000000069" + emission + "12345678";
  return base + accessKeyDigit(base);
}
export function sign(xml: string, target: string, container: string): string {
  const signer = new SignedXml({
    privateKey: key,
    publicCert: cert,
    signatureAlgorithm: DS + "rsa-sha1",
    canonicalizationAlgorithm: C14N,
  });
  signer.addReference({
    xpath: `//*[local-name()='${target}']`,
    transforms: [DS + "enveloped-signature", C14N],
    digestAlgorithm: DS + "sha1",
  });
  signer.computeSignature(xml, {
    location: { reference: `//*[local-name()='${container}']`, action: "append" },
  });
  return signer.getSignedXml();
}
const address = (tag: string) =>
  `<${tag}><xLgr>Rua Exemplo</xLgr><nro>69</nro><xBairro>Centro</xBairro><cMun>3550308</cMun><xMun>Sao Paulo</xMun><UF>SP</UF></${tag}>`;
const emit = (cnpj: string) =>
  `<emit><CNPJ>${cnpj}</CNPJ><IE>110042490114</IE><xNome>TRANSPORTADORA SINTETICA</xNome>${address("enderEmit")}<CRT>3</CRT></emit>`;
/** IBS/CBS of 2026 (0.1% UF, 0% municipality, 0.9% CBS) over 1234.56. */
export const IBSCBS =
  "<IBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib><gIBSCBS><vBC>1234.56</vBC>" +
  "<gIBSUF><pIBSUF>0.1000</pIBSUF><vIBSUF>1.23</vIBSUF></gIBSUF>" +
  "<gIBSMun><pIBSMun>0.00</pIBSMun><vIBSMun>0.00</vIBSMun></gIBSMun><vIBS>1.23</vIBS>" +
  "<gCBS><pCBS>0.9000</pCBS><vCBS>11.11</vCBS></gCBS></gIBSCBS></IBSCBS>";
const ide = (model: "57" | "67", k: string, extra: string) =>
  `<ide><cUF>35</cUF><cCT>12345678</cCT><CFOP>5353</CFOP><natOp>PRESTACAO SINTETICA</natOp><mod>${model}</mod><serie>1</serie><nCT>69</nCT><dhEmi>2026-09-12T12:00:00-03:00</dhEmi><tpImp>1</tpImp><tpEmis>${k[34]}</tpEmis><cDV>${k.at(-1)}</cDV><tpAmb>2</tpAmb><tpCTe>0</tpCTe><procEmi>0</procEmi><verProc>synthetic-69</verProc><cMunEnv>3550308</cMunEnv><xMunEnv>Sao Paulo</xMunEnv><UFEnv>SP</UFEnv><modal>01</modal><tpServ>${model === "57" ? "0" : "6"}</tpServ>${extra}</ide>`;

export interface CteOptions {
  cnpj?: string;
  imp?: string;
  key?: string;
  toma?: string;
  modal?: string;
  /** Children of `infDoc`; one NF-e by default. */
  docs?: string;
  /** `CTeOS/@versao`. */
  version?: string;
}
/** CT-e 57 rodoviário: remetente as taker (toma3 0), destinatário, one NF-e transported. */
export function cte(options: CteOptions = {}): string {
  const cnpj = options.cnpj ?? issuerCnpj,
    k = options.key ?? cteKey("57", cnpj);
  const places =
    "<cMunIni>3550308</cMunIni><xMunIni>Sao Paulo</xMunIni><UFIni>SP</UFIni><cMunFim>3304557</cMunFim><xMunFim>Rio de Janeiro</xMunFim><UFFim>RJ</UFFim><retira>1</retira><indIEToma>1</indIEToma>";
  const toma = options.toma ?? "<toma3><toma>0</toma></toma3>";
  const imp =
    options.imp ??
    `<imp><ICMS><ICMS00><CST>00</CST><vBC>1234.56</vBC><pICMS>12.00</pICMS><vICMS>148.15</vICMS></ICMS00></ICMS>${IBSCBS}<vTotDFe>1246.90</vTotDFe></imp>`;
  const modal = options.modal ?? "<rodo><RNTRC>12345678</RNTRC></rodo>";
  const docs = options.docs ?? `<infNFe><chave>${nfeKey}</chave></infNFe>`;
  return `<CTe xmlns="${CTE}"><infCte versao="4.00" Id="CTe${k}">${ide("57", k, places + toma)}${emit(cnpj)}<rem><CNPJ>${takerCnpj}</CNPJ><IE>110042490114</IE><xNome>REMETENTE SINTETICO</xNome>${address("enderReme")}</rem><dest><CNPJ>11222333000181</CNPJ><IE>110042490114</IE><xNome>DESTINATARIO SINTETICO</xNome>${address("enderDest")}</dest><vPrest><vTPrest>1234.56</vTPrest><vRec>1234.56</vRec><Comp><xNome>FRETE PESO</xNome><vComp>1000.00</vComp></Comp><Comp><xNome>PEDAGIO</xNome><vComp>234.56</vComp></Comp></vPrest>${imp}<infCTeNorm><infCarga><vCarga>5000.00</vCarga><proPred>CARGA SINTETICA</proPred><infQ><cUnid>01</cUnid><tpMed>PESO BRUTO</tpMed><qCarga>100.0000</qCarga></infQ></infCarga><infDoc>${docs}</infDoc><infModal versaoModal="4.00">${modal}</infModal></infCTeNorm></infCte></CTe>`;
}
/** CT-e OS 67 rodoviário (fretamento): taker in its own group. */
export function cteOs(options: CteOptions = {}): string {
  const cnpj = options.cnpj ?? issuerCnpj,
    k = options.key ?? cteKey("67", cnpj);
  const imp =
    options.imp ??
    `<imp><ICMS><ICMS00><CST>00</CST><vBC>800.00</vBC><pICMS>12.00</pICMS><vICMS>96.00</vICMS></ICMS00></ICMS>${IBSCBS}<vTotDFe>812.34</vTotDFe></imp>`;
  return `<CTeOS xmlns="${CTE}" versao="${options.version ?? "4.00"}"><infCte versao="4.00" Id="CTe${k}">${ide("67", k, "<indIEToma>1</indIEToma>")}${emit(cnpj)}<toma><CNPJ>${takerCnpj}</CNPJ><IE>110042490114</IE><xNome>TOMADOR SINTETICO</xNome>${address("enderToma")}</toma><vPrest><vTPrest>800.00</vTPrest><vRec>800.00</vRec></vPrest>${imp}<infCTeNorm><infServico><xDescServ>FRETAMENTO SINTETICO</xDescServ></infServico><infModal versaoModal="4.00"><rodoOS><NroRegEstadual>1234567890123456789012345</NroRegEstadual></rodoOS></infModal></infCTeNorm></infCte></CTeOS>`;
}
export function signedCte(xml: string, container: "CTe" | "CTeOS" = "CTe") {
  return sign(xml, "infCte", container);
}
/** `cteProc`/`cteOSProc` around a signed document, with the digest of its signature. */
export function processed(signed: string, model: "57" | "67" = "57", status = "100", k?: string) {
  const digest = /<DigestValue>([^<]+)<\/DigestValue>/.exec(signed)![1];
  const chave = k ?? /Id="CTe(\d{44})"/.exec(signed)![1];
  const root = model === "67" ? "cteOSProc" : "cteProc";
  return `<${root} xmlns="${CTE}" versao="4.00">${signed}<protCTe versao="4.00"><infProt><tpAmb>2</tpAmb><verAplic>synthetic</verAplic><chCTe>${chave}</chCTe><dhRecbto>2026-09-12T12:01:00-03:00</dhRecbto><nProt>135260000000069</nProt><digVal>${digest}</digVal><cStat>${status}</cStat><xMotivo>EVIDENCIA SINTETICA</xMotivo></infProt></protCTe></${root}>`;
}
const DETAILS: Record<string, string> = {
  "110111":
    "<evCancCTe><descEvento>Cancelamento</descEvento><nProt>135260000000069</nProt><xJust>CANCELAMENTO SINTETICO DE TESTE</xJust></evCancCTe>",
  "110110":
    "<evCCeCTe><descEvento>Carta de Correcao</descEvento><infCorrecao><grupoAlterado>compl</grupoAlterado><campoAlterado>xObs</campoAlterado><valorAlterado>OBSERVACAO SINTETICA</valorAlterado></infCorrecao><xCondUso>A Carta de Correcao e disciplinada pelo Art. 58-B do CONVENIO/SINIEF 06/89: Fica permitida a utilizacao de carta de correcao, para regularizacao de erro ocorrido na emissao de documentos fiscais relativos a prestacao de servico de transporte, desde que o erro nao esteja relacionado com: I - as variaveis que determinam o valor do imposto tais como: base de calculo, aliquota, diferenca de preco, quantidade, valor da prestacao;II - a correcao de dados cadastrais que implique mudanca do emitente, tomador, remetente ou do destinatario;III - a data de emissao ou de saida.</xCondUso></evCCeCTe>",
  "610110":
    "<evPrestDesacordo><descEvento>Prestacao do Servico em Desacordo</descEvento><indDesacordoOper>1</indDesacordoOper><xObs>SERVICO NAO PRESTADO CONFORME CONTRATADO</xObs></evPrestDesacordo>",
  "610111":
    "<evCancPrestDesacordo><descEvento>Cancelamento Prestacao do Servico em Desacordo</descEvento><nProtEvPrestDes>135260000000070</nProtEvPrestDes></evCancPrestDesacordo>",
};
export interface EventOptions {
  type?: string;
  author?: string;
  key?: string;
  detail?: string;
  receipt?: string | null;
}
/** Signed `procEventoCTe` (or the bare `eventoCTe` with `receipt: null`). */
export function event(options: EventOptions = {}): string {
  const type = options.type ?? "110111",
    k = options.key ?? cteKey("57"),
    author = options.author ?? (type.startsWith("6") ? takerCnpj : issuerCnpj);
  const detail = options.detail ?? DETAILS[type] ?? DETAILS["110111"]!;
  const signed = sign(
    `<eventoCTe xmlns="${CTE}" versao="4.00"><infEvento Id="ID${type}${k}001"><cOrgao>35</cOrgao><tpAmb>2</tpAmb><CNPJ>${author}</CNPJ><chCTe>${k}</chCTe><dhEvento>2026-09-13T10:00:00-03:00</dhEvento><tpEvento>${type}</tpEvento><nSeqEvento>1</nSeqEvento><detEvento versaoEvento="4.00">${detail}</detEvento></infEvento></eventoCTe>`,
    "infEvento",
    "eventoCTe",
  );
  if (options.receipt === null) return signed;
  const reply =
    options.receipt ??
    `<retEventoCTe versao="4.00"><infEvento><tpAmb>2</tpAmb><verAplic>synthetic</verAplic><cOrgao>35</cOrgao><cStat>135</cStat><xMotivo>EVENTO SINTETICO</xMotivo><chCTe>${k}</chCTe><tpEvento>${type}</tpEvento><xEvento>EVENTO</xEvento><nSeqEvento>1</nSeqEvento><dhRegEvento>2026-09-13T10:01:00-03:00</dhRegEvento><nProt>135260000000071</nProt></infEvento></retEventoCTe>`;
  return `<procEventoCTe xmlns="${CTE}" versao="4.00">${signed}${reply}</procEventoCTe>`;
}
