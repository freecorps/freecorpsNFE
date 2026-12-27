import { createClient, type GenericCtx } from "@convex-dev/better-auth";
import { convex, crossDomain } from "@convex-dev/better-auth/plugins";
import { betterAuth } from "better-auth/minimal";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { emailOTP } from "better-auth/plugins/email-otp";
import { twoFactor } from "better-auth/plugins/two-factor";
import { components, internal } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import authConfig from "./auth.config";
import { requirePlatformEnvironment } from "./environment";
import { accountSenderName, createAccountMailProvider } from "./lib/accountMail";
import {
  accountInitiationRoutes,
  accountRequestAccepted,
  authRoute,
  claimTotpCode,
  localPublicKeys,
  localSessionRoute,
  emailOf,
  prepareAuthRequest,
} from "./lib/authRequest";
import { authProxyHeaders } from "../auth-transport";
import { accessHour } from "./accessRecords";

export const authComponent = createClient<DataModel>(components.betterAuth);

// A successful sign-in or Convex token through the signed proxy counts as application access.
// Every live console session asks for the token, so `/get-session`, which the panel sends
// alongside it, adds no record and only raced it into the same row (#580).
const accessRoutes = new Set(["/sign-in/email", "/convex/token"]);
async function accessUser(path: string, response: Response): Promise<unknown> {
  const body = await response.clone().json();
  if (path !== "/convex/token") return body?.user?.id;
  const payload = String(body?.token ?? "").split(".")[1] ?? "";
  const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="))).sub;
}

/** Seconds a session lives after its login, however often it is renewed. */
export const SESSION_MAX_AGE = 30 * 24 * 60 * 60;

/**
 * The renewal of a session, capped at SESSION_MAX_AGE from its login. A renewal whose session
 * is unknown, or already past the ceiling, is refused (`false`): Better Auth then drops it.
 */
export function capSessionRenewal(
  data: { expiresAt?: Date | string | number | null },
  current: { createdAt: Date | string | number } | undefined,
  now: number,
) {
  if (!data.expiresAt) return undefined;
  if (!current) return false;
  const limit = new Date(current.createdAt).getTime() + SESSION_MAX_AGE * 1000;
  if (limit <= now) return false;
  if (new Date(data.expiresAt).getTime() > limit)
    return { data: { ...data, expiresAt: new Date(limit) } };
  return undefined;
}

