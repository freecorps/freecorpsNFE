import { internal } from "./_generated/api";
import { requirePlatformEnvironment } from "./environment";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { selectedPlan } from "./lib/documentContentPlan";
import { jsonRoute, observedAction, readLimited } from "./lib/externalHttp";
import { retryImportAdmission } from "./lib/importAdmission";
import { IMPORT_MIME, MAX_IMPORT_BYTES } from "./lib/importValues";
import { deny } from "./lib/organizationAccess";
import { publicError } from "./lib/publicErrors";

// The HTTP side of the import, apart from its mutations (`importRest.ts`, `importUpload.ts`): the
// transport validates against the zod contract, and a Convex function evaluates again, on every
// call, all its file imports. Together, each mutation of an upload built the REST schemas (#947).
export const importRoute = jsonRoute(
  { notFound: "Importação ou arquivo não encontrado." },
  async (input) => {
    if (input.url.search) return deny("INVALID_REQUEST");
    if (!input.route) return deny("NOT_FOUND", { reason: "UNKNOWN_ROUTE" });
    const dispatchArgs = {
      keyHash: input.keyHash,
      environment: input.environment,
      path: input.url.pathname,
      method: input.request.method,
      key: input.idempotencyKey,
      body: JSON.stringify(input.body),
    };
    if (input.request.method === "GET") {
      const body: unknown = input.body;
      if (body && (typeof body !== "object" || Array.isArray(body) || Object.keys(body).length))
        return deny("INVALID_REQUEST");
      const readArgs = {
        keyHash: input.keyHash,
        environment: input.environment,
        path: input.url.pathname,
      };
      // Inline content comes rendered from the query; only a blob needs the Node reader (#640).
      let data = await input.ctx.runQuery(internal.importRest.read, readArgs);
      if (selectedPlan(data))
        data = await input.ctx.runAction(internal.documentContentNode.importRead, readArgs);
      return { data: JSON.parse(data) as unknown };
    }
    const dispatch = () => input.ctx.runMutation(internal.importRest.dispatch, dispatchArgs);
    const data =
      input.route.name === "reserveImport"
        ? await retryImportAdmission(dispatch)
        : await dispatch();
    return { data: JSON.parse(data) as unknown };
  },
);

// freecorps-access: ticket — o token de upload é conferido por importUpload.inspect
export const uploadRoute = observedAction(async (ctx, request) => {
  const requestId = request.headers.get("X-Request-Id")!;
  const origin = request.headers.get("Origin");
  const headers = new Headers({
    "Cache-Control": "no-store",
    Vary: "Origin",
    "X-Request-Id": requestId,
  });
  if (origin === requirePlatformEnvironment().siteUrl) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Content-Type, X-Upload-Token");
  }
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  let storageId: import("./_generated/dataModel").Id<"_storage"> | undefined;
  let attached = false;
  try {
    const token = request.headers.get("X-Upload-Token") ?? "";
    if (token.length !== 72) return deny("UPLOAD_EXPIRED");
    const tokenHash = await hashApiKey(token);
    const file = await ctx.runMutation(internal.importUpload.inspect, { tokenHash });
    const bytes = await readLimited(request, MAX_IMPORT_BYTES);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const sha256 = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    if (bytes.length !== file.size || sha256 !== file.sha256) return deny("INVALID_FILE");
    storageId = await ctx.storage.store(new Blob([bytes], { type: IMPORT_MIME }));
    await ctx.runMutation(internal.importUpload.attach, { tokenHash, storageId, requestId });
    attached = true;
    return Response.json({ data: { uploaded: true }, requestId }, { status: 200, headers });
  } catch (error) {
    const result = publicError(error, "Arquivo não encontrado.");
    return Response.json({ error: result.error, requestId }, { status: result.status, headers });
  } finally {
    if (storageId && !attached) await ctx.storage.delete(storageId);
  }
}, "importUpload");
