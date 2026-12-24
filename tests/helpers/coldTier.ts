import { createHash } from "node:crypto";
import { afterEach, beforeEach, vi } from "vite-plus/test";
import { internal } from "../../platform/convex/_generated/api";
import type { Id } from "../../platform/convex/_generated/dataModel";
import { keyLockedUntil } from "../../platform/convex/coldTier";
import {
  insertFiscal,
  trackDatabaseRecord,
  trackStoredFile,
} from "../../platform/convex/lib/capacityCore";
import { importAll, nfeWithItems } from "./document-footprint";
import type { platformTest } from "./platform";

/**
 * The cold tier of ADR 0010 (phase C1) in convex-test: an in-memory bucket behind `fetch` and a
 * note imported through the real pipeline, with its content blob verified and its inline copy
 * cleared, as after B7/B8. Shared by `coldTier.test.ts` and the passage's benchmark.
 */
export const COLD_ENDPOINT = "https://cold.r2.test";
export const COLD_BUCKET = "fnfe-cold-test";
export const MONTH = 31 * 86_400_000;
export const COLD_SECRET = `fnfe_${"b".repeat(43)}`;
export const XML = nfeWithItems(5).full;
/** Whether the bucket's lock still keeps `key` (`coldTier.keyLockedUntil`). */
const locked = (key: string) => keyLockedUntil(key) > Date.now();

/**
 * What a test may do on one bucket call before it is answered: `n` counts the calls of that
 * method from the start of the test. A `Response` answers in place of the bucket.
 */
type BucketHook = (call: {
  method: string;
  key: string;
  n: number;
  /** The bytes a PUT carries. */
  body?: Uint8Array;
  signal?: AbortSignal | null;
}) => Promise<Response | void> | Response | void;

/**
 * An in-memory S3 bucket behind `fetch`: checks the signed payload hash, as R2 does. Installed
 * by `enableColdTier`, after the import, whose helper restores every mock. `stepInto` steps into
 * the calls; it is cleared before each test.
 */
export function useBucket() {
  const objects = new Map<string, Uint8Array>();
  const calls: string[] = [];
  const counts = new Map<string, number>();
  const state: { hook: BucketHook | null } = { hook: null };
  const real = globalThis.fetch;
  beforeEach(() => {
    objects.clear();
    calls.length = 0;
    counts.clear();
    state.hook = null;
  });
  afterEach(() => vi.restoreAllMocks());
  const install = () => {
    if (vi.isMockFunction(globalThis.fetch)) return;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(typeof input === "string" ? input : (input as Request).url);
      if (url.origin !== COLD_ENDPOINT) return real(input, init);
      const key = url.pathname.slice(`/${COLD_BUCKET}/`.length);
      const headers = new Headers(init?.headers);
      const method = init?.method ?? "GET";
      calls.push(`${method} ${key}`);
      if (!headers.get("authorization")?.startsWith("AWS4-HMAC-SHA256 Credential=test-key/"))
        return new Response(null, { status: 403 });
      const n = (counts.get(method) ?? 0) + 1;
      counts.set(method, n);
      const answered = await state.hook?.({
        method,
        key,
        n,
        signal: init?.signal,
        ...(method === "PUT" ? { body: new Uint8Array(init!.body as ArrayBuffer) } : {}),
      });
      if (answered) return answered;
      // As the bucket's lock rules: a Production key stays until the end of its guard year, so
      // overwriting or deleting an object there is refused.
      if ((method === "PUT" || method === "DELETE") && objects.has(key) && locked(key))
        return new Response(null, { status: 409 });
      if (method === "PUT") {
        const body = new Uint8Array(init!.body as ArrayBuffer);
        const hash = createHash("sha256").update(body).digest("hex");
        if (hash !== headers.get("x-amz-content-sha256"))
          return new Response(null, { status: 400 });
        objects.set(key, body);
        return new Response(null, { status: 200 });
      }
      if (method === "DELETE") {
        objects.delete(key);
        return new Response(null, { status: 204 });
      }
      const object = objects.get(key);
      return object
        ? new Response(object as Uint8Array<ArrayBuffer>, { status: 200 })
        : new Response(null, { status: 404 });
    });
  };
  return {
    objects,
    calls,
    install,
    /** Steps into the bucket's next calls (`BucketHook`); null answers as the bucket. */
    stepInto(hook: BucketHook | null) {
      state.hook = hook;
    },
  };
}
export type Bucket = ReturnType<typeof useBucket>;

/** Turns the passage on, with the bucket installed and every guard year locked. */
export function enableColdTier(bucket: Bucket) {
  bucket.install();
  vi.stubEnv("FNFE_COLD_TIER", "enabled");
  vi.stubEnv("FNFE_COLD_R2_ENDPOINT", COLD_ENDPOINT);
  vi.stubEnv("FNFE_COLD_R2_BUCKET", COLD_BUCKET);
  vi.stubEnv("FNFE_COLD_R2_ACCESS_KEY_ID", "test-key");
  vi.stubEnv("FNFE_COLD_R2_SECRET_ACCESS_KEY", "test-secret");
  vi.stubEnv("FNFE_COLD_LOCKED_THROUGH", "2100");
}

