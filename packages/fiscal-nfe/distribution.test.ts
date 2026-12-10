import { expect, it } from "vite-plus/test";
import { accessKeyDigit } from "@freecorps/fiscal-core";
import {
  distributionRequest,
  parseDistribution,
  distribute,
  envelopeAccessKey,
  normalizeNsu,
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
it.each(["137", "656", "108", "109", "593"])("preserves source response %s", (status) => {
  expect(parseDistribution(distributionXml({ status }), "sandbox")).toMatchObject({
    status,
    envelopes: [],
  });
});
it.each(["summary-authorized", "invoice-authorized", "event-110111", "event-summary"])(
  "preserves exact corpus bytes for %s",
  (id) => {
    const xml = fixture(id);
    const result = parseDistribution(distributionXml({ envelopes: [{ nsu: 1, xml }] }), "sandbox");
    expect(Buffer.from(result.envelopes[0]!.xml).equals(xml)).toBe(true);
  },
);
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
it("rejects missing or blank docZip schema before returning envelopes", () => {
  const response = distributionXml({ envelopes: [{ nsu: 1, xml: "<ok/>" }] }).toString();
  expect(() =>
    parseDistribution(Buffer.from(response.replace(/ schema="[^"]*"/, "")), "sandbox"),
  ).toThrow("DISTRIBUTION_SCHEMA_INVALID");
  for (const schema of ["", "   "])
    expect(() =>
      parseDistribution(
        distributionXml({ envelopes: [{ nsu: 1, xml: "<ok/>", schema }] }),
        "sandbox",
      ),
    ).toThrow("DISTRIBUTION_RESPONSE_INVALID");
});
it("reads the event type of event envelopes without depending on the event being accepted (#29)", () => {
  const summary = fixture("event-summary").toString();
  const types = (xml: string | Buffer) =>
    parseDistribution(distributionXml({ envelopes: [{ nsu: 1, xml }] }), "sandbox").envelopes[0]!
      .eventType;
  expect(types(summary)).toBe("110111");
  expect(types(fixture("event-110111"))).toBe("110111");
  expect(types(fixture("event-112150"))).toBe("112150");
  // Unsupported by the parser, from the tax authority (series 610): still read.
  expect(types(summary.replace(">110111<", ">610600<"))).toBe("610600");
  expect(types(`<?xml version="1.0" encoding="UTF-8"?><!-- a - b -->${summary}`)).toBe("110111");
  // Not an event, or a type outside the six-digit format: no type, and the envelope stays.
  expect(types(fixture("summary-authorized"))).toBeNull();
  expect(types(fixture("invoice-authorized"))).toBeNull();
  expect(types(summary.replace(">110111<", ">61060A<"))).toBeNull();
  expect(types(summary.replace(">110111<", "><b>110111</b><"))).toBeNull();
  expect(types(summary.replace("<tpEvento>110111</tpEvento>", ""))).toBeNull();
  expect(types(summary.replace("http://www.portalfiscal.inf.br/nfe", "urn:other"))).toBeNull();
});

// Synthetic keys: 35 (SP), 2611, issuer, model 55, series 1, number 123, tpEmis 1, code, digit.
const key = (issuer: string) => {
  const base = `352611${issuer}55001000000123112345678`;
  return base + accessKeyDigit(base);
};
it("asks one NF-e by access key, alphanumeric issuer included, and refuses a bad key before sending", () => {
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
  // A queue mode never takes the key, and the key mode never takes an NSU.
  expect(() =>
    distributionRequest({
      cnpj: "00000000000191",
      environment: "sandbox",
      mode: "consChNFe",
    } as unknown as Parameters<typeof distributionRequest>[0]),
  ).toThrow("DISTRIBUTION_ACCESS_KEY_INVALID");
});
it("reads a key answer outside the queue without bounding its NSU by ultNSU", async () => {
  // The key query is not a cursor read: the envelope's NSU may sit above the answer's ultNSU.
  const answer = distributionXml({
    last: 5,
    max: 5,
    envelopes: [{ nsu: 900, xml: fixture("invoice-authorized"), schema: "procNFe_v4.00.xsd" }],
  });
  expect(() => parseDistribution(answer, "sandbox")).toThrow("DISTRIBUTION_SEQUENCE_INVALID");
  expect(() => parseDistribution(answer, "sandbox", "consNSU")).toThrow(
    "DISTRIBUTION_SEQUENCE_INVALID",
  );
  const read = parseDistribution(answer, "sandbox", "consChNFe");
  expect(read).toMatchObject({ status: "138", lastNsu: nsu(5), envelopes: [{ nsu: nsu(900) }] });
  expect(Buffer.from(read.envelopes[0]!.xml).equals(fixture("invoice-authorized"))).toBe(true);
  // The other checks hold: environment, repeated NSU and the source's refusals.
  expect(() =>
    parseDistribution(distributionXml({ environment: "1" }), "sandbox", "consChNFe"),
  ).toThrow("ENVIRONMENT");
  expect(() =>
    parseDistribution(
      distributionXml({
        envelopes: [
          { nsu: 7, xml: "<ok/>" },
          { nsu: 7, xml: "<ok/>" },
        ],
      }),
      "sandbox",
      "consChNFe",
    ),
  ).toThrow("DISTRIBUTION_DUPLICATE_NSU");
  expect(
    parseDistribution(distributionXml({ status: "656" }), "sandbox", "consChNFe"),
  ).toMatchObject({ status: "656", envelopes: [] });
  const requests: string[] = [];
  const result = await distribute({
    cnpj: "00000000000191",
    environment: "sandbox",
    mode: "consChNFe",
    accessKey: key("00000000000191"),
    credential: null,
    transport: async (request) => {
      requests.push(request.body);
      return answer;
    },
  });
  expect(requests).toHaveLength(1);
  expect(result.envelopes.map((e) => e.nsu)).toEqual([nsu(900)]);
});

it("reads the access key of each envelope kind and refuses what it cannot confirm (#548)", () => {
  const corpusKey = "35260911222333000181550010000000691123456787";
  const keyOf = (xml: string | Buffer) => envelopeAccessKey(Buffer.from(xml));
  for (const id of ["summary-authorized", "invoice-authorized", "event-summary", "event-110111"])
    expect(keyOf(fixture(id))).toBe(corpusKey);
  const other = key("00000000000191");
  const invoice = fixture("invoice-authorized").toString();
  // An invoice whose protocol names another key is not confirmed.
  expect(
    keyOf(invoice.replace(`<chNFe>${corpusKey}</chNFe>`, `<chNFe>${other}</chNFe>`)),
  ).toBeNull();
  expect(keyOf(invoice.replace(`Id="NFe${corpusKey}"`, `Id="NFe${other}"`))).toBeNull();
  expect(keyOf(fixture("summary-authorized").toString().replaceAll(corpusKey, other))).toBe(other);
  // Another root, another namespace, no key or no XML at all: null, never an error.
  expect(keyOf("<ok/>")).toBeNull();
  expect(
    keyOf(
      fixture("summary-authorized")
        .toString()
        .replace("http://www.portalfiscal.inf.br/nfe", "urn:other"),
    ),
  ).toBeNull();
  expect(
    keyOf(
      fixture("summary-authorized")
        .toString()
        .replace(/<chNFe>[^<]*<\/chNFe>/, ""),
    ),
  ).toBeNull();
  expect(keyOf("not xml")).toBeNull();
});
