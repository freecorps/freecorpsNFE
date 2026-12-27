import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import http from "./http";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { HANDED_SELECTION_CHARS, handedSelection } from "./lib/documentContentPlan";
import { documentsFixture } from "../../tests/helpers/documents";
import { writeContent } from "../../tests/helpers/document-footprint";
import { platformTest } from "../../tests/helpers/platform";
import { fixture as xmlFixture } from "../../tests/helpers/nfe-corpus";
import { cursorAnswers, EXPECTED_CURSOR_ANSWERS } from "../../tests/helpers/pageCursors";

/** The REST detail reads go through the Node reader only when a version's content is a blob (#640). */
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
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

/**
 * The platform with the selections and the Node readers counted, in order. `between.step` runs
 * once, after the route selected and before the Node reader reads the blob.
 */
type Handler = { _handler: (...args: never[]) => Promise<string> };
async function counted() {
  const calls: string[] = [];
  const between: { step: null | (() => Promise<unknown>) } = { step: null };
  const watch = (name: string, fn: unknown) => {
    const real = (fn as Handler)._handler;
    vi.spyOn(fn as Handler, "_handler").mockImplementation(async (...args) => {
      calls.push(name);
      const step = name.endsWith("Read") ? between.step : null;
      if (step) between.step = null;
      await step?.();
      return real(...args);
    });
  };
  const node = await import("./documentContentNode");
  watch("select", (await import("./documentRest")).dispatch);
  watch("select", (await import("./importRest")).read);
  watch("restRead", node.restRead);
  watch("importRead", node.importRead);
  const t = platformTest();
  const f = await documentsFixture(t);
  const { batch, file } = await f.importXml();
  const documentId = file.documentId!;
  const paths = {
    detail: `/v1/documents/${documentId}`,
    json: `/v1/documents/${documentId}/json`,
    items: `/v1/documents/${documentId}/items`,
    versions: `/v1/documents/${documentId}/versions`,
    events: `/v1/documents/${documentId}/events`,
  };
  const reads = async () => {
    const out: Record<string, unknown> = {};
    for (const [name, path] of Object.entries(paths)) {
      const response = await f.get(path, name === "items" ? `&versionId=${file.versionId}` : "");
      expect([name, response.status]).toEqual([name, 200]);
      out[name] = (await response.json()).data;
    }
    for (const [name, path] of Object.entries({
      summary: `/v1/imports/${batch.importId}`,
      history: `/v1/imports/${batch.importId}/files/${batch.fileIds[0]}/history`,
    })) {
      const response = await f.request(path, "GET");
      expect([name, response.status]).toEqual([name, 200]);
      out[name] = (await response.json()).data;
    }
    return out;
  };
  const version = () =>
    f.t.run((ctx) => ctx.db.get("documentVersions", file.versionId as Id<"documentVersions">));
  return { f, calls, between, file, reads, version };
}

it("conteúdo inline responde da query, sem a action Node; o mesmo conteúdo em blob passa por ela e responde igual", async () => {
  const { f, calls, reads, version } = await counted();
  expect((await version())?.contentStorageId).toBeUndefined();
  expect((await version())?.result).toBeDefined();
  calls.length = 0;
  const inline = await reads();
  expect(calls).toEqual(Array(7).fill("select"));

  // B4 writes the blob and B8 clears the inline copy: from now on only the Node reader has it.
  await writeContent(f.t);
  expect((await version())?.contentStorageId).toBeDefined();
  expect((await version())?.result).toBeUndefined();
  calls.length = 0;
  const blob = await reads();
  expect(blob).toEqual(inline);
  // The route's selection and the one that confirms it after the read, no third one (#1018).
  const blobRead = (reader: string) => ["select", reader, "select"];
  expect(calls).toEqual([
    ...blobRead("restRead"), // detail
    ...blobRead("restRead"), // json
    ...blobRead("restRead"), // items
    ...blobRead("restRead"), // versions
    "select", // events: none, so no blob
    ...blobRead("importRead"), // summary
    ...blobRead("importRead"), // history
  ]);
});

