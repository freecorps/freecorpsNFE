import { X509Certificate } from "node:crypto";
import { accessKeyDigit } from "@freecorps/fiscal-core";
import { describe, expect, it } from "vite-plus/test";
import {
  ICP_BRASIL_ROOT_V10,
  authorizeRequest,
  consultRequest,
  nfeHomologationAuthority,
  readAuthorization,
  readConsult,
  readReceipt,
  readStatus,
  receiptRequest,
  statusRequest,
} from "./src/issuance";
import { nfeHomologationAuthority as fromRequestPath } from "./src/issuance-request";

/**
 * Web services da homologação da SEFAZ (#594), sem rede: pedidos montados e respostas sintéticas,
 * no formato do MOC 7.0, com CNPJ fictício. Nada aqui prova uma autorização no fisco.
 */
const NS = "http://www.portalfiscal.inf.br/nfe";
const base = "3512121122233300018155001000000001112345678";
const KEY = base + accessKeyDigit(base);
const OTHER = (() => {
  const b = "3512121122233300018155001000000002112345678";
  return b + accessKeyDigit(b);
})();
const sp = nfeHomologationAuthority("sp")!;

const soap = (inner: string, prefix = "") =>
  `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeResultMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/x">${prefix}${inner}</nfeResultMsg></soap:Body></soap:Envelope>`;
const prot = (status: string, key = KEY, tpAmb = "2") =>
  `<protNFe versao="4.00"><infProt Id="ID135260000000001"><tpAmb>${tpAmb}</tpAmb><verAplic>SP_NFE_PL009_V4</verAplic><chNFe>${key}</chNFe><dhRecbto>2026-12-18T10:00:00-03:00</dhRecbto>${status === "100" || status === "302" ? "<nProt>135260000000001</nProt>" : ""}<digVal>q1w2e3r4t5y6u7i8o9p0a1s2d3f=</digVal><cStat>${status}</cStat><xMotivo>Motivo ${status}</xMotivo></infProt></protNFe>`;
const retEnvi = (status: string, rest = "", tpAmb = "2") =>
  soap(
    `<retEnviNFe xmlns="${NS}" versao="4.00"><tpAmb>${tpAmb}</tpAmb><verAplic>SP</verAplic><cStat>${status}</cStat><xMotivo>m</xMotivo><cUF>35</cUF><dhRecbto>2026-12-18T10:00:00-03:00</dhRecbto>${rest}</retEnviNFe>`,
  );
const retReci = (status: string, rest = "") =>
  soap(
    `<retConsReciNFe xmlns="${NS}" versao="4.00"><tpAmb>2</tpAmb><verAplic>SP</verAplic><nRec>351000000000001</nRec><cStat>${status}</cStat><xMotivo>m</xMotivo><cUF>35</cUF>${rest}</retConsReciNFe>`,
  );
const retSit = (status: string, rest = "", key = KEY) =>
  soap(
    `<retConsSitNFe xmlns="${NS}" versao="4.00"><tpAmb>2</tpAmb><verAplic>SP</verAplic><cStat>${status}</cStat><xMotivo>m</xMotivo><cUF>35</cUF><dhRecbto>2026-12-18T10:00:00-03:00</dhRecbto><chNFe>${key}</chNFe>${rest}</retConsSitNFe>`,
  );

