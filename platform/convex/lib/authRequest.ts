import { RateLimiter } from "@freecorps/convex-rate-limiter";
import type { GenericCtx } from "@convex-dev/better-auth";
import type { DataModel } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { components, internal } from "../_generated/api";
import {
  authProxyHeaders,
  boundedAuthBody,
  digest,
  ipBucket,
  verifyAuthRequest,
} from "../../auth-transport";
import { recipientAllowed } from "../../account-policy.mjs";
import { requirePlatformEnvironment } from "../environment";

const limiter = new RateLimiter(components.rateLimiter);
/**
 * The route of an auth request, or null when the path is not in the one spelling the routes use:
 * lowercase segments, with no trailing or repeated slash and no percent-encoding. Better Auth
 * normalizes the path in some of its checks and not in others, so an alias never reaches it, nor
 * the limits below: every accepted request has a single route name.
 */
export function authRoute(request: Request) {
  return /^\/api\/auth((?:\/[a-z0-9._-]+)+)$/.exec(new URL(request.url).pathname)?.[1] ?? null;
}
/** Only these reads transfer their local budget out of Better Auth. */
export function localSessionRoute(request: Request) {
  if (request.method !== "GET") return null;
  const route = authRoute(request);
  return route === "/get-session" || route === "/convex/token" ? route : null;
}
/**
 * The public keys the Convex backend fetches, server to server, to validate the JWTs (#272).
 * They name no session or account, so locally they spend no budget, as in production.
 */
export function localPublicKeys(request: Request) {
  return request.method === "GET" && authRoute(request) === "/convex/jwks";
}

const publicMetadata = new Set(["/convex/jwks", "/convex/.well-known/openid-configuration"]);
const knownRoutes = new Set([
  "/sign-in/email",
  "/sign-up/email",
  "/sign-out",
  "/get-session",
  "/convex/token",
  "/change-email",
  "/revoke-session",
  "/revoke-sessions",
  "/revoke-other-sessions",
  "/list-sessions",
  "/update-user",
  "/email-otp/send-verification-otp",
  "/email-otp/verify-email",
  "/email-otp/request-password-reset",
  "/email-otp/reset-password",
  "/forget-password/email-otp",
  "/two-factor/enable",
  "/two-factor/disable",
  "/two-factor/get-totp-uri",
  "/two-factor/verify-totp",
  "/two-factor/verify-backup-code",
  "/two-factor/generate-backup-codes",
]);
/** Routes that check a password or a second-factor code: the tightest IP window. */
const credentialRoutes = new Set([
  "/sign-in/email",
  "/sign-up/email",
  "/change-email",
  "/two-factor/enable",
  "/two-factor/disable",
  "/two-factor/get-totp-uri",
  "/two-factor/verify-totp",
  "/two-factor/verify-backup-code",
  "/two-factor/generate-backup-codes",
]);

export const accountInitiationRoutes = new Set([
  "/sign-up/email",
  "/email-otp/send-verification-otp",
  "/email-otp/request-password-reset",
  "/forget-password/email-otp",
]);
/** Password sign-ins one account accepts per 15 minutes from one IP range. */
export const SIGN_IN_PER_ACCOUNT_IP = 10;
/** Password sign-ins one account accepts per 15 minutes, across every IP. */
export const SIGN_IN_PER_ACCOUNT = 100;

/** The normalized `email` of a JSON body, or null; Better Auth answers a malformed body itself. */
export function emailOf(body: Uint8Array) {
  try {
    const input: unknown = JSON.parse(new TextDecoder().decode(body));
    return input && typeof input === "object" && "email" in input && typeof input.email === "string"
      ? input.email.trim().toLowerCase() || null
      : null;
  } catch {
    return null;
  }
}

export function accountRequestAccepted() {
  return Response.json(
    { requestAccepted: true, delivery: "unconfirmed" },
    { status: 202, headers: { "Cache-Control": "no-store" } },
  );
}

