import { createSign, generateKeyPairSync } from "node:crypto";
import { accessKeyDigit } from "@freecorps/fiscal-core";
import { describe, expect, it } from "vite-plus/test";
import { processNfe } from "./src/index";
import { sign, unsignedNfe } from "./tests/danfeFixtures";

/**
 * NF-e e cancelamento emitidos por Provedor de Assinatura e Autorização (NT 2026.001 v1.02b;
 * ADR 0016). Tudo é sintético: o par RSA de 1024 bits faz o papel da chave que a PES entrega ao
 * vínculo, e o `ds:Signature` usa o certificado sintético do corpus, que não é do emitente, no
 * lugar do certificado ICP-Brasil do PAA. CNPJs fictícios com dígito válido.
 */
const NS = "http://www.portalfiscal.inf.br/nfe";
const ISSUER = "11222333000181";
const PAA = "12345678000195";
const evaluatedAt = "2026-11-01T12:00:00.000Z";
const base = `352610${ISSUER}55980000000123112345678`;
const key = base + accessKeyDigit(base);
const encode = (xml: string) => new TextEncoder().encode(xml);

/** Grupo infPAA com a assinatura RSA SHA1 de `signedId` (o Id do DF-e, no fluxo da NT). */
function infPAA(signedId: string) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 1024 });
  const modulus = Buffer.from(publicKey.export({ format: "jwk" }).n!, "base64url");
  const value = createSign("RSA-SHA1").update(signedId).sign(privateKey, "base64");
  return (
    `<infPAA><CNPJPAA>${PAA}</CNPJPAA><PAASignature><SignatureValue>${value}</SignatureValue>` +
    `<RSAKeyValue><Modulus>${modulus.toString("base64")}</Modulus><Exponent>AQAB</Exponent>` +
    `</RSAKeyValue></PAASignature></infPAA>`
  );
}

/** nfeProc autorizado na série 980 (PAA, emitente CNPJ), com procEmi 4. */
function paaNfe(signedId = `NFe${key}`) {
  const original = unsignedNfe({ cnpj: ISSUER });
  const originalKey = /Id="NFe(\d{44})"/.exec(original)![1]!;
  const signed = sign(
    original
      .replace(originalKey, key)
      .replace("<serie>1</serie>", "<serie>980</serie>")
      .replace(`<cDV>${originalKey[43]}</cDV>`, `<cDV>${key[43]}</cDV>`)
      .replace("<procEmi>0</procEmi>", "<procEmi>4</procEmi>")
      .replace("<CRT>3</CRT>", "<CRT>1</CRT>")
      .replace("</infNFe>", infPAA(signedId) + "</infNFe>"),
    "infNFe",
    "NFe",
  );
  const digest = /<DigestValue>([^<]+)<\/DigestValue>/.exec(signed)![1]!;
  return (
    `<nfeProc xmlns="${NS}" versao="4.00">${signed}` +
    `<protNFe versao="4.00"><infProt><tpAmb>1</tpAmb><verAplic>synthetic</verAplic><chNFe>${key}</chNFe>` +
    `<dhRecbto>2026-10-30T23:31:05-03:00</dhRecbto><nProt>143260000000123</nProt><digVal>${digest}</digVal>` +
    `<cStat>100</cStat><xMotivo>EVIDENCIA SINTETICA</xMotivo></infProt></protNFe></nfeProc>`
  );
}

/** Cancelamento registrado (135) que o PAA envia em nome do emitente, com infPAA no evento. */
function paaCancellation() {
  const id = `ID110111${key}01`;
  const event = sign(
    `<evento xmlns="${NS}" versao="1.00"><infEvento Id="${id}"><cOrgao>35</cOrgao><tpAmb>1</tpAmb>` +
      `<CNPJ>${ISSUER}</CNPJ><chNFe>${key}</chNFe><dhEvento>2026-10-31T09:00:00-03:00</dhEvento>` +
      `<tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento><verEvento>1.00</verEvento>` +
      `<detEvento versao="1.00"><descEvento>Cancelamento</descEvento><nProt>143260000000123</nProt>` +
      `<xJust>CANCELAMENTO DE FIXTURE SINTETICA</xJust></detEvento>${infPAA(id)}</infEvento></evento>`,
    "infEvento",
    "evento",
  );
  return (
    `<procEventoNFe xmlns="${NS}" versao="1.00">${event}` +
    `<retEvento versao="1.00"><infEvento><tpAmb>1</tpAmb><verAplic>synthetic</verAplic><cOrgao>35</cOrgao>` +
    `<cStat>135</cStat><xMotivo>EVIDENCIA SINTETICA</xMotivo><chNFe>${key}</chNFe>` +
    `<tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento><dhRegEvento>2026-10-31T09:00:07-03:00</dhRegEvento>` +
    `<nProt>135260000000999</nProt></infEvento></retEvento></procEventoNFe>`
  );
}

describe("NF-e emitida por PAA (#12)", () => {
  it("importa a nota com XSD, identidade e a assinatura do certificado do PAA", () => {
    const processed = processNfe(encode(paaNfe()), { evaluatedAt });
    const document = processed.normalized?.document;
    if (document?.kind !== "invoice") throw new Error("invoice required");
    expect(document.key).toBe(key);
    expect(document.series).toBe("980");
    expect(document.issuer).toMatchObject({ kind: "CNPJ", document: ISSUER });
    expect(processed.checks).toMatchObject({
      xsd: { status: "passed" },
      identity: { status: "passed" },
      signature: { status: "passed" },
    });
    // O grupo fica no XML original; o modelo normalizado não o expõe.
    expect(processed.metadata?.unsupportedFields).toContain("infNFe.infPAA");
  });

  it("importa o cancelamento com infPAA, autor emitente e assinatura do PAA", () => {
    const processed = processNfe(encode(paaCancellation()), { evaluatedAt });
    expect(processed.normalized?.document.kind).toBe("event");
    expect(processed.checks).toMatchObject({
      xsd: { status: "passed" },
      identity: { status: "passed" },
      signature: { status: "passed" },
    });
  });

  it("não prova a cadeia do PAA: uma assinatura RSA sobre outro Id passa igual", () => {
    // A SVRS confere o infPAA (regra ZG04-10) e o vínculo; a importação só vê o protocolo dela.
    const processed = processNfe(encode(paaNfe("NFe" + "0".repeat(44))), { evaluatedAt });
    expect(processed.checks.signature.status).toBe("passed");
  });
});
