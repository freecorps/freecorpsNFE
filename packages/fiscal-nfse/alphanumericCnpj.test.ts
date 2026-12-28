import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import {
  DPS_LAYOUTS,
  DPS_VERSAO,
  NfseError,
  buildCancelEvent,
  buildDps,
  cnpjFitsLayout,
  dpsIdOf,
  gzipB64,
  nacional,
  parseNfse,
  parseNfseEvent,
  readDistribution,
  rolesOf,
  validateDpsXml,
  validatePedRegEventoXml,
  type DpsInput,
} from "./src/index";
import { nfseNationalKeyPattern } from "../contracts/src/labels";
import { readNfseForDanfse } from "./src/danfse";
import { NFSE_KEY } from "./src/key";
import {
  CHAVE_102,
  LETTERED_CHAVE,
  LETTERED_CNPJ,
  PRESTADOR_CNPJ,
  TOMADOR_CNPJ,
  campinasInput,
  eventXml,
  nationalInput,
  nfseXml,
} from "./tests/inputs";

/**
 * CNPJ com letras (IN RFB 2.229/2024) na NFS-e nacional (#1374). A regra é a do leiaute de cada
 * rota: a produção restrita o admite, a produção só tem dígitos. Tudo aqui é sintético.
 */
const PRODUCTION = "nfse-1.01-20260209";
const RESTRICTED = "nfse-1.02-prodrest-20261208";
const taker = { ...campinasInput.toma, tipo: "CNPJ", cpfCnpj: LETTERED_CNPJ } as DpsInput["toma"];
const lettered: DpsInput = {
  ...nationalInput,
  layout: RESTRICTED,
  prest: { ...nationalInput.prest, cnpj: LETTERED_CNPJ },
};
const code = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    if (error instanceof NfseError) return error.code;
    throw error;
  }
  return "OK";
};