export async function prepareAuthRequest(
  ctx: GenericCtx<DataModel>,
  request: Request,
  requestedRoute: string,
): Promise<Request | Response> {
  const { local, accounts, siteUrl } = requirePlatformEnvironment();
  if (local) {
    const route = localSessionRoute(request);
    if (!route) return request;
    if (!("runMutation" in ctx))
      return Response.json({ code: "AUTH_UNAVAILABLE" }, { status: 503 });
    // One atomic, persistent budget per route across all local sessions. Requests
    // cannot postpone the window boundary or choose a bucket with forged IPs.
    const result = await limiter.limit(ctx, "local-auth-session", {
      key: route,
      config: { kind: "fixed window", rate: 30, period: 60_000, capacity: 30, start: 0 },
    });
    if (!result.ok) {
      const retryAfter = String(Math.max(1, Math.ceil(result.retryAfter / 1000)));
      return Response.json(
        { code: "TOO_MANY_REQUESTS" },
        { status: 429, headers: { "Retry-After": retryAfter, "X-Retry-After": retryAfter } },
      );
    }
    return request;
  }
  if (request.method === "GET" && publicMetadata.has(requestedRoute)) return request;
  let ip: string | null = null;
  let body: Uint8Array;
  try {
    body = await boundedAuthBody(request);
  } catch {
    return Response.json({ code: "AUTH_PAYLOAD_TOO_LARGE" }, { status: 413 });
  }
  if (accounts.proxy) {
    ip = await verifyAuthRequest(request, body, accounts.secret);
    if (!ip) return Response.json({ code: "AUTH_PROXY_REQUIRED" }, { status: 403 });
  }
  if (request.method === "POST" && request.headers.get("origin") !== siteUrl)
    return Response.json({ code: "INVALID_ORIGIN" }, { status: 403 });
  // Off mode keeps the historical shared bucket. It never trusts caller-supplied IPs.
  if (!("runMutation" in ctx)) return Response.json({ code: "AUTH_UNAVAILABLE" }, { status: 503 });
  const route = knownRoutes.has(requestedRoute) ? requestedRoute : "other";
  const max = route.includes("email-otp") ? 3 : credentialRoutes.has(route) ? 5 : 30;
  const result = await limiter.limit(ctx, "auth-request", {
    key: await digest(`${ip ? ipBucket(ip) : "no-trusted-ip"}|${route}`),
    config: { kind: "fixed window", rate: max, period: 60_000, capacity: max, start: 0 },
  });
  if (!result.ok) {
    const retryAfter = String(Math.max(1, Math.ceil(result.retryAfter / 1000)));
    return Response.json(
      { code: "TOO_MANY_REQUESTS" },
      { status: 429, headers: { "Retry-After": retryAfter, "X-Retry-After": retryAfter } },
    );
  }
  // The IP window above cannot see an attack spread over many addresses against one account.
  // One range spends only its own share of the account, so it cannot lock the owner out alone;
  // the account-wide ceiling holds a guess spread over many ranges. Spent by someone else, the
  // ceiling still lets in a range the account already got in from, within that range's share (#1048).
  if (request.method === "POST" && route === "/sign-in/email") {
    const email = emailOf(body);
    if (email) {
      const range = ip ? ipBucket(ip) : "no-trusted-ip";
      for (const [name, key, rate] of [
        ["sign-in-account-ip", `${email}|${range}`, SIGN_IN_PER_ACCOUNT_IP],
        ["sign-in-account", email, SIGN_IN_PER_ACCOUNT],
      ] as const) {
        const account = await limiter.limit(ctx, name, {
          key: await digest(key),
          config: { kind: "fixed window", rate, capacity: rate, period: 15 * 60_000, start: 0 },
        });
        if (
          !account.ok &&
          !(
            name === "sign-in-account" &&
            ip &&
            (await ctx.runQuery(internal.accessRecords.knownRange, { email, ip }))
          )
        ) {
          const retryAfter = String(Math.max(1, Math.ceil(account.retryAfter / 1000)));
          return Response.json(
            { code: "TOO_MANY_REQUESTS" },
            { status: 429, headers: { "Retry-After": retryAfter, "X-Retry-After": retryAfter } },
          );
        }
      }
    }
  }
  if (request.method === "POST" && accountInitiationRoutes.has(requestedRoute)) {
    if (!accounts.enabled) return Response.json({ code: "ACCOUNT_FLOW_DISABLED" }, { status: 400 });
    let input: unknown;
    try {
      input = JSON.parse(new TextDecoder().decode(body));
    } catch {
      return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });
    }
    const email =
      input && typeof input === "object" && "email" in input && typeof input.email === "string"
        ? input.email.trim().toLowerCase()
        : "";
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email))
      return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });
    // Run before the allowlist and account lookup, including for unknown/denied emails.
    const recipient = await limitAccountMail(ctx, email);
    if (!recipient.ok) {
      const retryAfter = String(Math.max(1, Math.ceil(recipient.retryAfter / 1000)));
      return Response.json(
        { code: "TOO_MANY_REQUESTS" },
        { status: 429, headers: { "Retry-After": retryAfter, "X-Retry-After": retryAfter } },
      );
    }
    if (!recipientAllowed(accounts, email)) return accountRequestAccepted();
  }
  const headers = new Headers(request.headers);
  // Snapshot before deleting: iterating live Headers would skip adjacent entries.
  const headerNames = Array.from(headers.keys());
  for (const name of headerNames)
    if (
      /^(x-forwarded-|x-real-ip|cf-connecting-|true-client-ip|x-better-auth-forwarded-|x-fnfe-auth-)/i.test(
        name,
      )
    )
      headers.delete(name);
  // No trusted device skips the second factor (`auth.ts`), not even one from before the refusal.
  for (const name of ["cookie", "better-auth-cookie"]) {
    const cookies = headers.get(name);
    if (cookies?.includes("trust_device"))
      headers.set(name, cookies.replace(/[^;]*trust_device[^;]*;?/g, ""));
  }
  if (ip) headers.set(authProxyHeaders.ip, ip);
  return new Request(request.url, {
    method: request.method,
    headers,
    ...(request.method === "POST" ? { body: new Uint8Array(body) } : {}),
  });
}

