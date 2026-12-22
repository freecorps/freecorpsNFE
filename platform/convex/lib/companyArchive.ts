import type { Doc } from "../_generated/dataModel";
import { captureProcessingTask } from "./captureValues";
import { importTask } from "./importValues";
import { cancelTask, nfseCancelDocumentTask, nfseDocumentTask } from "./issuanceValues";
import {
  nfeCancelDocumentTask,
  nfeCancelTask,
  nfeDocumentTask,
  nfeVoidTask,
} from "./nfeIssuanceValues";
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
 * the cancellation and voiding of numbers already used, which have a legal deadline.
 */
const admitted: ReadonlySet<string> = new Set([
  importTask.name,
  cancelTask.name,
  nfeCancelTask.name,
  nfeVoidTask.name,
]);
export const admittedWhenArchived = (task: Task) => admitted.has(task.name);

/** Local publication of what the tax authority already answered: nothing leaves the platform. */
const publications: ReadonlySet<string> = new Set([
  nfseDocumentTask.name,
  nfseCancelDocumentTask.name,
  nfeDocumentTask.name,
  nfeCancelDocumentTask.name,
  captureProcessingTask.name,
]);
/**
 * Whether resuming a paused operation concludes accepted work whose effect happened, or may have.
 * `response` and `checkpoint` never call the executor again; refusing them would leave an
 * authorized invoice without its document. An uncertain one goes to the reconciler, which consults
 * first and, once the consultation proves the absence, may send the same bytes again. A production
 * issuance only does so while its release holds (`productionResendAllowed`). A paused operation in
 * `ready` without uncertainty has nothing to conclude, so resuming it is new work.
 */
export const concludesEffect = (
  op: Pick<Doc<"operations">, "uncertain" | "stage"> & { task: Task },
) =>
  op.uncertain ||
  op.stage === "response" ||
  op.stage === "checkpoint" ||
  publications.has(op.task.name) ||
  admittedWhenArchived(op.task);