it("chave revogada ou concessão retirada depois da seleção da rota recusa, sem o conteúdo", async () => {
  const { f, between, file } = await counted();
  await writeContent(f.t);
  const path = `/v1/documents/${file.documentId}`;
  expect((await f.get(path)).status).toBe(200);
  between.step = () =>
    f.t.run(async (ctx) => {
      for (const grant of await ctx.db.query("projectCompanies").collect())
        await ctx.db.patch("projectCompanies", grant._id, { scopes: ["companies:read"] });
    });
  const ungranted = await f.get(path);
  expect(ungranted.status).toBe(404);
  expect(await ungranted.json()).not.toHaveProperty("data");
  await f.t.run(async (ctx) => {
    for (const grant of await ctx.db.query("projectCompanies").collect())
      await ctx.db.patch("projectCompanies", grant._id, { scopes: ["documents:read"] });
  });
  between.step = () =>
    f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { revokedAt: Date.now() }));
  const revoked = await f.get(path);
  expect(revoked.status).toBe(401);
  expect(await revoked.json()).not.toHaveProperty("data");
});

it("versão publicada depois da seleção da rota responde no lugar da selecionada", async () => {
  const { f, between, file } = await counted();
  await writeContent(f.t);
  const path = `/v1/documents/${file.documentId}`;
  between.step = async () => {
    vi.setSystemTime(Date.now() + 60_000);
    const response = await f.request(
      `${path}/reprocess?companyId=${f.scope.companyId}`,
      "POST",
      {},
      "between",
    );
    const { operationId } = (await response.json()).data;
    await f.t.action(internal.operationWorker.run, { operationId, generation: 1 });
    await f.rebuild(file.documentId!);
  };
  const during = (await (await f.get(path)).json()).data;
  expect(during.version.id).not.toBe(file.versionId);
  expect(during).toEqual((await (await f.get(path)).json()).data);
});

it("a seleção entregue à action não prova acesso: só sai o que a chave seleciona", async () => {
  const { f, file, version } = await counted();
  await writeContent(f.t);
  const args = {
    keyHash: f.keyHash,
    environment: "sandbox",
    company: f.scope.companyId as string,
    path: `/v1/documents/${file.documentId}`,
    search: `?companyId=${f.scope.companyId}`,
  };
  const read = (extra: object) =>
    f.t.action(internal.documentContentNode.restRead, { ...args, ...extra });
  const honest = await read({});
  const { contentStorageId, contentSha256, contentSize, contentFormat } = (await version())!;
  const forged = JSON.stringify({
    $plan: {
      renderer: "importDetail",
      data: { versionId: "forjada" },
      needs: [
        {
          key: "v",
          want: { result: true },
          blob: { storageId: contentStorageId, contentSha256, contentSize, format: contentFormat },
        },
      ],
    },
  });
  expect(await read({ selected: forged })).toBe(honest);
  await expect(read({ selected: forged, keyHash: "0".repeat(64) })).rejects.toThrow(
    "INVALID_API_KEY",
  );
  const { companyId } = await f.t.run(async (ctx) => {
    const { _id, _creationTime, ...company } = (await ctx.db.get("companies", f.scope.companyId))!;
    return { companyId: await ctx.db.insert("companies", { ...company, cnpj: "11444777000161" }) };
  });
  await expect(read({ selected: forged, company: companyId })).rejects.toThrow("NOT_FOUND");
});

it("seleção grande demais para os argumentos da action não é entregue", () => {
  expect(handedSelection("x".repeat(HANDED_SELECTION_CHARS))).toHaveProperty("selected");
  expect(handedSelection("x".repeat(HANDED_SELECTION_CHARS + 1))).toEqual({});
});

