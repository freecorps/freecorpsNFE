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
it("diagnostica uma resposta recusada pelo cabeçalho, pela forma e pelo XSD, sem o conteúdo dos envelopes", () => {
  const answer = distributionXml({ envelopes: [{ nsu: 1, xml: fixture("summary-authorized") }] });
  const ok = diagnoseDistribution(answer);
  expect(ok.answer).toMatchObject({
    header: { tpAmb: "2", cStat: "138", ultNSU: nsu(1), maxNSU: nsu(1) },
    docZip: { count: 1, schemas: ["resNFe_v1.01.xsd"], withoutNsu: 0 },
    schemaProblem: null,
  });
  // Inside the SOAP envelope, without `maxNSU`: the XSD names what is missing.
  const body = distributionXml({ status: "137" })
    .toString()
    .replace(/<maxNSU>[^<]*<\/maxNSU>/, "");
  const soap = Buffer.from(
    `<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body>${body}</soap:Body></soap:Envelope>`,
  );
  expect(() => parseDistribution(soap, "sandbox", "consChNFe")).toThrow();
  const missing = diagnoseDistribution(soap);
  expect(missing.root).toBe("{http://www.w3.org/2003/05/soap-envelope}Envelope");
  expect(missing.answer!.children).toEqual([
    "tpAmb",
    "verAplic",
    "cStat",
    "xMotivo",
    "dhResp",
    "ultNSU",
  ]);
  expect(missing.answer!.schemaProblem).toMatch(/\S/);
  const envelope = answer.toString().match(/<docZip[^>]*>([^<]+)</)![1]!;
  expect(JSON.stringify(ok)).not.toContain(envelope.slice(0, 48));
  const fault = diagnoseDistribution(
    Buffer.from(
      `<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><soap:Fault><soap:Reason><soap:Text>Servidor indisponivel</soap:Text></soap:Reason></soap:Fault></soap:Body></soap:Envelope>`,
    ),
  );
  expect(fault).toMatchObject({ answerCount: 0, answer: null, fault: "Servidor indisponivel" });
  expect(diagnoseDistribution(Buffer.from("<html><body>Bad gateway"))).toMatchObject({
    decodeError: "XML_MALFORMED",
    head: "<html><body>Bad gateway",
  });
});
