// SPDX-License-Identifier: MIT
// Copyright (c) 2026 FREECORPS TECNOLOGIA DA INFORMACAO LTDA
// The flows every integrator would write on top of the routes: follow a cursor, wait for an
// operation, download an export and import XML in one call. Each step is one `call` of the client,
// with its validation, retries, timeout and idempotency; these functions only decide the next step.
import type { RequestOf, ResponseOf } from "../../contracts/src/external.js";
import { FreecorpsError, maxDelay, rebuild, refused, sleep } from "./errors.js";
import type { CallOptions, FreecorpsClient } from "./index.js";
import { paginatedRoutes } from "./resources.js";

/** Operations whose response is a page with a cursor (`paginatedRoutes`, generated). */
export type PaginatedRoute = keyof typeof paginatedRoutes;
type ItemOf<R> = R extends { data: { page: (infer T)[] } }
  ? T
  : R extends { data: { items: (infer T)[] } }
    ? T
    : R extends { data: (infer T)[] }
      ? T
      : never;
/** One item of the list an operation pages through. */
export type PageItem<K extends PaginatedRoute> = ItemOf<ResponseOf<K>>;

const invalid = (requestId: string | null, detail: string) =>
  new FreecorpsError(200, "INVALID_RESPONSE", requestId, false, null, [], null, null, detail);

/** The longest `Retry-After` a flow waits for by itself; a longer one fails with the 429. */
const maxRetryAfterMs = 60_000;
/** A 429 the API asked to wait for: refused at admission, before any effect. */
const throttled = (error: unknown): error is FreecorpsError & { retryAfterMs: number } =>
  error instanceof FreecorpsError &&
  error.code === "RATE_LIMITED" &&
  error.retryAfterMs !== null &&
  error.retryAfterMs <= maxRetryAfterMs;
/**
 * Runs one step again after a 429 of the admission, up to three times, waiting its `Retry-After`.
 * The refusal comes before the route runs, so even a step without automatic retry (a ticket, a
 * confirmation) had no effect and may be asked again.
 */
async function admitted<T>(step: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await step();
    } catch (error) {
      if (attempt >= 3 || !throttled(error)) throw error;
      await sleep(error.retryAfterMs, signal);
    }
  }
}

/**
 * The page and next cursor of a response `call` already validated against the contract; the
 * format says where they are (#661).
 */
function pageOf(format: (typeof paginatedRoutes)[PaginatedRoute], response: unknown) {
  const body = response as { data: unknown; nextCursor?: string | null; requestId: string };
  if (format === "top-level")
    return { items: body.data as unknown[], next: body.nextCursor ?? null, id: body.requestId };
  const data = body.data as { page?: unknown[]; items?: unknown[]; nextCursor: string | null };
  return {
    items: (format === "items" ? data.items : data.page) ?? [],
    next: data.nextCursor,
    id: body.requestId,
  };
}

export async function* paginate<K extends PaginatedRoute>(
  client: FreecorpsClient,
  name: K,
  input: RequestOf<K>,
  options: CallOptions = {},
): AsyncGenerator<PageItem<K>, void, undefined> {
  const format = paginatedRoutes[name];
  const query: Record<string, unknown> = { ...input.query };
  // Every cursor already asked for, the starting one included: no page is read twice.
  const seen = new Set([query.cursor]);
  for (;;) {
    let response: unknown;
    try {
      // The same input with this page's cursor; `call` validates it against the route.
      response = await admitted(
        () => client.call(name, { ...input, query } as RequestOf<K>, options),
        options.signal,
      );
    } catch (error) {
      // Where to resume: this page, after the items already delivered.
      if (error instanceof FreecorpsError)
        throw rebuild(error, { cursor: typeof query.cursor === "string" ? query.cursor : null });
      throw error;
    }
    const page = pageOf(format, response);
    for (const item of page.items) yield item as PageItem<K>;
    if (page.next === null) return;
    // A cursor that comes back would loop forever: the API never repeats one.
    if (seen.has(page.next)) throw invalid(page.id, "a API repetiu o cursor da página");
    seen.add(page.next);
    query.cursor = page.next;
  }
}

export type Operation = ResponseOf<"getOperation">["data"];
/**
 * An operation that stopped moving: `succeeded`, `failed` or `paused`. A paused operation waits
 * for a person (`operations.retry`), the access to come back or the recovery budget.
 */
export type FinishedOperation = Operation & { state: "succeeded" | "failed" | "paused" };
export interface WaitOptions {
  signal?: AbortSignal;
  /** Total wait, 1 ms to 2,147,483,647 ms; default 300,000 (five minutes). */
  timeoutMs?: number;
  /** First interval between reads, at least 1,000 ms; default 1,000. */
  intervalMs?: number;
  /** Longest interval, reached by doubling; at least `intervalMs`; default 10,000. */
  maxIntervalMs?: number;
}
const finished = (operation: Operation): operation is FinishedOperation =>
  operation.state === "succeeded" || operation.state === "failed" || operation.state === "paused";
