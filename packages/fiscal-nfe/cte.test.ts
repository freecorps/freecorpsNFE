import { describe, expect, it } from "vite-plus/test";
import { accessKeyDigit, decimal } from "@freecorps/fiscal-core";
import { deriveCteSituation, processCte, type ProcessedCte } from "./src/cte";
import { processNfe, SCHEMA_CATALOGS } from "./src/index";
import {
  cte,
  cteKey,
  cteOs,
  event,
  IBSCBS,
  issuerCnpj,
  nfeKey,
  processed,
  signedCte,
  takerCnpj,
} from "./tests/cteFixtures";

const evaluatedAt = "2026-09-12T15:00:00Z";
const run = (xml: string) => processCte(Buffer.from(xml), { source: "synthetic", evaluatedAt });
const codes = (result: ProcessedCte) =>
  Object.fromEntries(Object.entries(result.checks).map(([name, check]) => [name, check.code]));
const allPassed = {
  parsing: "XML_PARSED",
  normalization: "NORMALIZATION_VALID",
  xsd: "XSD_VALID",
  identity: "CTE_IDENTITY_VALID",
  signature: "SIGNATURE_INTEGRITY_VALID",
  certificateTrust: "CERTIFICATE_CHAIN_NOT_CHECKED",
  certificateTime: "CERTIFICATE_VALID_AT_EVALUATION",
  fiscalEvidence: "PRESERVED_FISCAL_CLAIM_CONSISTENT",
  originTrust: "FISCAL_ORIGIN_NOT_AUTHENTICATED",
};
/** Replace a fragment of the key-derived fields and keep the check digit valid. */
function rekey(model: "57" | "67", mutate: (base: string) => string) {
  const base = mutate(cteKey(model).slice(0, 43));
  return base + accessKeyDigit(base);
}

