// SPDX-License-Identifier: MIT
// Copyright (c) 2026 FREECORPS TECNOLOGIA DA INFORMACAO LTDA

export class FreecorpsError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | null;
  readonly retryable: boolean;
  /** Request field the API rejected (`taker.document`), when it said which. */
  readonly field: string | null;
  /** Profile fields the issuance still needs (`NFSE_ROUTE_PROFILE_INCOMPLETE`). */
  readonly missing: readonly string[];
  /** Epoch ms from which the capture may be resumed (`SOURCE_COOLDOWN`), when the API said. */
  readonly nextAllowedAt: number | null;
  /** Which check refused the request (`MALFORMED_JSON`, `REQUIRED`), when the API said. */
  readonly reason: string | null;
  /** The API's own message, also appended to `message`; null when it sent none. */
  readonly detail: string | null;
  /** Milliseconds the API asked to wait (`Retry-After`, as on `RATE_LIMITED`); null when absent. */
  readonly retryAfterMs: number | null;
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
    retryAfterMs: number | null = null,
  ) {
    super(detail ? `Freecorps: ${code}: ${detail}` : `Freecorps: ${code}`);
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
    this.retryAfterMs = retryAfterMs;
  }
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

/** Waits `ms`, or fails with `ABORTED` (or `TIMEOUT`, for a deadline signal) when cancelled. */
export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(
        new FreecorpsError(
          0,
          signal?.reason instanceof DOMException && signal.reason.name === "TimeoutError"
            ? "TIMEOUT"
            : "ABORTED",
          null,
        ),
      );
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
  });
