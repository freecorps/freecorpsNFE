import { nfseXml } from "../../tests/helpers/nfse";
import { it, expect } from "vite-plus/test";
import { internal, api } from "./_generated/api";
import { person, usePlatformEnvironment } from "../../tests/helpers/platform";
import { importStates, importSummary, selectedImportSummary } from "./lib/importCore";
import { originsForPage, originOf } from "./lib/operationAccess";
import { fixture, completedImport } from "../../tests/helpers/imports";

/** Listings of imports: the summaries carry no results, and the states agree with them. */
usePlatformEnvironment({
  siteUrl: "http://localhost:5190",
  convexSiteUrl: "http://127.0.0.1:3239",
  secret: "synthetic-import-secret",
});

it("o lote de 20 arquivos com diagnóstico grande inclui o processador no Painel sem os resultados", async () => {
  const f = await completedImport();
  await f.t.run(async (ctx) => {
    const file = (await ctx.db.get("importFiles", f.detailArgs.fileId))!;
    const operation = (await ctx.db.get("operations", file.operationId!))!;
    const version = (await ctx.db.get("documentVersions", f.detailArgs.versionId))!;
    const { _id: _fileId, _creationTime: _fileTime, ...fileData } = file;
    const { _id: _opId, _creationTime: _opTime, ...operationData } = operation;
    const { _id: _versionId, _creationTime: _versionTime, ...versionData } = version;
    const result = JSON.stringify({ diagnostic: "x".repeat(120000) });
    await ctx.db.patch("documentVersions", version._id, { result });
    for (let i = 1; i < 20; i++) {
      const operationId = await ctx.db.insert("operations", operationData);
      await ctx.db.insert("importFiles", {
        ...fileData,
        position: i,
        name: `nota-${i}.xml`,
        operationId,
      });
      await ctx.db.insert("documentVersions", {
        ...versionData,
        operationId,
        result,
        processorVersion: `sintético-${i}`,
      });
    }
  });
  const after = await f.t.run(async (ctx) =>
    importSummary(ctx, (await ctx.db.get("imports", f.batch.importId))!, false),
  );
  const selected = await f.t.run(async (ctx) =>
    selectedImportSummary(ctx, (await ctx.db.get("imports", f.batch.importId))!),
  );
  expect(selected.files).toEqual(
    after.files.map((file, index) => ({
      ...file,
      processorVersion: index === 0 ? "xml-import/3" : `sintético-${index}`,
      resumable: false,
    })),
  );
  expect(
    (await f.owner.query(api.imports.selected, { ...f.scope, batch: f.batch.importId }))?.files,
  ).toEqual(selected.files);
  expect(after.files).toHaveLength(20);
  expect(after.files.every((file) => file.result === null && file.versionId !== null)).toBe(true);
});

