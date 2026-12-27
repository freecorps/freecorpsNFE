import { createHmac } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { api, components, internal } from "./_generated/api";
import { signAuthRequest } from "../auth-transport";
import {
  FREECORPS_CLOUDFLARE_ACCOUNT,
  accountPolicy,
  recipientAllowed,
} from "../account-policy.mjs";
import { accountSenderName } from "./lib/accountMail";
import {
  ACCOUNT_MAIL_PER_DAY,
  SIGN_IN_PER_ACCOUNT,
  SIGN_IN_PER_ACCOUNT_IP,
} from "./lib/authRequest";
import { platformTest, type PlatformTest } from "../../tests/helpers/platform";
import { totpCode, totpSecret } from "../../tests/helpers/totp";
import { transactionLedger } from "../../tests/helpers/transactionLedger";
import { capSessionRenewal, SESSION_MAX_AGE } from "./auth";

const origin = "https://freecorpsnfe-validation.freecorps.workers.dev";
const site = "https://modest-seal-118.convex.site";
const secret = "a".repeat(64);
const email = "controlled@validation.invalid";
const missing = "missing@validation.invalid";
const password = "synthetic-hosted-password-only";
let messages: { to: string[]; text: string }[];
beforeEach(() => {
  messages = [];
  vi.useFakeTimers({ toFake: ["Date"] });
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
    ACCOUNT_EMAIL_RECIPIENTS: `${email},${missing}`,
  }))
    vi.stubEnv(name, value);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      messages.push(body);
      return Response.json({ id: "email-1" });
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
async function request(
  t: PlatformTest,
  path: string,
  body?: object,
  ip = "203.0.113.1",
  cookie = "",
  requestOrigin = origin,
) {
  const bytes = new TextEncoder().encode(body ? JSON.stringify(body) : "");
  const req = new Request(`${site}/api/auth${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      Origin: requestOrigin,
      "Content-Type": "application/json",
      "Better-Auth-Cookie": cookie,
    },
    ...(body ? { body: bytes } : {}),
  });
  const signature = await signAuthRequest(req, bytes, ip, secret);
  for (const [key, value] of Object.entries(signature)) req.headers.set(key, value);
  return t.fetch(`/api/auth${path}`, {
    method: req.method,
    headers: req.headers,
    ...(body ? { body: bytes } : {}),
  });
}
function code() {
  return messages.at(-1)!.text.match(/\b\d{8}\b/)![0];
}
async function signup(t: PlatformTest) {
  const result = await request(t, "/sign-up/email", { email, password, name: "Controlled test" });
  expect(result.status).toBe(202);
  return code();
}
it("validates controlled configuration and keeps remote credentials out of local worktrees", () => {
  expect(accountPolicy({ EMAIL_MODE: "disabled" }).enabled).toBe(false);
  expect(() => accountPolicy({ EMAIL_MODE: "mail" })).toThrow();
  expect(() => accountPolicy({ EMAIL_MODE: "local", MAIL_API_KEY: "private" }, true)).toThrow();
  expect(() => accountPolicy({ EMAIL_MODE: "disabled", AUTH_PROXY_SECRET: secret })).toThrow();
});
it("sends through the provider the operator chose, with its own credentials", () => {
  const remote = {
    EMAIL_MODE: "mail",
    AUTH_PROXY_MODE: "signed",
    AUTH_PROXY_SECRET: secret,
    MAIL_API_URL: "https://mail.development.invalid",
    MAIL_API_KEY: "synthetic-provider-token",
    ACCOUNT_EMAIL_FROM: "sender@example.invalid",
    ACCOUNT_EMAIL_RECIPIENTS: "a@example.invalid",
  };
  expect(accountPolicy(remote).service).toEqual({
    provider: "mail",
    apiUrl: "https://mail.development.invalid",
    apiKey: "synthetic-provider-token",
  });
  for (const MAIL_API_URL of [
    "",
    "http://mail.development.invalid",
    "https://u:p@mail.development.invalid",
  ])
    expect(() => accountPolicy({ ...remote, MAIL_API_URL })).toThrow();
  // Email Sending of the operator's account; without an account, the Freecorps one, as before.
  const cloudflare = {
    ...remote,
    EMAIL_MODE: "cloudflare",
    MAIL_API_URL: undefined,
    MAIL_API_KEY: undefined,
    CLOUDFLARE_EMAIL_API_TOKEN: "synthetic-provider-token",
  };
  expect(accountPolicy(cloudflare).service).toEqual({
    provider: "cloudflare",
    accountId: FREECORPS_CLOUDFLARE_ACCOUNT,
    apiKey: "synthetic-provider-token",
  });
  const account = "ffffffffffffffffffffffffffffffff";
  expect(
    accountPolicy({ ...cloudflare, CLOUDFLARE_EMAIL_ACCOUNT_ID: account }).service,
  ).toMatchObject({
    accountId: account,
  });
  expect(() => accountPolicy({ ...cloudflare, CLOUDFLARE_EMAIL_ACCOUNT_ID: "nope" })).toThrow();
  expect(() => accountPolicy({ ...cloudflare, CLOUDFLARE_EMAIL_API_TOKEN: "" })).toThrow();
  // Only the chosen provider counts: the other one's variables do not block a switch.
  expect(
    accountPolicy({ ...remote, CLOUDFLARE_EMAIL_API_TOKEN: "old-token" }).service?.provider,
  ).toBe("mail");
  // Disabled keeps no credential of either.
  expect(() =>
    accountPolicy({
      ...remote,
      EMAIL_MODE: "disabled",
      ACCOUNT_EMAIL_FROM: "",
      ACCOUNT_EMAIL_RECIPIENTS: "",
    }),
  ).toThrow();
  expect(() =>
    accountPolicy({
      EMAIL_MODE: "disabled",
      AUTH_PROXY_MODE: "disabled",
      CLOUDFLARE_EMAIL_ACCOUNT_ID: account,
    }),
  ).toThrow();
});
it("names the sender without Validação only in the installation profile", () => {
  expect(accountSenderName(true, null)).toBe("Freecorps Fiscal");
  expect(accountSenderName(false, null)).toBe("Freecorps Fiscal · Validação");
});
it("takes the operator's e-mail name and support together, only in the installation profile (#1394)", async () => {
  const env = { APP_ENV: "installation", EMAIL_MODE: "disabled" };
  const operator = {
    ACCOUNT_EMAIL_NAME: "Notas Exemplo",
    ACCOUNT_EMAIL_SUPPORT: "ajuda@operator.invalid",
  };
  expect(accountPolicy(env).operator).toBeNull();
  expect(accountPolicy({ ...env, ...operator }).operator).toEqual({
    name: "Notas Exemplo",
    support: "ajuda@operator.invalid",
  });
  for (const wrong of [
    { ACCOUNT_EMAIL_NAME: "" },
    { ACCOUNT_EMAIL_SUPPORT: "" },
    { ACCOUNT_EMAIL_NAME: "Notas\r\nExemplo" },
    { ACCOUNT_EMAIL_SUPPORT: "ajuda" },
    { APP_ENV: "validation" },
  ])
    expect(() => accountPolicy({ ...env, ...operator, ...wrong })).toThrow();
  for (const [name, value] of Object.entries({
    ...operator,
    APP_ENV: "installation",
    API_URL: "https://rest.operator.invalid",
  }))
    vi.stubEnv(name, value);
  await signup(platformTest());
  expect(messages).toMatchObject([
    {
      from: '"Notas Exemplo" <sender@validation.invalid>',
      subject: "Verifique seu e-mail em Notas Exemplo",
    },
  ]);
});
it("lifts the allowlist with * only in the installation profile (#428)", () => {
  const remote = {
    EMAIL_MODE: "mail",
    AUTH_PROXY_MODE: "signed",
    AUTH_PROXY_SECRET: secret,
    MAIL_API_URL: "https://mail.development.invalid",
    MAIL_API_KEY: "synthetic-provider-token",
    ACCOUNT_EMAIL_FROM: "sender@example.invalid",
    ACCOUNT_EMAIL_RECIPIENTS: "*",
  };
  const open = accountPolicy({ ...remote, APP_ENV: "installation" });
  expect(open.allowedRecipients).toBe("any");
  expect(recipientAllowed(open, "Anyone@Example.invalid")).toBe(true);
  expect(() => accountPolicy({ ...remote, APP_ENV: "validation" })).toThrow();
  expect(() =>
    accountPolicy({
      ...remote,
      ACCOUNT_EMAIL_RECIPIENTS: "*,a@example.invalid",
      APP_ENV: "installation",
    }),
  ).toThrow();
  expect(() =>
    accountPolicy({
      APP_ENV: "installation",
      EMAIL_MODE: "disabled",
      ACCOUNT_EMAIL_RECIPIENTS: "*",
    }),
  ).toThrow();
  const listed = accountPolicy({
    ...remote,
    APP_ENV: "installation",
    ACCOUNT_EMAIL_RECIPIENTS: "a@example.invalid",
  });
  expect(recipientAllowed(listed, "A@example.invalid")).toBe(true);
  expect(recipientAllowed(listed, "b@example.invalid")).toBe(false);
});
it("tells whether anyone can sign up, never who is authorized (#1378)", async () => {
  const t = platformTest();
  const open = async () => {
    const answer = await t.query(api.account.capabilities, {});
    expect(JSON.stringify(answer)).not.toContain("@");
    return answer.openRegistration;
  };
  expect(await open()).toBe(false);
  vi.stubEnv("APP_ENV", "installation");
  vi.stubEnv("API_URL", "https://rest.operator.invalid");
  expect(await open()).toBe(false);
  vi.stubEnv("ACCOUNT_EMAIL_RECIPIENTS", "*");
  expect(await open()).toBe(true);
});
it("refuses unsigned calls, forged IPs and foreign origins before creating an account", async () => {
  const t = platformTest();
  expect(await t.query(api.account.capabilities, {})).toEqual({
    registration: true,
    openRegistration: false,
    emailRecovery: true,
    invitationEmail: true,
    emailChange: true,
  });
  const unsigned = await t.fetch("/api/auth/sign-up/email", {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      "x-forwarded-for": "203.0.113.99",
      "x-fnfe-auth-ip": "203.0.113.99",
    },
    body: JSON.stringify({ email, password, name: "No proxy" }),
  });
  expect(unsigned.status).toBe(403);
  expect(await unsigned.json()).toEqual({ code: "AUTH_PROXY_REQUIRED" });
  expect(
    (
      await request(
        t,
        "/sign-up/email",
        { email, password, name: "Foreign" },
        undefined,
        "",
        "https://foreign.invalid",
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await request(t, "/sign-up/email", {
        email: "outside@validation.invalid",
        password,
        name: "Outside",
      })
    ).status,
  ).toBe(202);
  expect(messages).toHaveLength(0);
  await expect(t.query(internal.mail.inbox, { email })).rejects.toThrow(
    "Local mailbox unavailable",
  );
});
// A hundred password checks reach the account-wide ceiling; under the parallel suite they take
// longer than the default 30 seconds.
it("limits password sign-ins per account and IP range, under an account-wide ceiling", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 11, 10, 3));
  try {
    const t = platformTest();
    const otp = await signup(t);
    expect((await request(t, "/email-otp/verify-email", { email, otp })).status).toBe(200);
    const signIn = async (ip: string, input = { email, password: "wrong-password-1" }) =>
      (await request(t, "/sign-in/email", input, ip)).status;
    // One address spends its share of the account, a minute's IP window at a time.
    const attacker = "198.51.100.1";
    const statuses: number[] = [];
    for (let i = 1; i <= SIGN_IN_PER_ACCOUNT_IP; i++) {
      statuses.push(await signIn(attacker));
      if (i % 5 === 0) vi.setSystemTime(Date.now() + 61_000);
    }
    expect(statuses).toEqual(Array(SIGN_IN_PER_ACCOUNT_IP).fill(401));
    expect(await signIn(attacker)).toBe(429);
    expect(await signIn(attacker, { email: email.toUpperCase(), password })).toBe(429);
    // The owner, from another address, still signs in: one range cannot lock the account.
    expect(await signIn("198.51.100.2", { email, password })).toBe(200);
    // Guesses spread over many ranges stop at the account-wide ceiling.
    let spent = SIGN_IN_PER_ACCOUNT_IP + 1;
    for (let range = 1; spent < SIGN_IN_PER_ACCOUNT; range++, spent++)
      expect(await signIn(`2001:db8:${range.toString(16)}::1`)).toBe(401);
    expect(await signIn("2001:db8:ffff::1")).toBe(429);
    expect(await signIn("2001:db8:fffe::1", { email, password })).toBe(429);
    // Another account is not affected.
    expect(await signIn("2001:db8:fffd::1", { email: "outra@example.com", password })).toBe(401);
    vi.setSystemTime(Date.UTC(2026, 11, 10, 3, 15, 1));
    expect(await signIn(attacker, { email, password })).toBe(200);
  } finally {
    vi.useRealTimers();
  }
}, 60_000);

it("a spent account ceiling still lets in the ranges the holder already used", async () => {
  vi.setSystemTime(Date.UTC(2026, 11, 10, 3));
  const t = platformTest();
  const otp = await signup(t);
  expect((await request(t, "/email-otp/verify-email", { email, otp })).status).toBe(200);
  const signIn = async (ip: string, secretWord = password) =>
    (await request(t, "/sign-in/email", { email, password: secretWord }, ip)).status;
  const wrong = "wrong-password-1";
  expect(await signIn("203.0.113.7")).toBe(200);
  expect(await signIn("2001:db8:5:0:a::1")).toBe(200);
  // Another day: the budgets are new, the access records stay.
  vi.setSystemTime(Date.UTC(2026, 11, 11, 3));
  for (let range = 1; range <= SIGN_IN_PER_ACCOUNT; range++)
    expect(await signIn(`2001:db8:a:${range.toString(16)}::1`, wrong)).toBe(401);
  // An unknown range is refused, even with the right password.
  expect(await signIn("198.51.100.9")).toBe(429);
  expect(await signIn("203.0.113.8")).toBe(429);
  // The holder's IPv4, and another address of the holder's IPv6 /64.
  expect(await signIn("203.0.113.7")).toBe(200);
  expect(await signIn("2001:db8:5::b")).toBe(200);
  expect(await signIn("2001:db8:5:1::b")).toBe(429);
  // The known range keeps its own share: guesses from it stop as before.
  for (let i = 2; i <= SIGN_IN_PER_ACCOUNT_IP; i++) {
    if (i % 5 === 1) vi.setSystemTime(Date.now() + 61_000);
    expect(await signIn("203.0.113.7", wrong)).toBe(401);
  }
  vi.setSystemTime(Date.now() + 61_000);
  expect(await signIn("203.0.113.7")).toBe(429);
  // Recovering the password with the code of the mailbox makes a new range known.
  const recovered = "synthetic-recovered-password";
  const fresh = "192.0.2.44";
  await request(t, "/email-otp/request-password-reset", { email }, fresh);
  const reset = (value: string) =>
    request(t, "/email-otp/reset-password", { email, otp: value, password: recovered }, fresh);
  const good = code();
  expect((await reset(good === "00000000" ? "11111111" : "00000000")).ok).toBe(false);
  expect(await signIn(fresh, recovered)).toBe(429);
  expect((await reset(good)).status).toBe(200);
  expect(await signIn(fresh, recovered)).toBe(200);
}, 60_000);

it("atomically limits parallel clients and shares an IPv6 /64 bucket", async () => {
  const t = platformTest();
  const attempts = await Promise.all(
    Array.from({ length: 12 }, () =>
      request(t, "/sign-in/email", { email, password }, "2001:db8:1:2::1"),
    ),
  );
  expect(attempts.filter((r) => r.status === 401)).toHaveLength(5);
  expect(attempts.filter((r) => r.status === 429)).toHaveLength(7);
  expect(
    (await request(t, "/sign-in/email", { email, password }, "2001:db8:1:2::abcd")).status,
  ).toBe(429);
  expect((await request(t, "/sign-in/email", { email, password }, "2001:db8:1:3::1")).status).toBe(
    401,
  );
  vi.setSystemTime(Date.now() + 61_000);
  expect((await request(t, "/sign-in/email", { email, password }, "2001:db8:1:2::2")).status).toBe(
    401,
  );
});
it.each(["validation", "installation"])(
  "preserva a sessão por sete dias e renova após 24 horas em %s",
  async (environment) => {
    vi.stubEnv("APP_ENV", environment);
    vi.stubEnv("API_URL", "https://api.example.invalid");
    const t = platformTest();
    const otp = await signup(t);
    expect((await request(t, "/email-otp/verify-email", { email, otp })).status).toBe(200);
    const startedAt = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const login = await request(t, "/sign-in/email", { email, password });
    expect(login.status).toBe(200);
    const cookie = login.headers
      .get("set-better-auth-cookie")!
      .match(/__Secure-better-auth\.session_token=[^;,\s]+/)![0];

    // Voltar à tarde precisa recuperar o login sem renovar antes das 24 horas.
    vi.setSystemTime(startedAt + 8 * 60 * 60 * 1000);
    const afternoon = await (await request(t, "/get-session", undefined, undefined, cookie)).json();
    expect(afternoon?.user.email).toBe(email);
    expect(new Date(afternoon.session.expiresAt).getTime()).toBe(startedAt + 7 * day);
    const actor = t.withIdentity({ subject: afternoon.user.id, sessionId: afternoon.session.id });
    expect(await actor.query(api.account.profile, {})).toMatchObject({ emailVerified: true });

    vi.setSystemTime(startedAt + day);
    const renewedResponse = await request(t, "/get-session", undefined, undefined, cookie);
    const renewed = await renewedResponse.json();
    expect(renewed?.session.id).toBe(afternoon.session.id);
    expect(new Date(renewed.session.expiresAt).getTime()).toBe(startedAt + 8 * day);
    expect(renewedResponse.headers.get("set-better-auth-cookie")).toContain("Max-Age=604800");

    // Sem novo acesso, até a sessão renovada vence: o Better Auth não emite outro token e a
    // mutation recusa. A query não lê o relógio; o JWT que já tem dura 15 minutos (#43).
    vi.setSystemTime(startedAt + 8 * day + 1000);
    await expect(actor.mutation(api.account.rename, { name: "Outro nome" })).rejects.toThrow(
      "UNAUTHENTICATED",
    );
    expect(
      await (await request(t, "/get-session", undefined, undefined, cookie)).json(),
    ).toBeNull();
  },
);

it("refuses a renewal of an unknown session instead of renewing it without a ceiling", () => {
  const now = Date.UTC(2026, 11, 10);
  const renewal = { expiresAt: new Date(now + 7 * 86400_000) };
  expect(capSessionRenewal(renewal, undefined, now)).toBe(false);
  expect(capSessionRenewal(renewal, { createdAt: now - 31 * 86400_000 }, now)).toBe(false);
  expect(capSessionRenewal(renewal, { createdAt: now - 25 * 86400_000 }, now)).toEqual({
    data: { expiresAt: new Date(now + 5 * 86400_000) },
  });
  expect(capSessionRenewal(renewal, { createdAt: now }, now)).toBeUndefined();
  // Updates that do not renew pass untouched.
  expect(capSessionRenewal({}, undefined, now)).toBeUndefined();
});

it("ends a session daily in use 30 days after its login", async () => {
  vi.stubEnv("APP_ENV", "installation");
  vi.stubEnv("API_URL", "https://api.example.invalid");
  const t = platformTest();
  const otp = await signup(t);
  expect((await request(t, "/email-otp/verify-email", { email, otp })).status).toBe(200);
  const startedAt = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const login = await request(t, "/sign-in/email", { email, password });
  const cookie = login.headers
    .get("set-better-auth-cookie")!
    .match(/__Secure-better-auth\.session_token=[^;,\s]+/)![0];
  const session = async () =>
    (await request(t, "/get-session", undefined, undefined, cookie)).json();
  // Used every day, the session renews as before until the renewal would pass the ceiling.
  for (let days = 1; days <= 23; days++) {
    vi.setSystemTime(startedAt + days * day);
    expect(new Date((await session()).session.expiresAt).getTime()).toBe(
      startedAt + (days + 7) * day,
    );
  }
  vi.setSystemTime(startedAt + 24 * day);
  const capped = await session();
  expect(new Date(capped.session.expiresAt).getTime()).toBe(startedAt + SESSION_MAX_AGE * 1000);
  const actor = t.withIdentity({ subject: capped.user.id, sessionId: capped.session.id });
  vi.setSystemTime(startedAt + 29 * day);
  expect((await session())?.user.email).toBe(email);
  // Past the ceiling, neither Better Auth nor a mutation accepts it, however recent the use.
  vi.setSystemTime(startedAt + SESSION_MAX_AGE * 1000 + 1000);
  expect(await session()).toBeNull();
  await expect(actor.mutation(api.account.rename, { name: "Outro nome" })).rejects.toThrow(
    "UNAUTHENTICATED",
  );
  // A new login starts a new ceiling.
  expect((await request(t, "/sign-in/email", { email, password }, "203.0.113.9")).status).toBe(200);
});

/** The Better Auth cookies a response sets, as the console's cross-domain client keeps them. */
function cookiesOf(response: Response, previous = "") {
  const jar = new Map(
    previous
      .split("; ")
      .filter(Boolean)
      .map((pair) => [pair.slice(0, pair.indexOf("=")), pair] as const),
  );
  for (const [, name, value] of (response.headers.get("set-better-auth-cookie") ?? "").matchAll(
    /(__Secure-better-auth\.[a-z_]+)=([^;,\s]*)/g,
  ))
    if (value) jar.set(name!, `${name}=${value}`);
    else jar.delete(name!);
  return [...jar.values()].join("; ");
}

it("asks an enrolled person for the authenticator code or a single-use backup code", async () => {
  vi.stubEnv("APP_ENV", "installation");
  vi.stubEnv("API_URL", "https://api.example.invalid");
  const t = platformTest();
  const otp = await signup(t);
  expect((await request(t, "/email-otp/verify-email", { email, otp })).status).toBe(200);
  const first = await request(t, "/sign-in/email", { email, password });
  const cookie = cookiesOf(first);
  // Codes by e-mail are not a second factor here.
  expect(
    (await request(t, "/two-factor/enable", { password, method: "otp" }, undefined, cookie)).status,
  ).toBe(403);
  expect((await request(t, "/two-factor/send-otp", {}, undefined, cookie)).status).toBe(403);
  const enabled = await request(t, "/two-factor/enable", { password }, undefined, cookie);
  expect(enabled.status).toBe(200);
  const { totpURI, backupCodes } = (await enabled.json()) as {
    totpURI: string;
    backupCodes: string[];
  };
  expect(backupCodes).toHaveLength(10);
  const secretKey = totpSecret(totpURI);
  // Until the first code confirms the app, the password alone still signs in.
  expect(
    (await (await request(t, "/sign-in/email", { email, password }, "203.0.113.2")).json()).token,
  ).toBeTruthy();
  vi.setSystemTime(Date.now() + 61_000);
  expect(
    (await request(t, "/two-factor/verify-totp", { code: totpCode(secretKey) }, undefined, cookie))
      .status,
  ).toBe(200);

  // From now on the password opens only the second step: no session, no Convex token.
  vi.setSystemTime(Date.now() + 61_000);
  const pending = await request(t, "/sign-in/email", { email, password }, "203.0.113.3");
  expect(await pending.json()).toMatchObject({ twoFactorRedirect: true });
  const step = cookiesOf(pending);
  expect(step).not.toContain("session_token");
  expect(
    await (await request(t, "/get-session", undefined, "203.0.113.3", step)).json(),
  ).toBeNull();
  expect(
    (await request(t, "/two-factor/verify-totp", { code: "000000" }, "203.0.113.3", step)).status,
  ).toBe(401);
  const verified = await request(
    t,
    "/two-factor/verify-totp",
    { code: totpCode(secretKey) },
    "203.0.113.3",
    step,
  );
  expect(verified.status).toBe(200);
  const session = await (
    await request(t, "/get-session", undefined, "203.0.113.3", cookiesOf(verified, step))
  ).json();
  expect(session?.user.email).toBe(email);

  // A backup code works once.
  vi.setSystemTime(Date.now() + 61_000);
  const backup = async (ip: string) => {
    const again = await request(t, "/sign-in/email", { email, password }, ip);
    return request(
      t,
      "/two-factor/verify-backup-code",
      { code: backupCodes[0] },
      ip,
      cookiesOf(again),
    );
  };
  expect((await backup("203.0.113.4")).status).toBe(200);
  expect((await backup("203.0.113.5")).status).toBe(401);

  // New backup codes and disabling ask the password; the new codes replace the old ones.
  const signedIn = cookiesOf(verified, step);
  const own = (path: string, body: Record<string, unknown>) =>
    request(t, path, body, "203.0.113.3", signedIn);
  expect((await own("/two-factor/generate-backup-codes", {})).status).toBe(400);
  expect(
    (await own("/two-factor/generate-backup-codes", { password: `${password}x` })).status,
  ).toBe(400);
  const renewed = await own("/two-factor/generate-backup-codes", { password });
  expect(renewed.status).toBe(200);
  const fresh = ((await renewed.json()) as { backupCodes: string[] }).backupCodes;
  expect(fresh).toHaveLength(10);
  const withCode = async (code: string, ip: string) => {
    const again = await request(t, "/sign-in/email", { email, password }, ip);
    return request(t, "/two-factor/verify-backup-code", { code }, ip, cookiesOf(again));
  };
  expect((await withCode(backupCodes[1]!, "203.0.113.6")).status).toBe(401);
  expect((await withCode(fresh[0]!, "203.0.113.7")).status).toBe(200);

  // Guessing codes meets the credential limit: five tries a minute per address.
  vi.setSystemTime(Date.now() + 61_000);
  const guess = await request(t, "/sign-in/email", { email, password }, "203.0.113.8");
  const guessStep = cookiesOf(guess);
  const tries = [];
  for (let i = 0; i < 6; i++)
    tries.push(
      (await request(t, "/two-factor/verify-totp", { code: "000000" }, "203.0.113.8", guessStep))
        .status,
    );
  expect(tries).toEqual([401, 401, 401, 401, 401, 429]);

  expect((await own("/two-factor/disable", {})).status).toBe(400);
  expect((await own("/two-factor/disable", { password: `${password}x` })).status).toBe(400);
  expect((await own("/two-factor/disable", { password })).status).toBe(200);
  // Disabled, the password alone signs in again.
  const plain = await request(t, "/sign-in/email", { email, password }, "203.0.113.9");
  expect(((await plain.json()) as { token?: string }).token).toBeTruthy();
});

it("ends the other sessions on activation, spends each app code and trusts no device", async () => {
  const t = platformTest();
  const otp = await signup(t);
  expect((await request(t, "/email-otp/verify-email", { email, otp })).status).toBe(200);
  const signIn = async (ip: string, cookie = "") =>
    cookiesOf(await request(t, "/sign-in/email", { email, password }, ip, cookie));
  const signedIn = async (cookie: string) =>
    Boolean(await (await request(t, "/get-session", undefined, "203.0.113.90", cookie)).json());
  const own = await signIn("203.0.113.1");
  const other = await signIn("203.0.113.2");
  const enabled = await request(t, "/two-factor/enable", { password }, "203.0.113.1", own);
  const { totpURI, backupCodes } = (await enabled.json()) as {
    totpURI: string;
    backupCodes: string[];
  };
  const app = totpSecret(totpURI);
  const verify = (ip: string, cookie: string, extra = {}) =>
    request(t, "/two-factor/verify-totp", { code: totpCode(app), ...extra }, ip, cookie);

  // A wrong code activates nothing and ends nothing.
  const wrong = await request(t, "/two-factor/verify-totp", { code: "x" }, "203.0.113.1", own);
  expect(wrong.status).toBe(401);
  expect(await signedIn(other)).toBe(true);
  const activated = await verify("203.0.113.1", own);
  expect(activated.status).toBe(200);
  expect(await signedIn(cookiesOf(activated, own))).toBe(true);
  expect(await signedIn(other)).toBe(false);

  // The code that activated opens no session, not even at the end of its time.
  const replayed = await verify("203.0.113.3", await signIn("203.0.113.3"));
  expect(replayed.status).toBe(401);
  expect(await replayed.json()).toMatchObject({ code: "TOTP_CODE_USED" });
  expect(await signedIn(cookiesOf(replayed))).toBe(false);

  // Neither route trusts the device, and the refusal does not spend the code.
  vi.setSystemTime(Date.now() + 91_000);
  const step = await signIn("203.0.113.4");
  expect((await verify("203.0.113.4", step, { trustDevice: true })).status).toBe(403);
  expect(
    (
      await request(
        t,
        "/two-factor/verify-backup-code",
        { code: backupCodes[0], trustDevice: true },
        "203.0.113.4",
        step,
      )
    ).status,
  ).toBe(403);
  // Of two pending sign-ins with the same code, one gets in; a sign-in ends no other session.
  const pair = [step, await signIn("203.0.113.5")];
  const results = await Promise.all(pair.map((cookie, i) => verify(`203.0.113.${6 + i}`, cookie)));
  expect(results.filter(({ status }) => status === 200)).toHaveLength(1);
  expect(results.filter(({ status }) => status === 401)).toHaveLength(1);
  expect(await signedIn(cookiesOf(activated, own))).toBe(true);

  // A device trusted before the refusal existed asks the code again.
  const hmac = (value: string, encoding: "base64" | "base64url") =>
    createHmac("sha256", process.env.BETTER_AUTH_SECRET!).update(value).digest(encoding);
  const user = await t.run((ctx) =>
    ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: email }],
    }),
  );
  await t.run((ctx) =>
    ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: "verification",
        data: {
          identifier: "trust-device-old",
          value: user._id,
          expiresAt: Date.now() + 86_400_000,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      },
    }),
  );
  const value = `${hmac(`${user._id}!trust-device-old`, "base64url")}!trust-device-old`;
  const trusted = `__Secure-better-auth.trust_device=${encodeURIComponent(`${value}.${hmac(value, "base64")}`)}`;
  const again = await request(t, "/sign-in/email", { email, password }, "203.0.113.8", trusted);
  expect(await again.json()).toMatchObject({ twoFactorRedirect: true });
});

it("verifies, recovers without account enumeration, and revokes the old password and session", async () => {
  const t = platformTest();
  const otp = await signup(t);
  expect((await request(t, "/sign-in/email", { email, password })).status).toBe(403);
  expect((await request(t, "/email-otp/verify-email", { email, otp })).status).toBe(200);
  expect((await request(t, "/email-otp/verify-email", { email, otp })).status).toBe(400);
  const login = await request(t, "/sign-in/email", { email, password });
  expect(login.status).toBe(200);
  const cookie = login.headers
    .get("set-better-auth-cookie")!
    .match(/__Secure-better-auth\.session_token=[^;,\s]+/)![0];
  const session = await (await request(t, "/get-session", undefined, undefined, cookie)).json();
  const actor = t.withIdentity({ subject: session.user.id, sessionId: session.session.id });
  expect(await actor.query(api.account.profile, {})).toMatchObject({ emailVerified: true });
  const known = await request(t, "/email-otp/request-password-reset", { email });
  const resetCode = code();
  const unknown = await request(t, "/email-otp/request-password-reset", { email: missing });
  expect(known.status).toBe(202);
  expect(unknown.status).toBe(known.status);
  expect(await unknown.json()).toEqual(await known.json());
  expect(messages.some((m) => m.to.includes(missing))).toBe(false);
  const replacement = "replacement-synthetic-hosted-password";
  expect(
    (
      await request(t, "/email-otp/reset-password", {
        email,
        otp: resetCode,
        password: replacement,
      })
    ).status,
  ).toBe(200);
  await expect(actor.query(api.account.profile, {})).rejects.toThrow("UNAUTHENTICATED");
  expect(await (await request(t, "/get-session", undefined, undefined, cookie)).json()).toBeNull();
  expect((await request(t, "/sign-in/email", { email, password })).status).toBe(401);
  expect((await request(t, "/sign-in/email", { email, password: replacement })).status).toBe(200);
});
it("rejects expired codes and reports provider failure without echoing provider data", async () => {
  const t = platformTest();
  const otp = await signup(t);
  vi.setSystemTime(Date.now() + 601_000);
  expect((await request(t, "/email-otp/verify-email", { email, otp })).status).toBe(400);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("private provider diagnostic with token", { status: 503 })),
  );
  const resend = await request(t, "/email-otp/send-verification-otp", {
    email,
    type: "email-verification",
  });
  expect(resend.status).toBe(202);
  const result = await resend.json();
  expect(result).toEqual({ requestAccepted: true, delivery: "unconfirmed" });
  expect(JSON.stringify(result)).not.toContain("private provider diagnostic");
});
it("caps the mail one recipient receives per UTC day, minute after minute", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 11, 10, 3));
  try {
    const t = platformTest();
    const otp = await signup(t);
    expect((await request(t, "/email-otp/verify-email", { email, otp })).status).toBe(200);
    // Signup already spent one message; two per minute stay under the minute window.
    const statuses: number[] = [];
    for (let minute = 1; statuses.length < ACCOUNT_MAIL_PER_DAY + 1; minute++) {
      vi.setSystemTime(Date.UTC(2026, 11, 10, 3, minute));
      for (let i = 0; i < 2; i++)
        statuses.push(
          (await request(t, "/email-otp/request-password-reset", { email }, `203.0.113.${minute}`))
            .status,
        );
    }
    expect(statuses.slice(0, ACCOUNT_MAIL_PER_DAY - 1)).toEqual(
      Array(ACCOUNT_MAIL_PER_DAY - 1).fill(202),
    );
    expect(new Set(statuses.slice(ACCOUNT_MAIL_PER_DAY - 1))).toEqual(new Set([429]));
    // The next UTC day starts a new budget.
    vi.setSystemTime(Date.UTC(2026, 11, 11, 0, 1));
    expect((await request(t, "/email-otp/request-password-reset", { email })).status).toBe(202);
  } finally {
    vi.useRealTimers();
  }
});

it("limits delivery per recipient across IPs and refuses a removed account", async () => {
  const t = platformTest();
  const otp = await signup(t);
  expect((await request(t, "/email-otp/verify-email", { email, otp })).status).toBe(200);
  for (let i = 1; i <= 3; i++) {
    const result = await request(
      t,
      "/email-otp/request-password-reset",
      { email },
      `203.0.113.${i}`,
    );
    expect(result.status).toBe(i < 3 ? 202 : 429);
  }
  const login = await request(t, "/sign-in/email", { email, password });
  const cookie = login.headers
    .get("set-better-auth-cookie")!
    .match(/__Secure-better-auth\.session_token=[^;,\s]+/)![0];
  const session = await (await request(t, "/get-session", undefined, undefined, cookie)).json();
  const actor = t.withIdentity({ subject: session.user.id, sessionId: session.session.id });
  await t.mutation(components.betterAuth.adapter.deleteOne, {
    input: { model: "user", where: [{ field: "_id", value: session.user.id }] },
  });
  await expect(actor.query(api.account.profile, {})).rejects.toThrow("UNAUTHENTICATED");
});

it("keeps unverified accounts blocked when mail is disabled and verifies only reserved fixtures internally", async () => {
  const t = platformTest();
  await signup(t);
  for (const name of [
    "MAIL_API_URL",
    "MAIL_API_KEY",
    "ACCOUNT_EMAIL_FROM",
    "ACCOUNT_EMAIL_RECIPIENTS",
  ])
    vi.stubEnv(name, "");
  vi.stubEnv("EMAIL_MODE", "disabled");
  expect((await request(t, "/sign-in/email", { email, password })).status).toBe(403);
  await expect(
    t.action(internal.provision.verifySyntheticAccount, { email: "real@example.com" }),
  ).rejects.toThrow("Synthetic validation email required");
  const fixture = "ci-viewer@validation.invalid";
  await t.action(internal.provision.createTestAccount, {
    email: fixture,
    password,
    name: "CI fixture",
    role: "viewer",
  });
  expect((await request(t, "/sign-in/email", { email: fixture, password })).status).toBe(200);
  expect(messages).toHaveLength(1);
});
it("rejects foreign redirects, exhausted codes and expired hosted sessions", async () => {
  const t = platformTest();
  const otp = await signup(t);
  for (let i = 1; i <= 3; i++) {
    expect(
      (
        await request(t, "/email-otp/verify-email", {
          email,
          otp: otp === "00000000" ? "99999999" : "00000000",
        })
      ).status,
    ).toBe(400);
  }
  vi.setSystemTime(Date.now() + 61_000);
  expect((await request(t, "/email-otp/verify-email", { email, otp })).status).toBe(400);
  await request(t, "/email-otp/send-verification-otp", { email, type: "email-verification" });
  expect((await request(t, "/email-otp/verify-email", { email, otp: code() })).status).toBe(200);
  expect(
    (
      await request(t, "/sign-in/email", {
        email,
        password,
        callbackURL: "https://foreign.invalid",
      })
    ).status,
  ).toBe(403);
  const login = await request(t, "/sign-in/email", { email, password });
  const cookie = login.headers
    .get("set-better-auth-cookie")!
    .match(/__Secure-better-auth\.session_token=[^;,\s]+/)![0];
  vi.setSystemTime(Date.now() + 7 * 24 * 60 * 60 * 1000 + 1000);
  expect(await (await request(t, "/get-session", undefined, undefined, cookie)).json()).toBeNull();
});

it.each([
  ["/email-otp/request-password-reset", false],
  ["/email-otp/request-password-reset", true],
  ["/email-otp/send-verification-otp", false],
  ["/email-otp/send-verification-otp", true],
])(
  "does not expose membership or account existence under throttling/provider failure: %s %s",
  async (path, providerFailure) => {
    const t = platformTest();
    await signup(t);
    vi.setSystemTime(Date.now() + 61_000);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    if (providerFailure)
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("private provider details", { status: 503 })),
      );
    for (let attempt = 1; attempt <= 4; attempt++) {
      const results = [];
      for (const candidate of [email, missing, "outside@validation.invalid"]) {
        const response = await request(
          t,
          String(path),
          { email: candidate, type: "email-verification" },
          `203.0.113.${attempt}`,
        );
        results.push({ status: response.status, body: await response.json() });
      }
      expect(results[0]).toEqual(results[1]);
      expect(results[1]).toEqual(results[2]);
      expect(results[0]?.status).toBe(attempt <= 3 ? 202 : 429);
      expect(JSON.stringify(results)).not.toContain("private provider");
      if (attempt <= 3)
        expect(results[0]?.body).toEqual({ requestAccepted: true, delivery: "unconfirmed" });
    }
    if (providerFailure) expect(warn).toHaveBeenCalledWith("ACCOUNT_EMAIL_UNAVAILABLE");
  },
);
it.each([false, true])(
  "does not disclose signup allowlist membership or claim account creation, provider failure=%s",
  async (providerFailure) => {
    const t = platformTest();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    if (providerFailure)
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("private", { status: 503 })),
      );
    const accepted = await request(t, "/sign-up/email", { email, password, name: "Controlled" });
    const denied = await request(t, "/sign-up/email", {
      email: "outside@validation.invalid",
      password,
      name: "Outside",
    });
    expect(accepted.status).toBe(202);
    expect(denied.status).toBe(accepted.status);
    expect(await denied.json()).toEqual(await accepted.json());
    expect(
      await t.query(components.betterAuth.adapter.findOne, {
        model: "user",
        where: [{ field: "email", value: "outside@validation.invalid" }],
      }),
    ).toBeNull();
    expect(messages.some((m) => m.to.includes("outside@validation.invalid"))).toBe(false);
  },
);
it("makes invalid code outcomes generic and disables unused email-link/change flows", async () => {
  const t = platformTest();
  await signup(t);
  const results = [];
  for (const candidate of [email, missing, "outside@validation.invalid"]) {
    const response = await request(t, "/email-otp/verify-email", {
      email: candidate,
      otp: "invalid-code",
    });
    results.push({ status: response.status, body: await response.json() });
  }
  expect(results[0]).toEqual(results[1]);
  expect(results[1]).toEqual(results[2]);
  expect(results[0]?.status).toBe(400);
  expect((await request(t, "/send-verification-email", { email })).status).toBe(404);
});

it("refuses the unused password routes to a signed-in person and keeps the password", async () => {
  const t = platformTest();
  const otp = await signup(t);
  expect((await request(t, "/email-otp/verify-email", { email, otp })).status).toBe(200);
  const cookie = cookiesOf(await request(t, "/sign-in/email", { email, password }));
  const replacement = "replacement-synthetic-hosted-password";
  for (const [path, body] of [
    ["/change-password", { currentPassword: password, newPassword: replacement }],
    ["/verify-password", { password }],
  ] as const)
    expect((await request(t, path, body, undefined, cookie)).status).toBe(404);
  expect((await request(t, "/sign-in/email", { email, password: replacement })).status).toBe(401);
  expect((await request(t, "/sign-in/email", { email, password })).status).toBe(200);
});

it("accepts one spelling per route: aliases are refused and spend no limit", async () => {
  const t = platformTest();
  const otp = await signup(t);
  expect((await request(t, "/email-otp/verify-email", { email, otp })).status).toBe(200);
  const signIn = (path: string, word = password) =>
    request(t, path, { email, password: word }, "203.0.113.20");
  const aliases = [
    "/sign-in/email/",
    "/sign-in/email//",
    "//sign-in/email",
    "/sign-in//email",
    "/Sign-In/Email",
    "/sign-in/%65mail",
    "/sign-in%2Femail",
    "/sign-in/email%2F",
    "/sign-in/email;a",
  ];
  // More than any window of one address allows: none of them reaches a limit.
  for (let round = 0; round < 4; round++)
    for (const alias of aliases)
      expect([alias, (await signIn(alias)).status]).toEqual([alias, 404]);
  // Spellings the URL parser itself resolves arrive as the route, in the same window.
  const wrong = "wrong-password-1";
  const statuses: number[] = [];
  for (const path of ["/sign-in/email", "/x/../sign-in/email", "/sign-in\\email"])
    for (let i = 0; i < 2; i++) statuses.push((await signIn(path, wrong)).status);
  expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
});
it("records date, time and IP of authenticated access and purges them after six months", async () => {
  const t = platformTest();
  const otp = await signup(t);
  expect((await request(t, "/email-otp/verify-email", { email, otp })).status).toBe(200);
  const records = () => t.run((ctx) => ctx.db.query("accessRecords").collect());
  expect(
    (await request(t, "/sign-in/email", { email, password: "wrong-synthetic-password" })).status,
  ).toBe(401);
  expect(await records()).toEqual([]);
  const login = await request(t, "/sign-in/email", { email, password }, "203.0.113.7");
  const cookie = login.headers
    .get("set-better-auth-cookie")!
    .match(/__Secure-better-auth\.session_token=[^;,\s]+/)![0];
  const session = await (await request(t, "/get-session", undefined, "203.0.113.7", cookie)).json();
  expect((await request(t, "/convex/token", undefined, "2001:db8::5", cookie)).status).toBe(200);
  const rows = await records();
  // The instant the transactions read: commits at the frozen clock put it a millisecond past it.
  const now = await t.run(async () => Date.now());
  expect(rows.map(({ userId, ip, at }) => ({ userId, ip, at }))).toEqual([
    { userId: session.user.id, ip: "203.0.113.7", at: now },
    { userId: session.user.id, ip: "2001:db8::5", at: now },
  ]);
  expect(rows[0]!.expiresAt - rows[0]!.at).toBe(184 * 86_400_000);
  expect(await t.run((ctx) => ctx.db.query("accessRetention").collect())).toHaveLength(1);
  vi.setSystemTime(now + 184 * 86_400_000);
  expect(await t.mutation(internal.accessRecords.sweep, {})).toBe(2);
  expect(await records()).toEqual([]);
  expect(await t.run((ctx) => ctx.db.query("accessRetention").collect())).toEqual([]);
});
it("abrir o painel em paralelo roda no máximo uma mutation de registro por usuário, IP e hora", async () => {
  const t = platformTest();
  const otp = await signup(t);
  expect((await request(t, "/email-otp/verify-email", { email, otp })).status).toBe(200);
  const login = await request(t, "/sign-in/email", { email, password }, "203.0.113.7");
  expect(login.status).toBe(200);
  const cookie = login.headers
    .get("set-better-auth-cookie")!
    .match(/__Secure-better-auth\.session_token=[^;,\s]+/)![0];
  // The console asks for the session and the Convex token together when the panel opens (#580).
  const open = async (ip: string) => {
    const responses = await Promise.all([
      request(t, "/get-session", undefined, ip, cookie),
      request(t, "/convex/token", undefined, ip, cookie),
    ]);
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
  };
  const ledger = transactionLedger(t);
  try {
    // Same IP and hour as the sign-in: already recorded, three reloads write nothing.
    for (let i = 0; i < 3; i++) await open("203.0.113.7");
    // A new network: two tabs open together, one record. convex-test serializes transactions;
    // in the deployment two tabs whose reads both precede the insert may each run `record`, which
    // still converges on one row (its own read-then-insert), at most once per tab.
    await Promise.all([open("2001:db8::5"), open("2001:db8::5")]);
    // A session read alone is not an access record; the token the console asks next is.
    expect((await request(t, "/get-session", undefined, "198.51.100.4", cookie)).status).toBe(200);
    // The next hour counts again, once.
    vi.setSystemTime(Date.now() + 3_600_000);
    await open("203.0.113.7");
    await open("203.0.113.7");
    await ledger.finish(t);
  } finally {
    ledger.stop();
  }
  const mutations = ledger.transactions.filter((tx) =>
    tx.functions.includes("accessRecords:record"),
  );
  expect(mutations).toHaveLength(2);
  const rows = await t.run((ctx) => ctx.db.query("accessRecords").collect());
  expect(rows.map(({ ip }) => ip)).toEqual(["203.0.113.7", "2001:db8::5", "203.0.113.7"]);
  expect(new Set(rows.map(({ userId }) => userId)).size).toBe(1);
  expect(rows[2]!.hour - rows[0]!.hour).toBe(3_600_000);
});
