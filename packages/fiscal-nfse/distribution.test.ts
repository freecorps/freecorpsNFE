import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vite-plus/test";
import { distributionPath, dpsIdOf, readDistribution, rolesOf } from "./src/index";

/**
 * Distribuição de DF-e do ADN (#16). As fixtures são sintéticas e seguem a forma relatada por
 * consumidores da API; nada aqui chega ao fisco.
 */
const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/adn/${name}`, import.meta.url), "utf8");
const json = (status: number, body: unknown) => ({
  status,
  body: JSON.stringify(body),
  contentType: "application/json",
});
const PRESTADOR = "11222333000181";
const TOMADOR = "11444777000161";

describe("distribuição de DF-e do ADN", () => {
  it("monta o caminho da fila e recusa NSU inválido", () => {
    expect(distributionPath(0)).toBe("/contribuintes/DFe/0");
    expect(distributionPath(17, { cnpj: PRESTADOR, lote: true })).toBe(
      `/contribuintes/DFe/17?cnpjConsulta=${PRESTADOR}&lote=true`,
    );
    expect(distributionPath(1, { cnpj: PRESTADOR })).toBe(
      `/contribuintes/DFe/1?cnpjConsulta=${PRESTADOR}`,
    );
    for (const nsu of [-1, 1.5, Number.NaN]) expect(() => distributionPath(nsu)).toThrow();
    expect(() => distributionPath(1, { cnpj: "11.222.333/0001-81" })).toThrow();
  });

  it("lê o lote com NSU, chave, tipos e o XML descompactado", () => {
    const outcome = readDistribution({ status: 200, body: fixture("distribuicao-lote.json") });
    expect(outcome.kind).toBe("documents");
    if (outcome.kind !== "documents") return;
    expect(outcome.status).toBe("DOCUMENTOS_LOCALIZADOS");
    expect(outcome.documents.map(({ xml: _xml, ...rest }) => rest)).toEqual([
      {
        nsu: 17,
        accessKey: "35503082211222333000181000000000000000000000000017",
        documentType: "NFSE",
        eventType: null,
        generatedAt: "2026-12-01T10:00:00-03:00",
        xmlError: null,
      },
      {
        nsu: 18,
        accessKey: "35503082211222333000181000000000000000000000000017",
        documentType: "EVENTO",
        eventType: "CANCELAMENTO",
        generatedAt: "2026-12-02T09:30:00-03:00",
        xmlError: null,
      },
    ]);
    const nfse = outcome.documents[0]!.xml!;
    expect(dpsIdOf(nfse)).toBe("DPS355030821122233300018100002000000000000017");
    expect(rolesOf(nfse, PRESTADOR)).toEqual(["emit", "prest"]);
    expect(rolesOf(nfse, TOMADOR)).toEqual(["toma"]);
    expect(rolesOf(nfse, "11222333000100")).toEqual([]);
    expect(dpsIdOf(outcome.documents[1]!.xml!)).toBeNull();
  });

  it("fila vazia só pelo código do corpo, nunca pelo status sozinho", () => {
    expect(readDistribution({ status: 200, body: fixture("distribuicao-vazia.json") })).toEqual({
      kind: "empty",
      httpStatus: 200,
      status: "NENHUM_DOCUMENTO_LOCALIZADO",
      codes: ["E2220"],
    });
    expect(
      readDistribution(json(404, { Erros: [{ Codigo: "E2230", Descricao: "Sem documentos" }] })),
    ).toMatchObject({ kind: "empty", httpStatus: 404, codes: ["E2230"] });
    // 404 sem o código e 200 sem lote podem ser rota ou proxy: incertos, com as chaves.
    const route = readDistribution({ status: 404, body: "<html>Not Found</html>" });
    expect(route).toMatchObject({ kind: "uncertain", code: "RESPONSE_UNREADABLE" });
    const other = readDistribution(json(200, { documentos: [], total: 0 }));
    expect(other).toMatchObject({
      kind: "uncertain",
      diagnostic: { body: "json-object", keys: ["documentos", "total"] },
    });
    // Lote com documentos e código de vazio ao mesmo tempo não se conclui como vazio.
    const lot = JSON.parse(fixture("distribuicao-lote.json")) as Record<string, unknown>;
    expect(readDistribution(json(200, { ...lot, Erros: [{ Codigo: "E2220" }] })).kind).toBe(
      "documents",
    );
  });

  it("4xx com o envelope é recusa, com códigos e nomes de campo, sem texto nem documento", () => {
    const outcome = readDistribution(
      json(400, {
        TipoConsulta: "DISTRIBUICAO",
        StatusProcessamento: "REJEICAO",
        LoteDFe: null,
        Erros: [
          { Codigo: "RNG6110", Descricao: "NSU 11222333000181 inválido" },
          { Codigo: "11222333000181" },
        ],
        Alertas: [{ Codigo: "A001", Complemento: "livre" }],
      }),
    );
    expect(outcome).toEqual({
      kind: "rejected",
      httpStatus: 400,
      status: "REJEICAO",
      codes: ["RNG6110"],
      alerts: ["A001"],
      itemKeys: ["Codigo", "Descricao", "Complemento"],
    });
    // Sem o envelope, 4xx continua incerto.
    expect(readDistribution(json(400, { message: "bad request" })).kind).toBe("uncertain");
  });

  it("acesso negado, limite e indisponibilidade são transitórios", () => {
    expect(readDistribution(json(403, {}))).toMatchObject({ code: "ADN_ACCESS_DENIED" });
    expect(readDistribution(json(401, {}))).toMatchObject({ code: "ADN_ACCESS_DENIED" });
    expect(readDistribution(json(429, {}))).toMatchObject({ code: "ADN_RATE_LIMITED" });
    expect(readDistribution({ status: 503, body: "" })).toMatchObject({
      kind: "transient",
      code: "ADN_UNAVAILABLE",
    });
  });

  it("entrada sem NSU torna o lote incerto; XML ilegível ou bomba de descompressão ficam marcados", () => {
    expect(
      readDistribution(json(200, { LoteDFe: [{ ChaveAcesso: "1", ArquivoXml: "" }] })).kind,
    ).toBe("uncertain");
    const bomb = gzipSync(Buffer.alloc(9 * 1024 * 1024)).toString("base64");
    const outcome = readDistribution(
      json(200, {
        loteDFe: [
          { nsu: "5", arquivoXml: "não é base64 de gzip" },
          { nsu: 6, arquivoXml: bomb },
          { nsu: 7 },
        ],
      }),
    );
    expect(outcome.kind).toBe("documents");
    if (outcome.kind !== "documents") return;
    expect(outcome.documents.map((doc) => [doc.nsu, doc.xml, doc.xmlError])).toEqual([
      [5, null, "XML_DECOMPRESS_INVALID"],
      [6, null, "XML_DECOMPRESS_INVALID"],
      [7, null, "XML_MISSING"],
    ]);
  });

  it("não devolve texto livre do fisco: status e códigos fora do formato somem", () => {
    const outcome = readDistribution(
      json(200, {
        StatusProcessamento: "Consulta realizada para o CNPJ 11222333000181",
        LoteDFe: [],
        Erros: [{ Codigo: "mensagem livre" }],
      }),
    );
    expect(outcome.kind).toBe("uncertain");
    expect(JSON.stringify(outcome)).not.toContain("11222333000181");
  });
});
