import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vite-plus/test";
import { gunzipB64, gzipB64, nacional, readDistribution, type NfseTarget } from "./src/index";
import { nationalInput, PRESTADOR_CNPJ, signerKeys } from "./tests/inputs";

const TARGET: NfseTarget = { id: "sefin-nacional", environment: "producao-restrita" };
const KEY = "3".repeat(50);
/** Um `evento` legível: sem a recusa, a consulta de eventos o devolveria com o texto trocado. */
const XML =
  '<?xml version="1.0" encoding="UTF-8"?>' +
  '<evento xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01"><infEvento>' +
  "<nSeqEvento>001</nSeqEvento><dhProc>2026-12-08T14:05:00-03:00</dhProc>" +
  `<pedRegEvento versao="1.01"><infPedReg><chNFSe>${KEY}</chNFSe>` +
  "<e101101><xMotivo>Erro na emissão – €</xMotivo></e101101>" +
  "</infPedReg></pedRegEvento></infEvento></evento>";
const VALID = gzipB64(XML);
const pack = (bytes: Uint8Array) => gzipSync(bytes).toString("base64");
/** O XML com os bytes de `€` trocados pelos dados. */
const euroAs = (...bytes: number[]) => {
  const [before, after] = XML.split("€");
  return pack(Buffer.concat([Buffer.from(before!), Buffer.from(bytes), Buffer.from(after!)]));
};

/** O que antes virava outro texto em silêncio (#1399). */
const invalid: [string, string][] = [
  ["byte fora do UTF-8", euroAs(0xe7)],
  ["sequência UTF-8 cortada", euroAs(0xe2, 0x82)],
  ["caractere estranho no começo do base64", `!${VALID}`],
  ["caractere estranho no meio do base64", `${VALID.slice(0, 20)}\u00a0${VALID.slice(20)}`],
  ["dado depois do preenchimento", `${VALID.replace(/=+$/, "")}==AAAA`],
];

describe("gunzipB64", () => {
  it.each(invalid)("recusa %s", (_, payload) => {
    expect(() => gunzipB64(payload)).toThrow(
      expect.objectContaining({ code: "XML_DECOMPRESS_INVALID" }),
    );
  });

  it.each([
    ["quebras de linha do MIME", VALID.replace(/.{20}/g, "$&\r\n")],
    ["espaço nas pontas", ` \t${VALID}\n`],
  ])("aceita base64 com %s", (_, payload) => {
    expect(gunzipB64(payload)).toBe(XML);
  });

  it("aceita base64 com ou sem o preenchimento", () => {
    // Sem compressão, cada letra a mais muda o tamanho do gzip em um byte: 0, 1 e 2 `=`.
    const payloads = ["a", "ab", "abc"].map((text) =>
      gzipSync(text, { level: 0 }).toString("base64"),
    );
    expect(new Set(payloads.map((payload) => payload.split("=").length - 1)).size).toBe(3);
    expect(payloads.map(gunzipB64)).toEqual(["a", "ab", "abc"]);
    expect(payloads.map((payload) => gunzipB64(payload.replace(/=+$/, "")))).toEqual([
      "a",
      "ab",
      "abc",
    ]);
  });

  it("mantém o BOM e o U+FFFD que o fisco mandou: o texto volta aos mesmos bytes", () => {
    const bytes = Buffer.from(`\uFEFF${XML}\uFFFD`, "utf8");
    expect(Buffer.from(gunzipB64(pack(bytes)), "utf8").equals(bytes)).toBe(true);
  });
});

describe("resposta do fisco com codificação inválida", () => {
  const ctx = (status: number, body: unknown) => ({
    target: TARGET,
    signer: signerKeys(),
    transport: async () => ({ status, body: JSON.stringify(body) }),
  });
  /** O mesmo payload em cada resposta que o adaptador descompacta. */
  const answers = async (payload: string) => ({
    issue: await nacional.issue(
      { dps: nationalInput },
      ctx(201, { chaveAcesso: KEY, nfseXmlGZipB64: payload }),
    ),
    consult: await nacional.consultByAccessKey(KEY, ctx(200, { nfseXmlGZipB64: payload })),
    events: await nacional.consultEvents(
      KEY,
      ctx(200, { eventos: [{ eventoXmlGZipB64: payload }] }),
    ),
    cancel: await nacional.cancel(
      {
        event: {
          tpAmb: 2,
          verAplic: "teste",
          dhEvento: "2026-10-08T12:00:00-03:00",
          cnpjAutor: PRESTADOR_CNPJ,
          chNFSe: KEY,
          cMotivo: "1",
          xMotivo: "Erro na emissão sintética",
        },
      },
      ctx(201, { eventoXmlGZipB64: payload }),
    ),
  });

  it("com a codificação certa, cada resposta é lida", async () => {
    expect(await answers(VALID)).toMatchObject({
      issue: { kind: "success", nfseXml: XML },
      consult: { kind: "found", nfseXml: XML },
      events: { kind: "found", events: [{ type: "101101", xml: XML }] },
      cancel: { kind: "success", eventXml: XML },
    });
  });

  it.each(invalid)("%s: envio, consultas e cancelamento ficam incertos", async (_, payload) => {
    expect(await answers(payload)).toMatchObject({
      issue: { kind: "uncertain", code: "RESPONSE_UNREADABLE", httpStatus: 201 },
      consult: { kind: "uncertain", code: "CONSULT_INCONCLUSIVE" },
      events: { kind: "uncertain", code: "RESPONSE_UNREADABLE" },
      cancel: { kind: "uncertain", code: "RESPONSE_UNREADABLE" },
    });
  });

  it.each(invalid)("%s: a distribuição marca o registro sem XML", (_, payload) => {
    expect(
      readDistribution({
        status: 200,
        body: JSON.stringify({ LoteDFe: [{ NSU: 5, ChaveAcesso: KEY, ArquivoXml: payload }] }),
      }),
    ).toMatchObject({
      kind: "documents",
      documents: [{ nsu: 5, xml: null, xmlError: "XML_DECOMPRESS_INVALID" }],
    });
  });
});
