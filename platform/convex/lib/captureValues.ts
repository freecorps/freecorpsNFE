import { v, type Infer } from "convex/values";
import { accessKeyStates } from "@freecorps/fiscal-core";
import type { Doc } from "../_generated/dataModel";
import { importTask } from "./importValues";
import { scopeFields } from "./operationValues";
import { firstId } from "./coldArchiveOrigin";
export const CAPTURE_HOUR = 3_600_000;
export const ZERO_NSU = "000000000000000";
/**
 * Envelopes the capture worker writes per transaction (#163): an answer of up to 50 becomes at
 * most 4 transactions instead of 50, so at most 4 transactions touch the capacity rows
 * (`capacityTotals`, `capacityAccounts`) where there were 50. Each envelope still patches them.
 */
export const CAPTURE_ENVELOPE_SLICE = 16;
/** Blobs of a slice the worker stores at once. */
export const CAPTURE_STORE_PARALLELISM = 8;
/**
 * The company's minimum interval at the end of the queue, in hours (ADR 0007, §4). `enable`
 * validates 1 to 24; a stored value outside it never stalls nor shortens the stream.
 */
export const releaseIntervalHours = (minIntervalHours: number | undefined) =>
  Math.min(24, Math.max(1, Math.trunc(minIntervalHours ?? 1) || 1));
/**
 * The distribution a stream reads (#542): NF-e 55, the CT-e and CT-e OS of the taker, or the
 * national NFS-e of the ADN (ADR 0018). Each service is its own stream and cursor; a CT-e stream
 * has no production release yet, so it only runs in the sandbox.
 */
export const captureService = v.union(
  v.literal("nfe-distribution"),
  v.literal("cte-distribution"),
  v.literal("nfse-distribution"),
);
export type CaptureService = Infer<typeof captureService>;
/** The service as its route names it (`/v1/connections/nfse`), which the webhooks carry. */
export const connectionName = (service: CaptureService) => service.replace(/-distribution$/, "");
/**
 * `cUFAutor` of a CT-e distribution query (NT 2015.002): the IBGE code of the company's state,
 * from the address it declared, or null when the address has no valid state.
 */
export function cteAuthorUf(state: string): string | null {
  const uf = state.trim().toUpperCase();
  return Object.entries(accessKeyStates).find(([, name]) => name === uf)?.[0] ?? null;
}
/** Whether the CT-e distribution can ask for this company: a numeric CNPJ and a valid state. */
export const cteCompanySupported = (company: { cnpj: string; address: { state: string } }) =>
  /^\d{14}$/.test(company.cnpj) && cteAuthorUf(company.address.state) !== null;
export const captureState = v.union(
  v.literal("active"),
  v.literal("paused"),
  v.literal("attention"),
);
/**
 * What a Freecorps alert of the site's production capture says (#422): an attention of the
 * stream, an active stream whose operation stopped, days without an answered query, a gap close to
 * the source's 90 days, the company's A1 close to expiring, or the check itself failing.
 * The same table and e-mail carry the alerts of any operation (#667, `lib/operationRecovery.ts`):
 * `operation_paused` when the protocol gave up on it, `operation_stalled` when its watchdog never
 * came back and the recovery sweep found it.
 */
export const captureAlertKind = v.union(
  v.literal("attention"),
  v.literal("stalled"),
  v.literal("quiet"),
  v.literal("gap"),
  v.literal("certificate"),
  v.literal("supervisor"),
  v.literal("operation_paused"),
  v.literal("operation_stalled"),
);
/**
 * The e-mail of an alert: `unconfigured` without a destination, `suppressed` past the hourly
 * ceiling, `uncertain` when the provider may have accepted it. None is sent again by itself.
 */
export const captureAlertDelivery = v.union(
  v.literal("unconfigured"),
  v.literal("pending"),
  v.literal("sending"),
  v.literal("sent"),
  v.literal("failed"),
  v.literal("uncertain"),
  v.literal("suppressed"),
);
/** `captureAudit` action of a query postponed before the request (#421, #424). */
export const deferralAudit = v.union(
  v.literal("budget_deferred"),
  v.literal("fiscal_halt_deferred"),
  v.literal("terms_deferred"),
  v.literal("query_deferred"),
);
/**
 * The usage key a query charges when it continues no uncertain one: its operation and attempt.
 * One per attempt, so a refund (`refusedBeforeSend`) never blocks the next attempt's charge. A
 * query carrying another key reconciles an uncertain one already admitted (#429). Composed with
 * the operation's first ID (ADR 0009, §5, item 5), so the key survives a rehydration.
 */
export const attemptUsageKey = (op: Doc<"operations">) => `${firstId(op)}:${op.fence}`;
export const captureMode = v.union(v.literal("distNSU"), v.literal("consNSU"));
/**
 * The query a `captureBatches` row answers: the stream's `distNSU` or `consNSU`, or the
 * `consChNFe` of a key recovery (#548), which only that operation reads.
 */
export const captureBatchMode = v.union(captureMode, v.literal("consChNFe"));
/**
 * Matches the connector's 2 MiB response + 16 MiB expanded envelope ceiling: what a query reserves
 * in bytes and file capacity before it leaves.
 */
