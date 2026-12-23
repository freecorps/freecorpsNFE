import { v } from "convex/values";
import { internalMutation, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { requirePlatformEnvironment } from "./environment";
import { buildSha } from "./buildInfo";

/**
 * One read of the database for `/health` (#682): a deployment whose functions answer while its
 * database does not must not look healthy to the monitor. A mutation, not a query: a query's
 * result may come from the cache while the table does not change, and a mutation always runs a
 * transaction at the latest snapshot. It reads at most one row of `validationProbes`, a table
 * without customer data, writes nothing (so it never conflicts with anything) and returns
 * nothing: the anonymous answer says only that the read worked. It has no rate limit on purpose
 * (#1047): counting a call writes to the database, which costs more than this read, and a shared
 * ceiling would let anyone make the monitor see an outage.
 */
export const database = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await ctx.db
      .query("validationProbes")
      .withIndex("by_key", (q) => q.eq("key", "persistence-v1"))
      .first();
    return null;
  },
});

/**
 * The answer of `/health`. The installation profile is the only one that may open the real
 * issuance and capture (ADR 0007, ADR 0013): anonymously it says only that it is up and which
 * revision it serves, and its profile and switches are for whoever holds the deploy key
 * (`operatorSummary:deployment`). Development and validation never open either
 * (`requirePlatformEnvironment` keeps both switches off there), so their anonymous `/health`
 * answers that whole summary on purpose: the validation smoke reads it
 * (`validation.test.ts`), and it has no organization data.
 *
 * Each failure answers `503` with its status alone, never the error: `misconfigured` for an
 * invalid profile, `unavailable` for a database that did not answer the read.
 */
export async function healthResponse(ctx: Pick<ActionCtx, "runQuery" | "runMutation">) {
  const headers = { "Cache-Control": "no-store" };
  let installation;
  try {
    installation = requirePlatformEnvironment().installation;
  } catch {
    return Response.json({ status: "misconfigured" }, { status: 503, headers });
  }
  try {
    await ctx.runMutation(internal.health.database, {});
  } catch {
    return Response.json({ status: "unavailable" }, { status: 503, headers });
  }
  try {
    if (!installation)
      return Response.json(await ctx.runQuery(internal.operatorSummary.deployment, {}), {
        headers,
      });
    return Response.json({ status: "ok", sha: buildSha }, { headers });
  } catch {
    return Response.json({ status: "misconfigured" }, { status: 503, headers });
  }
}
