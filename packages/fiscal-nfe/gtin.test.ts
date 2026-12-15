import { describe, expect, it } from "vite-plus/test";
import { corpus, fixture } from "../../tests/helpers/nfe-corpus";
import {
  deriveFiscalSituation,
  fiscalEvidenceIdentity,
  parseNfeModel,
  processNfe,
  type ProcessedNfe,
} from "./src/index";

const options = { evaluatedAt: corpus.evaluatedAt };
const authorized = fixture("invoice-authorized").toString();
/** The corpus invoice declares `SEM GTIN` in both units; each case swaps the declared codes. */
function withGtin(commercial: string | null, tributary: string | null) {
  const tag = (name: string, code: string | null) =>
    code === null ? "" : `<${name}>${code}</${name}>`;
  return authorized
    .replace("<cEAN>SEM GTIN</cEAN>", tag("cEAN", commercial))
    .replace("<cEANTrib>SEM GTIN</cEANTrib>", tag("cEANTrib", tributary));
}
function gtinOf(xml: string) {
  const document = parseNfeModel(Buffer.from(xml)).document;
  if (document.kind !== "invoice") throw new Error("invoice required");
  return document.products[0]!.gtin;
}

describe("GTIN of the commercial and tributary units", () => {
  it("reads SEM GTIN from the signed corpus invoice and keeps it out of the unsupported fields", () => {
    const processed = processNfe(Buffer.from(authorized), options);
    const document = processed.normalized?.document;
    if (document?.kind !== "invoice") throw new Error("invoice required");
    expect(document.products[0]!.gtin).toEqual({ commercial: "SEM GTIN", tributary: "SEM GTIN" });
    expect(processed.checks.xsd).toEqual({ status: "passed", code: "XSD_VALID" });
    expect(processed.metadata!.unsupportedFields.join()).not.toMatch(/cEAN/);
  });
  it.each([
    ["8", "96385074"],
    ["12", "036000291452"],
    ["13", "7890000000017"],
    ["14", "07890000000017"],
  ])("keeps a %s-digit GTIN as text, leading zeros included", (_, code) => {
    expect(gtinOf(withGtin(code, code))).toEqual({ commercial: code, tributary: code });
  });
  it("tells the commercial unit apart from the tributary one", () => {
    expect(gtinOf(withGtin("07890000000017", "7890000000017"))).toEqual({
      commercial: "07890000000017",
      tributary: "7890000000017",
    });
    expect(gtinOf(withGtin("96385074", "SEM GTIN"))).toEqual({
      commercial: "96385074",
      tributary: "SEM GTIN",
    });
  });
  it("keeps the empty value the XSD admits, apart from an omitted element", () => {
    expect(gtinOf(withGtin("", "SEM GTIN"))).toEqual({ commercial: "", tributary: "SEM GTIN" });
    expect(gtinOf(withGtin(null, null))).toEqual({ commercial: null, tributary: null });
  });
  it.each([
    ["seven digits", "1234567"],
    ["letters", "ABC12345"],
    ["lowercase", "sem gtin"],
    ["surrounding spaces", " 96385074 "],
  ])(
    "keeps a code outside the XSD pattern (%s) as declared and lets the XSD step refuse it",
    (_, code) => {
      const processed = processNfe(Buffer.from(withGtin(code, "SEM GTIN")), options);
      const document = processed.normalized?.document;
      if (document?.kind !== "invoice") throw new Error("invoice required");
      expect(document.products[0]!.gtin.commercial).toBe(code);
      expect(processed.checks.xsd.code).toBe("XSD_INVALID");
    },
  );
  it("reads the GTIN of an NFC-e 65 the same way", () => {
    const document = parseNfeModel(fixture("nfce-authorized")).document;
    if (document.kind !== "invoice") throw new Error("invoice required");
    expect(document.products[0]!.gtin).toEqual({ commercial: "SEM GTIN", tributary: "SEM GTIN" });
  });
  it("refuses an element nested inside the code, like any other declared text", () => {
    expect(() => parseNfeModel(Buffer.from(withGtin("<x>1</x>", "SEM GTIN")))).toThrow(
      expect.objectContaining({ code: "XML_FIELD_INVALID", field: "cEAN" }),
    );
  });
  it("distingue irmãos de outro namespace e recusa o segundo campo mesmo após comentários", () => {
    const tag = "<cEAN>SEM GTIN</cEAN>";
    const other = '<cEAN xmlns="urn:outro">96385074</cEAN><!-- separador -->';
    const xml = authorized.replace(tag, other + tag);
    expect(gtinOf(xml)?.commercial).toBe("SEM GTIN");
    const duplicate = xml.replace(tag, tag + "<!-- separador -->" + tag);
    expect(processNfe(Buffer.from(duplicate), options).checks.parsing.code).toBe(
      "XML_FIELD_INVALID",
    );
  });
  it("stays out of the fiscal evidence fingerprint, so reprocessing an old original agrees", () => {
    const now = processNfe(Buffer.from(authorized), options);
    // What nfe-parser/9 recorded for the same bytes: no gtin in the items.
    const before: ProcessedNfe = structuredClone(now);
    const stored = before.parsing?.document;
    if (stored?.kind !== "invoice") throw new Error("invoice required");
    for (const product of stored.products) delete (product as Partial<typeof product>).gtin;
    expect(fiscalEvidenceIdentity(before)).toBe(fiscalEvidenceIdentity(now));
    expect(deriveFiscalSituation([before, now]).conflicts).toEqual([]);
  });
});