describe("CT-e modelo 57", () => {
  it("validates the signed cteProc against the pinned XSD and projects the exact payload", () => {
    const result = run(processed(signedCte(cte())));
    expect(codes(result)).toEqual(allPassed);
    expect(result.metadata).toMatchObject({
      model: "57",
      versions: {
        parser: "cte-parser/1",
        normalizer: "cte-normalizer/1",
        schema: { id: "cteProc", version: "4.00", package: "cte-4.00-nt2026005" },
      },
    });
    const doc = result.normalized!.document;
    if (doc.kind !== "transport") throw new Error("kind");
    expect(doc).toMatchObject({
      model: "57",
      key: cteKey("57"),
      environment: "2",
      number: "69",
      series: "1",
      cfop: "5353",
      purpose: "0",
      modal: "01",
      start: { municipalityCode: "3550308", state: "SP" },
      end: { municipalityCode: "3304557", municipality: "Rio de Janeiro", state: "RJ" },
      issuer: { kind: "CNPJ", document: issuerCnpj },
      sender: { document: takerCnpj, name: "REMETENTE SINTETICO" },
      shipper: null,
      receiver: null,
      recipient: { document: issuerCnpj },
      taker: { role: "0", party: { document: takerCnpj } },
      nfeKeys: [nfeKey],
      complementedKeys: [],
      protocol: { key: cteKey("57"), status: "100", number: "135260000000069" },
    });
    // Every value is the declared text, as an exact decimal: no float on the way.
    expect(doc.values).toEqual({
      total: decimal("1234.56"),
      net: null,
      receivable: decimal("1234.56"),
      components: [
        { name: "FRETE PESO", value: decimal("1000.00") },
        { name: "PEDAGIO", value: decimal("234.56") },
      ],
    });
    expect(doc.ibsCbs).toEqual({
      cst: "000",
      classification: "000001",
      base: decimal("1234.56"),
      ibsState: decimal("1.23"),
      ibsMunicipality: decimal("0.00"),
      ibs: decimal("1.23"),
      cbs: decimal("11.11"),
      simpleNational: null,
    });
    expect(doc.documentTotal).toEqual(decimal("1246.90"));
    expect(doc.taxes).toContainEqual({
      path: "IBSCBS.gIBSCBS.gIBSUF.pIBSUF",
      value: decimal("0.1000"),
      representation: "decimal",
    });
    expect(doc.taxes).toContainEqual({ path: "IBSCBS.CST", value: "000", representation: "code" });
    expect(doc.taxes).toContainEqual({
      path: "ICMS.ICMS00.vICMS",
      value: decimal("148.15"),
      representation: "decimal",
    });
  });

  it("refuses IBS/CBS beyond the XSD scale in both the schema and the normalization", () => {
    const result = run(
      signedCte(
        cte({
          imp: `<imp><ICMS><ICMS00><CST>00</CST><vBC>1.00</vBC><pICMS>12.00</pICMS><vICMS>0.12</vICMS></ICMS00></ICMS>${IBSCBS.replace("<vIBS>1.23</vIBS>", "<vIBS>1.234</vIBS>")}</imp>`,
        }),
      ),
    );
    expect(result.checks.xsd.code).toBe("XSD_INVALID");
    expect(result.checks.normalization.code).toBe("NORMALIZATION_INVALID");
    expect(result.normalized).toBeNull();
  });

  it("reads the Simples Nacional IBS/CBS group of NT 2026.005", () => {
    const sn =
      "<IBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib><gTribSN><gIBSSN><pIBSSN>0.5000</pIBSSN><vIBSSN>6.17</vIBSSN></gIBSSN><gCBSSN><pCBSSN>1.2500</pCBSSN><vCBSSN>15.43</vCBSSN></gCBSSN></gTribSN></IBSCBS>";
    const imp = `<imp><ICMS><ICMSSN><CST>90</CST><indSN>1</indSN></ICMSSN></ICMS>${sn}</imp>`;
    const result = run(signedCte(cte({ imp })));
    expect(result.checks.xsd.code).toBe("XSD_VALID");
    expect(result.normalized!.document).toMatchObject({
      ibsCbs: {
        base: null,
        ibs: null,
        simpleNational: { ibs: decimal("6.17"), cbs: decimal("15.43") },
      },
    });
  });

  it("checks the key against the declared fields, model and protocol", () => {
    const otherCode = rekey("57", (base) => base.slice(0, 35) + "87654321");
    expect(run(signedCte(cte({ key: otherCode }))).checks.identity.code).toBe(
      "CTE_KEY_FIELDS_MISMATCH",
    );
    const model55 = rekey("57", (base) => base.slice(0, 20) + "55" + base.slice(22));
    expect(run(signedCte(cte({ key: model55 }))).checks.identity.code).toBe(
      "CTE_KEY_MODEL_MISMATCH",
    );
    const broken = cteKey("57").slice(0, 43) + ((Number(cteKey("57")[43]) + 1) % 10);
    expect(run(signedCte(cte({ key: broken }))).checks.identity.code).toBe(
      "CTE_KEY_CHECK_DIGIT_INVALID",
    );
    const fsda = rekey("57", (base) => base.slice(0, 34) + "5" + base.slice(35));
    expect(run(signedCte(cte({ key: fsda }))).checks.identity.code).toBe(
      "CTE_KEY_COMPONENT_INVALID",
    );
    const lastMonth = rekey("57", (base) => base.slice(0, 2) + "2608" + base.slice(6));
    expect(run(signedCte(cte({ key: lastMonth }))).checks.identity.code).toBe(
      "CTE_KEY_ISSUED_AT_MISMATCH",
    );
    const signed = signedCte(cte());
    const digest = /<DigestValue>([^<]+)<\/DigestValue>/.exec(signed)![1]!;
    expect(
      run(processed(signed).replace(`<digVal>${digest}</digVal>`, "<digVal>AAAA</digVal>")).checks
        .identity.code,
    ).toBe("CTE_PROTOCOL_DIGEST_MISMATCH");
    expect(run(processed(signed).replace(/<nProt>\d+<\/nProt>/, "")).checks.identity.code).toBe(
      "CTE_PROTOCOL_INCOMPLETE",
    );
    const foreign = processed(signedCte(cte()), "57", "100", cteKey("57", takerCnpj));
    const result = run(foreign);
    expect(result.checks.identity.code).toBe("CTE_PROTOCOL_MISMATCH");
    expect(result.checks.fiscalEvidence.code).toBe("FISCAL_EVIDENCE_INCONSISTENT");
  });

  it("fails the signature of a value changed after signing and reads the bytes as received", () => {
    const tampered = signedCte(cte()).replace("<vRec>1234.56</vRec>", "<vRec>1.00</vRec>");
    const result = run(tampered);
    expect(result.checks.signature.code).toBe("SIGNATURE_INVALID_OR_UNSUPPORTED");
    expect(result.checks.xsd.code).toBe("XSD_VALID");
    expect(result.signature.referenceSha256).toBeNull();
    expect(result.normalized!.document).toMatchObject({ values: { receivable: decimal("1.00") } });
    expect(run(cte()).checks.signature.code).toBe("SIGNATURE_MISSING");
  });
});