export function createAuth(ctx: GenericCtx<DataModel>, provision = false) {
  const { local, installation, accounts, siteUrl, convexSiteUrl } = requirePlatformEnvironment();
  const senderName = accountSenderName(installation, accounts.operator);
  // registerRoutesLazy creates this instance for one HTTP request. Better Auth
  // awaits mail but swallows callback errors; retain a safe outcome for the wrapper.
  const delivery = { failure: false };
  // oxlint-disable-next-line freecorps/no-process-env -- segredo do Better Auth, lido na chamada e fora do perfil
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error("Missing validation auth secret");
  const auth = betterAuth({
    appName: senderName,
    baseURL: convexSiteUrl,
    secret,
    trustedOrigins: [siteUrl],
    hooks: {
      before: createAuthMiddleware(async ({ request, body, query, path }) => {
        // The second factor is an authenticator app (TOTP) or a backup code; codes by e-mail
        // would make the mailbox, already the recovery path, the second factor too.
        if (
          path === "/two-factor/send-otp" ||
          path === "/two-factor/verify-otp" ||
          (path === "/two-factor/enable" && body?.method === "otp")
        )
          throw new APIError("FORBIDDEN", {
            code: "TWO_FACTOR_METHOD_UNAVAILABLE",
            message: "Two-factor method unavailable",
          });
        // The panel neither offers nor lists trusted devices, so nobody could take one back.
        // `prepareAuthRequest` drops the cookie of one that already exists.
        if (path.startsWith("/two-factor/") && body?.trustDevice)
          throw new APIError("FORBIDDEN", {
            code: "TRUSTED_DEVICE_UNAVAILABLE",
            message: "Trusted devices unavailable",
          });
        for (const values of [body, query]) {
          for (const field of [
            "callbackURL",
            "redirectTo",
            "errorCallbackURL",
            "newUserCallbackURL",
          ]) {
            const value = values?.[field];
            if (value === undefined) continue;
            let allowed = false;
            try {
              allowed = typeof value === "string" && new URL(value, siteUrl).origin === siteUrl;
            } catch {
              /* Refuse malformed redirects. */
            }
            if (!allowed)
              throw new APIError("FORBIDDEN", {
                code: "INVALID_REDIRECT",
                message: "Invalid redirect",
              });
          }
        }
        if (
          request &&
          !["GET", "HEAD", "OPTIONS"].includes(request.method) &&
          request.headers.get("origin") !== siteUrl
        ) {
          throw new APIError("FORBIDDEN", { code: "INVALID_ORIGIN", message: "Invalid origin" });
        }
      }),
      // Turning the second factor on replaces the session it was asked in; the others, opened with
      // the password alone, end here. A sign-in has no previous session, and a mere renewal keeps
      // the token.
      after: createAuthMiddleware(async ({ path, context }) => {
        const { session, newSession } = context;
        if (
          path !== "/two-factor/verify-totp" ||
          !session ||
          !newSession ||
          session.session.token === newSession.session.token
        )
          return;
        await context.adapter.deleteMany({
          model: "session",
          where: [
            { field: "userId", value: newSession.user.id },
            { field: "token", operator: "ne", value: newSession.session.token },
          ],
        });
      }),
    },
    database: authComponent.adapter(ctx),
    emailAndPassword: {
      enabled: true,
      disableSignUp: !accounts.enabled && !provision,
      requireEmailVerification: !provision,
      autoSignIn: false,
      revokeSessionsOnPasswordReset: true,
      minPasswordLength: 16,
      maxPasswordLength: 128,
    },
    session: {
      expiresIn: 7 * 24 * 60 * 60,
      updateAge: 24 * 60 * 60,
      cookieCache: { enabled: false },
    },
    databaseHooks: {
      session: {
        create: {
          // Only an accepted app code reaches this point of the route, and each opens one session
          // (RFC 6238, 5.2): Better Auth takes it again while its time window lasts.
          before: async (session, context) => {
            if (context?.path !== "/two-factor/verify-totp") return;
            if (!(await claimTotpCode(ctx, session.userId, String(context.body?.code))))
              throw new APIError("UNAUTHORIZED", {
                code: "TOTP_CODE_USED",
                message: "Code already used",
              });
          },
        },
        update: {
          // The daily renewal never carries a session past SESSION_MAX_AGE from its login; a
          // session already past it is not renewed, so Better Auth drops it and asks for login.
          before: async (data, context) =>
            capSessionRenewal(data, context?.context.session?.session, Date.now()),
        },
      },
    },
    rateLimit: {
      enabled: local,
      storage: "database",
      window: 60,
      max: 30,
      customRules: {
        // prepareAuthRequest already consumes the atomic fixed-window budget.
        // Keep Better Auth's rules for every other route and method.
        "/get-session": (request, rule) => (localSessionRoute(request) ? false : rule),
        "/convex/token": (request, rule) => (localSessionRoute(request) ? false : rule),
        "/convex/jwks": (request, rule) => (localPublicKeys(request) ? false : rule),
        "/sign-in/email": { window: 60, max: 5 },
        "/change-email": { window: 60, max: 5 },
      },
    },
    disabledPaths: [
      "/sign-in/email-otp",
      "/email-otp/check-verification-otp",
      "/send-verification-email",
      "/request-password-reset",
      "/reset-password",
      "/verify-email",
      "/email-otp/request-email-change",
      "/email-otp/change-email",
      // The password changes only through the e-mail recovery, which ends every session.
      "/change-password",
      // Unused: the panel confirms the password by signing in, under the account limits.
      "/verify-password",
      // Name and e-mail change through `account.ts`, which also rewrites the memberships.
      "/update-user",
    ],
    advanced: {
      useSecureCookies: !local,
      ipAddress: { ipAddressHeaders: local ? [] : [authProxyHeaders.ip] },
    },
    plugins: [
      ...(accounts.enabled && !provision
        ? [
            emailOTP({
              otpLength: 8,
              expiresIn: 600,
              allowedAttempts: 3,
              storeOTP: "hashed",
              disableSignUp: true,
              overrideDefaultEmailVerification: true,
              sendVerificationOnSignUp: true,
              async sendVerificationOTP({ email, otp, type }) {
                if (type !== "email-verification" && type !== "forget-password")
                  throw new Error("Unsupported account mail purpose");
                if (!("runMutation" in ctx))
                  throw new Error("Account mail requires a write context");
                try {
                  const provider = createAccountMailProvider(
                    local
                      ? {
                          provider: "local",
                          capture: (message) => ctx.runMutation(internal.mail.capture, message),
                        }
                      : {
                          provider: "remote",
                          service: accounts.service,
                          from: accounts.from,
                          senderName,
                          operator: accounts.operator,
                          allowedRecipients: accounts.allowedRecipients,
                        },
                  );
                  await provider.send({ email, otp, type });
                } catch {
                  delivery.failure = true;
                }
              },
            }),
          ]
        : []),
      // Optional for each person: an authenticator app (TOTP) and ten single-use backup codes,
      // stored encrypted. Ten wrong codes lock the second factor for 15 minutes (plugin default).
      twoFactor({ issuer: senderName, backupCodeOptions: { amount: 10 } }),
      crossDomain({ siteUrl }),
      // Every console function rechecks the session in the database (`sessionUser`), so logout and
      // revocation deny at once. A query does not read the clock (#43): past `expiresAt` it
      // still answers until this token ends, since a new one is only issued for a live session.
      // Each renewal reruns every subscription of the tab under a new identity.
      convex({ authConfig, jwt: { expirationSeconds: 15 * 60 } }),
    ],
  });
  return {
    ...auth,
    handler: async (request: Request) => {
      const path = authRoute(request);
      if (!path) return new Response("Not Found", { status: 404 });
      const prepared = await prepareAuthRequest(ctx, request, path);
      if (prepared instanceof Response) return prepared;
      // Better Auth consumes the body, and its answer to a password reset names no account.
      const recovering = path === "/email-otp/reset-password" ? prepared.clone() : null;
      const response = await auth.handler(prepared);
      // The proxy header is only present after signature verification in prepareAuthRequest.
      const ip = local ? null : prepared.headers.get(authProxyHeaders.ip);
      if (ip && response.ok && accessRoutes.has(path) && "runMutation" in ctx) {
        try {
          const userId = await accessUser(path, response);
          // Read first: within the hour the row already exists and no mutation runs (#580).
          const hour = accessHour(Date.now());
          if (
            typeof userId === "string" &&
            !(await ctx.runQuery(internal.accessRecords.recorded, { userId, ip, hour }))
          )
            await ctx.runMutation(internal.accessRecords.record, { userId, ip });
        } catch {
          console.warn("ACCESS_RECORD_UNAVAILABLE");
        }
      }
      if (ip && response.ok && recovering && "runMutation" in ctx) {
        try {
          const email = emailOf(new Uint8Array(await recovering.arrayBuffer()));
          if (email) await ctx.runMutation(internal.accessRecords.recordRecovery, { email, ip });
        } catch {
          console.warn("ACCESS_RECORD_UNAVAILABLE");
        }
      }
      // #425: the console sends the Google Ads click of the signup page with the sign-in that
      // follows the account's verification (`?gclid=`, outside Better Auth's body). Only a
      // successful sign-in names the account; `adConversions.record` decides whether it counts.
      const gclid = path === "/sign-in/email" && new URL(request.url).searchParams.get("gclid");
      if (gclid && response.ok && "runMutation" in ctx) {
        try {
          const userId = await accessUser(path, response);
          if (typeof userId === "string")
            await ctx.runMutation(internal.adConversions.record, { userId, gclid });
        } catch {
          console.warn("AD_CONVERSION_UNAVAILABLE");
        }
      }
      if (!local && request.method === "POST" && accountInitiationRoutes.has(path)) {
        // 202 acknowledges the request only, not account creation or email delivery.
        // Provider diagnostics stay server-side to avoid a known/unknown-account oracle.
        if (delivery.failure || response.status >= 500) console.warn("ACCOUNT_EMAIL_UNAVAILABLE");
        return accountRequestAccepted();
      }
      if (
        !local &&
        ["/email-otp/verify-email", "/email-otp/reset-password"].includes(path) &&
        response.status >= 400 &&
        response.status < 500 &&
        response.status !== 429
      )
        return Response.json({ code: "INVALID_CODE" }, { status: 400 });
      if (delivery.failure)
        return Response.json(
          {
            code: "ACCOUNT_EMAIL_UNAVAILABLE",
            message: "Request a new code later",
          },
          {
            status: 503,
            headers: {
              "Cache-Control": "no-store",
            },
          },
        );
      return response;
    },
  };
}