/** A read that can be repeated: the SDK said so, or it ran out of time without an answer. */
const transient = (error: unknown): error is FreecorpsError =>
  error instanceof FreecorpsError && (error.retryable || error.code === "TIMEOUT");

/** The wait options with their defaults, or `INVALID_REQUEST` before any call. */
function waitSettings(options: Omit<WaitOptions, "signal">) {
  const { timeoutMs = 300_000, intervalMs = 1_000 } = options;
  const maxIntervalMs = options.maxIntervalMs ?? Math.max(10_000, intervalMs);
  // The key admits 60 REST calls a minute, shared with every other call it makes: one read a
  // second is the fastest this wait goes, and it slows down from there.
  for (const [field, value, min, from] of [
    ["timeoutMs", timeoutMs, 1, "1"],
    ["intervalMs", intervalMs, 1_000, "1000"],
    ["maxIntervalMs", maxIntervalMs, intervalMs, "intervalMs"],
  ] as const)
    if (!Number.isSafeInteger(value) || value < min || value > maxDelay)
      throw refused(
        "INVALID_VALUE",
        field,
        `${field} precisa ser um inteiro, em milissegundos, de ${from} a ${maxDelay}.`,
      );
  return { timeoutMs, intervalMs, maxIntervalMs };
}

/** `call` of `getOperation` whose own retries also stop at `until`, in epoch ms. */
type OperationRead = (
  input: RequestOf<"getOperation">,
  options: CallOptions,
  until: number,
) => Promise<ResponseOf<"getOperation">>;

export async function waitForOperation(
  read: OperationRead,
  operationId: string,
  options: WaitOptions = {},
): Promise<FinishedOperation> {
  const { signal } = options;
  const { timeoutMs, intervalMs, maxIntervalMs } = waitSettings(options);
  const deadline = Date.now() + timeoutMs;
  let interval = intervalMs;
  let state = "desconhecido";
  const expired = () =>
    new FreecorpsError(
      0,
      "WAIT_TIMEOUT",
      null,
      false,
      null,
      [],
      null,
      null,
      `a operação ${operationId} seguia em ${state} após ${timeoutMs} ms; ela continua no servidor`,
    );
  for (;;) {
    let delay = interval;
    // The read in flight also ends at the deadline. A timer, not AbortSignal.timeout, so the wait
    // follows the same clock as the sleeps.
    const deadlineReached = new AbortController();
    const timer = setTimeout(() => deadlineReached.abort(), deadline - Date.now());
    try {
      const { data } = await read(
        { path: { operationId }, query: {}, body: {} },
        {
          signal: signal
            ? AbortSignal.any([signal, deadlineReached.signal])
            : deadlineReached.signal,
        },
        deadline,
      );
      if (finished(data)) return data;
      state = data.state;
      // A retry scheduled by the platform: no news before it, within the interval bounds.
      if (data.state === "retry_wait" && data.nextAttemptAt !== null)
        delay = Math.min(maxIntervalMs, Math.max(interval, data.nextAttemptAt - Date.now()));
    } catch (error) {
      if (deadlineReached.signal.aborted && !signal?.aborted) throw expired();
      if (!transient(error)) throw error;
      delay = Math.max(interval, error.retryAfterMs ?? 0);
    } finally {
      clearTimeout(timer);
    }
    interval = Math.min(maxIntervalMs, interval * 2);
    const left = deadline - Date.now();
    // No read starts at or after the deadline: it would have no time left.
    if (left <= delay) {
      await sleep(Math.max(0, left), signal);
      throw expired();
    }
    await sleep(delay, signal);
    // The sleep may end late (a suspended machine, a busy event loop): with the deadline behind,
    // the read would leave before its timer could cancel it.
    if (deadline <= Date.now()) throw expired();
  }
}

export type DocumentExport = ResponseOf<"getExport">["data"];
export type ExportPart = PageItem<"exportParts">;
/** One part of an export: its manifest entry and its bytes, gzip-compressed JSON Lines. */
export interface ExportFile {
  part: ExportPart;
  bytes: Uint8Array;
}
export interface DownloadExportOptions {
  signal?: AbortSignal;
}
type PartDownload = (token: string, signal?: AbortSignal) => Promise<Uint8Array>;

async function sha256(bytes: Uint8Array) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function partBytes(
  client: FreecorpsClient,
  download: PartDownload,
  part: ExportPart,
  signal?: AbortSignal,
) {
  // A ticket lasts 60 seconds: each attempt asks for its own right before the download.
  return admitted(async () => {
    const { data: ticket } = await client.call(
      "exportTicket",
      { path: { partId: part.id }, query: {}, body: {} },
      { signal },
    );
    const bytes = await download(ticket.token, signal);
    if (bytes.byteLength !== part.size || (await sha256(bytes)) !== part.sha256)
      throw invalid(null, `parte ${part.sequence} difere do manifesto (tamanho ou SHA-256)`);
    return bytes;
  }, signal);
}

