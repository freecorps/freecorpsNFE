import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { corpus, fixture } from "../../tests/helpers/nfe-corpus";
import { deriveFiscalSituation, processNfe, type ProcessedNfe } from "./src/index";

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
});
