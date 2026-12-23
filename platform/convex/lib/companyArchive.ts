import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { importTask } from "./importValues";
import { cancelEventTask, cancelTask } from "./issuanceValues";
import { nfeCancelTask, nfeVoidTask } from "./nfeIssuanceValues";
import { deny } from "./organizationAccess";

/**
 * An archived company (#1040) keeps its history and takes no new work. Reading, exporting and
 * running what was already accepted never ask this file: a rule in the access helpers would cut
 * the reads and leave an uncertain send without its reconciliation.
 */
export const companyArchived = (company: Pick<Doc<"companies">, "archivedAt">) =>
  company.archivedAt !== undefined;
export function refuseArchived(company: Pick<Doc<"companies">, "archivedAt">) {
  if (companyArchived(company)) deny("COMPANY_ARCHIVED");
}

type Task = Pick<Doc<"operations">["task"], "name">;
/**
 * New operations an archived company still takes: the import whose batch was admitted before, and
 * the cancellation and voiding of numbers already used, which have a legal deadline, with the read of
 * the cancellation event they may still owe (#1056).
 */
const admitted: ReadonlySet<string> = new Set([
  importTask.name,
  cancelTask.name,
  cancelEventTask.name,
  nfeCancelTask.name,
  nfeVoidTask.name,
]);
export const admittedWhenArchived = (task: Task) => admitted.has(task.name);

/**
 * Whether resuming a paused operation concludes accepted work instead of starting new work.
 *
 * - The `import` workload is local: it reads originals already stored and never calls a source nor
 *   a tax authority. All of it was accepted before, by `reserve` or as a continuation, and may have
 *   progress to finish: a sweep waits in `ready` between pages with its cursor and children written
 *   (`refusalSweep`), and a child or a publication is born in `ready`.
 * - `response` and `checkpoint` never call the executor again; refusing them would leave an
 *   authorized invoice without its document.
 * - An uncertain one goes to the reconciler, which consults first and, once the consultation proves
 *   the absence, may send the same bytes again. A production issuance only does so while its
 *   release holds (`productionResendAllowed`).
 *
 * Any other workload paused in `ready` without uncertainty would send something for the first time,
 * so resuming it is new work.
 */
export const concludesEffect = (op: Pick<Doc<"operations">, "uncertain" | "stage" | "task">) =>
  op.task.workload === "import" ||
  op.uncertain ||
  op.stage === "response" ||
  op.stage === "checkpoint" ||
  admittedWhenArchived(op.task);

/** The rule of `controlOperation`, which `observability.operation` tells the panel. */
export const resumeRefused = (
  op: Parameters<typeof concludesEffect>[0],
  company: Pick<Doc<"companies">, "archivedAt">,
) => companyArchived(company) && !concludesEffect(op);

/**
 * Refuses a request to an archived company unless it repeats its own accepted one, which `reserve`
 * answers. The key's namespace is the project's, so `record` may name an operation of another
 * company or environment: taking that as a repetition would let a used key change the refusal.
 */
export async function refuseArchivedRequest(
  ctx: QueryCtx,
  company: Doc<"companies">,
  environment: Doc<"operations">["environment"],
  record: Pick<Doc<"idempotencyRecords">, "operationId"> | null,
) {
  if (!companyArchived(company)) return;
  const op = record && (await ctx.db.get("operations", record.operationId));
  if (op?.companyId !== company._id || op.environment !== environment) refuseArchived(company);
}
