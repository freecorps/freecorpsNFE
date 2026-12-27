import { describe, expect, it, vi } from "vite-plus/test";
import { syntheticCertificate } from "../../tests/helpers/certificates";
import { processNfe } from "./src/index";
import {
  buildEventProc,
  buildVoidingProc,
  cancellationEventId,
  checkJustification,
  eventReplyXml,
  prepareCancellation,
  prepareVoiding,
  readEventReply,
  readVoidingReply,
  voidingReplyXml,
} from "./src/issuance";
import { NfeError } from "./src/xml";

/**
 * Cancelamento 110111 e inutilização (ADR 0016, §6), com chave, CNPJ e certificado sintéticos.
 * Nada aqui fala com o fisco: o retorno é montado como o simulador do sandbox o monta.
 */
vi.setSystemTime(Date.UTC(2026, 11, 1));
const certificate = syntheticCertificate();
const keys = { privateKeyPem: certificate.key, certificatePem: certificate.cert };
const KEY = "35260911222333000181550010000000691123456787";
const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    if (error instanceof NfeError) return error;
    throw error;
  }
  throw new Error("não recusou");
};
const cancellation = (overrides: Record<string, unknown> = {}) => ({
  accessKey: KEY,
  cnpj: "11222333000181",
  environment: "2" as const,
  at: "2026-12-10T10:00:00-03:00",
  sequence: 1,
  protocolNumber: "935260000000069",
  justification: "Pedido cancelado pelo comprador",
  ...overrides,
});
const reply = (status: string, sequence = 1, protocol: string | null = "935260000000070") =>
  eventReplyXml({
    environment: "2",
    appVersion: "SANDBOX",
    accessKey: KEY,
    type: "110111",
    sequence,
    status,
    reason: "Evento registrado e vinculado a NF-e",
    registeredAt: "2026-12-10T10:00:01-03:00",
    protocol,
  });

describe("cancelamento 110111", () => {
  it("assina um evento que a importação lê como cancelamento, e o procEventoNFe também", () => {
    const event = prepareCancellation(cancellation(), keys);
    expect(event.id).toBe(cancellationEventId(KEY));
    expect(event.id).toBe(`ID110111${KEY}01`);
    expect(event.xml).toContain("<cOrgao>35</cOrgao>");
    // MOC P15-10: o cancelamento sai sempre com nSeqEvento 1, também depois de uma rejeição.
    expect(event.xml).toContain("<nSeqEvento>1</nSeqEvento>");
    const proc = buildEventProc(event.xml, reply("135"));
    const result = processNfe(new TextEncoder().encode(proc));
    expect(result.checks).toMatchObject({
      xsd: { status: "passed" },
      signature: { status: "passed" },
    });
    const document = result.parsing!.document;
    if (document.kind !== "event") throw new Error("kind");
    expect(document).toMatchObject({ type: "110111", key: KEY, sequence: "1" });
    expect(document.cancellation).toEqual({
      protocolNumber: "935260000000069",
      reason: "Pedido cancelado pelo comprador",
    });
  });

  it("lê registro, duplicidade e rejeição só deste evento", () => {
    const expected = { accessKey: KEY, environment: "2" as const, type: "110111", sequence: 1 };
    expect(readEventReply(reply("135"), expected)).toMatchObject({
      kind: "registered",
      protocol: "935260000000070",
    });
    expect(readEventReply(reply("155"), expected).kind).toBe("registered");
    expect(readEventReply(reply("573"), expected).kind).toBe("duplicate");
    expect(readEventReply(reply("501", 1, null), expected)).toMatchObject({
      kind: "rejected",
      status: "501",
    });
    // Outro nSeqEvento, outro ambiente ou registro sem protocolo nunca provam este evento.
    expect(refusal(() => readEventReply(reply("135", 2), expected)).code).toBe(
      "NFE_EVENT_REPLY_INVALID",
    );
    expect(
      refusal(() => readEventReply(reply("135"), { ...expected, environment: "1" })).code,
    ).toBe("NFE_EVENT_REPLY_INVALID");
    expect(refusal(() => readEventReply(reply("135", 1, null), expected)).code).toBe(
      "NFE_EVENT_REPLY_INVALID",
    );
  });

  it.each([
    ["justificativa curta", { justification: "curta demais" }, "NFE_JUSTIFICATION_INVALID"],
    [
      "justificativa com espaço na ponta",
      { justification: " Pedido cancelado pelo comprador" },
      "NFE_JUSTIFICATION_INVALID",
    ],
    ["CNPJ de outro emitente", { cnpj: "11444777000161" }, "NFE_EVENT_INVALID"],
    ["protocolo fora do formato", { protocolNumber: "123" }, "NFE_EVENT_INVALID"],
    ["instante fora de Brasília", { at: "2026-12-10T10:00:00Z" }, "NFE_EVENT_INVALID"],
  ])("recusa %s", (_, overrides, code) => {
    expect(refusal(() => prepareCancellation(cancellation(overrides), keys)).code).toBe(code);
  });

  it("aceita justificativa de 15 a 255 caracteres do leiaute", () => {
    expect(checkJustification("a".repeat(15))).toBe("a".repeat(15));
    expect(refusal(() => checkJustification("a".repeat(256))).code).toBe(
      "NFE_JUSTIFICATION_INVALID",
    );
  });
});