describe("leitura", () => {
  it("lê emitente, chave e papéis com o CNPJ com letras", () => {
    const xml = nfseXml(lettered, undefined, LETTERED_CHAVE);
    const parsed = parseNfse(xml, LETTERED_CNPJ);
    if (!parsed.ok) throw new Error(parsed.code);
    expect(parsed.roles).toEqual(["issuer"]);
    expect(parsed.document).toMatchObject({
      key: LETTERED_CHAVE,
      issuer: { kind: "CNPJ", document: LETTERED_CNPJ },
      municipalRegistration: "12345",
    });
    expect(rolesOf(xml, LETTERED_CNPJ)).toEqual(["emit", "prest"]);
    expect(dpsIdOf(xml)).toBe(`DPS35503082${LETTERED_CNPJ}00001000000000000042`);
  });

  it("reconhece o tomador e o intermediário com letras", () => {
    const xml = nfseXml({ ...nationalInput, layout: RESTRICTED, toma: taker });
    const asTaker = parseNfse(xml, LETTERED_CNPJ);
    if (!asTaker.ok) throw new Error(asTaker.code);
    expect(asTaker.roles).toEqual(["taker"]);
    expect(asTaker.document.recipient).toMatchObject({ kind: "CNPJ", document: LETTERED_CNPJ });
    const interm = xml.replace(
      "</toma>",
      `</toma><interm><CNPJ>${LETTERED_CNPJ}</CNPJ><xNome>Intermediária</xNome></interm>`,
    );
    expect(parseNfse(interm, LETTERED_CNPJ)).toMatchObject({ roles: ["taker", "intermediary"] });
  });

  it("lê o evento cujo autor e chaves têm letras", () => {
    const group =
      "<e105102><xDesc>Cancelamento de NFS-e por Substituição</xDesc><cMotivo>99</cMotivo>" +
      `<xMotivo>Substituição sintética</xMotivo><chSubstituta>${LETTERED_CHAVE}</chSubstituta></e105102>`;
    expect(
      parseNfseEvent(eventXml({ key: LETTERED_CHAVE, author: LETTERED_CNPJ, group })),
    ).toMatchObject({
      ok: true,
      document: {
        key: LETTERED_CHAVE,
        author: { kind: "CNPJ", document: LETTERED_CNPJ },
        replacementKey: LETTERED_CHAVE,
      },
    });
  });

  it("lê a chave com letras na distribuição e nas respostas do fisco", async () => {
    const xml = nfseXml(lettered, undefined, LETTERED_CHAVE);
    const page = readDistribution({
      status: 200,
      body: JSON.stringify({
        StatusProcessamento: "DOCUMENTOS_LOCALIZADOS",
        LoteDFe: [{ NSU: 1, ChaveAcesso: LETTERED_CHAVE, ArquivoXml: gzipB64(xml) }],
      }),
    });
    expect(page).toMatchObject({ documents: [{ accessKey: LETTERED_CHAVE }] });
    const event = eventXml({ key: LETTERED_CHAVE, author: LETTERED_CNPJ });
    const urls: string[] = [];
    const ctx = {
      target: { id: "sefin-nacional", environment: "producao-restrita" },
      transport: async ({ url }: { url: string }) => {
        urls.push(url);
        const body = url.endsWith("/eventos")
          ? { eventos: [{ eventoXmlGZipB64: gzipB64(event) }] }
          : { chaveAcesso: LETTERED_CHAVE, nfseXmlGZipB64: gzipB64(xml) };
        return { status: 200, body: JSON.stringify(body) };
      },
    } as const;
    expect(await nacional.consultByDps(dpsIdOf(xml)!, ctx)).toMatchObject({
      kind: "found",
      chaveAcesso: LETTERED_CHAVE,
    });
    expect(await nacional.consultByAccessKey(LETTERED_CHAVE, ctx)).toMatchObject({
      kind: "found",
      nfseXml: xml,
    });
    expect(await nacional.consultEvents(LETTERED_CHAVE, ctx)).toMatchObject({ kind: "found" });
    expect(urls).toHaveLength(3);
  });

  it("lê a nota, o evento e a distribuição com a chave do leiaute 1.02, com letras no código", () => {
    const xml = nfseXml(nationalInput, undefined, CHAVE_102).replaceAll(
      'versao="1.01"',
      'versao="1.02"',
    );
    expect(parseNfse(xml, PRESTADOR_CNPJ)).toMatchObject({
      ok: true,
      roles: ["issuer"],
      document: { key: CHAVE_102, number: "42" },
    });
    expect(parseNfseEvent(eventXml({ key: CHAVE_102 }))).toMatchObject({
      ok: true,
      document: { key: CHAVE_102 },
    });
    const body = JSON.stringify({
      StatusProcessamento: "DOCUMENTOS_LOCALIZADOS",
      LoteDFe: [{ NSU: 1, ChaveAcesso: CHAVE_102, ArquivoXml: gzipB64(xml) }],
    });
    expect(readDistribution({ status: 200, body })).toMatchObject({
      documents: [{ accessKey: CHAVE_102 }],
    });
    expect(readNfseForDanfse(xml).chaveAcesso).toBe(CHAVE_102);
  });

  it.each([
    ["minúsculas", LETTERED_CNPJ.toLowerCase()],
    ["dígito verificador errado", "12ABC345000189"],
    ["letra no dígito verificador", "12ABC3450001A8"],
    ["máscara", "12.ABC.345/0001-88"],
  ])("recusa o CNPJ com letras malformado: %s", (_name, cnpj) => {
    const xml = nfseXml(lettered, undefined, LETTERED_CHAVE);
    const emit = xml.replace(`<emit><CNPJ>${LETTERED_CNPJ}`, `<emit><CNPJ>${cnpj}`);
    expect(emit).not.toBe(xml);
    expect(parseNfse(emit, cnpj)).toEqual({ ok: false, code: "NFSE_INVALID" });
    expect(parseNfseEvent(eventXml({ key: LETTERED_CHAVE, author: cnpj }))).toEqual({
      ok: false,
      code: "NFSE_EVENT_INVALID",
    });
  });

  it("recusa a chave com letra fora do CNPJ e do código, em minúscula ou com inscrição de CPF", () => {
    const at = (index: number, char: string) =>
      LETTERED_CHAVE.slice(0, index) + char + LETTERED_CHAVE.slice(index + 1);
    for (const key of [
      at(0, "A"),
      at(7, "A"),
      at(8, "1"),
      at(21, "A"),
      at(22, "A"),
      at(23, "A"),
      at(44, "A"),
      at(49, "A"),
      LETTERED_CHAVE.toLowerCase(),
      `${LETTERED_CHAVE}0`,
    ]) {
      expect(parseNfse(nfseXml(lettered, undefined, key), "")).toMatchObject({ ok: false });
      expect(parseNfseEvent(eventXml({ key }))).toMatchObject({ ok: false });
    }
    // A 12ª posição do CNPJ, a 21ª da chave, também pode ser letra (`TSIdNFSe`).
    expect(NFSE_KEY.test(at(20, "E"))).toBe(true);
  });

  it("a chave tem o mesmo formato no leitor e no contrato", () => {
    // O contrato vai inteiro no SDK, sem depender deste pacote: são duas cópias.
    expect(nfseNationalKeyPattern.source).toBe(NFSE_KEY.source);
  });
});

