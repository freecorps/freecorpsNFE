import { expect, it, vi } from "vite-plus/test";
import { smokeCredentials, smokeValidation } from "../scripts/lib/validation-smoke.mjs";
import {
  smokeFailureDetails,
  sanitizeSmokeDiagnostic,
  smokeRequestId,
} from "../scripts/lib/smoke-diagnostic.mjs";
import {
  proveSmokeDiagnostics,
  proveSmokeSummary,
} from "../scripts/validation/prove-smoke-diagnostics.mjs";

it("distinguishes controlled failures through the real smoke and publication paths", async () => {
  const results = await proveSmokeDiagnostics();
  expect(results).toHaveLength(25);
  expect(
    proveSmokeSummary(results.find((result) => result.scenario === "primary-and-cleanup")!.receipt),
  ).toMatchObject({ result: "passed" });
});

it("rejects untrusted diagnostics, oversized identifiers and known credentials", () => {
  const unsafe = {
    phase: "secret",
    service: "secret",
    code: "secret",
    httpStatus: 999,
    expectedSha: "secret",
    observedSha: "x".repeat(10000),
    requestId: "x".repeat(10000),
    payload: "secret",
    cookie: "secret",
  };
  expect(sanitizeSmokeDiagnostic(unsafe)).toEqual({
    phase: "smoke",
    service: "unknown",
    code: "UNKNOWN",
  });
  expect(smokeFailureDetails(Object.assign(new Error("secret"), { diagnostic: unsafe }))).toEqual({
    diagnostic: { phase: "smoke", service: "unknown", code: "UNKNOWN" },
  });
  const id = "12345678-1234-4234-8234-123456789abc";
  expect(smokeRequestId(new Headers({ "x-request-id": id }), [id])).toBeUndefined();
  expect(smokeRequestId(new Headers({ "cf-ray": "abcdef1234567890-GRU" }))).toBe(
    "abcdef1234567890-GRU",
  );
});

const sha = "a".repeat(40);
const credentials = { email: "viewer@validation.invalid", password: "synthetic-password-only" };
function responses() {
  return [
    Response.json({ sha, environment: "validation" }),
    Response.json({
      sha,
      status: "ok",
      appEnv: "validation",
      productEnv: "sandbox",
      fiscalEnv: "disabled",
      issuanceFiscal: "disabled",
    }),
    new Response('<div id="root"></div>', { headers: { "Content-Type": "text/html" } }),
    new Response('<div id="root"></div>', { headers: { "Content-Type": "text/html" } }),
    Response.json(
      {},
      {
        headers: {
          "Set-Better-Auth-Cookie":
            "__Secure-better-auth.session_token=synthetic-session; Path=/; Secure; HttpOnly, other=value; Path=/",
        },
      },
    ),
    Response.json({ token: "synthetic-jwt" }),
    Response.json({
      status: "success",
      value: { status: "authorized", environment: "validation", role: "viewer" },
    }),
    Response.json({ success: true }),
    Response.json({ status: "error" }),
  ];
}

it("cleans up its session if the authenticated operation fails and never prints auth payloads", async () => {
  const pending = responses();
  pending[6] = Response.json({ status: "error", errorMessage: "private credentials" });
  const request = vi.fn(async () => pending.shift()!);
  await expect(smokeValidation(sha, credentials, request)).rejects.toThrow("AUTH_FAILED");
  expect(request).toHaveBeenCalledTimes(8);
  expect((request.mock.calls as unknown as [string][])[7]?.[0]).toMatch(/sign-out$/);
});
it("refuses stale backend revisions before login and requires a reserved synthetic identity", async () => {
  const pending = responses();
  pending[1] = Response.json({
    sha: "b".repeat(40),
    appEnv: "validation",
    status: "ok",
    productEnv: "sandbox",
    fiscalEnv: "disabled",
  });
  const request = vi.fn(async () => pending.shift()!);
  await expect(smokeValidation(sha, credentials, request, { attempts: 1 })).rejects.toThrow(
    "SHA_MISMATCH",
  );
  expect(request).toHaveBeenCalledTimes(2);
  expect(() =>
    smokeCredentials({
      VALIDATION_SMOKE_EMAIL: "customer@example.com",
      VALIDATION_SMOKE_PASSWORD: credentials.password,
    }),
  ).toThrow();
  expect(
    smokeCredentials({
      VALIDATION_SMOKE_EMAIL: credentials.email,
      VALIDATION_SMOKE_PASSWORD: credentials.password,
    }),
  ).toEqual(credentials);
});

it("refuses a backend that reports the NFS-e fiscal production before login", async () => {
  const pending = responses();
  pending[1] = Response.json({
    sha,
    appEnv: "validation",
    status: "ok",
    productEnv: "sandbox",
    fiscalEnv: "disabled",
    issuanceFiscal: "production",
  });
  const request = vi.fn(async () => pending.shift()!);
  await expect(smokeValidation(sha, credentials, request, { attempts: 1 })).rejects.toThrow(
    "ENVIRONMENT_MISMATCH",
  );
  expect(request).toHaveBeenCalledTimes(2);
});