/**
 * One imported note, its company and the helpers to sweep it and read it back. `modules`
 * overrides platform modules, as `platformTest` takes them.
 */
export async function coldTierSetup({
  modules = {},
}: { modules?: Parameters<typeof platformTest>[0] } = {}) {
  // `cleanup`: the writer verifies the blob and clears the inline copy, as after B7/B8.
  const imported = await importAll([XML], { contentBlobs: true, cleanup: true, modules });
  const { t } = imported;
  const { company, doc } = await t.run(async (ctx) => {
    const scopes = ["documents:import", "documents:read"] as const;
    for (const key of await ctx.db.query("apiKeys").collect())
      await ctx.db.patch("apiKeys", key._id, { scopes: [...scopes] });
    for (const grant of await ctx.db.query("projectCompanies").collect())
      await ctx.db.patch("projectCompanies", grant._id, { scopes: [...scopes] });
    return {
      company: (await ctx.db.query("companies").first())!,
      doc: (await ctx.db.query("fiscalDocuments").first())!,
    };
  });
  const get = async (path: string, query: Record<string, string> = {}) => {
    const search = new URLSearchParams({ companyId: company._id, ...query });
    const response = await t.fetch(`${path}?${search}`, {
      headers: { Authorization: `Bearer ${COLD_SECRET}`, "X-Environment": "sandbox" },
    });
    return { status: response.status, body: await response.json() };
  };
  const versions = () =>
    t.run((ctx) =>
      ctx.db
        .query("documentVersions")
        .withIndex("by_documentId", (q) => q.eq("documentId", doc._id))
        .collect(),
    );
  const note = () => t.run(async (ctx) => (await ctx.db.get("fiscalDocuments", doc._id))!);
  /** One sweep, as the scheduler runs it: start, steps and moves, then the hot file's grace. */
  const sweep = async (months: number) => {
    vi.setSystemTime(doc.createdAt + months * MONTH);
    const started = await t.mutation(internal.coldTier.start, {});
    // Steps, moves and the hot file's grace, well short of the next day's sweep.
    for (let n = 0; n < 30; n++) {
      vi.advanceTimersByTime(5 * 60_000);
      await t.finishInProgressScheduledFunctions();
    }
    return started;
  };
  const sweepRow = () => t.run((ctx) => ctx.db.query("coldTierSweeps").first());
  /** The note's XML original (ADR 0010, decision 8): one imported file, one artifact. */
  const artifact = () =>
    t.run(
      async (ctx) =>
        (await ctx.db
          .query("documentArtifacts")
          .withIndex("by_documentId", (q) => q.eq("documentId", doc._id))
          .unique())!,
    );
  const request = (
    path: string,
    init: { method?: string; headers?: Record<string, string>; body?: string } = {},
  ) =>
    t.fetch(path, {
      ...init,
      headers: {
        Authorization: `Bearer ${COLD_SECRET}`,
        "X-Environment": "sandbox",
        ...init.headers,
      },
    });
  const originalPath = async () =>
    `/v1/document-artifacts/${(await artifact())._id}/original?companyId=${company._id}`;
  /**
   * Gives the note `count` more published versions, each with its own hot blob (a copy of the
   * published version's, so it decodes to the same content) tracked in the capacity inventory, as
   * a note reprocessed `count` times would have. With `ownOriginals`, each new version reads its
   * own XML original (a copy of the note's, with its own hot file), so the note has one original
   * per version, each one the note takes. Returns the ids of the new versions.
   */
  const addVersions = (count: number, { ownOriginals = false } = {}) =>
    t.run(async (ctx) => {
      const published = (await ctx.db.get("documentVersions", doc.publishedVersionId!))!;
      const blob = (await ctx.storage.get(published.contentStorageId!))!;
      const source = (await ctx.db.get("documentArtifacts", published.artifactId))!;
      const raw = (await ctx.storage.get(source.storageId!))!;
      const ids: Id<"documentVersions">[] = [];
      for (let n = 0; n < count; n++) {
        const storageId = await ctx.storage.store(blob);
        await trackStoredFile(ctx, doc.organizationId, storageId);
        let artifactId = published.artifactId;
        if (ownOriginals) {
          const { _id, _creationTime, fileId: _file, ...copy } = source;
          const original = await ctx.storage.store(raw);
          await trackStoredFile(ctx, doc.organizationId, original);
          artifactId = await ctx.db.insert("documentArtifacts", { ...copy, storageId: original });
          const row = (await ctx.db.get("documentArtifacts", artifactId))!;
          await trackDatabaseRecord(
            ctx,
            doc.organizationId,
            "documentArtifacts",
            artifactId,
            row,
            false,
          );
        }
        const { _id, _creationTime, ...fields } = published;
        ids.push(
          await insertFiscal(
            ctx,
            "documentVersions",
            { ...fields, artifactId, contentStorageId: storageId },
            false,
          ),
        );
      }
      return ids;
    });
  return {
    ...imported,
    company,
    doc,
    get,
    versions,
    note,
    sweep,
    sweepRow,
    artifact,
    request,
    originalPath,
    addVersions,
  };
}
export type ColdTierFixture = Awaited<ReturnType<typeof coldTierSetup>>;
