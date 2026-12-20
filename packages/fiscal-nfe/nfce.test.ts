import { describe, expect, it } from "vite-plus/test";
import { corpus, fixture } from "../../tests/helpers/nfe-corpus";
import { deriveFiscalSituation, processNfe } from "./src/index";
import { readNfeForDanfe } from "./src/danfe";

const options = { evaluatedAt: corpus.evaluatedAt };

describe("NFC-e modelo 65 (#540)", () => {
  it("passes every step with model 65 and reads the IBS/CBS groups as declared", () => {
    const processed = processNfe(fixture("nfce-authorized"), options);
    const document = processed.normalized?.document;
    if (document?.kind !== "invoice") throw new Error("invoice required");
    expect(processed.metadata?.model).toBe("65");
    expect(document.key.slice(20, 22)).toBe("65");
    expect(document.recipient).toBeNull();
    expect(Object.values(processed.checks).map((check) => check.status)).toEqual([
      "passed",
      "passed",
      "passed",
      "passed",
      "passed",
      "not_checked",
      "passed",
      "passed",
      "not_checked",
    ]);
    expect(deriveFiscalSituation([processed]).reportedStatus).toBe("authorized");
    const item = document.products[0]!.taxes;
    expect(item).toContainEqual(
      expect.objectContaining({
        path: "IBSCBS.gIBSCBS.vIBS",
        value: expect.objectContaining({ declared: "0.02" }),
      }),
    );
    expect(item).toContainEqual(
      expect.objectContaining({
        path: "IBSCBS.gIBSCBS.gCBS.vCBS",
        value: expect.objectContaining({ declared: "0.22" }),
      }),
    );
    expect(document.totals).toContainEqual(
      expect.objectContaining({
        path: "IBSCBSTot.vBCIBSCBS",
        value: expect.objectContaining({ declared: "24.69" }),
      }),
    );
    // The QR code group is kept in the original XML and listed as not projected, never refused.
    expect(processed.metadata?.unsupportedFields).toContain("NFe.infNFeSupl");
  });

  it("refuses a model 55 key under mod 65 before any document exists", () => {
    const processed = processNfe(fixture("nfce-key-model-mismatch"), options);
    expect(processed.checks.parsing).toEqual({ status: "failed", code: "XML_FIELD_INVALID" });
    expect(processed.metadata?.model).toBeNull();
    expect(processed.normalized).toBeNull();
    // The other way around: mod 55 under a model 65 key.
    const nfce = fixture("nfce-authorized").toString();
    const reversed = processNfe(
      Buffer.from(nfce.replace("<mod>65</mod>", "<mod>55</mod>")),
      options,
    );
    expect(reversed.checks.parsing).toEqual({ status: "failed", code: "XML_FIELD_INVALID" });
  });

  it("still refuses other models and keeps the DANFE to model 55", () => {
    const nfce = fixture("nfce-authorized").toString();
    const other = processNfe(Buffer.from(nfce.replace("<mod>65</mod>", "<mod>57</mod>")), options);
    expect(other.checks.parsing).toEqual({ status: "unsupported", code: "XML_MODEL_UNSUPPORTED" });
    expect(() => readNfeForDanfe(nfce)).toThrow(
      expect.objectContaining({ code: "DANFE_MODEL_UNSUPPORTED" }),
    );
  });
});