/** Takes an accepted authenticator code out of use; false when it was already taken. */
export async function claimTotpCode(ctx: GenericCtx<DataModel>, userId: string, code: string) {
  if (!("runMutation" in ctx)) throw new Error("Second factor requires a write context");
  // Better Auth accepts a code for 90 seconds: its own 30, the previous and the next.
  const { ok } = await limiter.limit(ctx, "totp-code", {
    key: await digest(`${userId}|${code}`),
    config: { kind: "token bucket", rate: 1, capacity: 1, period: 90_000 },
  });
  return ok;
}

/** Account mail one address may receive per UTC day, across every route and IP. */
export const ACCOUNT_MAIL_PER_DAY = 10;

/** Invitations one address may receive per UTC day, across every organization and sender. */
export const INVITATION_MAIL_PER_DAY = 10;

const perDay = (rate: number) => ({
  kind: "fixed window" as const,
  rate,
  capacity: rate,
  period: 86_400_000,
  start: 0,
});

/**
 * The day's budget of invitations of one address (#1267). It counts sends, so revoking or a failed
 * delivery gives nothing back. Apart from the account mail: invitations from strangers must not
 * keep the person from recovering the password.
 */
export async function limitInvitationMail(ctx: MutationCtx, email: string) {
  return limiter.limit(ctx, "invitation-mail-day", {
    key: await digest(email.trim().toLowerCase()),
    config: perDay(INVITATION_MAIL_PER_DAY),
  });
}

export async function limitAccountMail(ctx: GenericCtx<DataModel>, email: string) {
  if (!("runMutation" in ctx)) throw new Error("Account mail requires a write context");
  const key = await digest(email.trim().toLowerCase());
  const minute = await limiter.limit(ctx, "account-mail", {
    key,
    config: { kind: "fixed window", rate: 3, capacity: 3, period: 60_000, start: 0 },
  });
  if (!minute.ok) return minute;
  // The minute window alone still lets one inbox receive thousands of messages a day.
  return limiter.limit(ctx, "account-mail-day", { key, config: perDay(ACCOUNT_MAIL_PER_DAY) });
}