/** A company whose five document lists have a second page: `lists` maps each to its path. */
async function pagedDocuments(t = platformTest()) {
  const f = await documentsFixture(t);
  const event = await f.importXml(xmlFixture("event-110111"));
  await f.importXml(xmlFixture("summary-authorized"));
  await f.importXml(xmlFixture("invoice-authorized"));
  for (const id of ["a", "b"]) await f.importXml(Buffer.from(`<unknown>${id}</unknown>`));
  const documentId = event.file.documentId as Id<"fiscalDocuments">;
  await f.t.run(async (ctx) => {
    // Copies of the rows the lists read: a second listed document entry and a second event.
    const listing = (await ctx.db.query("documentListings").collect()).find(
      (row) => row.documentId === documentId && row.filterKey === "*:*",
    )!;
    const { _id: _listing, _creationTime: _at, ...listed } = listing;
    await ctx.db.insert("documentListings", { ...listed, date: listed.date + 1 });
    const version = (await ctx.db.get("documentVersions", event.version._id))!;
    const { _id: _version, _creationTime: _when, ...published } = version;
    await ctx.db.insert("documentVersions", published);
  });
  const lists = {
    documentos: "/v1/documents",
    versões: `/v1/documents/${documentId}/versions`,
    eventos: `/v1/documents/${documentId}/events`,
    arquivos: `/v1/documents/${documentId}/files`,
    "arquivos sem documento": "/v1/document-artifacts",
  };
  const page = (path: string, cursor: string | null, extra = "") =>
    f.get(path, `&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}${extra}`);
  return { f, lists, page };
}

it("cursor adulterado nas listas de documentos responde 400, e falha interna continua 503 (#1411)", async () => {
  const { f, lists, page } = await pagedDocuments();
  for (const [name, path] of Object.entries(lists))
    expect
      .soft([name, await cursorAnswers(f.t, (cursor) => page(path, cursor))])
      .toEqual([name, EXPECTED_CURSOR_ANSWERS]);
});

it("cursor válido de outra organização, lista ou filtro é recusado nas listas de documentos (#1411)", async () => {
  const mine = await pagedDocuments();
  const other = await pagedDocuments(mine.f.t);
  const next = async (answer: Promise<Response>) =>
    ((await (await answer).json()) as { data: { nextCursor: string } }).data.nextCursor;
  const refused = async (name: string, answer: Promise<Response>) => {
    const response = await answer;
    const code = ((await response.json()) as { error?: { code: string } }).error?.code;
    expect.soft([name, response.status, code]).toEqual([name, 400, "INVALID_CURSOR"]);
  };
  for (const [name, path] of Object.entries(mine.lists)) {
    const foreign = await next(other.page(other.lists[name as keyof typeof other.lists], null));
    expect(foreign).toBeTruthy();
    await refused(`${name}, outra organização`, mine.page(path, foreign));
  }
  const { documentos, versões, eventos } = mine.lists;
  await refused(
    "outro filtro",
    mine.page(documentos, await next(mine.page(documentos, null)), "&source=imported-xml"),
  );
  await refused("versões em eventos", mine.page(eventos, await next(mine.page(versões, null))));
});

it("caminho desconhecido sob um recurso da API responde 404 com UNKNOWN_ROUTE em cada método (#1411)", async () => {
  const f = await documentsFixture();
  const { file } = await f.importXml();
  const answer = async (path: string, method: string) => {
    const response = await f.request(path, method);
    const { error } = (await response.json()) as { error: { code: string; reason?: string } };
    return [response.status, error.code, error.reason];
  };
  const unknown = [404, "NOT_FOUND", "UNKNOWN_ROUTE"];
  expect(await answer(`/v1/documents/${file.documentId}/qualquer`, "POST")).toEqual(unknown);
  // Every resource with a path below it, except the ones another credential opens.
  const resources = http
    .getRoutes()
    .filter(
      ([path, method]) =>
        /^\/v1\/[^/]+\/.*\*$/.test(path) && method !== "OPTIONS" && !path.includes("/stripe/"),
    );
  expect(resources.length).toBeGreaterThan(15);
  for (const [path, method] of resources)
    expect
      .soft([method, path, ...(await answer(path.replace("*", "x/qualquer"), method))])
      .toEqual([method, path, ...unknown]);
});
