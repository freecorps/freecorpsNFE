/**
 * #425: reports an account created from a Google Ads click through Google's Data Manager API,
 * the API Google requires for new offline conversion integrations since 15/06/2026
 * (`uploadClickConversions` of the Google Ads API refuses projects outside its allowlist).
 *
 * One event per account, with a `transactionId` derived from the account: Google uses the first
 * event it receives with a `transactionId` in the conversion action and counts no other for it,
 * so retrying after a timeout sends the same event again instead of a second conversion.
 */

export { adClickId } from "../../ad-click";

export type AdConversionCredentials = {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  /** The Google Ads account that owns the conversion action, 10 digits. */
  accountId: string;
  /** The account the OAuth user reaches it through, when it is a manager; else the same. */
  loginAccountId: string;
  /** The numeric id of the `UPLOAD_CLICKS` conversion action. */
  conversionActionId: string;
};

/**
 * The credentials of the deployment, or null when any is missing or malformed: the report then
 * settles as `GOOGLE_ADS_NOT_CONFIGURED` instead of calling Google.
 */
export function adConversionCredentials(
  env: Readonly<Record<string, string | undefined>>,
): AdConversionCredentials | null {
  const digits = (value: string | undefined) =>
    (value ?? "").replaceAll("-", "").match(/^\d{10}$/)?.[0] ?? null;
  const accountId = digits(env.GOOGLE_ADS_ACCOUNT_ID);
  const loginAccountId = env.GOOGLE_ADS_LOGIN_ACCOUNT_ID
    ? digits(env.GOOGLE_ADS_LOGIN_ACCOUNT_ID)
    : accountId;
  const conversionActionId = /^\d{1,20}$/.test(env.GOOGLE_ADS_CONVERSION_ACTION_ID ?? "")
    ? env.GOOGLE_ADS_CONVERSION_ACTION_ID!
    : null;
  const clientId = env.GOOGLE_DATA_MANAGER_CLIENT_ID ?? "";
  const clientSecret = env.GOOGLE_DATA_MANAGER_CLIENT_SECRET ?? "";
  const refreshToken = env.GOOGLE_DATA_MANAGER_REFRESH_TOKEN ?? "";
  if (!accountId || !loginAccountId || !conversionActionId) return null;
  if (!clientId || !clientSecret || !refreshToken) return null;
  return { clientId, clientSecret, refreshToken, accountId, loginAccountId, conversionActionId };
}

export type AdConversionOutcome =
  | { kind: "sent"; requestId: string }
  | { kind: "retry"; reason: string }
  | { kind: "refused"; reason: string };

/** A stable, opaque id per account: the hash of its id, never the id itself. */
export async function transactionIdOf(userId: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(userId));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0"));
  return `signup-${hex.join("").slice(0, 32)}`;
}

/** Google's error reason (`ErrorInfo.reason`, else the canonical status), never its message. */
async function reasonOf(response: Response) {
  try {
    const body: unknown = await response.json();
    const error = (body as { error?: { status?: unknown; details?: unknown } })?.error;
    const details = Array.isArray(error?.details) ? error.details : [];
    for (const detail of details) {
      const reason = (detail as { reason?: unknown })?.reason;
      if (typeof reason === "string" && /^[A-Z0-9_]{1,80}$/.test(reason)) return reason;
    }
    if (typeof error?.status === "string" && /^[A-Z_]{1,80}$/.test(error.status))
      return error.status;
  } catch {
    // Not JSON: the HTTP status below is the reason.
  }
  return `HTTP_${response.status}`;
}

/** Each call gives up before the action's own limit; a hung call is a transient failure. */
const TIMEOUT = 20_000;

/** 429, 5xx and the network repeat; any other refusal is final. */
const transient = (status: number) => status === 429 || status >= 500;

export async function reportSignup(
  conversion: { userId: string; gclid: string; signedUpAt: number },
  credentials: AdConversionCredentials,
  fetcher: typeof fetch = fetch,
): Promise<AdConversionOutcome> {
  let token: Response;
  try {
    token = await fetcher("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      signal: AbortSignal.timeout(TIMEOUT),
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
        refresh_token: credentials.refreshToken,
      }),
    });
  } catch {
    return { kind: "retry", reason: "OAUTH_UNAVAILABLE" };
  }
  if (!token.ok)
    return transient(token.status)
      ? { kind: "retry", reason: "OAUTH_UNAVAILABLE" }
      : { kind: "refused", reason: "OAUTH_REFUSED" };
  let accessToken: unknown;
  try {
    accessToken = ((await token.json()) as { access_token?: unknown })?.access_token;
  } catch {
    accessToken = undefined;
  }
  if (typeof accessToken !== "string" || !accessToken)
    return { kind: "retry", reason: "OAUTH_UNAVAILABLE" };
  const account = (accountId: string) => ({ accountType: "GOOGLE_ADS", accountId });
  let response: Response;
  try {
    response = await fetcher("https://datamanager.googleapis.com/v1/events:ingest", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(TIMEOUT),
      body: JSON.stringify({
        destinations: [
          {
            operatingAccount: account(credentials.accountId),
            loginAccount: account(credentials.loginAccountId),
            productDestinationId: credentials.conversionActionId,
          },
        ],
        events: [
          {
            adIdentifiers: { gclid: conversion.gclid },
            // RFC 3339 in UTC: the instant the account was created.
            eventTimestamp: new Date(conversion.signedUpAt).toISOString(),
            transactionId: await transactionIdOf(conversion.userId),
            eventSource: "WEB",
          },
        ],
      }),
    });
  } catch {
    return { kind: "retry", reason: "GOOGLE_UNAVAILABLE" };
  }
  if (!response.ok)
    return {
      kind: transient(response.status) ? "retry" : "refused",
      reason: await reasonOf(response),
    };
  try {
    const requestId = ((await response.json()) as { requestId?: unknown })?.requestId;
    if (typeof requestId === "string" && requestId) return { kind: "sent", requestId };
  } catch {
    // Accepted without a readable id still counts as accepted.
  }
  return { kind: "sent", requestId: "" };
}
