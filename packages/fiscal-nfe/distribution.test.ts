import { expect, it } from "vite-plus/test";
import { accessKeyDigit } from "@freecorps/fiscal-core";
import {
  distributionRequest,
  parseDistribution,
  distribute,
  normalizeNsu,
  diagnoseDistribution,
} from "./src/distribution";
import { distributionXml, nsu } from "../../tests/helpers/distribution";
import { fixture } from "../../tests/helpers/nfe-corpus";
it("executes independently with injected transport and no hidden cursor", async () => {
  const requests: string[] = [];
  const credential = { synthetic: true };
  const input = {
    cnpj: "00000000000191",
    environment: "sandbox" as const,
    nsu: "0",
    credential,
    transport: async (r: ReturnType<typeof distributionRequest>, c: typeof credential) => {
      expect(c).toBe(credential);
      requests.push(r.body);
      return distributionXml({ envelopes: [{ nsu: 1, xml: fixture("summary-authorized") }] });
    },
  };
  const a = await distribute(input),
    b = await distribute(input);
  expect(a.lastNsu).toBe(nsu(1));
  expect(b.envelopes[0]!.sha256).toBe(a.envelopes[0]!.sha256);
  expect(requests[0]).toBe(requests[1]);
  expect(input.nsu).toBe("0");
});
it("uses alphanumeric CNPJ, explicit environments and point reconciliation", () => {
  expect(
    distributionRequest({
      cnpj: "12ABC34501DE35",
      environment: "sandbox",
      nsu: "123",
      mode: "consNSU",
    }).body,
  ).toContain(`<consNSU><NSU>${nsu(123)}</NSU></consNSU>`);
  expect(() =>
    distributionRequest({ cnpj: "invalid", environment: "sandbox", nsu: "0" }),
  ).toThrow();
  expect(() => normalizeNsu("9007199254740991")).toThrow();
  expect(normalizeNsu("999999999999999")).toBe("999999999999999");
});
it("preserves exact corpus bytes of the summary", () => {
  const xml = fixture("summary-authorized");
  const result = parseDistribution(distributionXml({ envelopes: [{ nsu: 1, xml }] }), "sandbox");
  expect(Buffer.from(result.envelopes[0]!.xml).equals(xml)).toBe(true);
});
it("rejects unsafe XML, wrong environment, repeated and unordered NSU, excess envelopes", () => {
  expect(() =>
    parseDistribution(
      Buffer.from('<!DOCTYPE root [<!ENTITY x SYSTEM "file:///secret">]><root/>'),
      "sandbox",
    ),
  ).toThrow();
  expect(() => parseDistribution(distributionXml({ environment: "1" }), "sandbox")).toThrow(
    "ENVIRONMENT",
  );
  for (const values of [[1, 1], [2, 1], Array.from({ length: 51 }, (_, i) => i + 1)])
    expect(() =>
      parseDistribution(
        distributionXml({ envelopes: values.map((n) => ({ nsu: n, xml: "<ok/>" })) }),
        "sandbox",
      ),
    ).toThrow();
});
it("reads a production 656 whose maxNSU is zero, and still refuses an answer past its maxNSU", () => {
  // The shape of a real 656 of the national environment: ultNSU is the CNPJ's last query, maxNSU zero.
  const blocked = parseDistribution(
    distributionXml({ status: "656", environment: "1", last: 2628, max: 0 }),
    "production",
  );
  expect(blocked).toMatchObject({ status: "656", lastNsu: nsu(2628), maxNsu: nsu(0) });
  expect(blocked.envelopes).toHaveLength(0);
  expect(() =>
    parseDistribution(distributionXml({ status: "137", last: 10, max: 9 }), "sandbox"),
  ).toThrow("DISTRIBUTION_RESPONSE_INVALID");
});
it("bounds gzip expansion and refuses entities within docZip", () => {
  expect(() =>
    parseDistribution(
      distributionXml({ envelopes: [{ nsu: 1, xml: `<x>${"a".repeat(100_000)}</x>` }] }),
      "sandbox",
    ),
  ).toThrow("EXPANSION");
  expect(() =>
    parseDistribution(
      distributionXml({ envelopes: [{ nsu: 1, xml: fixture("doctype") }] }),
      "sandbox",
    ),
  ).toThrow("XML_UNSAFE");
});

