import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { api } from "./_generated/api";
import { TICKET_MISSES_PER_MINUTE } from "./lib/restLimits";
import { actor, fixture } from "../../tests/helpers/export-fixture";

const ORIGIN = "http://localhost:5201";
const forged = "x".repeat(72);

beforeEach(() => {
  for (const [key, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: ORIGIN,
    CONVEX_SITE_URL: "http://127.0.0.1:3261",
    BETTER_AUTH_SECRET: "synthetic-ticket-limits",
  }))
    vi.stubEnv(key, value);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("conta só as recusas de ticket por endereço e responde 429 a elas até a janela virar", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 11, 10, 3));
  const f = await fixture();
  const person = await actor(f);
  const artifact = (await f.t.run((ctx) =>
    ctx.db
      .query("documentArtifacts")
      .withIndex("by_documentId", (q) => q.eq("documentId", f.documentId))
      .first(),
  ))!;
  const ticket = () =>
    person.client.mutation(api.documentDownloads.ticket, {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      environment: "sandbox",
      artifactId: artifact._id,
    });
  const download = (token: string) =>
    f.t.fetch("/v1/document-download", { headers: { Origin: ORIGIN, "X-Download-Token": token } });
  const upload = () =>
    f.t.fetch("/v1/import-upload", { method: "POST", headers: { "X-Upload-Token": forged } });

  for (let i = 0; i < TICKET_MISSES_PER_MINUTE - 2; i++)
    expect((await download(forged)).status).toBe(404);
  // A valid ticket is not a refusal and spends nothing.
  const valid = await ticket();
  expect((await download(valid.token)).status).toBe(200);
  // The upload route draws on the same budget.
  expect((await upload()).status).not.toBe(429);
  expect((await download(forged)).status).toBe(404);
  const waiting = await download(forged);
  expect(waiting.status).toBe(429);
  expect((await waiting.json()).error.code).toBe("RATE_LIMITED");
  expect(Number(waiting.headers.get("Retry-After"))).toBeGreaterThan(0);
  expect((await upload()).status).toBe(429);
  // A good ticket still works within the window: only refusals are limited.
  expect((await download(valid.token)).status).toBe(200);

  vi.setSystemTime(Date.UTC(2026, 11, 10, 3, 1, 1));
  expect((await download((await ticket()).token)).status).toBe(200);
  expect((await download(forged)).status).toBe(404);
});
