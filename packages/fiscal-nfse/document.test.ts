import { describe, expect, it } from "vite-plus/test";
import { buildDps, parseNfse, type DpsInput } from "./src/index";
import { PRESTADOR_CNPJ, nationalInput } from "./tests/inputs";

/**
 * NFS-e sintética no formato do ADN: infNFSe com emit, valores e a DPS embutida. Chave, nomes e
 * valores são fictícios; nada aqui foi autorizado.
 */
const CHAVE = "35503082112223330001810000000000000042260800000001";
function nfseXml(dps: DpsInput, emit = `<CNPJ>${dps.prest.cnpj}</CNPJ><IM>12345</IM>`) {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01"><infNFSe Id="NFS${CHAVE}">` +
    `<xLocEmi>São Paulo</xLocEmi><nNFSe>42</nNFSe><cStat>100</cStat>` +
    `<dhProc>2026-08-29T10:00:05-03:00</dhProc>` +
    `<emit>${emit}<xNome>Prestador Sintético Ltda</xNome></emit>` +
    `<valores><vBC>67.6</vBC><pAliqAplic>2.00</pAliqAplic><vISSQN>1.35</vISSQN>` +
    `<vLiq>67.6</vLiq></valores>` +
    `${buildDps(dps).xml}</infNFSe></NFSe>`
  );
}

describe("parseNfse", () => {
  it("lê a NFS-e nacional no formato service-invoice, com valores declarados", () => {
    const xml = nfseXml(nationalInput);
    const parsed = parseNfse(new TextEncoder().encode(xml), PRESTADOR_CNPJ);
    if (!parsed.ok) throw new Error(parsed.code);
    expect(parsed.tpAmb).toBe("2");
    expect(parsed.roles).toEqual(["issuer"]);
    const vServ = /<vServ>([^<]+)<\/vServ>/.exec(xml)![1];
    expect(parsed.document).toMatchObject({
      kind: "service-invoice",
      key: CHAVE,
      number: "42",
      municipality: "3550308",
      municipalRegistration: "12345",
      verificationCode: null,
      issuedAt: "2026-08-29T10:00:05-03:00",
      competence: "2026-07-31",
      issuer: { kind: "CNPJ", document: PRESTADOR_CNPJ, name: "Prestador Sintético Ltda" },
      recipient: { kind: "CPF", document: "11144477735", name: "Pessoa Sintética" },
      total: vServ,
      serviceCode: "100202",
      description: "Servico de teste",
    });
    expect(parsed.document.values).toEqual(
      expect.arrayContaining([
        { name: "valores/vBC", value: "67.6" },
        { name: "valores/pAliqAplic", value: "2.00" },
        { name: "valores/vLiq", value: "67.6" },
        { name: "DPS/valores/vServPrest/vServ", value: vServ },
      ]),
    );
  });

  it("diz os papéis do CNPJ consultado e não atribui a inscrição do prestador a outro emitente", () => {
    const parsed = parseNfse(nfseXml(nationalInput), "11444777000161");
    if (!parsed.ok) throw new Error(parsed.code);
    expect(parsed.roles).toEqual([]);
    const other = parseNfse(
      nfseXml(nationalInput, "<CNPJ>11444777000161</CNPJ>"),
      "11444777000161",
    );
    if (!other.ok) throw new Error(other.code);
    expect(other.roles).toEqual(["issuer"]);
    expect(other.document.municipalRegistration).toBeNull();
  });

  it("recusa XML ilegível, de outro namespace ou sem os campos do contrato", () => {
    expect(parseNfse("<NFSe", PRESTADOR_CNPJ)).toEqual({ ok: false, code: "XML_INVALID" });
    expect(
      parseNfse(`<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe"/>`, PRESTADOR_CNPJ),
    ).toEqual({ ok: false, code: "XML_NAMESPACE_UNSUPPORTED" });
    const xml = nfseXml(nationalInput);
    for (const broken of [
      xml.replace(`Id="NFS${CHAVE}"`, `Id="NFS123"`),
      xml.replace("<nNFSe>42</nNFSe>", ""),
      xml.replace("<vLiq>67.6</vLiq>", "<vLiq>67,6</vLiq>"),
    ])
      expect(parseNfse(broken, PRESTADOR_CNPJ)).toEqual({ ok: false, code: "NFSE_INVALID" });
  });
});