describe("CT-e OS modelo 67", () => {
  it("projects the taker group and validates the rodoOS modal", () => {
    const result = run(processed(signedCte(cteOs(), "CTeOS"), "67"));
    expect(codes(result)).toEqual(allPassed);
    expect(result.metadata?.versions.schema?.id).toBe("cteOSProc");
    expect(result.normalized!.document).toMatchObject({
      model: "67",
      key: cteKey("67"),
      serviceType: "6",
      start: null,
      end: null,
      sender: null,
      recipient: null,
      taker: { role: null, party: { document: takerCnpj, name: "TOMADOR SINTETICO" } },
      values: { total: decimal("800.00"), components: [] },
      ibsCbs: { ibs: decimal("1.23"), cbs: decimal("11.11") },
      documentTotal: decimal("812.34"),
      nfeKeys: [],
    });
  });
});

describe("eventos do CT-e", () => {
  it.each([
    [
      "110111",
      {
        cancellation: {
          protocolNumber: "135260000000069",
          reason: "CANCELAMENTO SINTETICO DE TESTE",
        },
      },
    ],
    [
      "110110",
      {
        correction: {
          items: [{ group: "compl", field: "xObs", value: "OBSERVACAO SINTETICA", item: null }],
        },
      },
    ],
  ])("reads event %s with its detail schema and receipt", (type, expected) => {
    const result = run(event({ type }));
    expect(codes(result)).toEqual(allPassed);
    expect(result.normalized!.document).toMatchObject({
      kind: "event",
      model: "57",
      key: cteKey("57"),
      type,
      sequence: "1",
      receipt: { status: "135", number: "135260000000071" },
      ...expected,
    });
  });

  it("refuses a cancellation by someone other than the issuer", () => {
    expect(run(event({ author: takerCnpj })).checks.identity.code).toBe(
      "CTE_EVENT_AUTHOR_NOT_ISSUER",
    );
  });

  it("checks the event Id, the receipt and the issuer inside the key", () => {
    const signedWrongId = event({ receipt: null }).replace(
      `Id="ID110111${cteKey("57")}001"`,
      `Id="ID110111${cteKey("57")}002"`,
    );
    // The Id is inside the signed reference: re-signing is not needed for the identity step.
    expect(run(signedWrongId).checks.identity.code).toBe("CTE_EVENT_ID_MISMATCH");
    const otherSequence = event().replace(
      "<nSeqEvento>1</nSeqEvento><dhRegEvento>",
      "<nSeqEvento>2</nSeqEvento><dhRegEvento>",
    );
    expect(run(otherSequence).checks.identity.code).toBe("CTE_EVENT_RECEIPT_MISMATCH");
    const partial = event().replace(/<tpEvento>\d+<\/tpEvento><xEvento>/, "<xEvento>");
    expect(run(partial).checks.identity.code).toBe("CTE_EVENT_RECEIPT_INCOMPLETE");
    const badIssuer = rekey("57", (base) => base.slice(0, 6) + "11222333000199" + base.slice(20));
    expect(run(event({ type: "610110", key: badIssuer })).checks.identity.code).toBe(
      "CTE_KEY_COMPONENT_INVALID",
    );
  });
});

