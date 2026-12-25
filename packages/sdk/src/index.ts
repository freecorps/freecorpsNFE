// SPDX-License-Identifier: MIT
// Copyright (c) 2026 FREECORPS TECNOLOGIA DA INFORMACAO LTDA
import {
  routes,
  errorResponse,
  publicErrorReasons,
  uploadResponse,
  type RouteName,
  type RequestOf,
  type ResponseOf,
} from "../../contracts/src/external.js";
import {
  issueCause,
  publicField,
  requestIssue,
  type PublicErrorReason,
  type RequestIssue,
} from "../../contracts/src/errors.js";
import type { z } from "zod";
import { resourceOperations, type Resources } from "./resources.js";
import { FreecorpsError, maxDelay, rebuild, refused, retryAfterMs, sleep } from "./errors.js";
import {
  downloadExport,
  importXml,
  paginate,
  waitForOperation,
  type DownloadExportOptions,
  type ExportFile,
  type FinishedOperation,
  type ImportXmlInput,
  type ImportXmlOptions,
  type ImportXmlResult,
  type PageItem,
  type PaginatedRoute,
  type WaitOptions,
} from "./flows.js";
export * from "./webhooks.js";
export { FreecorpsError } from "./errors.js";

/**
 * First issuance only. Pass the ID of the object that triggers issuance.
 * For one-off Checkout with an invoice, use the invoice ID when invoices are
 * enabled, or the session ID in Checkout-only mode.
 */
export function stripeIssuanceKey(id: string): string {
  const prefix = "stripe:";
  if (
    typeof id !== "string" ||
    id.length > 128 - prefix.length ||
    !/^(?:in|cs)_[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)
  )
    throw new TypeError(
      "Informe o ID da fatura ou da sessão de Checkout do Stripe compatível com a chave de emissão.",
    );
  return prefix + id;
}
export type {
  DocumentExport,
  DownloadExportOptions,
  ExportFile,
  ExportPart,
  FinishedOperation,
  ImportBatch,
  ImportXmlFile,
  ImportXmlInput,
  ImportXmlOptions,
  ImportXmlResult,
  Operation,
  PageItem,
  PaginatedRoute,
  WaitOptions,
} from "./flows.js";
export type { RouteName, RequestOf, ResponseOf } from "../../contracts/src/external.js";

type Schema = z.ZodType;
const isSchema = (value: unknown): value is Schema =>
  typeof value === "object" && value !== null && "_zod" in value;
const tolerated = new WeakMap<Schema, Schema>();
/**
 * The response schema without the refusal of unknown keys. The contract's objects are strict, so
 * the API cannot send an undocumented field; a field added in a newer contract, though, would turn
 * every older SDK's read into `INVALID_RESPONSE` (#659). This reader drops the keys it does not
 * know and keeps every other rule: types, enums, formats, refinements and required fields.
 */
function tolerant<T extends Schema>(schema: T): T {
  const known = tolerated.get(schema);
  if (known) return known as T;
  const def = schema._zod.def as unknown as Record<string, unknown>;
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(def)) {
    let mapped = value;
    if (key === "catchall" && def.type === "object" && isSchema(value))
      mapped = value._zod.def.type === "never" ? undefined : tolerant(value);
    else if (key === "getter" && typeof value === "function") {
      // A lazy schema resolves once; the tolerant copy is cached like any other.
      let resolved: Schema | undefined;
      mapped = () => (resolved ??= tolerant((value as () => Schema)()));
    } else if (key === "shape" && value && typeof value === "object")
      mapped = Object.fromEntries(
        Object.entries(value).map(([name, field]) => [
          name,
          isSchema(field) ? tolerant(field) : field,
        ]),
      );
    else if (isSchema(value)) mapped = tolerant(value);
    else if (Array.isArray(value) && value.some(isSchema))
      mapped = value.map((item: unknown) => (isSchema(item) ? tolerant(item) : item));
    if (mapped !== value && !(key === "shape" && sameShape(value, mapped))) changed = true;
    next[key] = mapped;
  }
  const result = changed ? (schema.clone(next as never) as T) : schema;
  tolerated.set(schema, result);
  return result;
}
function sameShape(before: unknown, after: unknown) {
  const a = before as Record<string, unknown>;
  const b = after as Record<string, unknown>;
  return Object.keys(a).every((name) => a[name] === b[name]);
}
/** Where the response left the contract (`data.payload.model`), for `INVALID_RESPONSE`. */
function responseIssue(error: z.ZodError) {
  const issue = error.issues[0];
  if (!issue) return null;
  const path = issue.path.map(String).join(".") || "(raiz)";
  return `resposta fora do contrato do SDK em ${path} (${issue.code})`;
}

