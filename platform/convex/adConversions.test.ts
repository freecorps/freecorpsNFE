import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import { signAuthRequest } from "../auth-transport";
import { platformTest, type PlatformTest } from "../../tests/helpers/platform";
import { adClickId, adConversionCredentials, transactionIdOf } from "./lib/adConversionGoogle";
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
  for (let week = 0; week < 12; week++) await settle(t, 7 * DAY);
  expect(await rows(t)).toHaveLength(1);
  await settle(t, row!.expiresAt - Date.now());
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

it("counts a click a day old to the millisecond, and not one millisecond later", async () => {
  // The sign-in request moves the fake clock, so the window is checked at fixed instants.
  for (const [age, expected] of [
    [DAY, 1],
    [DAY + 1, 0],
  ] as const) {
    const t = platformTest();
    const signedUpAt = Date.now();
    await verifiedAccount(t);
    const userId = await signIn(t);
    vi.setSystemTime(signedUpAt + age);
    await t.mutation(internal.adConversions.record, { userId, gclid });
    expect(await rows(t)).toHaveLength(expected);
    expect((await rows(t))[0]?.signedUpAt ?? signedUpAt).toBe(signedUpAt);
  }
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

it("retries an attempt whose action died, and stops when the switch goes off", async () => {
  const t = platformTest();
  await verifiedAccount(t);
  const userId = await signIn(t, gclid);
  // The row's first job takes the attempt; here the test takes it in its place.
  const [row0] = await rows(t);
  await t.run((ctx) => ctx.scheduler.cancel(row0!.jobId));
  // The attempt's action dies before calling Google: the next attempt is already scheduled.
  await t.mutation(internal.adConversions.claim, { userId });
  await t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect())
      if (job.name.includes("report") && job.state.kind === "pending")
        await ctx.scheduler.cancel(job._id);
  });
  await settle(t);
  expect(ingests).toEqual([]);
  await settle(t, RETRY_DELAYS[0]);
  expect(ingests).toHaveLength(1);
  expect(await rows(t)).toMatchObject([{ state: "sent", attempts: 2 }]);

  const other = platformTest();
  await verifiedAccount(other);
  google = () => new Response("unavailable", { status: 503 });
  await signIn(other, gclid);
  await settle(other);
  expect(ingests).toHaveLength(2);
  vi.stubEnv("FNFE_AD_CONVERSIONS", "disabled");
  await settle(other, RETRY_DELAYS[0]);
  expect(ingests).toHaveLength(2);
  const [row] = await rows(other);
  expect(row).toMatchObject({ state: "refused", reason: "AD_CONVERSIONS_DISABLED" });
  expect(row!.gclid).toBeUndefined();

  // An invalid deployment profile at the attempt ends the report too, instead of a failed job
  // that would leave the click id pending.
  const third = platformTest();
  await verifiedAccount(third);
  vi.stubEnv("FNFE_AD_CONVERSIONS", "enabled");
  await signIn(third, gclid);
  vi.stubEnv("WEBHOOK_MODE", "invalid");
  await settle(third);
  expect(ingests).toHaveLength(2);
  const [invalid] = await rows(third);
  expect(invalid).toMatchObject({ state: "refused", reason: "ENVIRONMENT_INVALID" });
  expect(invalid!.gclid).toBeUndefined();
});

it("leaves with the account; a restore ends a pending report and rearms the purge", async () => {
  const t = platformTest();
  await verifiedAccount(t);
  const userId = await signIn(t, gclid);
  // A restore brings the row back without its job, before the deletions are reapplied: the
  // pending report ends without Google.
  const [pending] = await rows(t);
  await t.run((ctx) => ctx.scheduler.cancel(pending!.jobId));
  const missing = await t.query(internal.retentionRecovery.inspect, { phase: 3, cursor: null });
  expect(missing).toMatchObject({ phase: "adConversions", missing: 1 });
  await t.mutation(internal.retentionRecovery.recover, { phase: 3, cursor: null });
  await settle(t);
  expect(ingests).toEqual([]);
  const [ended] = await rows(t);
  expect(ended).toMatchObject({ state: "refused", reason: "RESTORE_INTERRUPTED" });
  expect(ended!.gclid).toBeUndefined();
  // A settled row gets its purge back.
  await t.run((ctx) => ctx.scheduler.cancel(ended!.jobId));
  await t.mutation(internal.retentionRecovery.recover, { phase: 3, cursor: null });
  expect(
    await t.query(internal.retentionRecovery.inspect, { phase: 3, cursor: null }),
  ).toMatchObject({ missing: 0 });

  await t.mutation(internal.account.reapplyDeletion, { authUserId: userId });
  expect(await rows(t)).toEqual([]);
});

it("accepts only Google's click id characters and complete credentials", () => {
  expect(adClickId(gclid)).toBe(gclid);
  for (const value of ["", "a b", "a&b=c", "x".repeat(513), 42, null])
    expect(adClickId(value)).toBeNull();
  const env = {
    GOOGLE_ADS_ACCOUNT_ID: "1234567890",
    GOOGLE_ADS_LOGIN_ACCOUNT_ID: "111-222-3333",
    GOOGLE_ADS_CONVERSION_ACTION_ID: "42",
    GOOGLE_DATA_MANAGER_CLIENT_ID: "c",
    GOOGLE_DATA_MANAGER_CLIENT_SECRET: "s",
    GOOGLE_DATA_MANAGER_REFRESH_TOKEN: "r",
  };
  expect(adConversionCredentials(env)).toMatchObject({
    accountId: "1234567890",
    loginAccountId: "1112223333",
  });
  expect(adConversionCredentials({ ...env, GOOGLE_ADS_ACCOUNT_ID: "12345" })).toBeNull();
  expect(adConversionCredentials({ ...env, GOOGLE_ADS_CONVERSION_ACTION_ID: "x" })).toBeNull();
  expect(adConversionCredentials({ ...env, GOOGLE_DATA_MANAGER_CLIENT_SECRET: "" })).toBeNull();
});