describe("recusas de leiaute", () => {
  it.each([
    [
      "GTV-e",
      cte()
        .replace(/^<CTe /, "<GTVe ")
        .replace(/<\/CTe>$/, "</GTVe>"),
      "XML_SCHEMA_UNSUPPORTED",
    ],
    [
      "NF-e namespace",
      cte().replace("portalfiscal.inf.br/cte", "portalfiscal.inf.br/nfe"),
      "XML_NAMESPACE_UNSUPPORTED",
    ],
  ])("refuses %s before any other check", (_name, xml, code) => {
    const result = run(xml);
    expect(result.checks.parsing.code).toBe(code);
    expect(result.checks.xsd.code).toBe("NOT_CHECKED");
    expect(result.metadata?.model).toBeNull();
  });

  it("does not read a CT-e as NF-e, and keeps its catalog out of the NF-e ones", () => {
    expect(processNfe(Buffer.from(cte())).checks.parsing.code).toBe("XML_NAMESPACE_UNSUPPORTED");
    const own = run(cte()).metadata!.versions.schema!.catalogSha256;
    expect(SCHEMA_CATALOGS.map((catalog) => catalog.catalogSha256)).not.toContain(own);
  });
});

describe("situação fiscal do CT-e", () => {
  const authorized = () => run(processed(signedCte(cte())));
  it("reads the authorization, then the linked cancellation, from preserved evidence", () => {
    const own = authorized();
    expect(deriveCteSituation([own])).toMatchObject({
      ruleVersion: "cte-status/1",
      key: cteKey("57"),
      reportedStatus: "authorized",
      liveConsultation: false,
      conflicts: [],
    });
    const cancel = run(event());
    // Arrival order never matters: the cancellation alone already says cancelled.
    expect(deriveCteSituation([cancel]).reportedStatus).toBe("cancelled");
    expect(deriveCteSituation([cancel, own])).toEqual(deriveCteSituation([own, cancel]));
    expect(deriveCteSituation([own, cancel]).reportedStatus).toBe("cancelled");
  });

  it("a rejected attempt claims nothing about the CT-e authorized later under the same key", () => {
    const rejected = run(
      processed(signedCte(cte().replace("<vTPrest>1234.56<", "<vTPrest>999.99<")), "57", "225"),
    );
    expect(deriveCteSituation([rejected, authorized()])).toEqual({
      ...deriveCteSituation([authorized()]),
      reportedStatus: "authorized",
      excluded: [{ id: rejected.metadata!.originalSha256, reason: "PROTOCOL_DOES_NOT_AUTHORIZE" }],
    });
  });

  it("reports denial, an unsigned or unprotocoled CT-e and a cancellation of another protocol", () => {
    expect(deriveCteSituation([run(processed(signedCte(cte()), "57", "110"))]).reportedStatus).toBe(
      "denied",
    );
    const bare = deriveCteSituation([run(signedCte(cte()))]);
    expect([bare.reportedStatus, bare.excluded[0]?.reason]).toEqual([
      "unknown",
      "FISCAL_EVIDENCE_ABSENT_OR_INVALID",
    ]);
    const otherProtocol = run(
      event({
        detail:
          "<evCancCTe><descEvento>Cancelamento</descEvento><nProt>135260000000999</nProt><xJust>CANCELAMENTO SINTETICO DE TESTE</xJust></evCancCTe>",
      }),
    );
    const conflict = deriveCteSituation([authorized(), otherProtocol]);
    expect([conflict.reportedStatus, conflict.conflicts]).toEqual([
      "conflict",
      ["CANCELLATION_PROTOCOL_CONFLICT"],
    ]);
  });
});