const causes: Partial<Record<PublicErrorReason, string>> = {
  UNKNOWN_PARAMETER: "Parâmetro desconhecido",
  UNKNOWN_FIELD: "Campo desconhecido",
  REQUIRED: "Campo obrigatório ausente",
  INVALID_TYPE: "Tipo de valor inválido",
  INVALID_FORMAT: "Valor fora do formato",
  BELOW_MINIMUM: "Valor abaixo do mínimo",
  ABOVE_MAXIMUM: "Valor acima do máximo",
};
/** The local refusal of an input, with the `field` and `reason` the API would answer. */
function inputRefusal(error: z.ZodError, input: unknown) {
  const issue = requestIssue(error.issues as RequestIssue[])!;
  const cause = issueCause(issue, input);
  // Outside the parts (`{ path, query, body }`) only the SDK can be wrong: name the part itself.
  const own = [...issue.path, ...(issue.keys?.slice(0, 1) ?? [])].map(String).join(".");
  const field = cause.field ?? (publicField(own) ? own : null);
  return refused(
    cause.reason,
    field,
    `${causes[cause.reason] ?? "Valor não aceito"}${field ? `: ${field}` : ""}.`,
  );
}
/** Refuses a binary download without one of its ids. */
function requireIds(input: Record<string, unknown>) {
  for (const [field, value] of Object.entries(input))
    if (!value) throw refused("REQUIRED", field, `Campo obrigatório ausente: ${field}.`);
}
/**
 * The route's path with its values. `URL` resolves a `.` or `..` segment, which no encoding
 * protects, and the request would reach another route: a value of only dots is refused (#1259).
 */
function routePath(template: string, values: Record<string, unknown>) {
  return template.replace(/\{(\w+)\}/g, (_, field: string) => {
    const value = String(values[field]);
    if (/^\.+$/.test(value))
      throw refused("INVALID_FORMAT", field, `${causes.INVALID_FORMAT}: ${field}.`);
    return encodeURIComponent(value);
  });
}

/** The statuses of a refusal that may pass by itself, whoever answered it. */
const transientStatus = (status: number) => [429, 502, 503, 504].includes(status);
const genericType = "application/octet-stream";
/**
 * Refuses a 200 whose `Content-Type` the download does not document: the page of an intermediary
 * would be archived as the fiscal file (#1259). Without the header, HTTP reads generic bytes.
 */
async function requireType(response: Response, types: readonly string[]) {
  const type = (response.headers.get("Content-Type") || genericType)
    .split(";")[0]!
    .trim()
    .toLowerCase();
  if (type === genericType || types.includes(type)) return;
  // An unread body would hold the connection.
  await response.body?.cancel().catch(() => undefined);
  throw new FreecorpsError(
    response.status,
    "INVALID_RESPONSE",
    response.headers.get("X-Request-Id"),
    false,
    null,
    [],
    null,
    null,
    `Content-Type ${type}, o contrato documenta ${types.join(" ou ") || genericType}`,
  );
}

const knownReasons: ReadonlySet<unknown> = new Set(publicErrorReasons);
/**
 * The contract's error body. A cause this version does not know yet reads as absent: `reason`
 * only explains a refusal, and a new value must not turn it into `INVALID_RESPONSE`.
 */
