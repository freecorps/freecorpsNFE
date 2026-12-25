// SPDX-License-Identifier: MIT
// Copyright (c) 2026 FREECORPS TECNOLOGIA DA INFORMACAO LTDA

import type { PublicErrorReason } from "../../contracts/src/errors.js";

export class FreecorpsError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | null;
  readonly retryable: boolean;
  /** Request field refused (`taker.document`), by the API or before the request, when known. */
  readonly field: string | null;
  /** Profile fields the issuance still needs (`NFSE_ROUTE_PROFILE_INCOMPLETE`). */
  readonly missing: readonly string[];
  /** Epoch ms from which the capture may be resumed (`SOURCE_COOLDOWN`), when the API said. */
  readonly nextAllowedAt: number | null;
  /** Which check refused the request (`MALFORMED_JSON`, `REQUIRED`), when known. */
  readonly reason: string | null;
  /**
   * The API's or the SDK's own message, also appended to `message`; null when there is none. When the
   * deadline kept a retry from leaving, it says so, after the API's message or alone.
   */
  readonly detail: string | null;
  /** Milliseconds the API asked to wait (`Retry-After`, as on `RATE_LIMITED`); null when absent. */
  readonly retryAfterMs: number | null;
  /**
   * From `paginate`: the cursor of the page that failed (null for the first page). Passing it as
   * `query.cursor` resumes the list at that page, after the items already delivered. Also null
   * when the API repeats a cursor (`INVALID_RESPONSE`): that list has no point to resume from.
   */
  readonly cursor: string | null;
  constructor(
    status: number,
    code: string,
    requestId: string | null,
    retryable = false,
    field: string | null = null,
    missing: readonly string[] = [],
    nextAllowedAt: number | null = null,
    reason: string | null = null,
    detail: string | null = null,
    extra: { retryAfterMs?: number | null; cursor?: string | null; cause?: unknown } = {},
  ) {
    super(
      detail ? `Freecorps: ${code}: ${detail}` : `Freecorps: ${code}`,
      "cause" in extra ? { cause: extra.cause } : undefined,
    );
    this.name = "FreecorpsError";
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.retryable = retryable;
    this.field = field;
    this.missing = missing;
    this.nextAllowedAt = nextAllowedAt;
    this.reason = reason;
    this.detail = detail;
    this.retryAfterMs = extra.retryAfterMs ?? null;
    this.cursor = extra.cursor ?? null;
  }
}

/**
 * A refusal decided before any request: `INVALID_REQUEST` with status 0 and the API's `reason`.
 * `detail` never carries the refused value, which may be a secret or fiscal data.
 */
export const refused = (reason: PublicErrorReason, field: string | null, detail: string) =>
  new FreecorpsError(0, "INVALID_REQUEST", null, false, field, [], null, reason, detail);

/** The same error with another detail, cursor or cause; the rest is kept. */
export function rebuild(
  error: FreecorpsError,
  changes: { detail?: string; cursor?: string | null; cause?: unknown },
) {
  return new FreecorpsError(
    error.status,
    error.code,
    error.requestId,
    error.retryable,
    error.field,
    error.missing,
    error.nextAllowedAt,
    error.reason,
    changes.detail ?? error.detail,
    {
      retryAfterMs: error.retryAfterMs,
      cursor: "cursor" in changes ? changes.cursor : error.cursor,
      ...("cause" in changes
        ? { cause: changes.cause }
        : "cause" in error
          ? { cause: error.cause }
          : {}),
    },
  );
}

/** The longest delay every runtime's timer accepts. */
export const maxDelay = 2_147_483_647;

/**
 * Milliseconds of a `Retry-After` header, in seconds or as an HTTP date; null when absent or
 * unreadable. The value is capped to what a timer accepts.
 */
export function retryAfterMs(header: string | null): number | null {
  if (header === null) return null;
  const delay = /^\d+$/.test(header)
    ? Number(header) * 1000
    : Math.max(0, Date.parse(header) - Date.now());
  return Number.isFinite(delay) ? Math.min(delay, maxDelay) : null;
}

/** Waits `ms`, or fails with `ABORTED` when the caller's `signal` is cancelled. */
export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(new FreecorpsError(0, "ABORTED", null));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
  });
