import { describe, expect, it } from "vite-plus/test";
import { corpus, fixture } from "../../tests/helpers/nfe-corpus";
import { deriveFiscalSituation, processNfe, type ProcessedNfe } from "./src/index";

const process = (bytes: Uint8Array) =>
  processNfe(bytes, { source: "synthetic", evaluatedAt: corpus.evaluatedAt });
const event = (id: string) => process(fixture(id));
const notIssuer = { status: "failed", code: "NFE_EVENT_AUTHOR_NOT_ISSUER" };

// #532: the SEFAZ refuses (574) an issuer's event whose author is not the CNPJ in the access key.
describe("author of an event only the NF-e issuer registers", () => {
  it.each([
    "event-110111-other-author",
    "event-110110-other-author",
    "event-112110-other-author",
    "event-110300-other-author",
    "event-summary-other-author",
  ])("refuses %s at the identity step, after the XSD accepted it", (id) => {
    const result = event(id);
    expect(result.checks.xsd.code).toBe("XSD_VALID");
    expect(result.checks.identity).toEqual(notIssuer);
    const situation = deriveFiscalSituation([event("invoice-authorized"), result]);
    expect(situation.excluded).toContainEqual({
      id: result.metadata!.originalSha256,
      reason: "TECHNICAL_VALIDATION_FAILED",
    });
    expect(situation).toMatchObject({ reportedStatus: "authorized", conflicts: [] });
  });

  it("does not let an accepted cancellation by another CNPJ cancel the NF-e", () => {
    const situation = deriveFiscalSituation([
      event("invoice-authorized"),
      event("event-110111-other-author"),
    ]);
    expect(situation.reportedStatus).toBe("authorized");
  });

  it("checks an event without receipt too", () => {
    const xml = fixture("event-110300-other-author").toString();
    const bare = xml.match(/<evento[\s\S]*<\/evento>/)![0];
    expect(process(Buffer.from(bare)).checks.identity).toEqual(notIssuer);
  });

  it("keeps a rejected event with another author, which is the fisco refusing it", () => {
    const rejected = event("event-rejected-conflicting-claims");
    expect(rejected.parsing?.document).toMatchObject({
      author: { document: "00000000000191" },
      receipt: { status: "573" },
    });
    expect(rejected.checks.identity.code).toBe("NFE_IDENTITY_VALID");
  });

  it("does not compare the recipient's manifestation with the issuer in the key", () => {
    expect(event("event-210200-other-author").checks.identity.code).toBe("NFE_IDENTITY_VALID");
  });

  it("changes the fingerprint, so an earlier acceptance of the same bytes is a disagreement", () => {
    const current = event("event-110111-other-author");
    const earlier: ProcessedNfe = {
      ...current,
      checks: { ...current.checks, identity: { status: "passed", code: "NFE_IDENTITY_VALID" } },
    };
    const situation = deriveFiscalSituation([event("invoice-authorized"), earlier, current]);
    expect(situation.reportedStatus).toBe("conflict");
    expect(situation.conflicts).toContain(
      "PROCESSING_DISAGREEMENT:" + current.metadata!.originalSha256,
    );
  });
});

// #958: NT 2026.011 lets the recipient (tpAutor 2) register 112110; the key does not carry it.
describe("112110 registered by the recipient", () => {
  it("accepts it into the history without changing the situation", () => {
    const result = event("event-112110-recipient");
    expect(result.checks.xsd.code).toBe("XSD_VALID");
    expect(result.checks.identity.code).toBe("NFE_IDENTITY_VALID");
    expect(result.normalized?.document).toMatchObject({
      type: "112110",
      author: { document: "00000000000191" },
    });
    const situation = deriveFiscalSituation([event("invoice-authorized"), result]);
    expect(situation).toMatchObject({ reportedStatus: "authorized", conflicts: [] });
    // The same as the issuer's 112110: kept, without a status of its own.
    expect(situation.excluded).toEqual([
      { id: result.metadata!.originalSha256, reason: "EVENT_DOES_NOT_CHANGE_FISCAL_STATUS" },
    ]);
  });

  it("keeps the issuer rule for the other RTC events", () => {
    const other = event("event-112120-recipient");
    expect(other.checks.xsd.code).toBe("XSD_INVALID");
    expect(other.checks.identity).toEqual(notIssuer);
  });

  it("keeps validating the issuer's 112110 by the earlier schema, without detEvento/@versao", () => {
    const xml = fixture("event-112110")
      .toString()
      .replace('<detEvento versao="1.00">', "<detEvento>");
    expect(process(Buffer.from(xml)).checks.xsd.code).toBe("XSD_VALID");
    const recipient = fixture("event-112110-recipient")
      .toString()
      .replace('<detEvento versao="1.00">', "<detEvento>");
    expect(process(Buffer.from(recipient)).checks.xsd.code).toBe("XSD_INVALID");
  });

  it("leaves a malformed tpAutor to the XSD, as before the recipient was accepted", () => {
    const xml = fixture("event-112110")
      .toString()
      .replace(/<tpAutor>[^<]*<\/tpAutor>/, "<tpAutor/>");
    const result = process(Buffer.from(xml));
    expect(result.checks.xsd.code).toBe("XSD_INVALID");
    expect(result.checks.identity.code).toBe("NFE_IDENTITY_VALID");
  });

  it("does not take a tpAutor with child elements as the recipient", () => {
    const xml = fixture("event-112110-other-author")
      .toString()
      .replace(/<tpAutor>[^<]*<\/tpAutor>/, "<tpAutor><tpAutor>2</tpAutor></tpAutor>");
    const result = process(Buffer.from(xml));
    expect(result.checks.xsd.code).toBe("XSD_INVALID");
    expect(result.checks.identity).toEqual(notIssuer);
  });

  it.each(["<![CDATA[2]]>", "2<!-- nota -->"])(
    "reads the recipient's tpAutor %s as the XSD does",
    (content) => {
      const xml = fixture("event-112110-recipient")
        .toString()
        .replace(/<tpAutor>[^<]*<\/tpAutor>/, `<tpAutor>${content}</tpAutor>`);
      const result = process(Buffer.from(xml));
      expect(result.checks.xsd.code).toBe("XSD_VALID");
      expect(result.checks.identity.code).toBe("NFE_IDENTITY_VALID");
    },
  );

  it("accepts the summary of a 112110 by another CNPJ, which does not say tpAutor", () => {
    const summary = event("event-summary-112110-other-author");
    expect(summary.checks.identity.code).toBe("NFE_IDENTITY_VALID");
  });
});