describe("tabela de autorizadores da homologação", () => {
  it("só SP, com as URLs do portal, uma origem e a raiz ICP-Brasil v10 conferida", () => {
    expect(nfeHomologationAuthority("RJ")).toBeNull();
    expect(nfeHomologationAuthority("__proto__")).toBeNull();
    expect(fromRequestPath("SP")).toBe(sp);
    expect(sp).toMatchObject({ state: "SP", stateCode: "35" });
    expect(Object.values(sp.urls).every((url) => url.startsWith(`${sp.origin}/ws/`))).toBe(true);
    expect(sp.urls.authorize).toBe(
      "https://homologacao.nfe.fazenda.sp.gov.br/ws/nfeautorizacao4.asmx",
    );
    // Nenhuma URL de produção (sem "homologacao") entra na tabela.
    expect(Object.values(sp.urls).every((url) => url.includes("homologacao"))).toBe(true);
    const root = new X509Certificate(ICP_BRASIL_ROOT_V10);
    expect(root.fingerprint256.replace(/:/g, "")).toBe(
      "6E0BFF069A26994C15DE2C4888CC54AF84882E5495B7FBF66BE9CCFFEC7489F6",
    );
    expect(Object.isFrozen(sp)).toBe(true);
  });
});

describe("pedidos SOAP 1.2", () => {
  it("monta envio síncrono com os bytes do NFe, recibo, consulta e status em tpAmb 2", () => {
    const nfe = `<NFe xmlns="${NS}"><infNFe Id="NFe${KEY}" versao="4.00">x</infNFe></NFe>`;
    const send = authorizeRequest(sp, `<?xml version="1.0" encoding="UTF-8"?>${nfe}`, "1");
    expect(send.url).toBe(sp.urls.authorize);
    expect(send.headers["Content-Type"]).toBe(
      'application/soap+xml; charset=utf-8; action="http://www.portalfiscal.inf.br/nfe/wsdl/NFeAutorizacao4/nfeAutorizacaoLote"',
    );
    expect(send.body).toContain(
      `<nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeAutorizacao4"><enviNFe xmlns="${NS}" versao="4.00"><idLote>1</idLote><indSinc>1</indSinc>${nfe}</enviNFe></nfeDadosMsg>`,
    );
    expect(receiptRequest(sp, "351000000000001").body).toContain(
      "<tpAmb>2</tpAmb><nRec>351000000000001</nRec>",
    );
    expect(consultRequest(sp, KEY).body).toContain(
      `<tpAmb>2</tpAmb><xServ>CONSULTAR</xServ><chNFe>${KEY}</chNFe>`,
    );
    expect(statusRequest(sp).body).toContain("<tpAmb>2</tpAmb><cUF>35</cUF><xServ>STATUS</xServ>");
  });

  it("recusa lote, recibo, chave ou NFe fora da forma antes de montar", () => {
    expect(() => authorizeRequest(sp, "<NFe />", "1")).toThrow("NFE_AUTHORITY_REQUEST_INVALID");
    expect(() => authorizeRequest(sp, `<NFe x="1"></NFe>`, "1234567890123456")).toThrow();
    expect(() => receiptRequest(sp, "123")).toThrow("NFE_AUTHORITY_REQUEST_INVALID");
    expect(() => consultRequest(sp, "123")).toThrow("NFE_AUTHORITY_REQUEST_INVALID");
  });
});