function parseError(data: unknown) {
  const error =
    data && typeof data === "object" && "error" in data ? (data.error as unknown) : undefined;
  if (error && typeof error === "object" && "reason" in error && !knownReasons.has(error.reason)) {
    const { reason: _unknown, ...known } = error as Record<string, unknown>;
    return tolerant(errorResponse).safeParse({
      ...(data as Record<string, unknown>),
      error: known,
    });
  }
  return tolerant(errorResponse).safeParse(data);
}
/**
 * The error of an API refusal: the parsed body when it follows the contract, `INVALID_RESPONSE`
 * with the header's reference otherwise, repeatable by its status: a gateway answers in HTML.
 */
function refusal(response: Response, data: unknown, retryable?: boolean) {
  const failure = parseError(data);
  if (!failure.success)
    return new FreecorpsError(
      response.status,
      "INVALID_RESPONSE",
      response.headers.get("X-Request-Id"),
      retryable ?? transientStatus(response.status),
      null,
      [],
      null,
      null,
      null,
      { retryAfterMs: retryAfterMs(response.headers.get("Retry-After")) },
    );
  const { error } = failure.data;
  return new FreecorpsError(
    response.status,
    error.code,
    failure.data.requestId,
    retryable ?? error.retryable,
    error.field ?? null,
    error.missing ?? [],
    error.nextAllowedAt ?? null,
    error.reason ?? null,
    error.message,
    { retryAfterMs: retryAfterMs(response.headers.get("Retry-After")) },
  );
}
export interface ClientOptions {
  baseUrl: string;
  apiKey: string;
  environment: "sandbox" | "production";
  timeoutMs?: number;
  maxRetries?: number;
  fetch?: typeof fetch;
}
export interface CallOptions {
  idempotencyKey?: string;
  signal?: AbortSignal;
}
/**
 * The route's input checked against the contract, idempotency key included, or the local refusal:
 * what `call` decides before any request.
 */
function accepted<K extends RouteName>(name: K, input: RequestOf<K>, options: CallOptions) {
  const route = routes[name];
  const parsed = route.input.safeParse(input);
  if (!parsed.success) throw inputRefusal(parsed.error, input);
  const key = options.idempotencyKey;
  // Without the key, repeating a `with-key` write would create a second resource. A key the
  // caller did pass, even an empty one, is checked: dropping it would lose the protection.
  const keyed = route.retry === "idempotent" || (route.retry === "with-key" && key !== undefined);
  if (keyed && !new RegExp(route.idempotencyPattern).test(key ?? ""))
    // An empty key is the API's missing one, but where the key is optional nothing is missing.
    throw !key && route.retry === "idempotent"
      ? refused(
          "IDEMPOTENCY_KEY_REQUIRED",
          "idempotencyKey",
          "Informe idempotencyKey nas opções desta escrita.",
        )
      : refused(
          "IDEMPOTENCY_KEY_INVALID",
          "idempotencyKey",
          `idempotencyKey fora do formato da rota: ${route.idempotencyPattern}`,
        );
  return { route, parsed, keyed };
}
type ResourceOperation = {
  operation: string;
  path: readonly string[];
  query: readonly string[];
  params: boolean;
  transfer: boolean;
};
type Transfer = (input: Record<string, unknown>, signal?: AbortSignal) => Promise<Uint8Array>;
/**
 * Calls one generated resource method: path arguments by position, then the params object,
 * whose query names go to the query and every other field to the body, then the options of
 * `call`. Validation, retries, timeout and idempotency are those of `call`; a binary download
 * goes to the client method of the same name, with only the signal.
 */
