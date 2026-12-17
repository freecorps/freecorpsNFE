import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeEach, afterEach, it, expect, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import { fixture as xmlFixture } from "../../tests/helpers/nfe-corpus";
import {
  processNfe,
  fiscalEvidenceIdentity,
  type ProcessedNfe,
} from "../../packages/fiscal-nfe/src/index";
import { accessKeyDigit } from "../../packages/fiscal-nfe/src/identity";
import type { Id } from "./_generated/dataModel";
import { FreecorpsClient } from "../../packages/sdk/src/index";
import { documentsFixture } from "../../tests/helpers/documents";

/** NF-e layouts and parser versions: PL_010g fields, NT 2026.006 and 2026.008, older interpretations. */
beforeEach(() => {
  vi.useFakeTimers();
  for (const [key, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5190",
    CONVEX_SITE_URL: "http://127.0.0.1:3239",
    BETTER_AUTH_SECRET: "synthetic-import-secret",
  }))
    vi.stubEnv(key, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

/**
 * Edits the unsigned fixture under its own key (`cNF` and check digit change together): another
 * artifact under an already published key would only be a conflicting version.
 */
function invoiceXml(cNF: string, ide: string, totals: { vNF?: string; vNFTot?: string } = {}) {
  let xml = xmlFixture("invoice-unsigned").toString().replace("<finNFe>1</finNFe>", ide);
  const key = /Id="NFe(\d{44})"/.exec(xml)![1]!,
    base = key.slice(0, 35) + cNF,
    digit = accessKeyDigit(base);
  xml = xml
    .replace(key, base + digit)
    .replace(/<cNF>\d{8}<\/cNF>/, `<cNF>${cNF}</cNF>`)
    .replace(/<cDV>\d<\/cDV>/, `<cDV>${digit}</cDV>`);
  if (totals.vNF) xml = xml.replace(/<vNF>[^<]*<\/vNF>/, `<vNF>${totals.vNF}</vNF>`);
  if (totals.vNFTot) xml = xml.replace("</ICMSTot>", `</ICMSTot><vNFTot>${totals.vNFTot}</vNFTot>`);
  return Buffer.from(xml);
}
it("round-trips the purpose and both declared totals through REST import, REST read and the SDK", async () => {
  const f = await documentsFixture();
  const sdk = new FreecorpsClient({
    baseUrl: "https://api.example.invalid",
    apiKey: f.secret,
    environment: "sandbox",
    fetch: (input, init) => {
      // The SDK always calls with a URL object.
      const url = input as URL;
      return f.t.fetch(url.pathname + url.search, init);
    },
  });
  const read = async (imported: { file: { code: string; documentId: string | null } }) => {
    expect(imported.file.code).toBe("IMPORTED");
    const documentId = imported.file.documentId! as Id<"fiscalDocuments">;
    const response = await f.get(`/v1/documents/${documentId}`);
    expect(response.status).toBe(200);
    const detail = (await response.json()).data;
    const viaSdk = await sdk.call("getDocument", {
      path: { documentId },
      query: { companyId: f.scope.companyId },
      body: {},
    });
    expect(viaSdk.data).toEqual(detail);
    return detail;
  };
  let detail = await read(await f.importXml(invoiceXml("10000001", "<finNFe>1</finNFe>")));
  expect(detail.summary.total).toBe("24.69");
  expect(detail.payload.declaredTotals).toEqual({ vNF: "24.69", vNFTot: null });
  expect(detail.payload.purpose).toEqual({
    code: "1",
    label: "NF-e normal",
    creditNoteType: null,
    debitNoteType: null,
    inconsistencies: [],
  });
  detail = await read(
    await f.importXml(
      invoiceXml("10000002", "<finNFe>6</finNFe><tpNFDebito>06</tpNFDebito>", {
        vNF: "1234567890123.40",
        vNFTot: "1234567890123.45",
      }),
    ),
  );
  // The listing keeps vNF; the payload names both values.
  expect(detail.summary.total).toBe("1234567890123.40");
  expect(detail.payload.total).toBe("1234567890123.40");
  expect(detail.payload.declaredTotals).toEqual({
    vNF: "1234567890123.40",
    vNFTot: "1234567890123.45",
  });
  expect(detail.payload.operation).toBe("VENDA SINTETICA");
  expect(detail.payload.purpose).toEqual({
    code: "6",
    label: "Nota de débito",
    creditNoteType: null,
    debitNoteType: { code: "06", label: "Pagamento antecipado" },
    inconsistencies: [],
  });
  const json = (await (await f.get(`/v1/documents/${detail.summary.id}/json`)).json()).data;
  expect(json.payload).toEqual(detail.payload);
  detail = await read(
    await f.importXml(
      invoiceXml("10000003", "<finNFe>1</finNFe><tpNFCredito>01</tpNFCredito>", {
        vNF: "0.00",
        vNFTot: "0.00",
      }),
    ),
  );
  expect(detail.payload.declaredTotals).toEqual({ vNF: "0.00", vNFTot: "0.00" });
  expect(detail.payload.purpose.inconsistencies).toEqual(["B25.2-10"]);
  // The declared combination is information only: it does not touch the fiscal situation.
  expect(detail.summary.fiscalStatus).toBe("unknown");
  expect(detail.fiscalSituation.conflicts).toEqual([]);
  const listed = (await (await f.get()).json()).data.page;
  expect(listed.map((row: { total: string }) => row.total).sort()).toEqual([
    "0.00",
    "1234567890123.40",
    "24.69",
  ]);
});
it("imports an NT 2026.008 invoice valid for PL_010g, with its net values and deduplication", async () => {
  const f = await documentsFixture(),
    bytes = xmlFixture("invoice-net-values");
  const imported = await f.importXml(bytes);
  expect(imported.file.code).toBe("IMPORTED");
  const checks = JSON.parse(imported.file.result!).checks;
  expect(checks.parsing.code).toBe("XML_PARSED");
  expect(checks.xsd).toEqual({ status: "passed", code: "XSD_VALID" });
  expect(checks.fiscalEvidence.code).toBe("PRESERVED_FISCAL_CLAIM_CONSISTENT");
  const detail = (await (await f.get(`/v1/documents/${imported.file.documentId}`)).json()).data;
  expect(detail.summary.fiscalStatus).toBe("authorized");
  expect(detail.fiscalSituation.excluded).toEqual([]);
  expect(detail.payload.nt2026008).toEqual({ vProdLiqTot: "22.45" });
  // The generic collection follows the new schema policy: a decimal, no longer text.
  expect(
    detail.payload.totals.find((field: { path: string }) => field.path === "vProdLiqTot"),
  ).toMatchObject({ representation: "decimal", value: "22.45" });
  expect(detail.payload.purpose.debitNoteType).toEqual({
    code: "06",
    label: "Pagamento antecipado",
  });
  const items = (
    await (
      await f.get(`/v1/documents/${detail.summary.id}/items`, `&versionId=${detail.version.id}`)
    ).json()
  ).data;
  expect(items.page[0].nt2026008).toEqual({
    vUnComLiq: "11.2233445566",
    vProdLiq: "22.45",
    vICMSPrevisto: "4.44",
  });
  const again = await f.importXml(bytes);
  expect(again.file.documentId).toBe(imported.file.documentId);
  expect(again.file.code).toBe("DUPLICATE");
});
/**
 * A document imported while PL_010f was pinned: its stored evidence is the real PL_010f output for
 * the same bytes (XSD_INVALID), recorded on 26/10/2026. `change` alters that evidence to model a
 * real divergence.
 */
async function importedUnderPl010f(
  change: (before: ProcessedNfe) => void = () => {},
  id = "invoice-net-values",
  /** Evidence of that era built from today's, when none was recorded for the fixture. */
  recorded?: (today: ProcessedNfe) => ProcessedNfe,
) {
  const f = await documentsFixture(),
    imported = await f.importXml(xmlFixture(id));
  const documentId = imported.file.documentId! as Id<"fiscalDocuments">;
  const before = recorded
    ? recorded(processNfe(xmlFixture(id)))
    : (JSON.parse(
        readFileSync(
          new URL(
            "../../tests/fixtures/nfe/pl010f/invoice-net-values.processed.json",
            import.meta.url,
          ),
          "utf8",
        ),
      ) as ProcessedNfe);
  change(before);
  const fingerprint = createHash("sha256").update(fiscalEvidenceIdentity(before)).digest("hex");
  await f.t.run(async (ctx) => {
    const version = (await ctx.db.get("documentVersions", imported.version._id))!;
    const result = JSON.parse(version.result!);
    // The parser of that era did not know nt2026006 either.
    const { nt2026006: _link, ...document } = result.document;
    await ctx.db.patch("documentVersions", version._id, {
      parserVersion: before.metadata!.versions.parser,
      result: JSON.stringify({
        ...result,
        document,
        metadata: before.metadata,
        checks: before.checks,
      }),
      schema: JSON.stringify(before.metadata!.versions.schema),
      fiscalEvidence: JSON.stringify(before),
      fiscalFingerprint: fingerprint,
    });
    for (const row of await ctx.db.query("documentFiscalEvidence").collect())
      await ctx.db.patch("documentFiscalEvidence", row._id, {
        fingerprint,
        snapshot: JSON.stringify(before),
      });
  });
  await f.rebuild(documentId);
  const stored = (await (await f.get(`/v1/documents/${documentId}`)).json()).data;
  expect(stored.summary.fiscalStatus).toBe("unknown");
  expect(stored.fiscalSituation.excluded).toEqual([
    { id: stored.version.sha256, reason: "TECHNICAL_VALIDATION_FAILED" },
  ]);
  let reprocessed = 0;
  const reprocess = async (key: string) => {
    const path = `/v1/documents/${documentId}/reprocess?companyId=${f.scope.companyId}`;
    const reservation = (await (await f.request(path, "POST", {}, key)).json()).data;
    if (reservation.operationId && ++reprocessed)
      await f.t.action(internal.operationWorker.run, {
        operationId: reservation.operationId,
        generation: 1,
      });
    await f.rebuild(documentId);
  };
  const rebuildFromOriginals = async () => {
    const doc = (await f.t.run((ctx) => ctx.db.get("fiscalDocuments", documentId)))!;
    await f.t.action(internal.documentProjectionWorker.rebuild, {
      documentId,
      generation: doc.projectionGeneration!,
      originals: true,
    });
  };
  const read = async () => (await (await f.get(`/v1/documents/${documentId}`)).json()).data;
  const evidence = () => f.t.run((ctx) => ctx.db.query("documentFiscalEvidence").collect());
  return { f, documentId, stored, reprocess, rebuildFromOriginals, read, evidence };
}
it("keeps a conflict when the PL_010f-era evidence differs beyond the XSD step", async () => {
  const doc = await importedUnderPl010f((before) => {
    if (before.parsing?.document.kind !== "invoice") throw new Error("invoice required");
    before.parsing.document.total = "24.70";
  });
  await doc.reprocess("pl010g-divergent");
  await doc.rebuildFromOriginals();
  const verified = await doc.read();
  expect(verified.summary.fiscalStatus).toBe("conflict");
  expect(verified.fiscalSituation.conflicts).toEqual([
    `PROCESSING_DISAGREEMENT:${doc.stored.version.sha256}`,
  ]);
});
