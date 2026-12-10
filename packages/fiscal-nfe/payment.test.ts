import { describe, expect, it } from "vite-plus/test";
import { decimal } from "@freecorps/fiscal-core";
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
const group = "<pag><detPag><tPag>01</tPag><vPag>24.69</vPag></detPag></pag>";
// Synthetic payments in the PL_010g order: a dynamic Pix with the whole card group, a boleto due
// later, and "Outros" with its description. CNPJs are fictitious with valid check digits.
const card =
  "<card><tpIntegra>2</tpIntegra><CNPJ>11444777000161</CNPJ><tBand>99</tBand><cAut>AUT-SINTETICA</cAut><CNPJReceb>11222333000181</CNPJReceb><idTermPag>TERM-01</idTermPag></card>";
const pix = `<detPag><indPag>0</indPag><tPag>17</tPag><vPag>10.00</vPag><dPag>2026-09-12</dPag><CNPJPag>11222333000181</CNPJPag><UFPag>SP</UFPag>${card}</detPag>`;
const boleto = "<detPag><indPag>1</indPag><tPag>15</tPag><vPag>14.69</vPag></detPag>";
const other = "<detPag><tPag>99</tPag><xPag>VALE SINTETICO</xPag><vPag>5.00</vPag></detPag>";
const detailed = `<pag>${pix}${boleto}${other}<vTroco>5.00</vTroco></pag>`;
const withPayment = (pag: string) => authorized.replace(group, pag);
function invoice(xml: string) {
  const processed = processNfe(Buffer.from(xml), options);
  const document = processed.normalized?.document;
  if (document?.kind !== "invoice") throw new Error("invoice required");
  return { processed, document };
}

