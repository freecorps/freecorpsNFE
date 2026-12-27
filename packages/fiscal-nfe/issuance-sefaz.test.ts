import { accessKeyDigit } from "@freecorps/fiscal-core";
import { describe, expect, it, vi } from "vite-plus/test";
import { syntheticCertificate } from "../../tests/helpers/certificates";
import {
  authorizeRequest,
  consultRequest,
  eventReplyXml,
  eventRequest,
  nfeHomologationAuthority,
  prepareCancellation,
  prepareVoiding,
  readAuthorization,
  readConsult,
  readEventConsult,
  readEventReply,
  readEventSubmission,
  readReceipt,
  readStatus,
  readVoidingReply,
  readVoidingSubmission,
  receiptRequest,
  statusRequest,
  voidingReplyXml,
  voidingRequest,
} from "./src/issuance";
import { NfeError } from "./src/xml";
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
    expect(sp.trust).toBe("icp-brasil-v10");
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

describe("cancelamento e inutilização (#595)", () => {
  vi.setSystemTime(Date.UTC(2026, 11, 1));
  const certificate = syntheticCertificate();
  const keys = { privateKeyPem: certificate.key, certificatePem: certificate.cert };
  const event = prepareCancellation(
    {
      accessKey: KEY,
      cnpj: "11222333000181",
      environment: "2",
      at: "2026-12-18T10:00:00-03:00",
      protocolNumber: "135260000000001",
      justification: "Pedido cancelado pelo comprador",
    },
    keys,
  );
  const retEvento = (status: string, key = KEY) =>
    eventReplyXml({
      environment: "2",
      appVersion: "SP",
      accessKey: key,
      type: "110111",
      sequence: 1,
      status,
      reason: `Motivo ${status}`,
      registeredAt: "2026-12-18T10:00:01-03:00",
      protocol: status === "135" ? "135260000000002" : null,
    }).replace(/ xmlns="[^"]+"/, "");
  const retEnvEvento = (status: string, inner = "") =>
    soap(
      `<retEnvEvento xmlns="${NS}" versao="1.00"><idLote>1</idLote><tpAmb>2</tpAmb><verAplic>SP</verAplic><cOrgao>35</cOrgao><cStat>${status}</cStat><xMotivo>m</xMotivo>${inner}</retEnvEvento>`,
    );
  const procEvento = (status = "135", signed = event.xml) =>
    `<procEventoNFe versao="1.00">${signed.replace(/ xmlns="[^"]+"/, "")}${retEvento(status)}</procEventoNFe>`;

  it("monta o envEvento e o inutNFe com os bytes guardados, só para as URLs da tabela", () => {
    const sent = eventRequest(sp, event.xml, "1");
    expect(sent.url).toBe(sp.urls.event);
    expect(sent.headers["Content-Type"]).toContain("NFeRecepcaoEvento4/nfeRecepcaoEvento");
    expect(sent.body).toContain(`<idLote>1</idLote>${event.xml}</envEvento>`);
    const voiding = prepareVoiding(
      {
        environment: "2",
        state: "35",
        year: "26",
        cnpj: "11222333000181",
        series: "1",
        first: 7,
        last: 7,
        justification: "Numero rejeitado pelo autorizador",
      },
      keys,
    );
    const inut = voidingRequest(sp, voiding.xml);
    expect(inut.url).toBe(sp.urls.voiding);
    expect(inut.body).toContain(
      `<nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeInutilizacao4">${voiding.xml}</nfeDadosMsg>`,
    );
    expect(() => eventRequest(sp, voiding.xml, "1")).toThrow(NfeError);
    expect(() => eventRequest(sp, event.xml, "x")).toThrow(NfeError);
    expect(() => voidingRequest(sp, event.xml)).toThrow(NfeError);
  });

  it("retEnvEvento: 128 devolve o retEvento; lote recusado, paralisado e ilegível", () => {
    const reply = readEventSubmission(retEnvEvento("128", retEvento("135")));
    expect(reply.kind).toBe("reply");
    const replyXml = (reply as { replyXml: string }).replyXml;
    expect(replyXml.startsWith(`<retEvento xmlns="${NS}"`)).toBe(true);
    expect(
      readEventReply(replyXml, { accessKey: KEY, environment: "2", type: "110111", sequence: 1 })
        .kind,
    ).toBe("registered");
    expect(readEventSubmission(retEnvEvento("128"))).toMatchObject({ kind: "uncertain" });
    expect(readEventSubmission(retEnvEvento("215"))).toEqual({
      kind: "rejected",
      code: "215",
      message: "m",
    });
    expect(readEventSubmission(retEnvEvento("108")).kind).toBe("transient");
    expect(readEventSubmission(retEnvEvento("999")).kind).toBe("transient");
    expect(readEventSubmission("<html/>").kind).toBe("uncertain");
    expect(
      readEventSubmission(
        retEnvEvento("128", retEvento("135")).replace(
          "<tpAmb>2</tpAmb><verAplic>SP</verAplic><cOrgao>",
          "<tpAmb>1</tpAmb><verAplic>SP</verAplic><cOrgao>",
        ),
      ).kind,
    ).toBe("uncertain");
  });

  it("retInutNFe: devolve a fatia; paralisado espera; dois ou ilegível ficam incertos", () => {
    const ret = (status: string) =>
      `<retInutNFe versao="4.00"><infInut><tpAmb>2</tpAmb><verAplic>SP</verAplic><cStat>${status}</cStat><xMotivo>m</xMotivo><cUF>35</cUF></infInut></retInutNFe>`;
    const wrapped = (inner: string) => soap(`<x xmlns="${NS}">${inner}</x>`);
    const reply = readVoidingSubmission(wrapped(ret("102")));
    expect(reply).toEqual({
      kind: "reply",
      replyXml: ret("102").replace("<retInutNFe ", `<retInutNFe xmlns="${NS}" `),
    });
    expect(readVoidingSubmission(wrapped(ret("109"))).kind).toBe("transient");
    expect(readVoidingSubmission(wrapped(ret("241"))).kind).toBe("reply");
    expect(readVoidingSubmission(wrapped(ret("102") + ret("102"))).kind).toBe("uncertain");
    expect(readVoidingSubmission("não é xml").kind).toBe("uncertain");
  });

  it("consulta do evento: achado com o digest do evento; 100 sem evento é ausência; o resto, incerto", () => {
    const found = readEventConsult(retSit("101", prot("100") + procEvento()), KEY, "110111");
    expect(found).toMatchObject({ kind: "found", eventDigest: event.digest });
    expect((found as { replyXml: string }).replyXml).toContain("<cStat>135</cStat>");
    expect(readEventConsult(retSit("100", prot("100")), KEY, "110111")).toEqual({ kind: "absent" });
    expect(readEventConsult(retSit("150", prot("100")), KEY, "110111")).toEqual({ kind: "absent" });
    // Outro tipo de evento não conta como este.
    expect(
      readEventConsult(
        retSit("100", prot("100") + procEvento().replace(/110111/g, "110110")),
        KEY,
        "110111",
      ).kind,
    ).toBe("absent");
    // Evento de um tipo e retorno de outro: evidência contraditória, nunca ausência.
    const [signedPart, replyPart] = procEvento().split("<retEvento");
    for (const mixed of [
      signedPart!.replace(/110111/g, "110110") + "<retEvento" + replyPart!,
      signedPart! + "<retEvento" + replyPart!.replace(/110111/g, "110110"),
    ])
      expect(readEventConsult(retSit("100", prot("100") + mixed), KEY, "110111").kind).toBe(
        "uncertain",
      );
    for (const status of ["101", "151", "155", "217", "656"])
      expect(readEventConsult(retSit(status, prot("100")), KEY, "110111").kind).toBe("uncertain");
    expect(readEventConsult(retSit("101", procEvento(), OTHER), KEY, "110111").kind).toBe(
      "uncertain",
    );
    expect(readEventConsult(retSit("101", procEvento() + procEvento()), KEY, "110111").kind).toBe(
      "uncertain",
    );
    expect(readEventConsult("", KEY, "110111").kind).toBe("uncertain");
    // Um procEventoNFe com prefixo que a fatia não vê, ou o cancelamento antigo, nunca é ausência.
    const prefixed = `<n:procEventoNFe xmlns:n="${NS}" versao="1.00"/>`;
    expect(readEventConsult(retSit("100", prot("100") + prefixed), KEY, "110111").kind).toBe(
      "uncertain",
    );
    expect(
      readEventConsult(retSit("100", prot("100") + '<retCancNFe versao="2.00"/>'), KEY, "110111")
        .kind,
    ).toBe("uncertain");
  });

  it("retEvento 136 e serviço que não processou são inconclusivos; protocolo fora da forma é inválido", () => {
    const expected = { accessKey: KEY, environment: "2" as const, type: "110111", sequence: 1 };
    const own = (status: string) =>
      retEvento(status).replace("<retEvento ", `<retEvento xmlns="${NS}" `);
    for (const status of ["136", "108", "999"])
      expect(readEventReply(own(status), expected).kind).toBe("inconclusive");
    expect(readEventReply(own("501"), expected).kind).toBe("rejected");
    expect(readEventReply(own("135"), expected).kind).toBe("registered");
    // cStat fora da forma não é rejeição: o pedido não se libera.
    for (const status of ["???", "501 ", "50", "SIM100"])
      expect(() => readEventReply(own(status), expected)).toThrow(NfeError);
    // Só o autorizador simulado do sandbox rejeita com SIM e três dígitos.
    expect(readEventReply(own("SIM100"), { ...expected, simulated: true }).kind).toBe("rejected");
    expect(() => readEventReply(own("135").replace("135260000000002", "1"), expected)).toThrow(
      NfeError,
    );
    // retEvento com prefixo dentro do lote processado: incerto, nunca outro desfecho.
    const hidden = `<n:retEvento xmlns:n="${NS}" versao="1.00"/>`;
    expect(readEventSubmission(retEnvEvento("128", retEvento("135") + hidden)).kind).toBe(
      "uncertain",
    );
  });

  it("retInutNFe com cStat ou números fora do leiaute é inválido, nunca rejeição nem faixa homologada", () => {
    const expected = {
      environment: "2" as const,
      state: "35",
      year: "26",
      cnpj: "11222333000181",
      series: "1",
      first: 100,
      last: 100,
    };
    const reply = (status: string, first = "100", serie = "1") =>
      voidingReplyXml({
        ...expected,
        appVersion: "SP",
        status,
        reason: "m",
        receivedAt: "2026-12-18T10:00:01-03:00",
        protocol: "135260000000003",
      })
        .replace("<nNFIni>100</nNFIni>", `<nNFIni>${first}</nNFIni>`)
        .replace("<serie>1</serie>", `<serie>${serie}</serie>`);
    expect(readVoidingReply(reply("102"), expected).kind).toBe("voided");
    expect(readVoidingReply(reply("501"), expected).kind).toBe("rejected");
    for (const bad of [
      reply("102 "),
      reply("???"),
      reply("SIM100"),
      reply("102", "1e2"),
      reply("102", "0100"),
    ])
      expect(() => readVoidingReply(bad, expected)).toThrow(NfeError);
    expect(() => readVoidingReply(reply("102", "100", "01"), expected)).toThrow(NfeError);
  });
});