// Synthetic keys: 35 (SP), 2611, issuer, model 55, series 1, number 123, tpEmis 1, code, digit.
const key = (issuer: string) => {
  const base = `352611${issuer}55001000000123112345678`;
  return base + accessKeyDigit(base);
};
it("refuses a bad access key before sending, and asks one NF-e by a valid key", () => {
  for (const issuer of ["00000000000191", "12ABC34501DE35"]) {
    const accessKey = key(issuer);
    const body = distributionRequest({
      cnpj: "00000000000191",
      environment: "production",
      mode: "consChNFe",
      accessKey,
    }).body;
    expect(body).toContain(
      `<tpAmb>1</tpAmb><CNPJ>00000000000191</CNPJ><consChNFe><chNFe>${accessKey}</chNFe></consChNFe></distDFeInt>`,
    );
    expect(body).not.toContain("NSU");
  }
  const good = key("00000000000191");
  const wrongDigit = good.slice(0, 43) + String((Number(good[43]) + 1) % 10);
  const lowercase = key("12ABC34501DE35").toLowerCase();
  const nfce = `${good.slice(0, 20)}65${good.slice(22, 43)}`;
  for (const accessKey of [wrongDigit, lowercase, nfce + accessKeyDigit(nfce), "", ` ${good}`])
    expect(() =>
      distributionRequest({
        cnpj: "00000000000191",
        environment: "sandbox",
        mode: "consChNFe",
        accessKey,
      }),
    ).toThrow("DISTRIBUTION_ACCESS_KEY_INVALID");
});
it("o diagnóstico separa as causas do 656 pelo xMotivo e devolve só a classe", () => {
  const motive = (text: string) =>
    diagnoseDistribution(
      Buffer.from(
        distributionXml({ status: "656", environment: "1", last: 2628, max: 0 })
          .toString()
          .replace(/<xMotivo>[^<]*<\/xMotivo>/, `<xMotivo>${text}</xMotivo>`),
      ),
    ).answer!.xMotivo;
  expect(
    motive(
      "Rejeição: Consumo Indevido (Deve ser utilizado o ultNSU nas solicitações subsequentes. Tente após 1 hora)",
    ),
  ).toMatchObject({ class: "consumo_indevido_ultnsu" });
  expect(
    motive("Rejeicao: Consumo indevido - ultrapassou o limite de 20 consultas por hora"),
  ).toMatchObject({ class: "consumo_indevido_limite" });
  expect(motive("Rejeição: Consumo Indevido")).toMatchObject({ class: "consumo_indevido" });
  // The phrase inside other text still classifies it; the rest of the text never leaves.
  const mixed = motive("Consumo Indevido EmpresaFicticia 11.222.333/0001-81");
  expect(mixed).toEqual({ length: 51, class: "consumo_indevido" });
  expect(motive("Rejeição: outra coisa")).toEqual({ length: 21, class: null });
  // A field in its format but with a long digit run would carry a key out: only its size leaves.
  const key = "35260911222333000181550010000000691123456787";
  const stamped = diagnoseDistribution(
    Buffer.from(
      distributionXml({ status: "656" })
        .toString()
        .replace(/<dhResp>[^<]*<\/dhResp>/, `<dhResp>2026-12-17T23:48:36.${key}-03:00</dhResp>`),
    ),
  );
  expect(JSON.stringify(stamped)).not.toContain(key);
  expect(stamped.answer!.header.dhResp).toEqual({ unexpected: 70 });
});
it("diagnostica uma resposta recusada pela forma e pelo XSD sem devolver texto da resposta", () => {
  const answer = distributionXml({ envelopes: [{ nsu: 1, xml: fixture("summary-authorized") }] });
  const envelope = answer.toString().match(/<docZip[^>]*>([^<]+)</)![1]!;
  expect(diagnoseDistribution(answer).answer).toMatchObject({
    header: { tpAmb: "2", cStat: "138", ultNSU: nsu(1), maxNSU: nsu(1) },
    docZip: { count: 1, schemas: ["resNFe_v1.01.xsd"], withoutNsu: 0 },
    schemaProblems: null,
  });
  // Inside the SOAP envelope, without `maxNSU`: the XSD names what is missing.
  const soap = (body: string) =>
    Buffer.from(
      `<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body>${body}</soap:Body></soap:Envelope>`,
    );
  const missing = soap(
    distributionXml({ status: "137" })
      .toString()
      .replace(/<maxNSU>[^<]*<\/maxNSU>/, ""),
  );
  expect(() => parseDistribution(missing, "sandbox", "consChNFe")).toThrow();
  const read = diagnoseDistribution(missing);
  expect(read.root).toBe("soap:Envelope");
  expect(read.answer!.children).toEqual([
    "tpAmb",
    "verAplic",
    "cStat",
    "xMotivo",
    "dhResp",
    "ultNSU",
  ]);
  expect(read.answer!.schemaProblems).toEqual([
    { element: "retDistDFeInt", rule: "missing", expected: ["maxNSU"] },
  ]);
  // Text the answer carries never comes back: an envelope broken across lines that the XSD quotes,
  // a key and an envelope inside `xMotivo`, a field out of its format, a SOAP fault's detail.
  const broken = `${envelope.replace(/=+$/, "")}AB=`.replace(/(.{40})/g, "$1\n");
  const hostile = distributionXml({ envelopes: [{ nsu: 1, xml: fixture("summary-authorized") }] })
    .toString()
    .replace(/<docZip([^>]*)>[^<]+<\/docZip>/, `<docZip$1>${broken}</docZip>`)
    .replace(
      /<xMotivo>[^<]*<\/xMotivo>/,
      `<xMotivo>Chave 35260911222333000181550010000000691123456787 ${envelope.slice(0, 60)}</xMotivo>`,
    )
    .replace(/<verAplic>[^<]*<\/verAplic>/, "<verAplic>Empresa1.2.3</verAplic>")
    .replace(/<tpAmb>[^<]*<\/tpAmb>/, "<tpAmb>Empresa'Ficticia</tpAmb>")
    .replace('schema="resNFe_v1.01.xsd"', 'schema="EmpresaFicticia_v1.01.xsd"')
    .replace(
      "</maxNSU>",
      '</maxNSU><x:nota xmlns:x="urn:cnpj:11222333000181">EmpresaFicticia</x:nota>',
    );
  const leaked = JSON.stringify(diagnoseDistribution(Buffer.from(hostile)));
  for (const piece of [...broken.split("\n").slice(0, 3), "11222333", "EmpresaFicticia", "Chave"])
    expect(leaked).not.toContain(piece);
  expect(JSON.parse(leaked).answer).toMatchObject({
    header: { verAplic: { unexpected: 12 }, tpAmb: { unexpected: 16 } },
    children: expect.arrayContaining(["<outro>"]),
    docZip: { schemas: [{ unexpected: 25 }] },
    xMotivo: { length: expect.any(Number), class: null },
  });
  expect(JSON.parse(leaked).answer.schemaProblems).toEqual([
    { element: "tpAmb", rule: "facet", facet: "enumeration" },
    { element: "<outro>", rule: "not_expected", expected: ["loteDistDFeInt"] },
  ]);
  // Alone, the broken envelope is what the XSD quotes.
  const quoted = diagnoseDistribution(
    Buffer.from(
      answer.toString().replace(/<docZip([^>]*)>[^<]+<\/docZip>/, `<docZip$1>${broken}</docZip>`),
    ),
  ).answer!.schemaProblems;
  expect(quoted).toEqual([{ element: "docZip", rule: "atomic_type" }]);
  const fault = diagnoseDistribution(
    soap(
      `<soap:Fault><soap:Reason><soap:Text>Falha</soap:Text></soap:Reason><soap:Detail>${envelope}</soap:Detail></soap:Fault>`,
    ),
  );
  expect(fault).toMatchObject({ answerCount: 0, answer: null, soapFault: true });
  expect(JSON.stringify(fault)).not.toContain(envelope.slice(0, 24));
  expect(diagnoseDistribution(Buffer.from("<html><body>Bad gateway"))).toEqual({
    bytes: 23,
    decodeError: "XML_MALFORMED",
    root: null,
    answerCount: 0,
    soapFault: false,
    answer: null,
  });
});
it("lê uma recusa sem ultNSU e maxNSU, e ainda recusa um 137 sem eles (#550)", () => {
  const answer = (status: string) => distributionXml({ status, withoutNsu: true });
  expect(parseDistribution(answer("217"), "sandbox", "consChNFe")).toEqual({
    status: "217",
    lastNsu: null,
    maxNsu: null,
    envelopes: [],
  });
  expect(() => parseDistribution(answer("137"), "sandbox", "consChNFe")).toThrow(
    "DISTRIBUTION_RESPONSE_INVALID",
  );
  // Only one of the two is still a broken answer for the XSD.
  const half = distributionXml({ status: "217" })
    .toString()
    .replace(/<maxNSU>[^<]*<\/maxNSU>/, "");
  expect(() => parseDistribution(Buffer.from(half), "sandbox", "consChNFe")).toThrow(
    "DISTRIBUTION_SCHEMA_INVALID",
  );
});