describe("montagem", () => {
  it("a chave que o leitor aceita cabe no TSChaveNFSe do 1.02; só o DV do CNPJ é mais rígido", () => {
    const xsd = readFileSync(
      new URL(`./schemas/${RESTRICTED}/tiposSimples_v1.02.xsd`, import.meta.url),
      "utf8",
    );
    const type = /<xs:simpleType name="TSChaveNFSe">[\s\S]*?<xs:pattern value="([^"]+)"/.exec(
      xsd,
    )![1];
    const official = new RegExp(`^(?:${type})$`);
    const letterAt = (pattern: RegExp) =>
      Array.from({ length: CHAVE_102.length }, (_, index) => index + 1).filter((position) =>
        pattern.test(`${CHAVE_102.slice(0, position - 1)}Z${CHAVE_102.slice(position)}`),
      );
    const [ours, theirs] = [letterAt(NFSE_KEY), letterAt(official)];
    expect(ours).toEqual([...Array.from({ length: 12 }, (_, i) => i + 10), 46, 47, 48, 49]);
    expect(theirs.filter((position) => !ours.includes(position))).toEqual([22, 23]);
    expect(ours.filter((position) => !theirs.includes(position))).toEqual([]);
  });

  it("`cnpjFitsLayout` diz o mesmo que o TSCNPJ de cada XSD", () => {
    for (const layout of DPS_LAYOUTS) {
      const xsd = readFileSync(
        new URL(`./schemas/${layout}/tiposSimples_v${DPS_VERSAO[layout]}.xsd`, import.meta.url),
        "utf8",
      );
      const type = /<xs:simpleType name="TSCNPJ">[\s\S]*?<xs:pattern value="([^"]+)"/.exec(xsd)![1];
      expect(cnpjFitsLayout(LETTERED_CNPJ, layout), layout).toBe(
        new RegExp(`^${type}$`).test(LETTERED_CNPJ),
      );
      expect(cnpjFitsLayout(TOMADOR_CNPJ, layout), layout).toBe(true);
    }
  });

  it("a produção restrita aceita e a produção recusa, no prestador e no tomador", () => {
    for (const input of [lettered, { ...nationalInput, toma: taker }]) {
      expect(validateDpsXml(buildDps({ ...input, layout: RESTRICTED }).xml, RESTRICTED)).toEqual({
        valid: true,
      });
      expect(code(() => buildDps({ ...input, layout: PRODUCTION }))).toBe("DPS_SCHEMA_INVALID");
    }
  });

  it("o cancelamento e a substituição seguem o leiaute da nota", () => {
    const event = {
      tpAmb: 2,
      verAplic: "freecorpsNFE/1",
      dhEvento: "2026-10-09T11:00:00-03:00",
      cnpjAutor: LETTERED_CNPJ,
      chNFSe: LETTERED_CHAVE,
      cMotivo: "1",
      xMotivo: "Erro na emissão da nota sintética",
    } as const;
    const built = buildCancelEvent({ ...event, layout: RESTRICTED });
    expect(validatePedRegEventoXml(built.xml, RESTRICTED)).toEqual({ valid: true });
    expect(code(() => buildCancelEvent(event))).toBe("EVENT_SCHEMA_INVALID");
    const subst = { chSubstda: LETTERED_CHAVE, cMotivo: "01" as const };
    expect(code(() => buildDps({ ...lettered, subst }))).toBe("OK");
    expect(code(() => buildDps({ ...nationalInput, subst }))).toBe("DPS_SCHEMA_INVALID");
    // Letra na última posição da ordem do CNPJ e no código da chave: o pedido também sai (1.02).
    const official = "12ABC34501DE35";
    const chNFSe = LETTERED_CHAVE.replace(LETTERED_CNPJ, official);
    for (const key of [chNFSe, CHAVE_102])
      expect(
        code(() =>
          buildCancelEvent({ ...event, layout: RESTRICTED, cnpjAutor: official, chNFSe: key }),
        ),
      ).toBe("OK");
  });

  it("o numérico segue igual nos dois leiautes", () => {
    for (const layout of DPS_LAYOUTS)
      expect(buildDps({ ...nationalInput, layout }).id).toContain(PRESTADOR_CNPJ);
  });
});