describe("inutilização", () => {
  const voiding = {
    environment: "2" as const,
    state: "35",
    year: "26",
    cnpj: "11222333000181",
    series: "1",
    first: 3,
    last: 5,
    justification: "Numeros rejeitados pelo autorizador",
  };
  const ret = (status: string, overrides: Record<string, unknown> = {}) =>
    voidingReplyXml({
      ...voiding,
      appVersion: "SANDBOX",
      status,
      reason: status === "102" ? "Inutilizacao de numero homologado" : "Rejeicao",
      receivedAt: "2026-12-10T10:00:01-03:00",
      protocol: status === "102" ? "935260000000071" : null,
      ...overrides,
    });

  it("monta o Id da faixa e assina o infInut", () => {
    const prepared = prepareVoiding(voiding, keys);
    expect(prepared.id).toBe(
      ["ID", "35", "26", "11222333000181", "55", "001", "000000003", "000000005"].join(""),
    );
    expect(prepared.id).toHaveLength(43);
    expect(prepared.xml).toContain("<xServ>INUTILIZAR</xServ>");
    expect(prepared.xml).toContain("<Signature");
    // Os mesmos dados dão o mesmo Id: a retransmissão é a mesma faixa.
    expect(prepareVoiding(voiding, keys).id).toBe(prepared.id);
  });

  it("lê a homologação só da mesma faixa e monta o ProcInutNFe", () => {
    const { environment, state, year, cnpj, series, first, last } = voiding;
    const expected = { environment, state, year, cnpj, series, first, last };
    expect(readVoidingReply(ret("102"), expected)).toMatchObject({
      kind: "voided",
      protocol: "935260000000071",
    });
    expect(readVoidingReply(ret("563", { protocol: "935260000000060" }), expected)).toMatchObject({
      kind: "voided",
      duplicate: true,
      protocol: "935260000000060",
    });
    expect(readVoidingReply(ret("241"), expected).kind).toBe("conflict");
    expect(readVoidingReply(ret("256"), expected).kind).toBe("conflict");
    expect(readVoidingReply(ret("252"), expected).kind).toBe("rejected");
    // 563 de outra faixa ou sem protocolo nunca prova esta.
    expect(
      refusal(() =>
        readVoidingReply(ret("563", { protocol: "935260000000060", first: 4 }), expected),
      ).code,
    ).toBe("NFE_VOIDING_REPLY_INVALID");
    expect(refusal(() => readVoidingReply(ret("563"), expected)).code).toBe(
      "NFE_VOIDING_REPLY_INVALID",
    );
    expect(refusal(() => readVoidingReply(ret("102", { last: 6 }), expected)).code).toBe(
      "NFE_VOIDING_REPLY_INVALID",
    );
    const proc = buildVoidingProc(prepareVoiding(voiding, keys).xml, ret("102"));
    expect(proc).toMatch(/^<\?xml[^>]+><ProcInutNFe [^>]+><inutNFe versao="4.00"><infInut/);
    expect(proc).toContain('<retInutNFe versao="4.00">');
  });

  it.each([
    ["faixa invertida", { first: 5, last: 3 }, "NFE_VOIDING_INVALID"],
    ["série acima de 889", { series: "890" }, "NFE_VOIDING_INVALID"],
    ["justificativa curta", { justification: "curta" }, "NFE_JUSTIFICATION_INVALID"],
  ])("recusa %s", (_, overrides, code) => {
    expect(refusal(() => prepareVoiding({ ...voiding, ...overrides }, keys)).code).toBe(code);
  });
});
