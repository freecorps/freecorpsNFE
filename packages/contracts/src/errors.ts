// SPDX-License-Identifier: MIT
// Copyright (c) 2026 FREECORPS TECNOLOGIA DA INFORMACAO LTDA
/**
 * The public error vocabulary without zod, which `external.ts` re-exports. The backend imports it
 * from here: a Convex function evaluates its imports on every call, and a mutation that only
 * refuses with a code would build every REST schema (#947).
 */
export const publicErrorStatus = {
  STREAM_CONFLICT: 409,
  CAPTURE_PAUSED: 409,
  // The source (656) holds the capture until `nextAllowedAt`: a conflict with the stream's state,
  // like CAPTURE_PAUSED, not our rate limit (429); retryable at that instant, not in a loop.
  SOURCE_COOLDOWN: 409,
  CERTIFICATE_UNAVAILABLE: 409,
  CAPTURE_DEMONSTRATION_DENIED: 400,
  // #542: the CT-e distribution asks with a numeric CNPJ and the state of the company's address.
  CAPTURE_COMPANY_UNSUPPORTED: 400,
  INVALID_API_KEY: 401,
  NOT_FOUND: 404,
  SCOPE_DENIED: 403,
  ENVIRONMENT_DENIED: 403,
  INVALID_REQUEST: 400,
  INVALID_QUERY: 400,
  INVALID_CURSOR: 400,
  INVALID_PAGINATION: 400,
  ORIGINAL_UNAVAILABLE: 404,
  // #402: the document has no DANFE (not a complete NF-e 55) or the generator refused its XML.
  DANFE_UNAVAILABLE: 409,
  IDEMPOTENCY_CONFLICT: 409,
  OPERATION_CONFLICT: 409,
  RECONCILIATION_REQUIRED: 409,
  ATTEMPTS_EXHAUSTED: 409,
  RECOVERY_BUDGET_EXHAUSTED: 409,
  ACCESS_REVOKED: 409,
  INVALID_FILE: 400,
  FILE_TOO_LARGE: 413,
  UPLOAD_EXPIRED: 409,
  ALREADY_ACCEPTED: 409,
  RATE_LIMITED: 429,
  ENDPOINT_LIMIT: 409,
  ENDPOINT_CHANGED: 409,
  ROTATION_IN_PROGRESS: 409,
  // The organization is in cold custody (ADR 0009, §3): its fiscal data and admissions wait for
  // the reactivation. A conflict with the organization's state, never a missing permission.
  ORGANIZATION_ARCHIVED: 409,
  // The company is archived (#1040): it keeps its reads and refuses new operations.
  COMPANY_ARCHIVED: 409,
  // NFS-e issuance (docs/plataforma/ISSUANCE.md). Request fields: 400; company/profile state: 409.
  ISSUANCE_PRODUCTION_DISABLED: 403,
  ISSUANCE_DEMONSTRATION_DENIED: 400,
  NFSE_PROFILE_REQUIRED: 409,
  NFSE_ACTIVITY_NOT_FOUND: 400,
  NFSE_ROUTE_UNSUPPORTED: 409,
  NFSE_ROUTE_PROFILE_INCOMPLETE: 409,
  ISSUANCE_FIELD_INVALID: 400,
  ISSUANCE_TAKER_DOCUMENT_INVALID: 400,
  ISSUANCE_TAKER_NIF_INVALID: 400,
  ISSUANCE_TAKER_INVALID: 400,
  ISSUANCE_EXPORT_TAKER_REQUIRED: 400,
  ISSUANCE_EXPORT_CURRENCY_REQUIRED: 400,
  ISSUANCE_CURRENCY_INVALID: 400,
  ISSUANCE_CURRENCY_UNSUPPORTED: 400,
  ISSUANCE_AMOUNT_INVALID: 400,
  ISSUANCE_ISS_RATE_INVALID: 400,
  ISSUANCE_ISS_RATE_REQUIRED: 400,
  ISSUANCE_ISS_RATE_NOT_ALLOWED: 400,
  ISSUANCE_ISS_NOT_LEVIED: 400,
  ISSUANCE_WITHHOLDING_INVALID: 400,
  ISSUANCE_COMPETENCE_INVALID: 400,
  ISSUANCE_COMPETENCE_FUTURE: 400,
  ISSUANCE_DATE_INVALID: 400,
  ISSUANCE_DATE_FUTURE: 400,
  ISSUANCE_INVOICE_DATE_REQUIRED: 400,
  ISSUANCE_INVOICE_DATE_NOT_ALLOWED: 400,
  ISSUANCE_ISSUER_EMAIL_REQUIRED: 400,
  DPS_NUMBER_EXHAUSTED: 409,
  CANCEL_REASON_INVALID: 400,
  ISSUANCE_NOT_CANCELLABLE: 409,
  ISSUANCE_TRANSPORT_CHANGED: 409,
  // NF-e 55 issuance (docs/plataforma/NFE-ISSUANCE.md). Request: 400; company, profile, number: 409.
  NFE_ISSUANCE_PRODUCTION_UNAVAILABLE: 403,
  NFE_PROFILE_REQUIRED: 409,
  NFE_PROFILE_INVALID: 409,
  NFE_AUTHORIZER_UF_UNSUPPORTED: 409,
  NFE_NUMBER_EXHAUSTED: 409,
  NFE_ISSUE_FIELD_INVALID: 400,
  NFE_ISSUE_TEXT_INVALID: 400,
  NFE_ISSUE_VALUE_INVALID: 400,
  NFE_ISSUE_CNPJ_INVALID: 400,
  NFE_ISSUE_STATE_INVALID: 400,
  NFE_ISSUE_CITY_STATE_MISMATCH: 400,
  NFE_ISSUE_GTIN_INVALID: 400,
  NFE_ISSUE_OPERATION_UNSUPPORTED: 400,
  NFE_ISSUE_GROUP_UNSUPPORTED: 400,
  NFE_ISSUE_ITEM_TOTAL_MISMATCH: 400,
  NFE_ISSUE_TAX_AMOUNT_MISMATCH: 400,
  NFE_ISSUE_TOTAL_MISMATCH: 400,
  NFE_ISSUE_PAYMENT_UNSUPPORTED: 400,
  NFE_ISSUE_PAYMENT_MISMATCH: 400,
  // NF-e cancellation and voiding (#595). Justification and range: 400; state of the invoice: 409.
  NFE_JUSTIFICATION_INVALID: 400,
  NFE_ISSUANCE_NOT_CANCELLABLE: 409,
  NFE_CANCEL_DEADLINE_EXPIRED: 409,
  NFE_EVENT_TRANSPORT_UNAVAILABLE: 409,
  NFE_VOIDING_INVALID: 400,
  NFE_VOIDING_RANGE_TOO_LARGE: 400,
  NFE_VOIDING_NUMBER_UNKNOWN: 409,
  NFE_VOIDING_NUMBER_NOT_VOIDABLE: 409,
  NFE_VOIDING_NUMBER_PENDING: 409,
  NFE_VOIDING_RANGE_MIXED: 409,
  // #660: a method the public address (the Worker) does not forward (`DELETE`, `PUT`). The backend
  // answers any other unrouted method as `NOT_FOUND` with `UNKNOWN_ROUTE`, as its 404 did before.
  METHOD_NOT_ALLOWED: 405,
  UNAVAILABLE: 503,
} as const;
/**
 * Machine-readable cause of a refusal (#660), beside `code`: `code` and the status stay the
 * contract a client branches on, and `reason` says which check refused the request.
 */
