import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { deny } from "./organizationAccess";
import { projectAccess } from "./operationAccess";
import { integrationAudit } from "./projectAccess";

type Scope = Pick<
  Doc<"operations">,
  "organizationId" | "projectId" | "companyId" | "environment"
> & {
  task: Pick<Doc<"operations">["task"], "scope"> &
    Partial<Pick<Doc<"operations">["task"], "name" | "workload">>;
};

/**
 * Its company was reactivated (#1040), or its real issuance released again (#1355), and nobody
 * confirmed the connection yet. Not a reason to refuse in `connectionAccess` or `executionAllowed`,
 * which also let accepted work end and a refund cancel its NFS-e: only a new issuance is refused,
 * where it would be asked for (`stripe.ts`) and, in production, where it would be sent again
 * (`productionResendAllowed`).
 */
export const awaitsConfirmation = (
  connection: Pick<Doc<"stripeConnections">, "active" | "awaitingConfirmationAt">,
) => connection.active && connection.awaitingConfirmationAt !== undefined;

/** The company's connections that are on, of one environment or of both. */
export async function connectionsOn(
  ctx: QueryCtx,
  companyId: Id<"companies">,
  environment?: "sandbox" | "production",
) {
  const on: Doc<"stripeConnections">[] = [];
  for await (const connection of ctx.db
    .query("stripeConnections")
    .withIndex("by_companyId_and_environment", (q) => {
      const company = q.eq("companyId", companyId);
      return environment ? company.eq("environment", environment) : company;
    }))
    if (connection.active) on.push(connection);
  return on;
}

/**
 * Leaves connections waiting for a person, after the caller's access check. One already waiting
 * keeps its date and cause; a new release still gives it a new version, which refuses a form opened
 * before, and the reactivation, which confirms nothing by itself, does not write it again.
 */
export async function holdConnections(
  ctx: MutationCtx,
  connections: Doc<"stripeConnections">[],
  actorUserId: string,
  cause?: "release",
) {
  const now = Date.now();
  for (const connection of connections) {
    const waiting = awaitsConfirmation(connection);
    if (waiting && !cause) continue;
    await ctx.db.patch("stripeConnections", connection._id, {
      ...(waiting ? {} : { awaitingConfirmationAt: now, awaitingConfirmationCause: cause }),
      version: connection.version + 1,
      updatedAt: now,
    });
    if (waiting) continue;
    const project = await ctx.db.get("projects", connection.projectId);
    if (project)
      await integrationAudit(
        ctx,
        project,
        actorUserId,
        "stripe.connection_held",
        connection._id,
        connection.environment,
      );
  }
}

/**
 * A Stripe connection acting as the source of an operation (ADR 0006). Like an API key, it acts
 * only for its own project, company and environment, under the project's active grant with the
 * task's scope, and only with the epochs it was saved under: a revoked grant or project stops
 * it, and a new grant does not resurrect it. Anything else is NOT_FOUND.
 */
export async function connectionAccess(
  ctx: QueryCtx,
  connectionId: Id<"stripeConnections">,
  op: Scope,
) {
  const connection = await ctx.db.get("stripeConnections", connectionId);
  if (
    !connection ||
    !connection.active ||
    connection.organizationId !== op.organizationId ||
    connection.projectId !== op.projectId ||
    connection.companyId !== op.companyId ||
    connection.environment !== op.environment
  )
    return deny("NOT_FOUND");
  const { project, grant } = await projectAccess(ctx, op);
  if (
    project.accessEpoch !== connection.projectEpoch ||
    grant.accessEpoch !== connection.grantEpoch
  )
    return deny("NOT_FOUND");
  return connection;
}
