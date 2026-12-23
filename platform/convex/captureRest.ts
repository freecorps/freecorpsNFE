import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { jsonRoute } from "./lib/externalHttp";
import { authenticateKey } from "./lib/operationAccess";
import { captureAccess, captureView, scopedStream } from "./lib/captureCore";
import { startCapture, controlCapture, reserveKeyRecovery } from "./captures";
import { deny } from "./lib/organizationAccess";
import { captureService, type CaptureService } from "./lib/captureValues";
export const dispatch = internalMutation({
  args: {
    keyHash: v.string(),
    environment: v.string(),
    companyId: v.string(),
    action: v.optional(
      v.union(v.literal("activate"), v.literal("sync"), v.literal("pause"), v.literal("resume")),
    ),
    expectedVersion: v.optional(v.number()),
    /** The CT-e (#542) or the NFS-e (ADR 0018); absent, the NF-e. */
    service: v.optional(captureService),
  },
  returns: v.string(),
  handler: async (ctx, args) => {
    const key = await authenticateKey(ctx, args.keyHash);
    if (key.environment !== args.environment) return deny("ENVIRONMENT_DENIED");
    const companyId = ctx.db.normalizeId("companies", args.companyId);
    if (!companyId) return deny("NOT_FOUND");
    const scope = {
      organizationId: key.organizationId,
      projectId: key.projectId,
      companyId,
      environment: key.environment,
    };
    await captureAccess(ctx, scope, !!args.action, args.keyHash, args.service);
    if (args.action === "activate")
      return JSON.stringify(await startCapture(ctx, scope, args.keyHash, undefined, args.service));
    if (args.action) {
      if (!Number.isSafeInteger(args.expectedVersion)) return deny("INVALID_REQUEST");
      return JSON.stringify(
        await controlCapture(
          ctx,
          scope,
          args.action,
          args.expectedVersion!,
          args.keyHash,
          args.service,
        ),
      );
    }
    const stream = await scopedStream(ctx, scope, args.service);
    return JSON.stringify(stream ? await captureView(ctx, stream) : null);
  },
});
/** `GET` and `POST` of a connection; the path names the service (#542). */
const connectionRoute = (service: CaptureService) =>
  jsonRoute({ notFound: "Conexão não encontrada." }, async (input) => {
    if (!input.route) return deny("NOT_FOUND", { reason: "UNKNOWN_ROUTE" });
    const body = input.route.value.body as {
      companyId: string;
      action: "activate" | "sync" | "pause" | "resume";
      expectedVersion?: number;
    };
    const post = input.request.method === "POST";
    const data: string = await input.ctx.runMutation(internal.captureRest.dispatch, {
      keyHash: input.keyHash,
      environment: input.environment,
      companyId: post ? body.companyId : (input.url.searchParams.get("companyId") ?? ""),
      ...(post ? { action: body.action, expectedVersion: body.expectedVersion } : {}),
      ...(service === "nfe-distribution" ? {} : { service }),
    });
    return { data: JSON.parse(data) as unknown };
  });
export const route = connectionRoute("nfe-distribution");
export const cteRoute = connectionRoute("cte-distribution");
export const nfseRoute = connectionRoute("nfse-distribution");
/** `POST /v1/connections/nfe/recover` (#548): a key recovery of the key's project's stream. */
export const recover = internalMutation({
  args: {
    keyHash: v.string(),
    environment: v.string(),
    companyId: v.string(),
    accessKey: v.string(),
    key: v.string(),
  },
  returns: v.object({ operationId: v.id("operations"), reused: v.boolean() }),
  handler: async (ctx, args) => {
    const key = await authenticateKey(ctx, args.keyHash);
    if (key.environment !== args.environment) return deny("ENVIRONMENT_DENIED");
    const companyId = ctx.db.normalizeId("companies", args.companyId);
    if (!companyId) return deny("NOT_FOUND");
    return reserveKeyRecovery(
      ctx,
      {
        organizationId: key.organizationId,
        projectId: key.projectId,
        companyId,
        environment: key.environment,
      },
      args.accessKey,
      args.key,
      args.keyHash,
    );
  },
});
export const recoverRoute = jsonRoute({ notFound: "Conexão não encontrada." }, async (input) => {
  if (!input.route) return deny("NOT_FOUND", { reason: "UNKNOWN_ROUTE" });
  const body = input.route.value.body as { companyId: string; accessKey: string };
  const data = await input.ctx.runMutation(internal.captureRest.recover, {
    keyHash: input.keyHash,
    environment: input.environment,
    companyId: body.companyId,
    accessKey: body.accessKey,
    key: input.idempotencyKey,
  });
  return { data };
});
