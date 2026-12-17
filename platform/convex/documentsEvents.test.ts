import { beforeEach, afterEach, it, expect, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import { fixture as xmlFixture } from "../../tests/helpers/nfe-corpus";
import { processNfe, deriveFiscalSituation } from "../../packages/fiscal-nfe/src/index";
import type { Id } from "./_generated/dataModel";
import { documentsFixture } from "../../tests/helpers/documents";

/** Fiscal events in the document history: summaries, conflicts, excluded XML and supplier events. */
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

it("summary then full XML and repeated/out-of-order events preserve a reconstructible situation", async () => {
  const f = await documentsFixture();
  const ids = [
    "event-110111",
    "summary-authorized",
    "invoice-authorized",
    "event-110111",
    "summary-authorized",
  ];
  const imported = [];
  for (const id of ids) imported.push(await f.importXml(xmlFixture(id)));
  expect(new Set(imported.map((entry) => entry.file.documentId)).size).toBe(1);
  const detail = (await (await f.get(`/v1/documents/${imported[0]!.file.documentId}`)).json()).data;
  expect(detail.payload.kind).toBe("invoice");
  expect(detail.fiscalSituation).toEqual(
    deriveFiscalSituation(ids.map((id) => processNfe(xmlFixture(id)))),
  );
  expect(detail.summary.fiscalStatus).toBe("cancelled");
  const events = (
    await (await f.get(`/v1/documents/${detail.summary.id}/events`, "&limit=1")).json()
  ).data;
  expect(events.page).toHaveLength(1);
  expect(events.nextCursor).not.toBeNull();
  const history = (
    await (await f.get(`/v1/documents/${detail.summary.id}/versions`, "&limit=1")).json()
  ).data;
  expect(history.nextCursor).not.toBeNull();
  const old = (
    await (
      await f.get(`/v1/documents/${detail.summary.id}`, `&versionId=${imported[1]!.file.versionId}`)
    ).json()
  ).data;
  expect(old.payload.kind).toBe("summary");
  expect(old.summary.completeness).toBe("summary");
});
it("conflicting claims remain explicit and a stale reconstruction cannot overwrite a newer generation", async () => {
  const f = await documentsFixture(),
    first = await f.importXml(xmlFixture("summary-authorized"));
  const before = (await f.t.run((ctx) =>
    ctx.db.get("fiscalDocuments", first.file.documentId as Id<"fiscalDocuments">),
  ))!;
  await f.importXml(xmlFixture("summary-conflicting-total"));
  const detail = (await (await f.get(`/v1/documents/${first.file.documentId}`)).json()).data;
  expect(detail.fiscalSituation.reportedStatus).toBe("conflict");
  await f.t.mutation(internal.documentProjection.finish, {
    documentId: before._id,
    generation: before.projectionGeneration!,
    state: "ready",
    situation: before.fiscalSituation!,
  });
  const after = (await f.t.run((ctx) => ctx.db.get("fiscalDocuments", before._id)))!;
  expect(after.fiscalSituation!.reportedStatus).toBe("conflict");
});

it("refuses an issuer's event signed by another CNPJ and keeps its original (#532)", async () => {
  const f = await documentsFixture();
  const invoice = await f.importXml(xmlFixture("invoice-authorized"));
  const documentId = invoice.file.documentId!;
  for (const id of ["event-110111-other-author", "event-110300-other-author"]) {
    const refused = await f.importXml(xmlFixture(id));
    expect(refused.file).toMatchObject({ code: "IDENTITY_INVALID", documentId: null });
    const original = await f.get(`/v1/document-artifacts/${refused.version.artifactId}/original`);
    expect(Buffer.from(await original.arrayBuffer())).toEqual(xmlFixture(id));
  }
  // The cancellation by another CNPJ does not cancel the NF-e nor enter its history.
  const detail = (await (await f.get(`/v1/documents/${documentId}`)).json()).data;
  expect(detail.summary.fiscalStatus).toBe("authorized");
  expect(detail.fiscalSituation.conflicts).toEqual([]);
  const events = (await (await f.get(`/v1/documents/${documentId}/events`)).json()).data;
  expect(events.page).toEqual([]);
});
