import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { accessKeyDigit } from "@freecorps/fiscal-core";
import {
  AWARENESS_ENDPOINTS,
  awarenessEventProc,
  awarenessRequest,
  brasiliaDateTime,
  buildAwarenessEvent,
  parseAwarenessResponse,
  signAwarenessEvent,
  type AwarenessEnvironment,
} from "./src/manifestation";
import { processNfe } from "./src/index";
import { verifyEnvelopedSignature } from "./src/signature";
import { NfeError, NFE_NS } from "./src/xml";
import { accessKey, eventXml } from "./tests/danfeFixtures";

/**
 * Ciência da Operação (210210) no pacote fiscal (#589). Dados fictícios: a chave do emitente
 * sintético de `tests/danfeFixtures.ts`, o CNPJ destinatário da lista de identificadores públicos
 * de teste e a chave de assinatura sintética do corpus, que não é ICP-Brasil. Nada é transmitido.
 */
const corpus = new URL("../../tests/fixtures/nfe/4.00/", import.meta.url);
const keys = {
  privateKeyPem: readFileSync(new URL("synthetic-signing-key.pem", corpus), "utf8"),
  certificatePem: readFileSync(new URL("synthetic-certificate.pem", corpus), "utf8"),
};
const KEY = accessKey();
const RECIPIENT = "11444777000161";
const AT = new Date("2026-12-11T12:34:56.789Z");
const ID = `ID210210${KEY}01`;

const code = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    if (error instanceof NfeError) return error.code;
    throw error;
  }
  return "no error";
};
const signed = (environment: AwarenessEnvironment = "sandbox") =>
  signAwarenessEvent(
    buildAwarenessEvent({ accessKey: KEY, cnpj: RECIPIENT, environment, at: AT }),
    keys,
  );

describe("montagem do evento", () => {
  it("monta o evento 210210 com o Id da chave, AN, nSeqEvento 1 e o horário de Brasília", () => {
    const event = buildAwarenessEvent({
      accessKey: KEY,
      cnpj: RECIPIENT,
      environment: "production",
      at: AT,
    });
    expect(event.id).toBe(ID);
    expect(event.dhEvento).toBe("2026-12-11T09:34:56-03:00");
    expect(event.xml).toBe(
      `<evento xmlns="${NFE_NS}" versao="1.00"><infEvento Id="${ID}"><cOrgao>91</cOrgao>` +
        `<tpAmb>1</tpAmb><CNPJ>${RECIPIENT}</CNPJ><chNFe>${KEY}</chNFe>` +
        `<dhEvento>2026-12-11T09:34:56-03:00</dhEvento><tpEvento>210210</tpEvento>` +
        `<nSeqEvento>1</nSeqEvento><verEvento>1.00</verEvento>` +
        `<detEvento versao="1.00"><descEvento>Ciencia da Operacao</descEvento></detEvento>` +
        `</infEvento></evento>`,
    );
    expect(event.xml).toContain(`<tpAmb>1</tpAmb>`);
    expect(
      buildAwarenessEvent({ accessKey: KEY, cnpj: RECIPIENT, environment: "sandbox", at: AT }).xml,
    ).toContain(`<tpAmb>2</tpAmb>`);
  });

  it("converte a virada do dia em UTC para a data de Brasília", () => {
    expect(brasiliaDateTime(new Date("2027-01-01T02:00:00Z"))).toBe("2026-12-31T23:00:00-03:00");
  });

  it("recusa chave, CNPJ, ambiente e instante inválidos antes de montar", () => {
    const base = { accessKey: KEY, cnpj: RECIPIENT, environment: "sandbox" as const, at: AT };
    const wrongDigit = KEY.slice(0, 43) + String((Number(KEY[43]) + 1) % 10);
    const nfce = (() => {
      const body = KEY.slice(0, 20) + "65" + KEY.slice(22, 43);
      return body + accessKeyDigit(body);
    })();
    expect(code(() => buildAwarenessEvent({ ...base, accessKey: wrongDigit }))).toBe(
      "MANIFESTATION_ACCESS_KEY_INVALID",
    );
    expect(code(() => buildAwarenessEvent({ ...base, accessKey: nfce }))).toBe(
      "MANIFESTATION_ACCESS_KEY_INVALID",
    );
    expect(code(() => buildAwarenessEvent({ ...base, cnpj: "11.444.777/0001-61" }))).toBe(
      "MANIFESTATION_CNPJ_INVALID",
    );
    expect(code(() => buildAwarenessEvent({ ...base, cnpj: "11444777000162" }))).toBe(
      "MANIFESTATION_CNPJ_INVALID",
    );
    expect(
      code(() =>
        buildAwarenessEvent({ ...base, environment: "homologation" as AwarenessEnvironment }),
      ),
    ).toBe("MANIFESTATION_ENVIRONMENT_INVALID");
    expect(code(() => buildAwarenessEvent({ ...base, at: new Date(Number.NaN) }))).toBe(
      "MANIFESTATION_TIME_INVALID",
    );
  });
});