describe("respostas do envio", () => {
  it("104 com protNFe 100 devolve os bytes do protocolo como o fisco mandou", () => {
    const reply = readAuthorization(retEnvi("104", prot("100")), KEY);
    expect(reply.kind).toBe("protocol");
    if (reply.kind !== "protocol") return;
    // Só ganhou o xmlns herdado; o resto é a fatia da resposta.
    expect(reply.protocolXml).toBe(prot("100").replace("<protNFe", `<protNFe xmlns="${NS}"`));
    expect(readAuthorization(retEnvi("104", prot("302")), KEY).kind).toBe("protocol");
  });

  it("204 é duplicidade; 539 e outra rejeição são definitivas; 999, 656 e 286 esperam", () => {
    expect(readAuthorization(retEnvi("104", prot("204")), KEY)).toEqual({
      kind: "duplicate",
      code: "NFE_DUPLICATE",
    });
    expect(readAuthorization(retEnvi("104", prot("539")), KEY)).toMatchObject({
      kind: "rejected",
      code: "539",
    });
    expect(readAuthorization(retEnvi("104", prot("233")), KEY)).toMatchObject({
      kind: "rejected",
      code: "233",
      message: "Motivo 233",
    });
    expect(readAuthorization(retEnvi("104", prot("999")), KEY).kind).toBe("transient");
    expect(readAuthorization(retEnvi("656"), KEY).kind).toBe("transient");
    expect(readAuthorization(retEnvi("108"), KEY).kind).toBe("transient");
    // LCR do certificado indisponível é falha do fisco: o número não se queima.
    expect(readAuthorization(retEnvi("286"), KEY).kind).toBe("transient");
    expect(readAuthorization(retEnvi("225"), KEY)).toMatchObject({ kind: "rejected", code: "225" });
  });

  it("protocolo de outra chave ou de produção, resposta ilegível ou de tpAmb 1: incerto", () => {
    expect(readAuthorization(retEnvi("104", prot("233", OTHER)), KEY).kind).toBe("uncertain");
    expect(readAuthorization(retEnvi("104", prot("100", KEY, "1")), KEY).kind).toBe("uncertain");
    expect(readAuthorization(retEnvi("104", prot("100") + prot("100")), KEY).kind).toBe(
      "uncertain",
    );
    expect(readAuthorization(retEnvi("104", "", "1"), KEY).kind).toBe("uncertain");
    expect(readAuthorization("<html>erro</html>", KEY).kind).toBe("uncertain");
    expect(readAuthorization(new Uint8Array([0xff, 0xfe]), KEY).kind).toBe("uncertain");
  });

  it("103 devolve o recibo, e o recibo decide, espera ou some", () => {
    expect(
      readAuthorization(retEnvi("103", "<infRec><nRec>351000000000001</nRec></infRec>"), KEY),
    ).toEqual({ kind: "receipt", receipt: "351000000000001" });
    expect(readAuthorization(retEnvi("103"), KEY).kind).toBe("uncertain");
    expect(readReceipt(retReci("104", prot("100")), KEY).kind).toBe("protocol");
    expect(readReceipt(retReci("105"), KEY)).toEqual({ kind: "pending" });
    expect(readReceipt(retReci("106"), KEY)).toEqual({ kind: "missing" });
    expect(readReceipt(retReci("656"), KEY).kind).toBe("uncertain");
  });
});

describe("consulta pela chave", () => {
  it("só a 217 da mesma chave é ausência conclusiva", () => {
    expect(readConsult(retSit("217"), KEY)).toEqual({ kind: "absent" });
    expect(readConsult(retSit("217", "", OTHER), KEY).kind).toBe("uncertain");
    for (const status of ["562", "613", "656", "108", "999"])
      expect(readConsult(retSit(status), KEY).kind).toBe("uncertain");
  });

  it("autorizada ou denegada com o protNFe da chave é achada; cancelada fica incerta", () => {
    const found = readConsult(retSit("100", prot("100")), KEY);
    expect(found.kind).toBe("found");
    expect(readConsult(retSit("302", prot("302")), KEY).kind).toBe("found");
    expect(readConsult(retSit("100", prot("100", OTHER)), KEY).kind).toBe("uncertain");
    expect(readConsult(retSit("100"), KEY).kind).toBe("uncertain");
    expect(readConsult(retSit("101", prot("100")), KEY).kind).toBe("uncertain");
  });
});

describe("status do serviço", () => {
  it("107 opera; o resto, ilegível incluído, espera", () => {
    const ret = (status: string) =>
      soap(
        `<retConsStatServ xmlns="${NS}" versao="4.00"><tpAmb>2</tpAmb><verAplic>SP</verAplic><cStat>${status}</cStat><xMotivo>m</xMotivo><cUF>35</cUF><dhRecbto>2026-12-18T10:00:00-03:00</dhRecbto></retConsStatServ>`,
      );
    expect(readStatus(ret("107"))).toEqual({ kind: "ready" });
    expect(readStatus(ret("109")).kind).toBe("transient");
    expect(readStatus("").kind).toBe("transient");
  });
});