describe("NF-e payment group (pag/detPag)", () => {
  it("reads every payment as declared, in the XML order, with exact values", () => {
    const { processed, document } = invoice(withPayment(detailed));
    expect(processed.checks.xsd).toEqual({ status: "passed", code: "XSD_VALID" });
    expect(document.payment).toEqual({
      detPag: [
        {
          indPag: "0",
          tPag: "17",
          xPag: null,
          vPag: decimal("10.00"),
          dPag: "2026-09-12",
          CNPJPag: "11222333000181",
          UFPag: "SP",
          card: {
            tpIntegra: "2",
            CNPJ: "11444777000161",
            tBand: "99",
            cAut: "AUT-SINTETICA",
            CNPJReceb: "11222333000181",
            idTermPag: "TERM-01",
          },
        },
        {
          indPag: "1",
          tPag: "15",
          xPag: null,
          vPag: decimal("14.69"),
          dPag: null,
          CNPJPag: null,
          UFPag: null,
          card: null,
        },
        {
          indPag: null,
          tPag: "99",
          xPag: "VALE SINTETICO",
          vPag: decimal("5.00"),
          dPag: null,
          CNPJPag: null,
          UFPag: null,
          card: null,
        },
      ],
      vTroco: decimal("5.00"),
    });
    // The scale is the declared one: "10.00" never becomes the number 10.
    expect(document.payment.detPag[0]!.vPag).toEqual({
      coefficient: "1000",
      scale: 2,
      declared: "10.00",
    });
    expect(processed.metadata!.unsupportedFields.join()).not.toMatch(/pag/i);
  });
  it("reads the single payment of every corpus invoice that passes the XSD", () => {
    const invoices = corpus.cases.filter(
      (entry) =>
        entry.expected.parsing === "passed" &&
        entry.expected.xsd === "passed" &&
        (entry.id.startsWith("invoice-") || entry.id.startsWith("nfce-")),
    );
    expect(invoices.map((entry) => entry.id)).toContain("nfce-authorized");
    expect(invoices.length).toBeGreaterThan(5);
    for (const entry of invoices) {
      const parsed = parseNfeModel(fixture(entry.id));
      if (parsed.document.kind !== "invoice") throw new Error("invoice required");
      expect(parsed.document.payment.detPag.length, entry.id).toBe(1);
      expect(parsed.metadata.unsupportedFields.join(), entry.id).not.toMatch(/infNFe\.pag/);
    }
  });
  it("keeps the largest TDec_1302 value exact", () => {
    const { processed, document } = invoice(
      withPayment(group.replace("24.69", "9999999999999.99")),
    );
    expect(processed.checks.xsd).toEqual({ status: "passed", code: "XSD_VALID" });
    expect(document.payment.detPag[0]!.vPag.declared).toBe("9999999999999.99");
  });
  it("gives no payment for an XML without the group, which the XSD refuses", () => {
    const { processed, document } = invoice(withPayment(""));
    expect(document.payment).toEqual({ detPag: [], vTroco: null });
    expect(processed.checks.xsd).toEqual({ status: "failed", code: "XSD_INVALID" });
  });
  it("keeps a tPag outside the national table as declared", () => {
    const { processed, document } = invoice(
      withPayment(group.replace("<tPag>01</tPag>", "<tPag>42</tPag>")),
    );
    expect(processed.checks.xsd).toEqual({ status: "passed", code: "XSD_VALID" });
    expect(document.payment.detPag[0]!.tPag).toBe("42");
  });
  it.each([
    ["tPag", "<tPag>17</tPag>", "<tPag>7</tPag>"],
    ["indPag", "<indPag>0</indPag>", "<indPag>2</indPag>"],
    ["dPag", "<dPag>2026-09-12</dPag>", "<dPag>2026-02-30</dPag>"],
    ["dPag", "<dPag>2026-09-12</dPag>", "<dPag>1999-09-12</dPag>"],
    ["UFPag", "<UFPag>SP</UFPag>", "<UFPag>EX</UFPag>"],
    ["UFPag", "<UFPag>SP</UFPag>", ""],
    ["CNPJPag", "<CNPJPag>11222333000181</CNPJPag>", "<CNPJPag>1122233300018</CNPJPag>"],
    ["tpIntegra", "<tpIntegra>2</tpIntegra>", "<tpIntegra>3</tpIntegra>"],
    ["tBand", "<tBand>99</tBand>", "<tBand>9</tBand>"],
    ["cAut", "<cAut>AUT-SINTETICA</cAut>", `<cAut>${"A".repeat(129)}</cAut>`],
    ["idTermPag", "<idTermPag>TERM-01</idTermPag>", "<idTermPag> TERM</idTermPag>"],
    ["xPag", "<xPag>VALE SINTETICO</xPag>", "<xPag>V</xPag>"],
  ])("refuses a %s outside the PL_010g shape", (field, from, to) => {
    expect(() => parseNfeModel(Buffer.from(withPayment(detailed).replace(from, to)))).toThrow(
      expect.objectContaining({ code: "XML_FIELD_INVALID", field }),
    );
  });
  it.each([
    ["vPag", "<vPag>14.69</vPag>", "<vPag>14,69</vPag>"],
    ["vPag", "<vPag>14.69</vPag>", "<vPag>-14.69</vPag>"],
    ["vTroco", "<vTroco>5.00</vTroco>", "<vTroco>5.0.0</vTroco>"],
  ])("refuses a %s that is not a non-negative decimal", (field, from, to) => {
    expect(() => parseNfeModel(Buffer.from(withPayment(detailed).replace(from, to)))).toThrow(
      expect.objectContaining({ code: "XML_DECIMAL_INVALID", field }),
    );
  });
  it("refuses a vPag with more places than the amount scale at normalization", () => {
    const processed = processNfe(
      Buffer.from(withPayment(group.replace("24.69", "24.691"))),
      options,
    );
    expect(processed.checks.normalization).toEqual({
      status: "failed",
      code: "NORMALIZATION_INVALID",
    });
  });
  it("refuses a payment without vPag, as the XSD requires even for tPag 90", () => {
    // The XSD note says vPag "poderá ser omitida quando a tag tPag=90", but the element has no
    // minOccurs="0": the schema, not the note, decides.
    const unpaid = group.replace("<tPag>01</tPag><vPag>24.69</vPag>", "<tPag>90</tPag>");
    expect(() => parseNfeModel(Buffer.from(withPayment(unpaid)))).toThrow(
      expect.objectContaining({ code: "XML_FIELD_INVALID", field: "vPag" }),
    );
  });
  it("refuses more than the 100 payments the XSD admits", () => {
    const payments = boleto.repeat(101);
    expect(() => parseNfeModel(Buffer.from(withPayment(`<pag>${payments}</pag>`)))).toThrow(
      expect.objectContaining({ code: "XML_LIMIT_EXCEEDED", field: "detPag" }),
    );
  });
  it("lists an element outside the group's layout as unsupported", () => {
    const parsed = parseNfeModel(
      Buffer.from(withPayment(detailed.replace("</card>", "<extra>1</extra></card>"))),
    );
    expect(parsed.metadata.unsupportedFields).toContain("infNFe.pag.detPag.card.extra");
  });
  it("stays out of the fiscal evidence fingerprint, so reprocessing an old original agrees", () => {
    const now = processNfe(Buffer.from(authorized), options);
    // What nfe-parser/8 recorded for the same bytes: no payment anywhere.
    const before: ProcessedNfe = structuredClone(now);
    const stored = before.parsing?.document;
    if (stored?.kind !== "invoice") throw new Error("invoice required");
    delete (stored as Partial<typeof stored>).payment;
    expect(fiscalEvidenceIdentity(before)).toBe(fiscalEvidenceIdentity(now));
    expect(deriveFiscalSituation([before, now]).conflicts).toEqual([]);
  });
});