describe("assinatura", () => {
  it("assina o infEvento com RSA-SHA1 e C14N, verificável pelo certificado de teste", () => {
    const xml = signed();
    expect(xml).toMatch(
      /<\/infEvento><Signature xmlns="http:\/\/www\.w3\.org\/2000\/09\/xmldsig#">.*<\/Signature><\/evento>$/,
    );
    const result = verifyEnvelopedSignature(xml, {
      container: "evento",
      target: "infEvento",
      ns: NFE_NS,
      scope: "document",
    });
    expect(result.integrity).toEqual({ status: "passed", code: "SIGNATURE_INTEGRITY_VALID" });
    expect(result.referenceId).toBe(ID);
  });

  it("a assinatura deixa de conferir quando o evento é alterado", () => {
    const tampered = signed().replace("<tpAmb>2</tpAmb>", "<tpAmb>1</tpAmb>");
    const result = verifyEnvelopedSignature(tampered, {
      container: "evento",
      target: "infEvento",
      ns: NFE_NS,
      scope: "document",
    });
    expect(result.integrity.status).toBe("failed");
  });

  it("com a cadeia junto do certificado folha, a assinatura não confere e falha", () => {
    const event = buildAwarenessEvent({
      accessKey: KEY,
      cnpj: RECIPIENT,
      environment: "sandbox",
      at: AT,
    });
    const chained = { ...keys, certificatePem: `${keys.certificatePem}\n${keys.certificatePem}` };
    expect(code(() => signAwarenessEvent(event, chained))).toBe(
      "MANIFESTATION_SIGNATURE_NOT_VERIFIED",
    );
  });

  it("chave privada inválida falha sem ecoar o material da chave", () => {
    const event = buildAwarenessEvent({
      accessKey: KEY,
      cnpj: RECIPIENT,
      environment: "sandbox",
      at: AT,
    });
    let error: unknown;
    try {
      signAwarenessEvent(event, { ...keys, privateKeyPem: "SEGREDO-INVALIDO" });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(NfeError);
    expect((error as NfeError).code).toBe("MANIFESTATION_SIGNATURE_FAILED");
    expect((error as NfeError).message).not.toContain("SEGREDO");
  });
});

describe("pedido ao NFeRecepcaoEvento4", () => {
  it("monta o SOAP 1.2 com um envEvento válido no XSD oficial, por ambiente", () => {
    for (const environment of ["sandbox", "production"] as const) {
      const event = signed(environment);
      const request = awarenessRequest({ signedEvent: event, environment, batchId: "42" });
      expect(request.url).toBe(AWARENESS_ENDPOINTS[environment]);
      expect(request.headers["Content-Type"]).toBe(
        'application/soap+xml; charset=utf-8; action="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4/nfeRecepcaoEvento"',
      );
      expect(request.body).toContain(
        `<nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4"><envEvento xmlns="${NFE_NS}" versao="1.00"><idLote>42</idLote><evento versao="1.00">`,
      );
      // O evento enviado é o mesmo assinado: a assinatura continua conferindo dentro do lote.
      const sent = request.body.slice(
        request.body.indexOf("<evento "),
        request.body.indexOf("</evento>") + "</evento>".length,
      );
      const verified = verifyEnvelopedSignature(
        sent.replace("<evento ", `<evento xmlns="${NFE_NS}" `),
        {
          container: "evento",
          target: "infEvento",
          ns: NFE_NS,
          scope: "document",
        },
      );
      expect(verified.integrity.status).toBe("passed");
    }
  });

  it("recusa ambiente trocado, lote inválido e evento que não é esta ciência", () => {
    const event = signed("sandbox");
    expect(
      code(() => awarenessRequest({ signedEvent: event, environment: "production", batchId: "1" })),
    ).toBe("MANIFESTATION_ENVIRONMENT_MISMATCH");
    for (const batchId of ["", "1".repeat(16), "1a"])
      expect(
        code(() => awarenessRequest({ signedEvent: event, environment: "sandbox", batchId })),
      ).toBe("MANIFESTATION_BATCH_INVALID");
    const cancellation = eventXml(KEY, { tpAmb: "2" });
    const otherEvent = cancellation.slice(
      cancellation.indexOf("<evento "),
      cancellation.indexOf("</evento>") + "</evento>".length,
    );
    expect(
      code(() =>
        awarenessRequest({ signedEvent: otherEvent, environment: "sandbox", batchId: "1" }),
      ),
    ).toBe("MANIFESTATION_EVENT_INVALID");
    const unsigned = buildAwarenessEvent({
      accessKey: KEY,
      cnpj: RECIPIENT,
      environment: "sandbox",
      at: AT,
    }).xml;
    expect(
      code(() => awarenessRequest({ signedEvent: unsigned, environment: "sandbox", batchId: "1" })),
    ).toBe("MANIFESTATION_EVENT_INVALID");
    const secondSequence = event
      .replace("<nSeqEvento>1</nSeqEvento>", "<nSeqEvento>2</nSeqEvento>")
      .replace(ID, `ID210210${KEY}02`);
    expect(
      code(() =>
        awarenessRequest({ signedEvent: secondSequence, environment: "sandbox", batchId: "1" }),
      ),
    ).toBe("MANIFESTATION_EVENT_INVALID");
    // Alterado depois de assinado: a assinatura não confere e o pedido não sai.
    const tampered = event.replace(
      "<dhEvento>2026-12-11T09:34:56",
      "<dhEvento>2026-12-11T09:34:57",
    );
    expect(tampered).not.toBe(event);
    expect(
      code(() => awarenessRequest({ signedEvent: tampered, environment: "sandbox", batchId: "1" })),
    ).toBe("MANIFESTATION_EVENT_INVALID");
    expect(
      code(() => awarenessRequest({ signedEvent: "<html>", environment: "sandbox", batchId: "1" })),
    ).toBe("MANIFESTATION_EVENT_INVALID");
  });

  it("CNPJ alfanumérico ainda falha no XSD da manifestação 1.01, antes de qualquer envio", () => {
    const event = signAwarenessEvent(
      buildAwarenessEvent({
        accessKey: KEY,
        cnpj: "12ABC34501DE35",
        environment: "sandbox",
        at: AT,
      }),
      keys,
    );
    expect(
      code(() => awarenessRequest({ signedEvent: event, environment: "sandbox", batchId: "1" })),
    ).toBe("MANIFESTATION_SCHEMA_INVALID");
  });
});

function answer(
  options: {
    batch?: string;
    cStat?: string;
    tpAmb?: string;
    chNFe?: string | null;
    nProt?: string | null;
    /** `null` omite a tag. */
    tpEvento?: string | null;
    /** `false` omite o retEvento num lote 128. */
    withEvent?: boolean;
    extra?: string;
    soap?: boolean;
  } = {},
) {
  const tpAmb = options.tpAmb ?? "2";
  const batch = options.batch ?? "128";
  const chNFe = options.chNFe === undefined ? KEY : options.chNFe;
  const nProt = options.nProt === undefined ? "891260000012345" : options.nProt;
  const event =
    batch === "128" && options.withEvent !== false
      ? `<retEvento versao="1.00"><infEvento><tpAmb>${tpAmb}</tpAmb><verAplic>AN_1.0</verAplic>` +
        `<cOrgao>91</cOrgao><cStat>${options.cStat ?? "135"}</cStat><xMotivo>RESPOSTA SINTETICA</xMotivo>` +
        (chNFe ? `<chNFe>${chNFe}</chNFe>` : "") +
        (options.tpEvento === null ? "" : `<tpEvento>${options.tpEvento ?? "210210"}</tpEvento>`) +
        `<xEvento>Ciencia da Operacao</xEvento>` +
        `<nSeqEvento>1</nSeqEvento><CNPJDest>${RECIPIENT}</CNPJDest>` +
        `<dhRegEvento>2026-12-11T09:35:01-03:00</dhRegEvento>` +
        (nProt ? `<nProt>${nProt}</nProt>` : "") +
        `</infEvento></retEvento>`
      : "";
  const body =
    `<retEnvEvento xmlns="${NFE_NS}" versao="1.00"><idLote>42</idLote><tpAmb>${tpAmb}</tpAmb>` +
    `<verAplic>AN_1.0</verAplic><cOrgao>91</cOrgao><cStat>${batch}</cStat>` +
    `<xMotivo>LOTE SINTETICO</xMotivo>${event}${options.extra ?? ""}</retEnvEvento>`;
  const xml = options.soap
    ? `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeResultMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4">${body}</nfeResultMsg></soap:Body></soap:Envelope>`
    : body;
  return new TextEncoder().encode(xml);
}
const expected = { environment: "sandbox" as const, accessKey: KEY, batchId: "42" };

describe("retorno do NFeRecepcaoEvento4", () => {
  it.each([
    ["135", "registered"],
    ["136", "registered"],
  ] as const)("%s registra a ciência com protocolo e data", (cStat, outcome) => {
    const result = parseAwarenessResponse(answer({ cStat, soap: true }), expected);
    expect(result).toMatchObject({
      outcome,
      batchStatus: "128",
      status: cStat,
      protocol: "891260000012345",
      registeredAt: "2026-12-11T09:35:01-03:00",
    });
    expect(result.retEvento).toMatch(/^<retEvento [^>]*versao="1.00"[^>]*><infEvento>/);
  });

  it("573 conta como ciência já feita, sem erro", () => {
    const result = parseAwarenessResponse(answer({ cStat: "573", nProt: null }), expected);
    expect(result).toMatchObject({ outcome: "already-registered", status: "573", protocol: null });
  });

  it("135 sem tpEvento, campo opcional do retorno, ainda registra", () => {
    expect(parseAwarenessResponse(answer({ tpEvento: null }), expected).outcome).toBe("registered");
  });

  it("rejeição sem a chave é desta ciência pelo idLote do pedido", () => {
    const bytes = answer({ cStat: "650", nProt: null, chNFe: null });
    expect(parseAwarenessResponse(bytes, expected).outcome).toBe("rejected");
    expect(parseAwarenessResponse(bytes, { ...expected, batchId: "0042" }).outcome).toBe(
      "rejected",
    );
    expect(code(() => parseAwarenessResponse(bytes, { ...expected, batchId: "43" }))).toBe(
      "MANIFESTATION_RESPONSE_INVALID",
    );
    expect(code(() => parseAwarenessResponse(answer(), { ...expected, batchId: "" }))).toBe(
      "MANIFESTATION_BATCH_INVALID",
    );
  });

  it("outra rejeição do evento devolve o código", () => {
    const result = parseAwarenessResponse(answer({ cStat: "650", nProt: null }), expected);
    expect(result).toMatchObject({ outcome: "rejected", status: "650", protocol: null });
  });

  it.each(["108", "656", "215"])("lote %s não processado não tem retorno de evento", (batch) => {
    expect(parseAwarenessResponse(answer({ batch }), expected)).toEqual({
      outcome: "not-processed",
      batchStatus: batch,
      status: null,
      protocol: null,
      registeredAt: null,
      retEvento: null,
    });
  });

  it.each([
    ["texto que não é XML", new TextEncoder().encode("<html>erro 502")],
    ["XML sem retEnvEvento", new TextEncoder().encode(`<retConsSitNFe xmlns="${NFE_NS}"/>`)],
    ["fora do XSD", answer({ nProt: "123" })],
    ["sobre outra chave", answer({ chNFe: accessKey("11444777000161") })],
    ["sobre outro evento", answer({ tpEvento: "210200" })],
    ["135 sem protocolo", answer({ nProt: null })],
    ["135 sem chave", answer({ chNFe: null })],
    ["573 sem chave", answer({ cStat: "573", nProt: null, chNFe: null })],
    [
      "573 sobre outra chave",
      answer({ cStat: "573", nProt: null, chNFe: accessKey("11444777000161") }),
    ],
    ["lote 128 sem retorno do evento", answer({ withEvent: false })],
    [
      "lote não processado com retorno de evento",
      answer({
        batch: "656",
        extra: new TextDecoder()
          .decode(answer())
          .replace(/^.*?(<retEvento .*<\/retEvento>).*$/, "$1"),
      }),
    ],
    [
      "dois retornos de evento",
      answer({
        extra: new TextDecoder()
          .decode(answer())
          .replace(/^.*?(<retEvento .*<\/retEvento>).*$/, "$1"),
      }),
    ],
    ["grande demais", new Uint8Array(256 * 1024 + 1)],
  ])("resposta %s é inválida e não ecoa o XML", (_name, bytes) => {
    let error: unknown;
    try {
      parseAwarenessResponse(bytes, expected);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(NfeError);
    expect((error as NfeError).code).toBe("MANIFESTATION_RESPONSE_INVALID");
    expect((error as NfeError).message).not.toMatch(/SINTETICA|<|891260000012345/);
  });

  it("resposta de outro ambiente é recusada", () => {
    expect(code(() => parseAwarenessResponse(answer({ tpAmb: "1" }), expected))).toBe(
      "MANIFESTATION_ENVIRONMENT_MISMATCH",
    );
  });
});

describe("procEventoNFe", () => {
  it("junta evento assinado e retorno 135 num processo válido no XSD que a importação lê", () => {
    const event = signed();
    const { retEvento } = parseAwarenessResponse(answer(), expected);
    const proc = awarenessEventProc(event, retEvento!);
    expect(proc).toMatch(
      new RegExp(`^<procEventoNFe xmlns="${NFE_NS}" versao="1.00"><evento versao="1.00">`),
    );
    const processed = processNfe(new TextEncoder().encode(proc), {
      source: "synthetic",
      evaluatedAt: "2026-12-11T12:40:00Z",
    });
    expect(processed.checks.parsing.status).toBe("passed");
    expect(processed.checks.xsd).toEqual({ status: "passed", code: "XSD_VALID" });
    expect(processed.checks.signature).toEqual({
      status: "passed",
      code: "SIGNATURE_INTEGRITY_VALID",
    });
    if (processed.parsing?.document.kind !== "event") throw new Error("esperava evento");
    expect(processed.parsing.document.type).toBe("210210");
  });

  it("recusa retorno 573, sem protocolo, de outra chave, de outro evento ou de outro ambiente", () => {
    const event = signed();
    const retEvento = (options: Parameters<typeof answer>[0]) =>
      new TextDecoder()
        .decode(answer(options))
        .replace(/^.*?(<retEvento .*<\/retEvento>).*$/, "$1")
        .replace("<retEvento ", `<retEvento xmlns="${NFE_NS}" `);
    expect(code(() => awarenessEventProc(event, retEvento({ cStat: "573", nProt: null })))).toBe(
      "MANIFESTATION_PROC_INVALID",
    );
    expect(
      code(() => awarenessEventProc(event, retEvento({ chNFe: accessKey("11444777000161") }))),
    ).toBe("MANIFESTATION_PROC_INVALID");
    expect(code(() => awarenessEventProc(event, retEvento({ tpAmb: "1" })))).toBe(
      "MANIFESTATION_PROC_INVALID",
    );
    for (const tpEvento of ["110111", "210200"])
      expect(code(() => awarenessEventProc(event, retEvento({ tpEvento })))).toBe(
        "MANIFESTATION_PROC_INVALID",
      );
    expect(code(() => awarenessEventProc(event, retEvento({ nProt: null })))).toBe(
      "MANIFESTATION_PROC_INVALID",
    );
    expect(code(() => awarenessEventProc(event, "<html"))).toBe("MANIFESTATION_PROC_INVALID");
    expect(code(() => awarenessEventProc(event, retEvento({})))).toBe("no error");
  });
});
