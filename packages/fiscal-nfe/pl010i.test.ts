import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { corpus, fixture } from "../../tests/helpers/nfe-corpus";
import { deriveFiscalSituation, processNfe, SCHEMA_CATALOGS, type ProcessedNfe } from "./src/index";
import { nfeXml } from "./tests/danfeFixtures";

const options = { evaluatedAt: corpus.evaluatedAt };
const xsd = (xml: string) => processNfe(Buffer.from(xml), options).checks.xsd.status;

describe("PL_010i layout", () => {
  const now = processNfe(fixture("invoice-pl010i"), options);
  /** What `processNfe` recorded for the same bytes on 20/12/2026, with PL_010g still pinned. */
  const before = JSON.parse(
    readFileSync(
      new URL("../../tests/fixtures/nfe/pl010g/invoice-pl010i.processed.json", import.meta.url),
      "utf8",
    ),
  ) as ProcessedNfe;

  it("replaces the refusal PL_010g recorded for the same bytes, without a disagreement", () => {
    expect(before.metadata!.originalSha256).toBe(now.metadata!.originalSha256);
    expect(deriveFiscalSituation([before]).reportedStatus).toBe("unknown");
    for (const order of [
      [before, now],
      [now, before],
    ])
      expect(deriveFiscalSituation(order)).toMatchObject({
        reportedStatus: "authorized",
        conflicts: [],
      });
  });
  it("keeps the new fields in the original and reports them as unsupported", () => {
    expect(now.metadata!.unsupportedFields).toEqual(
      expect.arrayContaining([
        "infNFe.emit.tpRegimeIBSCBS",
        "infNFe.emit.gIdentificacaoAdicional",
        "infNFe.det[1].prod.nDPI",
        "infNFe.det[1].prod.cAtivSN",
        "infNFe.det[1].DFeReferenciado",
      ]),
    );
  });
  // The two known cases where PL_010i refuses what PL_010g accepted (docs/plataforma/NFE-SCHEMAS.md).
  it("requires competApur in gTransfCred", () => {
    const withTransfer = (competence: string) =>
      fixture("invoice-signed")
        .toString()
        .replace(
          "</COFINS></imposto>",
          `</COFINS><IBSCBS><CST>800</CST><cClassTrib>800001</cClassTrib><gTransfCred>${competence}<vIBS>0.02</vIBS><vCBS>0.22</vCBS></gTransfCred></IBSCBS></imposto>`,
        );
    expect(xsd(withTransfer("<competApur>2026-12</competApur>"))).toBe("passed");
    expect(xsd(withTransfer(""))).toBe("failed");
  });
  it("refuses a repeated nPag or idTransacao in gPgtoVinc", () => {
    const linked = fixture("invoice-payment-link").toString();
    expect(xsd(linked.replace('nPag="2"', 'nPag="1"'))).toBe("failed");
    expect(xsd(linked.replace("TX-SINTETICA-02", "000123-SINTETICA"))).toBe("failed");
  });
  it("accepts up to 500 cIdentProd, as v1.03 allows, and refuses one more", () => {
    const withCodes = (count: number) =>
      fixture("invoice-signed")
        .toString()
        .replace(
          "</prod><imposto>",
          `<identProd><tpIdentProd>05</tpIdentProd>${"<cIdentProd>NS-SINTETICO</cIdentProd>".repeat(count)}</identProd></prod><imposto>`,
        );
    expect(xsd(withCodes(1))).toBe("passed");
    expect(xsd(withCodes(500))).toBe("passed");
    expect(xsd(withCodes(501))).toBe("failed");
  });
  it("replaces the refusal v1.02 recorded for a repeated cIdentProd, without a disagreement", () => {
    const [previous, current] = SCHEMA_CATALOGS.slice(-2);
    const accepted = processNfe(
      Buffer.from(
        nfeXml({
          items: 1,
          edit: (xml) =>
            xml.replace(
              "</prod><imposto>",
              "<identProd><cIdentProd>NS-01</cIdentProd><cIdentProd>NS-02</cIdentProd></identProd></prod><imposto>",
            ),
        }),
      ),
      options,
    );
    expect(accepted.metadata!.versions.schema!.catalogSha256).toBe(current!.catalogSha256);
    const refused = structuredClone(accepted);
    refused.metadata!.versions.schema!.catalogSha256 = previous!.catalogSha256;
    refused.checks.xsd = { status: "failed", code: "XSD_INVALID" };
    refused.checks.fiscalEvidence = { status: "failed", code: "FISCAL_EVIDENCE_INCONSISTENT" };
    expect(deriveFiscalSituation([refused]).reportedStatus).toBe("unknown");
    for (const order of [
      [refused, accepted],
      [accepted, refused],
    ])
      expect(deriveFiscalSituation(order)).toMatchObject({
        reportedStatus: "authorized",
        conflicts: [],
      });
  });
});