export const CAPTURE_RESERVED_BYTES = 18 * 1024 * 1024;
export const captureTask = {
  name: "connections.sync",
  workload: "capture",
  scope: "connections:write",
  executor: "captureWorker:execute",
  reconciler: "captureWorker:execute",
  checkpoint: "captureProcessing:checkpoint",
  onSucceeded: "captureProcessing:published",
} as const;
/**
 * One query of the ADN distribution for a company's NFS-e stream (ADR 0018, §4). A task of its
 * own, not `captureTask` with another service: the environment, the release, the switches and the
 * vault's action are told from the task, before any stream is read.
 */
export const nfseCaptureTask = {
  name: "connections.nfse",
  workload: "capture",
  scope: "connections:write",
  executor: "nfseCaptureWorker:execute",
  reconciler: "nfseCaptureWorker:execute",
  checkpoint: "nfseCaptureProcessing:checkpoint",
  onSucceeded: "captureProcessing:published",
} as const;
/** The task that queries for a stream of `service`. */
export const streamTaskOf = (service: CaptureService) =>
  service === "nfse-distribution" ? nfseCaptureTask : captureTask;
/**
 * How long an NFS-e stream waits to ask the ADN again after a query without a usable answer
 * (timeout, 429 or 5xx without `Retry-After`): ours, as no window of the ADN is known (#918).
 */
export const ADN_RETRY_MS = 15 * 60_000;
/** Whether `task` is the query of an NFS-e stream, by its executor too: a partial task never is. */
export const isNfseCapture = (task: Partial<Doc<"operations">["task"]>) =>
  task.name === nfseCaptureTask.name &&
  task.executor === nfseCaptureTask.executor &&
  task.reconciler === nfseCaptureTask.reconciler;
/** Whether `task` names the query of a stream, of any service. */
export const isStreamQuery = (task: Pick<Doc<"operations">["task"], "name">) =>
  task.name === captureTask.name || task.name === nfseCaptureTask.name;
/** `captureBatches.status` of an ADN answer: documents, or the end of the queue (404 `E2220`). */
export const ADN_DOCUMENTS = "documents";
export const ADN_EMPTY = "empty";
/** Statuses of a batch the source answered: 137 and 138 of the SEFAZ, or the ADN's two. */
export const ANSWERED_STATUSES: readonly string[] = ["137", "138", ADN_DOCUMENTS, ADN_EMPTY];
/**
 * Recovery of one NF-e by its access key (#548): one `consChNFe` for the company's capture stream
 * in the environment, outside the queue. It never moves the stream's checkpoint, cursor, `maxNSU`
 * nor mode; it shares the stream's `consNSU` budget (`recoverySlot`), the site's gates and the
 * vault. Its envelopes become originals and documents like the stream's (`captureKeyProcessing`).
 */
export const captureKeyTask = {
  name: "connections.recover",
  workload: "capture",
  scope: "connections:write",
  executor: "captureKeyWorker:execute",
  reconciler: "captureKeyWorker:execute",
  checkpoint: "captureKeyProcessing:checkpoint",
} as const;
/** `captureAudit` action of a `consChNFe` reserved by a key recovery, counted in the budget. */
export const KEY_QUERY_STARTED = "key_query_started";
/** Whether `task` is exactly `captureKeyTask`, every field: a partial task never is. */
export function isCaptureKey(task: Partial<Doc<"operations">["task"]>) {
  return (Object.keys(captureKeyTask) as (keyof typeof captureKeyTask)[]).every(
    (field) => task[field] === captureKeyTask[field],
  );
}
/**
 * Processing of a document the capture already stored (`captureEnvelopes.artifactId`): the
 * import executor reads the stored XML and publishes the document, with no source query and no
 * certificate. `captureProcessing.checkpoint` creates it, as a continuation of the query that
 * received the envelope, and the reprocessing of technical refusals (`refusalReprocess.ts`, #499),
 * as a continuation of a person's request; `operations.reserve` refuses it. Its scope stays the capture's,
 * for the grants; the environment it needs is `capture-processing` (`environmentPurpose`), which
 * a withdrawn or cut release still serves (#420).
 */
export const captureProcessingTask = {
  ...importTask,
  name: "documents.capture",
  scope: "connections:write",
} as const;
/** Whether `task` is exactly `captureProcessingTask`, every field: a partial task never is. */
export function isCaptureProcessing(task: Partial<Doc<"operations">["task"]>) {
  return (Object.keys(captureProcessingTask) as (keyof typeof captureProcessingTask)[]).every(
    (field) => task[field] === captureProcessingTask[field],
  );
}
export const captureSummary = v.object({
  id: v.id("captureStreams"),
  ...scopeFields,
  state: captureState,
  version: v.number(),
  checkpoint: v.string(),
  sourceCursor: v.union(v.string(), v.null()),
  sourceMaxNsu: v.union(v.string(), v.null()),
  nextAllowedAt: v.number(),
  lastAttemptAt: v.union(v.number(), v.null()),
  lastSuccessAt: v.union(v.number(), v.null()),
  code: v.union(v.string(), v.null()),
  received: v.number(),
  operationId: v.union(v.id("operations"), v.null()),
  operationState: v.union(v.string(), v.null()),
  certificateState: v.string(),
  certificateExpiresAt: v.union(v.number(), v.null()),
});
export const captureControl = v.union(v.literal("sync"), v.literal("pause"), v.literal("resume"));
