import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { documentsFixture } from "../../tests/helpers/documents";
import { writeContent } from "../../tests/helpers/document-footprint";
import { platformTest } from "../../tests/helpers/platform";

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
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

/** The platform with the Node readers counted: each call is recorded, then runs as the real one. */
async function counted() {
  const calls: string[] = [];
  const node = await import("./documentContentNode");
  const t = platformTest({
    "../../platform/convex/documentContentNode.ts": async () => ({
      ...node,
      restRead: internalAction({
        args: {
          keyHash: v.string(),
          environment: v.string(),
          company: v.string(),
          path: v.string(),
          search: v.string(),
        },
        returns: v.string(),
        handler: async (ctx, args): Promise<string> => {
          calls.push(`restRead ${args.path}`);
          return node.readSelected(
            () => ctx.runQuery(internal.documentRest.dispatch, args),
            ctx.storage,
          );
        },
      }),
      importRead: internalAction({
        args: { keyHash: v.string(), environment: v.string(), path: v.string() },
        returns: v.string(),
        handler: async (ctx, args): Promise<string> => {
          calls.push(`importRead ${args.path}`);
          return node.readSelected(
            () => ctx.runQuery(internal.importRest.read, args),
            ctx.storage,
            node.importConfirms(args.path),
          );
        },
      }),
    }),
  });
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
  return { f, calls, reads, version };
}

it("conteúdo inline responde da query, sem a action Node; o mesmo conteúdo em blob passa por ela e responde igual", async () => {
  const { f, calls, reads, version } = await counted();
  expect((await version())?.contentStorageId).toBeUndefined();
  expect((await version())?.result).toBeDefined();
  calls.length = 0;
  const inline = await reads();
  expect(calls).toEqual([]);

  // B4 writes the blob and B8 clears the inline copy: from now on only the Node reader has it.
  await writeContent(f.t);
  expect((await version())?.contentStorageId).toBeDefined();
  expect((await version())?.result).toBeUndefined();
  calls.length = 0;
  const blob = await reads();
  expect(blob).toEqual(inline);
  expect(calls.map((call) => call.split(" ")[0])).toEqual([
    "restRead", // detail
    "restRead", // json
    "restRead", // items
    "restRead", // versions
    "importRead", // summary
    "importRead", // history
  ]);
});
