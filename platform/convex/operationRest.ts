import { jsonRoute } from "./lib/externalHttp";
import { v } from "convex/values";
import { internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { authenticateKey, keyAccess } from "./lib/operationAccess";
import { deny } from "./lib/organizationAccess";
import { summary } from "./lib/operationCore";
import { controlOperation, controlKind } from "./operations";
import { operationSummary } from "./lib/operationValues";
import { currentRow } from "./lib/coldArchiveCurrent";

/**
 * The operation a key reaches, or the public refusal: the header is the key's environment, then
 * same organization and project, a current grant of its company, the key's environment and the
 * scope of the operation's task.
 */
async function reachable(
  ctx: QueryCtx,
  args: { keyHash: string; environment: string; id: string },
) {
  const { organizationId, environment } = await authenticateKey(ctx, args.keyHash);
  // Before the lookup: a wrong header would otherwise hear about the ID or the scope (#1329).
  if (args.environment !== environment) return deny("ENVIRONMENT_DENIED");
  // An ID of before a rehydration resolves through the key organization's map (ADR 0009, §6).
  const op = await currentRow(ctx, organizationId, "operations", args.id);
  if (!op) return deny("NOT_FOUND");
  // Refuses an operation of the other environment too.
  return { op, key: await keyAccess(ctx, args.keyHash, op) };
}
const target = { keyHash: v.string(), environment: v.string(), id: v.string() };
/**
 * `GET /v1/operations/{id}`, the integrators' polling route, reads without writing (#568). The
 * key's expiry was checked against the clock at admission (`observedAction`).
 */
export const read = internalQuery({
  args: target,
  returns: operationSummary,
  handler: async (ctx, args) => summary((await reachable(ctx, args)).op),
});
/** `pause` and `retry`, under the same checks as the read, then the generation the caller saw. */
export const control = internalMutation({
  args: { ...target, action: controlKind, expectedGeneration: v.optional(v.number()) },
  returns: operationSummary,
  handler: async (ctx, args) => {
    const { op, key } = await reachable(ctx, args);
    if (!Number.isSafeInteger(args.expectedGeneration)) deny("INVALID_REQUEST");
    await controlOperation(ctx, op, args.action, args.expectedGeneration!, `key:${key._id}`);
    return summary((await ctx.db.get("operations", op._id))!);
  },
});
export const route = jsonRoute({ notFound: "Operação não encontrada." }, async (input) => {
  const action =
    input.route?.name === "pauseOperation"
      ? "pause"
      : input.route?.name === "retryOperation"
        ? "retry"
        : undefined;
  if (!input.route) return deny("NOT_FOUND", { reason: "UNKNOWN_ROUTE" });
  if (input.url.search) return deny("NOT_FOUND");
  const { path, body } = input.route.value as {
    path: { operationId: string };
    body: { expectedGeneration?: number };
  };
  const target = {
    keyHash: input.keyHash,
    environment: input.environment,
    id: path.operationId,
  };
  const data = action
    ? await input.ctx.runMutation(internal.operationRest.control, {
        ...target,
        action,
        expectedGeneration: body.expectedGeneration,
      })
    : await input.ctx.runQuery(internal.operationRest.read, target);
  return { data };
});