export async function* downloadExport(
  client: FreecorpsClient,
  download: PartDownload,
  exportId: string,
  options: DownloadExportOptions = {},
): AsyncGenerator<ExportFile, void, undefined> {
  const { signal } = options;
  const { data: job } = await client.call(
    "getExport",
    { path: { exportId }, query: {}, body: {} },
    { signal },
  );
  if (job.state !== "succeeded")
    throw new FreecorpsError(
      0,
      job.state === "running" ? "EXPORT_NOT_READY" : "EXPORT_UNAVAILABLE",
      null,
      job.state === "running",
      null,
      [],
      null,
      null,
      `exportação ${job.state}${job.code ? ` (${job.code})` : ""}`,
    );
  // Parts in sequence, one download at a time: the manifest is the whole set (EXPORTS.md). A
  // document export commits one part per sequence, from 0 to `parts - 1`; a gap or a short
  // manifest would deliver an incomplete package as if it were whole.
  let expected = 0;
  for await (const part of paginate(
    client,
    "exportParts",
    { path: { exportId }, query: { limit: 50 }, body: {} },
    { signal },
  )) {
    if (part.sequence !== expected || expected >= job.parts)
      throw invalid(null, `manifesto com a parte ${part.sequence} onde se esperava ${expected}`);
    expected++;
    yield { part, bytes: await partBytes(client, download, part, signal) };
  }
  if (expected !== job.parts)
    throw invalid(null, `manifesto com ${expected} de ${job.parts} partes`);
}

/**
 * A failure that does not say whether the request took effect: no answer, a timeout or a gateway
 * error in front of the API.
 */
const uncertain = (error: unknown) =>
  error instanceof FreecorpsError &&
  (["NETWORK_ERROR", "TIMEOUT"].includes(error.code) || [502, 503, 504].includes(error.status));

/** The reservation lasted its 24 hours: only a new key imports the file again. */
const uploadExpired = (field: string, cause?: unknown) =>
  new FreecorpsError(
    0,
    "UPLOAD_EXPIRED",
    null,
    false,
    field,
    [],
    null,
    null,
    `a reserva de ${field} venceu; importe com outra chave de idempotência`,
    cause === undefined ? {} : { cause },
  );

export type ImportBatch = ResponseOf<"getImport">["data"];
export interface ImportXmlFile {
  /** File name, ending in `.xml`. */
  name: string;
  bytes: Uint8Array;
}
export interface ImportXmlInput {
  companyId: string;
  files: readonly ImportXmlFile[];
}
export interface ImportXmlOptions {
  /** The intent: the same key and files resume the same import instead of starting another. */
  idempotencyKey: string;
  signal?: AbortSignal;
  /** Follow each operation until it stops (default); `false` returns right after confirming. */
  wait?: boolean | Omit<WaitOptions, "signal">;
}
export interface ImportXmlResult {
  importId: string;
  /** The reservation already existed under this key. */
  reused: boolean;
  /** The import as read last: with `wait`, each file has its result and `documentId`. */
  batch: ImportBatch;
  /** The operation of each file, in file order; empty with `wait: false`. */
  operations: FinishedOperation[];
}

/** The refusal `call` would give this reservation, without sending it. */
type ReserveCheck = (input: RequestOf<"reserveImport">, options: CallOptions) => void;

