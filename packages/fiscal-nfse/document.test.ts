import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { parseNfse, parseNfseEvent } from "./src/index";
import {
  CHAVE,
  PRESTADOR_CNPJ,
  campinasInput,
  eventXml,
  exportInput,
  nationalInput,
  nfseXml,
} from "./tests/inputs";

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

describe("conferência do XML antes do parser", () => {
  const readers = [
    ["nota", (xml: string) => parseNfse(xml, PRESTADOR_CNPJ), nfseXml(nationalInput)],
    ["evento", parseNfseEvent, eventXml()],
  ] as const;
  // Logo depois da abertura da raiz, onde o leitor ignora o que não conhece.
  const inject = (xml: string, extra: string) =>
    xml.replace(/<(?:NFSe|evento)[^>]*>/, (root) => root + extra);

  it.each(readers)("recusa DTD, profundidade e elementos em excesso (%s)", (_, read, xml) => {
    expect(read(xml)).toMatchObject({ ok: true });
    const doctype = (dtd: string) => xml.replace("?>", `?><!DOCTYPE ${dtd}>`);
    for (const dtd of [`NFSe`, `x SYSTEM "file:///x"`, `x [<!ATTLIST NFSe versao CDATA "9">]`])
      expect(read(doctype(dtd))).toEqual({ ok: false, code: "XML_UNSAFE" });
    const nested = (levels: number) => "<a>".repeat(levels) + "</a>".repeat(levels);
    expect(read(inject(xml, nested(63)))).toMatchObject({ ok: true });
    expect(read(inject(xml, nested(64)))).toEqual({ ok: false, code: "XML_LIMIT_EXCEEDED" });
    expect(read(inject(xml, "<a/>".repeat(200_000)))).toEqual({
      ok: false,
      code: "XML_LIMIT_EXCEEDED",
    });
    expect(read(inject(xml, "<!-- aberto"))).toEqual({ ok: false, code: "XML_INVALID" });
  });

  it("lê a nota cuja descrição cita um DOCTYPE em CDATA ou comentário", () => {
    const text = "Página <!DOCTYPE html> <b>";
    const parsed = parseNfse(
      inject(nfseXml(nationalInput), `<!-- ${text} -->`).replace(
        "<xDescServ>Servico de teste</xDescServ>",
        `<xDescServ><![CDATA[${text}]]></xDescServ>`,
      ),
      PRESTADOR_CNPJ,
    );
    if (!parsed.ok) throw new Error(parsed.code);
    expect(parsed.document.description).toBe(text);
  });

  it("aceita as listas do XSD de produção cheias e o que as fixtures trazem", () => {
    // 1.000 documentos de dedução e 1.000 de reembolso, com 20 campos cada: o teto do leiaute.
    const lists = ["docDedRed", "documentos"].map((name) =>
      `<${name}>${"<x>1</x>".repeat(20)}</${name}>`.repeat(1_000),
    );
    const adn = readFileSync(new URL("./fixtures/adn/nfse-autorizada.xml", import.meta.url));
    for (const xml of [
      inject(nfseXml(nationalInput), lists.join("")),
      nfseXml(campinasInput),
      nfseXml(exportInput),
    ])
      expect(parseNfse(xml, PRESTADOR_CNPJ)).toMatchObject({ ok: true });
    // A do ADN é mínima: passa da conferência e para nos campos que ela não tem.
    expect(parseNfse(adn, PRESTADOR_CNPJ)).toEqual({ ok: false, code: "NFSE_INVALID" });
  });
});

describe("parseNfseEvent", () => {
  it("lê o evento registrado no formato service-invoice-event", () => {
    const parsed = parseNfseEvent(new TextEncoder().encode(eventXml()));
    expect(parsed).toEqual({
      ok: true,
      document: {
        kind: "service-invoice-event",
        key: CHAVE,
        environment: "2",
        author: { kind: "CNPJ", document: PRESTADOR_CNPJ, name: null, stateRegistration: null },
        type: "101101",
        sequence: "1",
        occurredAt: "2026-08-30T09:00:00-03:00",
        registeredAt: "2026-08-30T09:00:02-03:00",
        description: "Cancelamento de NFS-e",
        reason: { code: "1", text: "Erro na emissão da nota sintética" },
        replacementKey: null,
      },
    });
    const other = `35503082112223330001810000000000000043260800000002`;
    const substitution = parseNfseEvent(
      eventXml({
        group:
          `<e105102><xDesc>Cancelamento de NFS-e por Substituição</xDesc><cMotivo>01</cMotivo>` +
          `<chSubstituta>${other}</chSubstituta></e105102>`,
      }),
    );
    if (!substitution.ok) throw new Error(substitution.code);
    expect(substitution.document).toMatchObject({
      type: "105102",
      reason: { code: "01", text: null },
      replacementKey: other,
    });
  });

  it("separa nota de evento e recusa o evento incompleto", () => {
    expect(parseNfse(eventXml(), PRESTADOR_CNPJ)).toEqual({
      ok: false,
      code: "XML_NAMESPACE_UNSUPPORTED",
    });
    expect(parseNfseEvent(nfseXml(nationalInput))).toEqual({
      ok: false,
      code: "XML_NAMESPACE_UNSUPPORTED",
    });
    expect(parseNfseEvent("<evento")).toEqual({ ok: false, code: "XML_INVALID" });
    const xml = eventXml();
    for (const broken of [
      xml.replace(/<dhProc>[^<]+<\/dhProc>/, ""),
      xml.replace(`<chNFSe>${CHAVE}</chNFSe>`, "<chNFSe>123</chNFSe>"),
      xml.replace("<tpAmb>2</tpAmb>", "<tpAmb>3</tpAmb>"),
      xml.replace("</e101101>", "</e101101><e101103><xDesc>Outro</xDesc></e101103>"),
      xml.replace(`<CNPJAutor>${PRESTADOR_CNPJ}</CNPJAutor>`, ""),
    ])
      expect(parseNfseEvent(broken)).toEqual({ ok: false, code: "NFSE_EVENT_INVALID" });
  });
});
