import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { signAuthRequest } from "../auth-transport";
import { platformTest, type PlatformTest } from "../../tests/helpers/platform";
import { transactionIdOf } from "./lib/adConversionGoogle";
import { AD_CONVERSION_RETENTION, RETRY_DELAYS } from "./adConversions";

/**
 * #425: an account created from a Google Ads click is reported to Google once, from the server,
 * through the signed sign-in that follows its verification. Google, the OAuth token and the
 * account mail are simulated here; the click id is synthetic.
 */
const origin = "https://freecorpsnfe-validation.freecorps.workers.dev";
const site = "https://modest-seal-118.convex.site";
const secret = "a".repeat(64);
const email = "controlled@validation.invalid";
const password = "synthetic-hosted-password-only";
const gclid = "Synthetic_gclid-0123456789";
const DAY = 86_400_000;

type Ingest = { destinations: unknown[]; events: Record<string, unknown>[] };
let mail: { text: string }[];
let ingests: Ingest[];
let google: () => Response;
const bodyOf = (init?: RequestInit) => (typeof init?.body === "string" ? init.body : "");

beforeEach(() => {
  mail = [];
  ingests = [];
  google = () => Response.json({ requestId: "synthetic-request" });
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(1_789_075_210_000);
  for (const [name, value] of Object.entries({
    APP_ENV: "validation",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    WEBHOOK_MODE: "disabled",
    EMAIL_MODE: "mail",
    SITE_URL: origin,
    CONVEX_SITE_URL: site,
    BETTER_AUTH_SECRET: "synthetic-better-auth-secret-not-for-deployment",
    AUTH_PROXY_MODE: "signed",
    AUTH_PROXY_SECRET: secret,
    MAIL_API_URL: "https://mail.development.invalid",
    MAIL_API_KEY: "synthetic-provider-token-only",
    ACCOUNT_EMAIL_FROM: "sender@validation.invalid",
    ACCOUNT_EMAIL_RECIPIENTS: email,
    FNFE_AD_CONVERSIONS: "enabled",
    GOOGLE_ADS_ACCOUNT_ID: "123-456-7890",
    GOOGLE_ADS_CONVERSION_ACTION_ID: "987654321",
    GOOGLE_DATA_MANAGER_CLIENT_ID: "synthetic-client",
    GOOGLE_DATA_MANAGER_CLIENT_SECRET: "synthetic-client-secret",
    GOOGLE_DATA_MANAGER_REFRESH_TOKEN: "synthetic-refresh-token",
  }))
    vi.stubEnv(name, value);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === "https://oauth2.googleapis.com/token")
        return Response.json({ access_token: "synthetic-access-token" });
      if (url === "https://datamanager.googleapis.com/v1/events:ingest") {
        ingests.push(JSON.parse(bodyOf(init)));
        return google();
      }
      mail.push(JSON.parse(bodyOf(init)));
      return Response.json({ id: "email-1" });
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function request(t: PlatformTest, path: string, body?: object, cookie = "") {
  const bytes = new TextEncoder().encode(body ? JSON.stringify(body) : "");
  const req = new Request(`${site}/api/auth${path}`, {
    method: body ? "POST" : "GET",
    headers: { Origin: origin, "Content-Type": "application/json", "Better-Auth-Cookie": cookie },
    ...(body ? { body: bytes } : {}),
  });
  const signature = await signAuthRequest(req, bytes, "203.0.113.1", secret);
  for (const [key, value] of Object.entries(signature)) req.headers.set(key, value);
  return t.fetch(`/api/auth${path}`, {
    method: req.method,
    headers: req.headers,
    ...(body ? { body: bytes } : {}),
  });
}

/** Signup and verification, as the console does them; returns the account id. */
async function verifiedAccount(t: PlatformTest) {
  expect(
    (await request(t, "/sign-up/email", { email, password, name: "Controlled test" })).status,
  ).toBe(202);
  const otp = mail.at(-1)!.text.match(/\b\d{8}\b/)![0];
  expect((await request(t, "/email-otp/verify-email", { email, otp })).status).toBe(200);
}

async function signIn(t: PlatformTest, click?: string) {
  const query = click === undefined ? "" : `?${new URLSearchParams({ gclid: click })}`;
  const response = await request(t, `/sign-in/email${query}`, { email, password });
  expect(response.status).toBe(200);
  return ((await response.json()) as { user: { id: string } }).user.id;
}

const rows = (t: PlatformTest) => t.run((ctx) => ctx.db.query("adConversions").collect());
/** Moves the clock `ms` ahead, then runs the jobs due now, step by step, but no later ones. */
async function settle(t: PlatformTest, ms = 0) {
  vi.advanceTimersByTime(ms);
  for (let i = 0; i < 5; i++) {
    vi.advanceTimersByTime(1);
    await t.finishInProgressScheduledFunctions();
  }
}

it("reports one conversion per account, even when the sign-in with the click repeats", async () => {
  const t = platformTest();
  await verifiedAccount(t);
  const userId = await signIn(t, gclid);
  const signedUpAt = (await rows(t))[0]!.signedUpAt;
  await settle(t);
  // The resend: another sign-in, the same click or another one.
  await signIn(t, gclid);
  await signIn(t, "Another_synthetic_click");
  await settle(t);
  expect(ingests).toEqual([
    {
      destinations: [
        {
          operatingAccount: { accountType: "GOOGLE_ADS", accountId: "1234567890" },
          loginAccount: { accountType: "GOOGLE_ADS", accountId: "1234567890" },
          productDestinationId: "987654321",
        },
      ],
      events: [
        {
          adIdentifiers: { gclid },
          eventTimestamp: new Date(signedUpAt).toISOString(),
          transactionId: await transactionIdOf(userId),
          eventSource: "WEB",
        },
      ],
    },
  ]);
  // Sent: only the account's mark stays, without the click id, until its retention ends.
  const [row] = await rows(t);
  expect(row).toMatchObject({ userId, state: "sent", requestId: "synthetic-request" });
  expect(row!.gclid).toBeUndefined();
  expect(row!.expiresAt - row!.signedUpAt).toBe(AD_CONVERSION_RETENTION);
  // The purge checks again every week until the deadline.
  await settle(t, row!.expiresAt - Date.now() - DAY);
  expect(await rows(t)).toHaveLength(1);
  await settle(t, DAY);
  expect(await rows(t)).toEqual([]);
});

it("reports nothing for a sign-in without a click, with the switch off or after the signup window", async () => {
  const t = platformTest();
  await verifiedAccount(t);
  await signIn(t);
  await signIn(t, "not a click id!");
  await settle(t);
  expect(await rows(t)).toEqual([]);

  vi.stubEnv("FNFE_AD_CONVERSIONS", "disabled");
  await signIn(t, gclid);
  await settle(t);
  expect(await rows(t)).toEqual([]);

  // A day after the account was created, a click is a returning user, not a signup.
  vi.stubEnv("FNFE_AD_CONVERSIONS", "enabled");
  vi.advanceTimersByTime(DAY + 1);
  await signIn(t, gclid);
  await settle(t);
  expect(await rows(t)).toEqual([]);
  expect(ingests).toEqual([]);
});

it("retries a transient failure with the same event, and gives up after the last delay", async () => {
  const t = platformTest();
  await verifiedAccount(t);
  let answers = [503, 200];
  google = () =>
    answers.shift() === 503
      ? Response.json({ error: { status: "UNAVAILABLE" } }, { status: 503 })
      : Response.json({ requestId: "synthetic-request" });
  await signIn(t, gclid);
  await settle(t);
  expect(ingests).toHaveLength(1);
  await settle(t, RETRY_DELAYS[0]);
  expect(ingests).toHaveLength(2);
  // A timeout does not prove failure: the retry carries the same transactionId, which Google
  // keeps as the first event instead of counting a second conversion.
  expect(ingests[1]).toEqual(ingests[0]);
  expect(await rows(t)).toMatchObject([{ state: "sent", attempts: 2 }]);

  // Another account whose reports keep failing settles as refused, without the click id.
  const other = platformTest();
  await verifiedAccount(other);
  ingests = [];
  answers = [];
  google = () => new Response("unavailable", { status: 502 });
  await signIn(other, gclid);
  await settle(other);
  for (const delay of RETRY_DELAYS) await settle(other, delay);
  expect(ingests).toHaveLength(RETRY_DELAYS.length);
  const [row] = await rows(other);
  expect(row).toMatchObject({ state: "refused", reason: "RETRIES_EXHAUSTED" });
  expect(row!.gclid).toBeUndefined();
});

it("does not retry a refusal, nor call Google without complete credentials", async () => {
  const t = platformTest();
  await verifiedAccount(t);
  google = () =>
    Response.json(
      {
        error: {
          code: 400,
          status: "INVALID_ARGUMENT",
          details: [{ reason: "INVALID_CONVERSION_ACTION" }],
        },
      },
      { status: 400 },
    );
  await signIn(t, gclid);
  await settle(t);
  expect(ingests).toHaveLength(1);
  expect(await rows(t)).toMatchObject([{ state: "refused", reason: "INVALID_CONVERSION_ACTION" }]);

  const other = platformTest();
  await verifiedAccount(other);
  vi.stubEnv("GOOGLE_DATA_MANAGER_REFRESH_TOKEN", "");
  await signIn(other, gclid);
  await settle(other);
  expect(ingests).toHaveLength(1);
  expect(await rows(other)).toMatchObject([
    { state: "refused", reason: "GOOGLE_ADS_NOT_CONFIGURED" },
  ]);
});
