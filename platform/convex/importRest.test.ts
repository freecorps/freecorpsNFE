import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { importConfirms, readSelected, sameNeeds } from "./documentContentNode";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { nfeWithItems, writeContent } from "../../tests/helpers/document-footprint";
import { platformTest, usePlatformEnvironment } from "../../tests/helpers/platform";

/**
 * #650: `GET /v1/imports/{id}` is the route that follows a batch while its files are processed.
 * The reader selects, reads each blob and selects again; here every blob read lets one more file
 * of the batch finish, so no two selections of the batch are ever the same.
 */
const between = vi.hoisted(() => ({ step: null as null | (() => Promise<void>) }));
vi.mock("./lib/documentContentRead", async (original) => {
  const module = await original<typeof import("./lib/documentContentRead")>();
  return {
    ...module,
    readStoredContent: async (...args: Parameters<typeof module.readStoredContent>) => {
      const content = await module.readStoredContent(...args);
      await between.step?.();
      return content;
    },
  };
});

usePlatformEnvironment({
  siteUrl: "http://localhost:5191",
  convexSiteUrl: "http://127.0.0.1:3241",
  secret: "synthetic-import-rest",
});

const secret = `fnfe_${"c".repeat(43)}`;
const FILES = 5;

async function setup() {
  const t = platformTest();
  const scope = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash: await hashApiKey(secret),
    suffix: "import-rest",
  });
  await t.run(async (ctx) => {
    await ctx.db.patch("companies", scope.companyId, { cnpj: "11222333000181" });
    await ctx.db.patch("apiKeys", scope.keyId, { expiresAt: Date.UTC(2100, 0, 1) });
  });
  let key = 0;
  const request = (path: string, method = "GET", body?: unknown) =>
    t.fetch(path, {
      method,
      headers: {
        Authorization: `Bearer ${secret}`,
        "X-Environment": "sandbox",
        ...(method === "POST"
          ? { "Content-Type": "application/json", "Idempotency-Key": `import-rest-${key++}` }
          : {}),
      },
      ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
    });
  const call = async (path: string, body?: unknown) => {
    const response = await request(path, "POST", body);
    if (response.status !== 200) throw new Error(`${path}: ${response.status}`);
    return (await response.json()).data;
  };
  const xmls = Array.from({ length: FILES }, (_, index) => nfeWithItems(index + 1).full);
  const batch = await call("/v1/imports", {
    companyId: scope.companyId,
    files: xmls.map((data, index) => ({
      name: `nota-${index}.xml`,
      size: data.length,
      sha256: createHash("sha256").update(data).digest("hex"),
    })),
  });
  const operations: Id<"operations">[] = [];
  for (const [index, data] of xmls.entries()) {
    const file = `/v1/imports/${batch.importId}/files/${batch.fileIds[index]}`;
    const { token } = await call(`${file}/upload`);
    const uploaded = await t.fetch("/v1/import-upload", {
      method: "POST",
      headers: { "X-Upload-Token": token },
      body: new Uint8Array(data),
    });
    if (uploaded.status !== 200) throw new Error(`upload: ${uploaded.status}`);
    operations.push((await call(`${file}/confirm`)).operationId);
  }
  const process = (operationId: Id<"operations">) =>
    t.action(internal.operationWorker.run, { operationId, generation: 1 });
  return { t, batch, operations, request, process };
}

const states = (body: { data: { files: Array<{ state: string }> } }) =>
  body.data.files.map((file) => file.state);

it("acompanha o lote durante o processamento sem 503 e responde um retrato persistido", async () => {
  const f = await setup();
  // The first file has its version and blob; the others are still queued.
  await f.process(f.operations[0]!);
  await writeContent(f.t);
  const queued = f.operations.slice(1);
  const before = states(await (await f.request(`/v1/imports/${f.batch.importId}`)).json());
  expect(before[0]).not.toBe(before[1]);

  between.step = async () => {
    const next = queued.shift();
    if (next) await f.process(next);
  };
  try {
    const response = await f.request(`/v1/imports/${f.batch.importId}`);
    expect(response.status).toBe(200);
    const during = states(await response.json());
    // The answer is the batch as one selection saw it, not a mix: the file that finished
    // between the selections still shows as queued.
    expect(during).toEqual(before);
    expect(queued.length).toBeLessThan(FILES - 1);
  } finally {
    between.step = null;
  }
  const after = states(await (await f.request(`/v1/imports/${f.batch.importId}`)).json());
  expect(after).not.toEqual(before);
});

it("chave revogada ou concessão retirada entre as seleções recusa em vez de responder o retrato", async () => {
  for (const withdraw of ["key", "grant"] as const) {
    const f = await setup();
    await f.process(f.operations[0]!);
    await writeContent(f.t);
    between.step = async () => {
      between.step = null;
      await f.process(f.operations[1]!);
      await f.t.run(async (ctx) => {
        if (withdraw === "key")
          for (const key of await ctx.db.query("apiKeys").collect())
            await ctx.db.patch("apiKeys", key._id, { revokedAt: Date.now() });
        else
          for (const grant of await ctx.db.query("projectCompanies").collect())
            await ctx.db.delete("projectCompanies", grant._id);
      });
    };
    try {
      const response = await f.request(`/v1/imports/${f.batch.importId}`);
      expect(response.status, withdraw).toBeGreaterThanOrEqual(400);
      expect(response.status, withdraw).toBeLessThan(500);
      expect(JSON.stringify(await response.json())).not.toContain('"files"');
    } finally {
      between.step = null;
    }
  }
});

describe("sameNeeds", () => {
  const plan = (needs: Array<[string, string]>, state: string) =>
    JSON.stringify({
      $plan: {
        renderer: "importSummary",
        data: { state },
        needs: needs.map(([key, sha]) => ({
          key,
          want: { result: true },
          blob: { storageId: `s-${sha}`, sha256: sha },
        })),
      },
    });
  it("confirma com dados e versões novas, e recusa quando uma versão lida mudou", () => {
    const first = plan([["f0", "a"]], "processing");
    expect(
      sameNeeds(
        first,
        plan(
          [
            ["f0", "a"],
            ["f1", "b"],
          ],
          "done",
        ),
      ),
    ).toBe(true);
    expect(sameNeeds(first, plan([["f0", "c"]], "processing"))).toBe(false);
    expect(sameNeeds(first, plan([["f1", "a"]], "processing"))).toBe(false);
    expect(sameNeeds('{"a":1}', '{"a":2}')).toBe(false);
  });
  it("desiste quando a versão lida continua mudando entre as seleções", async () => {
    let calls = 0;
    const select = async () =>
      JSON.stringify({
        $plan: {
          renderer: "history",
          data: [],
          needs: [{ key: "v0", want: { result: true }, inline: { result: `{"x":${calls++}}` } }],
        },
      });
    await expect(readSelected(select, { get: async () => null }, sameNeeds)).rejects.toThrow();
    expect(calls).toBe(4);
  });
});

it("só o resumo do lote aceita o retrato; o histórico de um arquivo exige a mesma seleção", () => {
  expect(importConfirms("/v1/imports/i1")).toBe(sameNeeds);
  expect(importConfirms("/v1/imports/i1/files/f1/history")).toBeUndefined();
});