function invoke(client: FreecorpsClient, operation: ResourceOperation, args: unknown[]) {
  const path = Object.fromEntries(operation.path.map((name, i) => [name, args[i]]));
  const params = (operation.params ? args[operation.path.length] : undefined) ?? {};
  const options = args[operation.path.length + Number(operation.params)] as CallOptions | undefined;
  if (typeof params !== "object" || Array.isArray(params))
    return Promise.reject(
      refused("INVALID_TYPE", null, "Os parâmetros do método precisam ser um objeto."),
    );
  if (operation.transfer)
    return (client[operation.operation as keyof FreecorpsClient] as Transfer).call(
      client,
      { ...params, ...path },
      options?.signal,
    );
  const query: Record<string, unknown> = {};
  const body: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params))
    (operation.query.includes(key) ? query : body)[key] = value;
  return client.call(operation.operation as RouteName, { path, query, body } as never, options);
}
function resources(client: FreecorpsClient): Resources {
  const operations: Record<string, Record<string, ResourceOperation>> = resourceOperations;
  return Object.fromEntries(
    Object.entries(operations).map(([resource, methods]) => [
      resource,
      Object.fromEntries(
        Object.entries(methods).map(([method, operation]) => [
          method,
          (...args: unknown[]) => invoke(client, operation, args),
        ]),
      ),
    ]),
  ) as unknown as Resources;
}
// The resource objects (`client.companies`, `client.documents`...) come from the generated
// packages/sdk/src/resources.ts; the interface adds their types to the class.
// oxlint-disable-next-line typescript/no-unsafe-declaration-merging -- The constructor assigns every member of Resources.
export interface FreecorpsClient extends Resources {}
/** No ambient configuration: the caller owns credentials, environment and network. */
// oxlint-disable-next-line typescript/no-unsafe-declaration-merging -- The constructor assigns every member of Resources.
export class FreecorpsClient {
  private readonly origin: string;
  private readonly settings: ClientOptions;
  private readonly send: (input: URL, init: RequestInit) => Promise<Response>;
  constructor(options: ClientOptions) {
    const url = new URL(options.baseUrl);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !["", "/"].includes(url.pathname) ||
      (url.protocol !== "https:" &&
        !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
    )
      throw new Error("baseUrl deve ser uma origem HTTPS ou localhost HTTP.");
    if (
      !Number.isSafeInteger(options.timeoutMs ?? 30_000) ||
      (options.timeoutMs ?? 30_000) < 1 ||
      (options.timeoutMs ?? 30_000) > maxDelay ||
      !Number.isSafeInteger(options.maxRetries ?? 2) ||
      (options.maxRetries ?? 2) < 0 ||
      (options.maxRetries ?? 2) > 5
    )
      throw new Error("Timeout ou limite de retentativas inválido.");
    this.origin = url.origin;
    this.settings = { ...options };
    // Called as a plain function, never as a method of the client: Cloudflare Workers refuse
    // fetch with another `this` ("illegal invocation"). The default is read at call time.
    const custom = options.fetch;
    this.send = custom
      ? (input, init) => custom(input, init)
      : (input, init) => globalThis.fetch(input, init);
    Object.assign(this, resources(this));
  }
  /**
   * A redirect never carries the API key elsewhere. `redirect: "manual"` is the mode every runtime
   * accepts (Workers reject "error"); any 3xx, or the browser's opaque redirect, fails as a network
   * error before its destination is requested.
   */
  private async fetchWithoutRedirect(url: URL, init: RequestInit): Promise<Response> {
    const response = await this.send(url, { ...init, redirect: "manual" });
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel().catch(() => undefined);
      throw new TypeError("Redirecionamento recusado.");
    }
    return response;
  }
  async call<K extends RouteName>(
    name: K,
    input: RequestOf<K>,
    options: CallOptions = {},
  ): Promise<ResponseOf<K>> {
    return this.request(name, input, options);
  }
  /** `call`, with no retry leaving after `until` (epoch ms): the deadline of a whole wait. */
  private async request<K extends RouteName>(
    name: K,
    input: RequestOf<K>,
    options: CallOptions,
    until = Infinity,
  ): Promise<ResponseOf<K>> {
    const { route, parsed, keyed } = accepted(name, input, options);
    const key = options.idempotencyKey;
    const url = new URL(
      routePath(route.path, parsed.data.path as Record<string, unknown>),
      this.origin,
    );
    for (const [key, value] of Object.entries(parsed.data.query))
      if (value !== undefined) url.searchParams.set(key, String(value));
    const timeoutMs = this.settings.timeoutMs ?? 30_000;
    const expires = performance.now() + timeoutMs;
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
    /**
     * Waits before the next attempt. A wait that does not fit in the deadline fails right away with
     * the failure in hand: waiting would only turn it into a `TIMEOUT` without its cause (#1147).
     * `detail` says the retry never left, so the refusal does not read as the final outcome (#1277).
     * The backoff has no jitter: at most five short retries, and a 429 brings its own instant.
     */
    const pause = async (delay: number, failure: FreecorpsError) => {
      const unsent = () => {
        const note = `a nova tentativa não foi enviada: o prazo de ${timeoutMs} ms da chamada não a permitia`;
        return rebuild(failure, { detail: failure.detail ? `${failure.detail} (${note})` : note });
      };
      if (!options.signal?.aborted && delay >= expires - performance.now()) throw unsent();
      // It fits in the deadline, so only the caller can cancel it.
      await sleep(delay, options.signal);
      // The sleep may end late, before the timers that cancel at `expires` and `until` run.
      if (expires <= performance.now()) throw unsent();
      if (until <= Date.now()) throw failure;
    };
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.settings.apiKey}`,
      "X-Environment": this.settings.environment,
      "Content-Type": "application/json",
    };
    if (key) headers["Idempotency-Key"] = key;
    const body = route.method === "GET" ? undefined : JSON.stringify(parsed.data.body);
    const repeatable = route.retry === "read" || keyed;
    const retries = repeatable ? (this.settings.maxRetries ?? 2) : 0;
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await this.fetchWithoutRedirect(url, {
          method: route.method,
          headers,
          body,
          signal,
        });
      } catch {
        if (signal.aborted)
          throw new FreecorpsError(0, options.signal?.aborted ? "ABORTED" : "TIMEOUT", null);
        const failure = new FreecorpsError(0, "NETWORK_ERROR", null, repeatable);
        if (attempt >= retries) throw failure;
        await pause(200 * 2 ** attempt, failure);
        continue;
      }
      let data: unknown;
      try {
        data = await response.json();
      } catch {
        if (signal.aborted)
          throw new FreecorpsError(
            response.status,
            options.signal?.aborted ? "ABORTED" : "TIMEOUT",
            response.headers.get("X-Request-Id"),
          );
        // Gateways may return HTML, plain text or an empty body during an outage.
        // The status still governs safe retries; malformed successes remain errors.
      }
      if (response.ok) {
        const checked = tolerant(route.output).safeParse(data);
        if (response.status !== route.status || !checked.success)
          throw new FreecorpsError(
            response.status,
            "INVALID_RESPONSE",
            response.headers.get("X-Request-Id"),
            false,
            null,
            [],
            null,
            null,
            checked.success
              ? `status ${response.status}, o contrato documenta ${route.status}`
              : responseIssue(checked.error),
          );
        return checked.data as ResponseOf<K>;
      }
      const failure = parseError(data);
      const retryable =
        repeatable &&
        transientStatus(response.status) &&
        (!failure.success || failure.data.error.retryable);
      const refusedBy = refusal(response, data, retryable);
      // Without `Retry-After`, a 429 is an action limit of the whole minute or two exports still
      // running (#1146): a retry within a second meets the same refusal and spends the key's calls.
      const noInstant = response.status === 429 && refusedBy.retryAfterMs === null;
      if (attempt >= retries || !retryable || noInstant) throw refusedBy;
      await pause(refusedBy.retryAfterMs ?? 200 * 2 ** attempt, refusedBy);
    }
  }
  private async transfer<T>(
    url: URL,
    init: RequestInit,
    consume: (response: Response, signal: AbortSignal) => Promise<T>,
    callerSignal?: AbortSignal,
  ): Promise<T> {
    const timeout = AbortSignal.timeout(this.settings.timeoutMs ?? 30_000);
    const signal = callerSignal ? AbortSignal.any([timeout, callerSignal]) : timeout;
    let response: Response | undefined;
    try {
      response = await this.fetchWithoutRedirect(url, { ...init, signal });
      return await consume(response, signal);
    } catch (error) {
      if (error instanceof FreecorpsError) throw error;
      throw new FreecorpsError(
        response?.status ?? 0,
        signal.aborted
          ? callerSignal?.aborted
            ? "ABORTED"
            : "TIMEOUT"
          : response
            ? "INVALID_RESPONSE"
            : "NETWORK_ERROR",
        response?.headers.get("X-Request-Id") ?? null,
        !response && !signal.aborted && (init.method ?? "GET") === "GET",
      );
    }
  }
  /** Upload tickets are one-use. On a lost response, inspect the import before obtaining another. */
  async upload(
    ticket: { url: string; token: string },
    bytes: Uint8Array,
    signal?: AbortSignal,
  ): Promise<void> {
    const url = new URL(ticket.url);
    if (
      url.origin !== this.origin ||
      url.pathname !== "/v1/import-upload" ||
      url.search ||
      url.hash ||
      url.username ||
      url.password
    )
      throw new FreecorpsError(0, "UPLOAD_ORIGIN_INVALID", null);
    return this.transfer(
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/xml", "X-Upload-Token": ticket.token },
        body: new Uint8Array(bytes),
      },
      async (response) => {
        const result: unknown = await response.json();
        if (!response.ok) {
          const failure = refusal(response, result, false);
          if (failure.code !== "INVALID_RESPONSE") throw failure;
        }
        if (response.status !== 200 || !tolerant(uploadResponse).safeParse(result).success)
          throw new FreecorpsError(
            response.status,
            "INVALID_RESPONSE",
            response.headers.get("X-Request-Id"),
          );
      },
      signal,
    );
  }
  /** Binary reads do not retry automatically. The API rechecks access before returning bytes. */
  async downloadOriginal(
    input: { artifactId: string; companyId: string },
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    requireIds({ artifactId: input.artifactId, companyId: input.companyId });
    return this.companyFile("/v1/document-artifacts/{artifactId}/original", input, signal);
  }
  /**
   * DANFE PDF of an NF-e 55 document, generated from its preserved XML and cancellation events.
   * The first call may render the file and take a few seconds. Same rules as `downloadOriginal`:
   * no automatic retry, access checked again before the bytes leave.
   */
  async downloadDanfe(
    input: { documentId: string; companyId: string },
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    requireIds({ documentId: input.documentId, companyId: input.companyId });
    return this.companyFile("/v1/documents/{documentId}/danfe", input, signal, ["application/pdf"]);
  }
  /**
   * Preserved artifact of an issuance (DPS, NFS-e, cancellation XML or the DANFSe PDF), by the artifact id
   * listed in `issuance.artifacts`. Same rules as `downloadOriginal`: no automatic retry, access
   * checked again before the bytes leave.
   */
  async downloadIssuanceArtifact(
    input: { issuanceId: string; artifactId: string; companyId: string },
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    requireIds({
      issuanceId: input.issuanceId,
      artifactId: input.artifactId,
      companyId: input.companyId,
    });
    return this.companyFile("/v1/issuances/{issuanceId}/artifacts/{artifactId}", input, signal);
  }
  /**
   * Preserved XML of an NF-e issuance (the signed NFe or the `nfeProc` with the protocol), by the
   * artifact id listed in `nfeIssuance.artifacts`. Same rules as `downloadOriginal`: no automatic
   * retry, access checked again before the bytes leave.
   */
  async downloadNfeIssuanceArtifact(
    input: { issuanceId: string; artifactId: string; companyId: string },
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    requireIds({
      issuanceId: input.issuanceId,
      artifactId: input.artifactId,
      companyId: input.companyId,
    });
    return this.companyFile("/v1/nfe-issuances/{issuanceId}/artifacts/{artifactId}", input, signal);
  }
  /**
   * Every item of a paginated list, following `nextCursor` page by page until the last one. The
   * input is the one of `call`; `query.cursor`, when given, is where it starts. Each page is one
   * `call`, with its validation, retries, timeout and `signal`. Works on every list of
   * `paginatedRoutes`, whatever the page format (#661).
   */
  paginate<K extends PaginatedRoute>(
    name: K,
    input: RequestOf<K>,
    options: CallOptions = {},
  ): AsyncGenerator<PageItem<K>, void, undefined> {
    return paginate(this, name, input, options);
  }
  /**
   * Reads the operation until it stops: `succeeded`, `failed` or `paused` (which waits for a
   * person or a retry). Starts at one read per second and backs off up to ten seconds, waits the
   * `Retry-After` of a 429, and fails with `WAIT_TIMEOUT` after `timeoutMs` (five minutes by
   * default) or `ABORTED` when `signal` is cancelled. Timing out does not stop the operation.
   */
  waitForOperation(operationId: string, options: WaitOptions = {}): Promise<FinishedOperation> {
    return waitForOperation(
      (input, call, until) => this.request("getOperation", input, call, until),
      operationId,
      options,
    );
  }
  /**
   * The parts of a finished export, one at a time and in sequence: each gets a fresh ticket just
   * before its download, and its size and SHA-256 are checked against the manifest. Fails with
   * `EXPORT_NOT_READY` while the export runs and `EXPORT_UNAVAILABLE` when it failed, was revoked
   * or expired.
   */
  downloadExport(
    exportId: string,
    options: DownloadExportOptions = {},
  ): AsyncGenerator<ExportFile, void, undefined> {
    return downloadExport(
      this,
      (token, signal) =>
        this.binary(new URL("/v1/export-download", this.origin), signal, {
          "X-Download-Token": token,
        }),
      exportId,
      options,
    );
  }
  /**
   * Imports XML files in one call: reserves them under `idempotencyKey`, sends the bytes of each
   * file still waiting, confirms it and, with `wait`, follows its operation. Repeating the call
   * with the same key and files resumes the same import from its persisted state, without sending
   * bytes again or accepting a second operation.
   */
  importXml(input: ImportXmlInput, options: ImportXmlOptions): Promise<ImportXmlResult> {
    return importXml(
      this,
      (reservation, call) => accepted("reserveImport", reservation, call),
      input,
      options,
    );
  }
  /** A file read with the API key; `types` are the documented ones besides the generic. */
  private companyFile(
    template: string,
    input: { companyId: string },
    signal?: AbortSignal,
    types: readonly string[] = [],
  ): Promise<Uint8Array> {
    const url = new URL(routePath(template, { ...input }), this.origin);
    url.searchParams.set("companyId", input.companyId);
    const headers = {
      Authorization: `Bearer ${this.settings.apiKey}`,
      "X-Environment": this.settings.environment,
    };
    return this.binary(url, signal, headers, types);
  }
  /** Without `types`, the caller checks the bytes itself, as an export part does by its hash. */
  private async binary(
    url: URL,
    signal: AbortSignal | undefined,
    headers: Record<string, string>,
    types?: readonly string[],
  ): Promise<Uint8Array> {
    return this.transfer(
      url,
      { headers },
      async (response, reading) => {
        if (!response.ok) {
          const data: unknown = await response.json().catch((error: unknown) => {
            if (reading.aborted) throw error;
            // The body of a gateway, as in `call`: the status classifies the failure.
          });
          throw refusal(response, data);
        }
        if (response.status !== 200)
          throw new FreecorpsError(
            response.status,
            "INVALID_RESPONSE",
            response.headers.get("X-Request-Id"),
          );
        if (types) await requireType(response, types);
        return new Uint8Array(await response.arrayBuffer());
      },
      signal,
    );
  }
}
