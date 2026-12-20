import { describe, expect, it } from "vite-plus/test";
import { corpus, fixture } from "../../tests/helpers/nfe-corpus";
import { deriveFiscalSituation, PARSER_VERSION, processNfe } from "./src/index";

const process = (bytes: Uint8Array) =>
  processNfe(bytes, { source: "synthetic", evaluatedAt: corpus.evaluatedAt });
const event = (id: string) => process(fixture(id));

// NT 2026.006 v1.00, section 4: the issuer links the authorized NF-e to a payment transaction.
describe("event 110300, Vinculação Pagamento (NT 2026.006 v1.00)", () => {
  it("accepts it with the envelope and the official PL_010g detail schema", () => {
    const result = event("event-110300");
    expect(result.checks.parsing.code).toBe("XML_PARSED");
    expect(result.checks.xsd.code).toBe("XSD_VALID");
    expect(result.checks.signature.code).toBe("SIGNATURE_INTEGRITY_VALID");
    expect(result.checks.fiscalEvidence.code).toBe("PRESERVED_FISCAL_CLAIM_CONSISTENT");
    expect(result.metadata?.versions.parser).toBe(PARSER_VERSION);
    expect(result.normalized?.document).toMatchObject({
      kind: "event",
      type: "110300",
      description: "Vinculação Pagamento",
      author: { kind: "CNPJ", document: "11222333000181" },
      sequence: "1",
      cancellation: null,
      correction: null,
      manifestation: null,
      receipt: { type: "110300", status: "135", number: "135260000000070" },
    });
    // The typed model does not read the payment: it stays in the XML, and the paths say so,
    // including the NF-e protocol, which only the cancellation reads.
    expect(result.metadata?.unsupportedFields).toEqual(
      expect.arrayContaining(
        ["cOrgaoAutor", "tpAutor", "verAplic", "nProt", "gPgto"].map(
          (name) => "infEvento.detEvento." + name,
        ),
      ),
    );
  });

  it("refuses a detail without gPgto at the XSD step, and the refusal leaves the status", () => {
    const refused = event("event-110300-invalid-detail");
    expect(refused.checks.parsing.status).toBe("passed");
    expect(refused.checks.signature.status).toBe("passed");
    expect(refused.checks.xsd.code).toBe("XSD_INVALID");
    const situation = deriveFiscalSituation([event("invoice-authorized"), refused]);
    expect(situation.excluded).toContainEqual({
      id: refused.metadata!.originalSha256,
      reason: "TECHNICAL_VALIDATION_FAILED",
    });
    expect(situation.reportedStatus).toBe("authorized");
  });

  it("records the link in the history without changing the reported status", () => {
    const invoice = event("invoice-authorized");
    const link = event("event-110300");
    const situation = deriveFiscalSituation([invoice, link]);
    expect(situation).toMatchObject({ reportedStatus: "authorized", conflicts: [] });
    expect(situation.excluded).toContainEqual({
      id: link.metadata!.originalSha256,
      reason: "EVENT_DOES_NOT_CHANGE_FISCAL_STATUS",
    });
  });
});
