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

  it.each(readers)("recusa XML malformado (%s)", (_, read, xml) => {
    const field = /<verAplic>[^<]*/;
    for (const broken of [
      xml.replace(/<(infNFSe|infEvento) /, "<$1 foo=bar "),
      xml.replace(field, "<verAplic>a & b"),
      xml.replace(field, "<verAplic>a\u0001b"),
      inject(xml, "<b>"),
      xml + "<b/>",
    ])
      expect(read(broken)).toEqual({ ok: false, code: "XML_INVALID" });
    // O texto já chega decodificado: a codificação declarada não o torna ilegível.
    expect(read("\uFEFF" + xml.replace("UTF-8", "utf-16"))).toMatchObject({ ok: true });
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

describe("campo com mais de uma leitura ou fora do calendário (#1373)", () => {
  const nota = nfseXml(nationalInput);
  const evento = eventXml();
  const swap = (xml: string, name: string, value: string) => {
    const field = new RegExp(`<${name}>[^<]*</${name}>`);
    expect(xml).toMatch(field);
    return xml.replace(field, () => value);
  };
  const refused = { ok: false, code: "NFSE_INVALID" };
  const refusedEvent = { ok: false, code: "NFSE_EVENT_INVALID" };

  it("confere data e hora no calendário", () => {
    for (const day of ["2026-02-31", "2026-02-29", "2026-13-01", "2026-04-31", "31/07/2026"])
      expect(parseNfse(swap(nota, "dCompet", `<dCompet>${day}</dCompet>`), "")).toEqual(refused);
    expect(parseNfse(swap(nota, "dCompet", "<dCompet>2028-02-29</dCompet>"), "")).toMatchObject({
      ok: true,
    });
    for (const at of [
      "2026-08-30T25:87:00-03:00",
      "2026-08-30T24:00:00-03:00",
      "2026-08-30T09:00:60-03:00",
      "2026-02-31T09:00:00-03:00",
      "2026-08-30T09:00:00",
      "2026-08-30T09:00:00-99:00",
    ]) {
      expect(parseNfse(swap(nota, "dhProc", `<dhProc>${at}</dhProc>`), "")).toEqual(refused);
      for (const name of ["dhProc", "dhEvento"])
        expect(parseNfseEvent(swap(evento, name, `<${name}>${at}</${name}>`))).toEqual(
          refusedEvent,
        );
    }
    for (const at of ["2026-08-30T23:59:59+12:00", "2026-08-30T09:00:00.1234567-03:00"])
      expect(parseNfse(swap(nota, "dhProc", `<dhProc>${at}</dhProc>`), "")).toMatchObject({
        ok: true,
        document: { issuedAt: at },
      });
  });

  it("recusa campo ou grupo repetido, também com o mesmo valor", () => {
    const vServ = /<vServ>[^<]*<\/vServ>/.exec(nota)![0];
    for (const broken of [
      nota.replace(vServ, `${vServ}<vServ>1.00</vServ>`),
      nota.replace(vServ, `${vServ}${vServ}`),
      nota.replace("<nNFSe>", "<nNFSe>41</nNFSe><nNFSe>"),
      nota.replace("<emit>", "<emit><CNPJ>11444777000161</CNPJ></emit><emit>"),
      // CNPJ ou CPF: o XSD deixa um só, e o leitor não escolhe entre os dois.
      nota.replace("</CNPJ>", "</CNPJ><CPF>52998224725</CPF>"),
    ])
      expect(parseNfse(broken, "")).toEqual(refused);
    expect(
      parseNfseEvent(
        evento.replace("</CNPJAutor>", "</CNPJAutor><CPFAutor>52998224725</CPFAutor>"),
      ),
    ).toEqual(refusedEvent);
    expect(
      parseNfseEvent(evento.replace("<chNFSe>", `<chNFSe>${"1".repeat(50)}</chNFSe><chNFSe>`)),
    ).toEqual(refusedEvent);
  });

  it("ignora a codificação declarada, já aplicada, também numa declaração cheia de espaços", () => {
    const body = nota.replace(/^<\?xml[^>]*\?>/, "");
    for (const prolog of [
      '<?xml version="1.0" encoding="UTF-16"?>',
      "<?xml version='1.0'\n  encoding = 'UTF-16' standalone='yes'?>",
      `<?xml version="1.0"${" ".repeat(400_000)}encoding="UTF-16"?>`,
    ])
      expect(parseNfse(prolog + body, "")).toMatchObject({ ok: true });
    // Sem `encoding`, a busca percorre os espaços inteiros: com `\\s+`, levava minutos.
    expect(parseNfse(`<?xml version="1.0"${" ".repeat(400_000)}?>${body}`, "")).toMatchObject({
      ok: true,
    });
  });

  it("recusa elemento dentro de valor, e lê comentário e CDATA", () => {
    expect(parseNfse(swap(nota, "vServ", "<vServ>1<x>2</x>.00</vServ>"), "")).toEqual(refused);
    expect(
      parseNfseEvent(swap(evento, "nSeqEvento", "<nSeqEvento>1<x>2</x></nSeqEvento>")),
    ).toEqual(refusedEvent);
    expect(
      parseNfse(swap(nota, "vServ", "<vServ>1<!-- a --><![CDATA[2]]>.00</vServ>"), ""),
    ).toMatchObject({ ok: true, document: { total: "12.00" } });
  });

  it("recusa decimal além do limite exato, e lê o maior do leiaute", () => {
    for (const value of ["9".repeat(41), `1.${"0".repeat(21)}`, "-1.00", "-0"])
      for (const name of ["vServ", "vLiq"])
        expect(parseNfse(swap(nota, name, `<${name}>${value}</${name}>`), "")).toEqual(refused);
    const largest = `${"9".repeat(15)}.99`;
    expect(parseNfse(swap(nota, "vServ", `<vServ>${largest}</vServ>`), "")).toMatchObject({
      ok: true,
      document: { total: largest },
    });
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