export const publicErrorReasons = [
  "MALFORMED_JSON",
  "UNSUPPORTED_MEDIA_TYPE",
  "BODY_REQUIRED",
  "BODY_TOO_LARGE",
  "URL_TOO_LONG",
  "IDEMPOTENCY_KEY_REQUIRED",
  "IDEMPOTENCY_KEY_INVALID",
  "DUPLICATE_PARAMETER",
  "UNKNOWN_PARAMETER",
  "UNKNOWN_FIELD",
  "REQUIRED",
  "INVALID_TYPE",
  "INVALID_FORMAT",
  "INVALID_VALUE",
  "BELOW_MINIMUM",
  "ABOVE_MAXIMUM",
  "ENVIRONMENT_REQUIRED",
  "ENVIRONMENT_UNKNOWN",
  "UNKNOWN_ROUTE",
  // #1157: with `NOT_FOUND`, only about a company the key itself reaches.
  "SCOPE_NOT_GRANTED",
] as const;
export type PublicErrorReason = (typeof publicErrorReasons)[number];
/** A dotted path the contract chose, or a name within its narrow pattern; never free text. */
export const publicField = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z][A-Za-z0-9_.]{0,79}$/.test(value);

/** What the cause needs from a schema issue (zod's), without importing zod here. */
export type RequestIssue = { code: string; path: readonly PropertyKey[]; keys?: readonly string[] };
/**
 * The issue that explains a refused request. An unknown name comes first: a misspelled field also
 * reads as a missing one, and naming the misspelling is what fixes the request.
 */
export const requestIssue = (issues: readonly RequestIssue[]): RequestIssue | undefined =>
  issues.find((issue) => issue.code === "unrecognized_keys") ?? issues[0];
/** Whether the caller sent something at `path`, to tell a missing field from a wrong one. */
function sent(input: unknown, path: readonly PropertyKey[]) {
  let value = input;
  for (const key of path) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return false;
    value = (value as Record<PropertyKey, unknown>)[key];
  }
  return value !== undefined;
}
const issueReasons: Record<string, PublicErrorReason> = {
  invalid_type: "INVALID_TYPE",
  invalid_format: "INVALID_FORMAT",
  too_small: "BELOW_MINIMUM",
  too_big: "ABOVE_MAXIMUM",
};
/**
 * The cause of a request `{ path, query, body }` the contract refused, the same in the API (#660)
 * and in the SDK's local check (#1147). `field` is the dotted path inside its part
 * (`files.0.sha256`), when it is printable; the refused value never leaves here.
 */
export function issueCause(
  issue: RequestIssue,
  input: unknown,
): { reason: PublicErrorReason; field?: string } {
  const unknown = issue.code === "unrecognized_keys";
  const path = unknown ? [...issue.path, issue.keys?.[0] ?? ""] : issue.path;
  const field = path.slice(1).map(String).join(".");
  const reason = unknown
    ? issue.path[0] === "query"
      ? "UNKNOWN_PARAMETER"
      : "UNKNOWN_FIELD"
    : issue.code === "invalid_type" && !sent(input, issue.path)
      ? "REQUIRED"
      : (issueReasons[issue.code] ?? "INVALID_VALUE");
  return { reason, ...(publicField(field) ? { field } : {}) };
}
/**
 * Codes the API answers with `retryable: true`. A plan quota keeps the public `RATE_LIMITED`
 * code with `retryable: false`: waiting a minute does not refill it.
 */
export const retryablePublicErrors = ["UNAVAILABLE", "RATE_LIMITED", "SOURCE_COOLDOWN"] as const;
export type RetryablePublicError = (typeof retryablePublicErrors)[number];
