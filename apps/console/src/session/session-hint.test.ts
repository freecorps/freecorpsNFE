import { expect, it, vi } from "vite-plus/test";
import { hasSessionHint } from "./session-hint";
import { prewarmOrganization, takeOrganizationKey } from "../organizations/organization-prewarm";

const now = Date.parse("2026-10-16T12:00:00Z");
const storage = (value: string | null) => () => ({ getItem: () => value });
const cookie = (cookies: Record<string, unknown>) => storage(JSON.stringify(cookies));

it("sees a session only in an unexpired Better Auth session cookie", () => {
  const token = { value: "abc.def", expires: "2026-10-16T13:00:00.000Z" };
  expect(hasSessionHint(cookie({ "better-auth.session_token": token }), now)).toBe(true);
  // The secure prefix of HTTPS deployments.
  expect(hasSessionHint(cookie({ "__Secure-better-auth.session_token": token }), now)).toBe(true);
  // A session cookie without an expiry lasts while the storage keeps it.
  expect(
    hasSessionHint(cookie({ "better-auth.session_token": { value: "x", expires: null } }), now),
  ).toBe(true);
  expect(
    hasSessionHint(
      cookie({ "better-auth.session_token": { ...token, expires: "2026-10-16T11:59:59.000Z" } }),
      now,
    ),
  ).toBe(false);
  // Only the Convex token, an empty value or another cookie: no session.
  expect(hasSessionHint(cookie({ "better-auth.convex_jwt": token }), now)).toBe(false);
  expect(
    hasSessionHint(cookie({ "better-auth.session_token": { ...token, value: "" } }), now),
  ).toBe(false);
  expect(
    hasSessionHint(cookie({ "better-auth.session_token": { ...token, expires: "amanhã" } }), now),
  ).toBe(false);
});

it("asks for the organization once and hands its key to the first entry only", () => {
  vi.useFakeTimers({ now });
  try {
    const client = { prewarmQuery: vi.fn() };
    prewarmOrganization(client, "equipe");
    prewarmOrganization(client, "equipe");
    expect(client.prewarmQuery).toHaveBeenCalledTimes(1);
    const [call] = client.prewarmQuery.mock.calls;
    if (!call) throw new Error("The organization was not asked");
    const { args } = call[0] as {
      args: { slug: string; contextKey: string };
    };
    expect(args.slug).toBe("equipe");
    expect(takeOrganizationKey("outra")).toBeUndefined();
    expect(takeOrganizationKey("equipe")).toBe(args.contextKey);
    // A later entry of the same address draws its own key, as always.
    expect(takeOrganizationKey("equipe")).toBeUndefined();
    // A reservation that waited too long is not used.
    prewarmOrganization(client, "lenta");
    vi.advanceTimersByTime(10_001);
    expect(takeOrganizationKey("lenta")).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});