export async function importXml(
  client: FreecorpsClient,
  check: ReserveCheck,
  input: ImportXmlInput,
  options: ImportXmlOptions,
): Promise<ImportXmlResult> {
  const { idempotencyKey, signal, wait = true } = options;
  // Checked before the reservation: a bad option must not leave an import half done.
  const settings = wait === false ? null : waitSettings(wait === true ? {} : wait);
  const declared = input.files.map(({ name, bytes }) => ({ name, size: bytes.byteLength }));
  const reservation = (files: RequestOf<"reserveImport">["body"]["files"]) => ({
    path: {},
    query: {},
    body: { companyId: input.companyId, files },
  });
  // Hashing copies every byte: a batch the contract refuses, or a cancelled one, stops before it.
  // The hash is the only field still unknown, so a well-formed placeholder stands for it.
  check(reservation(declared.map((file) => ({ ...file, sha256: "0".repeat(64) }))), options);
  if (signal?.aborted) throw new FreecorpsError(0, "ABORTED", null);
  const files = await Promise.all(
    declared.map(async (file, i) => ({ ...file, sha256: await sha256(input.files[i]!.bytes) })),
  );
  // `call` repeats a lost reservation with the same key, and the API answers the first one.
  const { data: reserved, requestId } = await client.call("reserveImport", reservation(files), {
    idempotencyKey,
    signal,
  });
  if (reserved.fileIds.length !== files.length)
    throw invalid(requestId, "a reserva não tem um arquivo para cada XML");
  const { importId } = reserved;
  const read = async () =>
    (await client.call("getImport", { path: { importId }, query: {}, body: {} }, { signal })).data;
  const fileOf = (batch: ImportBatch, fileId: string) => {
    const file = batch.files.find((item) => item.id === fileId || item.originalId === fileId);
    if (!file) throw invalid(null, `a importação não tem o arquivo ${fileId}`);
    return file;
  };
  /** Reads the import after a step whose answer was lost; a failed read keeps that step's error. */
  const reread = async (original: unknown) => {
    try {
      return await read();
    } catch (error) {
      if (error instanceof FreecorpsError) throw rebuild(error, { cause: original });
      throw error;
    }
  };
  let batch = await read();
  const operationIds: string[] = [];
  for (const [index, fileId] of reserved.fileIds.entries()) {
    const path = { importId, fileId };
    let file = fileOf(batch, fileId);
    const local = files[index]!;
    // By position: the name of an NF-e file is often its access key, and errors end up in logs.
    const field = `files.${index}`;
    // The API refuses other content under the same key (IDEMPOTENCY_CONFLICT); this check only
    // makes sure no byte goes to a file reserved for something else, with a clear message.
    if (file.size !== local.size || file.sha256 !== local.sha256)
      throw new FreecorpsError(
        0,
        "IDEMPOTENCY_CONFLICT",
        null,
        false,
        field,
        [],
        null,
        null,
        `a chave de idempotência reserva outro conteúdo para ${field}; use outra chave`,
      );
    if (file.state === "expired") throw uploadExpired(field);
    if (file.state === "reserved") {
      // A new ticket replaces the previous one of the same file, so asking again is harmless.
      const { data: ticket } = await admitted(
        () => client.call("createUpload", { path, query: {}, body: {} }, { signal }),
        signal,
      );
      try {
        await client.upload(ticket, input.files[index]!.bytes, signal);
      } catch (error) {
        // A lost answer may hide stored bytes: the persisted state decides (IMPORTS.md).
        batch = await reread(error);
        file = fileOf(batch, fileId);
        if (file.state === "expired") throw uploadExpired(field, error);
        if (file.state === "reserved") throw error;
      }
    }
    let operationId = file.operationId;
    if (operationId === null) {
      const confirm = async () =>
        (
          await admitted(
            () => client.call("confirmImport", { path, query: {}, body: {} }, { signal }),
            signal,
          )
        ).data.operationId;
      try {
        operationId = await confirm();
      } catch (error) {
        if (!uncertain(error)) throw error;
        // The confirmation may have landed. Read first; a repeated confirmation answers the
        // operation it accepted the first time, never a second one (IMPORTS.md).
        batch = await reread(error);
        operationId = fileOf(batch, fileId).operationId;
        if (operationId === null)
          try {
            operationId = await confirm();
          } catch (again) {
            // Lost twice: one more read decides, and without an operation the error stands.
            if (!uncertain(again)) throw again;
            batch = await reread(again);
            operationId = fileOf(batch, fileId).operationId;
            if (operationId === null) throw again;
          }
      }
    }
    operationIds.push(operationId);
  }
  const operations: FinishedOperation[] = [];
  if (settings) {
    // One deadline for all files, not one per operation.
    const deadline = Date.now() + settings.timeoutMs;
    const stop = new AbortController();
    try {
      // Só leituras. Limite a concorrência para não disparar o lote todo
      // contra a cota da chave. Uma falha encerra também a espera irmã.
      const waiting = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
      for (let i = 0; i < operationIds.length; i += 2) {
        const pair = operationIds.slice(i, i + 2);
        const timeoutMs = deadline - Date.now();
        if (timeoutMs <= 0)
          throw new FreecorpsError(
            0,
            "WAIT_TIMEOUT",
            null,
            false,
            null,
            [],
            null,
            null,
            "o prazo do lote terminou antes da próxima consulta; a importação continua no servidor",
          );
        const results = await Promise.all(
          pair.map((operationId) =>
            client.waitForOperation(operationId, { ...settings, timeoutMs, signal: waiting }),
          ),
        );
        operations.push(...results);
      }
    } catch (error) {
      stop.abort();
      // The import exists and keeps processing: say which one to follow.
      if (error instanceof FreecorpsError && error.code === "WAIT_TIMEOUT")
        throw rebuild(error, { detail: `${error.detail}; importação ${importId}` });
      throw error;
    }
  }
  batch = await read();
  return { importId, reused: reserved.reused, batch, operations };
}