it("recent lê dez lotes ABRASF de 20 arquivos sem as entradas publicadas e mantém estado e código", async () => {
  const f = await fixture(undefined, true);
  const xml = Buffer.from(nfseXml());
  await f.t.run((ctx) => ctx.db.patch("companies", f.scope.companyId, { cnpj: "11222333000181" }));
  const first = await f.reserve(xml);
  await f.upload(first, xml);
  const accepted = await f.confirm(first);
  await f.t.action(internal.operationWorker.run, {
    operationId: accepted.operationId,
    generation: 1,
  });
  // Ten batches of twenty files, each a copy of the processed one with its published entries,
  // then varied outcomes: pending, rejected, superseded by a reprocess, reserved and partial.
  await f.t.run(async (ctx) => {
    const strip = <T extends { _id: unknown; _creationTime: number }>({
      _id: _unused,
      _creationTime: _time,
      ...rest
    }: T) => rest;
    const batch = (await ctx.db.get("imports", first.importId))!;
    const origin = originsForPage(ctx);
    const expected = await originOf(ctx, batch);
    expect(await Promise.all(Array.from({ length: 10 }, () => origin(batch)))).toEqual(
      Array(10).fill(expected),
    );
    const file = (await ctx.db.get("importFiles", first.fileIds[0]!))!;
    const operation = (await ctx.db.get("operations", file.operationId!))!;
    const version = (await ctx.db
      .query("documentVersions")
      .withIndex("by_operationId_entryIndex", (q) =>
        q.eq("operationId", operation._id).eq("entryIndex", undefined),
      )
      .unique())!;
    const entries = await ctx.db
      .query("documentVersions")
      .withIndex("by_parentVersionId", (q) => q.eq("parentVersionId", version._id))
      .take(20);
    // An ABRASF batch publishes one entry per invoice.
    expect(entries).toHaveLength(7);
    if (entries[0])
      await ctx.db.patch("documentVersions", entries[0]._id, { publishedAt: undefined });
    for (let b = 0; b < 10; b++) {
      const importId =
        b === 0 ? batch._id : await ctx.db.insert("imports", { ...strip(batch), key: `r-${b}` });
      for (let i = b === 0 ? 1 : 0; i < 20; i++) {
        const outcome = (b + i) % 5;
        if (outcome === 4) {
          await ctx.db.insert("importFiles", {
            ...strip(file),
            importId,
            position: i,
            state: "reserved",
            operationId: undefined,
            processingOperationId: undefined,
          });
          continue;
        }
        const operationId = await ctx.db.insert("operations", {
          ...strip(operation),
          ...(outcome === 1 ? { state: "running" as const, code: undefined } : {}),
          ...(outcome === 2 ? { state: "failed" as const, code: "COMPANY_MISMATCH" } : {}),
        });
        await ctx.db.insert("importFiles", {
          ...strip(file),
          importId,
          position: i,
          operationId,
          processingOperationId: undefined,
        });
        const versionId = await ctx.db.insert("documentVersions", {
          ...strip(version),
          operationId,
          ...(outcome === 3 ? { state: "staging" as const } : {}),
        });
        for (const entry of entries)
          await ctx.db.insert("documentVersions", {
            ...strip(entry),
            parentVersionId: versionId,
          });
      }
    }
  });
  const measure = (path: "summary" | "states") =>
    f.t.run(async (ctx) => {
      const batches = await ctx.db
        .query("imports")
        .withIndex("by_organizationId_and_companyId_and_environment", (q) =>
          q
            .eq("organizationId", f.scope.organizationId)
            .eq("companyId", f.scope.companyId)
            .eq("environment", "sandbox"),
        )
        .order("desc")
        .take(10);
      const rows = [];
      for (const batch of batches)
        rows.push(
          path === "states"
            ? await importStates(ctx, batch)
            : (await importSummary(ctx, batch, false)).files.map(({ state, code }) => ({
                state,
                code,
              })),
        );
      return rows;
    });
  const before = await measure("summary"),
    after = await measure("states");
  expect(after).toEqual(before);
  expect(after.flat()).toHaveLength(200);
  expect(new Set(after.flat().map((row) => row.state))).toEqual(
    new Set(["succeeded", "running", "failed", "reserved"]),
  );
  const owner = await person(f.t, f.scope.organizationId, "owner");
  const scope = {
    organizationId: f.scope.organizationId,
    companyId: f.scope.companyId,
    environment: "sandbox" as const,
  };
  expect((await owner.query(api.imports.recent, scope)).map((row) => row.files)).toEqual(after);
  const operator = await person(f.t, f.scope.organizationId, "operator");
  await expect(operator.query(api.imports.recent, scope)).rejects.toThrow("NOT_FOUND");
  const other = await f.t.mutation(internal.testing.operationProof.prepare, {
    keyHash: "other-recent-abrasf",
    suffix: "other-recent-abrasf",
  });
  const outsider = await person(f.t, other.organizationId, "owner");
  await expect(outsider.query(api.imports.recent, scope)).rejects.toThrow("ACCESS_DENIED");
  expect(
    await outsider.query(api.imports.recent, {
      organizationId: other.organizationId,
      companyId: other.companyId,
      environment: "sandbox",
    }),
  ).toEqual([]);
});
