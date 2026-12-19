import type { Doc } from "../_generated/dataModel";

/**
 * Ciência da Operação (event 210210) of a received NF-e, asked by a person note by note (#590;
 * ADR 0007, amendment of 10/12/2026). Pure rules, shared by the server and the console: what the
 * sends of one row prove, and the deadline of the service. Nothing here reads the clock, the
 * profile or the database.
 */

/** Persisted on each operation. The executor is also the reconciler: both resend the same event. */
export const manifestTask = {
  name: "nfe.manifest",
  workload: "capture",
  scope: "connections:write",
  executor: "manifestationWorker:execute",
  reconciler: "manifestationWorker:execute",
} as const;
/** Whether `task` is exactly `manifestTask`, every field: a partial task never is. */
export function isManifestTask(task: Partial<Doc<"operations">["task"]>) {
  return (Object.keys(manifestTask) as (keyof typeof manifestTask)[]).every(
    (field) => task[field] === manifestTask[field],
  );
}

const MINUTE = 60_000;
export const MANIFEST_HOUR = 60 * MINUTE;
/** First resend after a send without a readable answer; the next ones wait an hour. */
export const FIRST_RESEND_MS = 5 * MINUTE;
/** Sends of one request while some send of the row is of unknown fate. */
export const UNCERTAIN_SENDS = 5;
/** How long one request waits for a service that refuses the batch (`108`, `109`, `656`). */
export const REQUEST_WINDOW_MS = 24 * MANIFEST_HOUR;
/**
 * Sends of one request, whatever the answers: the NT 2018.002, §2.2, blocks the CNPJ for an hour
 * after more than 20 equal rejections of the same event.
 */
export const REQUEST_SENDS = 20;
/** Attempts of one request that provably sent nothing. */
export const UNSENT_ATTEMPTS = 5;
/** Batch codes that ask to come back later: service paused (`108`, `109`) and misuse (`656`). */
export const isBusy = (batchStatus: string | undefined) =>
  batchStatus === "108" || batchStatus === "109" || batchStatus === "656";

/** What one send proved, as persisted in `nfeManifestationSends`. */
export type SendFacts = {
  /** Proof that nothing left: the send never reached the service. */
  unsent?: string;
  /** Why there is no answer (timeout, network). */
  failure?: string;
  answeredAt?: number;
  readAt?: number;
  /** The answer was kept and could not be read. */
  unreadable?: string;
  batchStatus?: string;
  status?: string;
  protocol?: string;
  registeredAt?: string;
};

export type ManifestationOutcome =
  | { state: "registered"; code: string; protocol: string | null; registeredAt: string | null }
  | { state: "already-registered"; code: string }
  | { state: "uncertain"; code: string | null }
  | { state: "rejected"; code: string }
  | { state: "not-processed"; code: string }
  | { state: "not-sent" };

const REGISTERED = ["135", "136"];
const DUPLICATE = "573";
/** An answer was read for this send. Until it is read, a kept answer proves nothing. */
export const isLegible = (send: SendFacts) => send.readAt !== undefined && !send.unreadable;
export const maySent = (send: SendFacts) => send.unsent === undefined;
/** A send that may have registered the event and whose answer nobody read. */
export const isUncertain = (send: SendFacts) => maySent(send) && !isLegible(send);
/** The last code a send showed, whatever its weight. */
const codeOf = (send: SendFacts) =>
  send.status ?? send.batchStatus ?? send.unreadable ?? send.failure ?? null;

/**
 * The outcome of the request for awareness, from its sends in the order they were made. One
 * registration settles it, whatever came before or after. While some send is of unknown fate, a
 * rejection or a refused batch proves nothing about that one, so the result stays uncertain.
 */
export function outcomeOf(sends: readonly SendFacts[]): ManifestationOutcome {
  const sent = sends.filter(maySent);
  const registered = sent.find((send) => isLegible(send) && REGISTERED.includes(send.status ?? ""));
  if (registered)
    return {
      state: "registered",
      code: registered.status!,
      protocol: registered.protocol ?? null,
      registeredAt: registered.registeredAt ?? null,
    };
  if (sent.some((send) => isLegible(send) && send.status === DUPLICATE))
    return { state: "already-registered", code: DUPLICATE };
  if (sent.some(isUncertain)) {
    const code = sent.map(codeOf).findLast((value) => value !== null);
    return { state: "uncertain", code: code ?? null };
  }
  const rejected = sent.findLast((send) => send.status !== undefined);
  if (rejected) return { state: "rejected", code: rejected.status! };
  const refused = sent.at(-1);
  if (refused) return { state: "not-processed", code: refused.batchStatus ?? "" };
  return { state: "not-sent" };
}
/** Outcomes that close the row: nothing is sent for it again. */
export const isSettled = (outcome: ManifestationOutcome) =>
  ["registered", "already-registered", "rejected"].includes(outcome.state);
export const isRegistered = (outcome: ManifestationOutcome) =>
  outcome.state === "registered" || outcome.state === "already-registered";
/** `655`: the recipient already gave a conclusive manifestation, which also releases the XML. */
export const ALREADY_MANIFESTED = "655";

const DAY = 86_400_000;
const BRASILIA = 3 * MANIFEST_HOUR;
/** Days after the authorization in which the service registers the awareness (`596` after them). */
export const AWARENESS_DAYS = 10;
/**
 * First instant after the deadline: the end, in Brasília, of the tenth day after the
 * authorization (Ajuste SINIEF 07/05, cláusula décima quinta-C, § 4º). `receivedAt` is the
 * summary's `dhRecbto`; without a readable one there is no deadline, and nothing is sent.
 */
export function awarenessDeadline(receivedAt: string | null | undefined): number | null {
  const at = /T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(receivedAt ?? "")
    ? Date.parse(receivedAt!)
    : Number.NaN;
  if (!Number.isFinite(at)) return null;
  return (Math.floor((at - BRASILIA) / DAY) + AWARENESS_DAYS + 1) * DAY + BRASILIA;
}
