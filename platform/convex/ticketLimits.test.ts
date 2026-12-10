import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { api } from "./_generated/api";
import { TICKET_MISSES_PER_MINUTE } from "./lib/restLimits";
import { signApiRequest } from "../auth-transport";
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

it("fora da instalação, sem endereço confiável, não limita e o ticket válido segue", async () => {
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
  const download = (token: string) =>
    f.t.fetch("/v1/document-download", { headers: { Origin: ORIGIN, "X-Download-Token": token } });
  // Direct calls carry no signed address: one shared bucket would let anyone block everyone.
  for (let i = 0; i < TICKET_MISSES_PER_MINUTE + 5; i++)
    expect((await download(forged)).status).toBe(404);
  const valid = await person.client.mutation(api.documentDownloads.ticket, {
    organizationId: f.scope.organizationId,
    companyId: f.scope.companyId,
    environment: "sandbox",
    artifactId: artifact._id,
  });
  expect((await download(valid.token)).status).toBe(200);
});

it("separa o orçamento por endereço assinado pelo Worker, com IPv6 agrupado em /64", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 11, 10, 3));
  // A valid ticket issued before the deployment switches to the installation profile.
  const f = await fixture();
  const person = await actor(f);
  const artifact = (await f.t.run((ctx) =>
    ctx.db
      .query("documentArtifacts")
      .withIndex("by_documentId", (q) => q.eq("documentId", f.documentId))
      .first(),
  ))!;
  const valid = await person.client.mutation(api.documentDownloads.ticket, {
    organizationId: f.scope.organizationId,
    companyId: f.scope.companyId,
    environment: "sandbox",
    artifactId: artifact._id,
  });
  const site = "https://brave-otter-123.convex.site";
  const secret = "c".repeat(64);
  for (const [name, value] of Object.entries({
    APP_ENV: "installation",
    PRODUCT_ENV: "sandbox",
    EMAIL_MODE: "disabled",
    WEBHOOK_MODE: "https",
    AUTH_PROXY_MODE: "signed",
    AUTH_PROXY_SECRET: secret,
    SITE_URL: "https://console.producao.invalid",
    CONVEX_SITE_URL: site,
    CONVEX_CLOUD_URL: "https://brave-otter-123.convex.cloud",
    API_URL: "https://api.producao.invalid",
  }))
    vi.stubEnv(name, value);
  const t = f.t;
  const fetchTicket = async (path: string, ip: string, token: string) => {
    const signed = await signApiRequest({ method: "GET", url: site + path }, ip, secret);
    return (await t.fetch(path, { headers: { ...signed, "X-Download-Token": token } })).status;
  };
  const miss = (ip: string) => fetchTicket("/v1/export-download", ip, forged);
  for (let i = 0; i < TICKET_MISSES_PER_MINUTE; i++) expect(await miss("203.0.113.7")).toBe(404);
  // Spent: the address now waits before any lookup.
  expect(await miss("203.0.113.7")).toBe(429);
  // A valid ticket from the spent address waits as well: the lookup is what the budget protects.
  expect(await fetchTicket("/v1/document-download", "203.0.113.7", valid.token)).toBe(429);
  const upload = async (ip: string) => {
    const path = "/v1/import-upload";
    const signed = await signApiRequest({ method: "POST", url: site + path }, ip, secret);
    return (
      await t.fetch(path, { method: "POST", headers: { ...signed, "X-Upload-Token": forged } })
    ).status;
  };
  expect(await upload("203.0.113.7")).toBe(429);
  // Another address keeps its own budget.
  expect(await miss("203.0.113.8")).toBe(404);
  for (let i = 0; i < TICKET_MISSES_PER_MINUTE; i++)
    expect(await miss(`2001:db8:1:2::${i + 1}`)).toBe(404);
  // The same /64 shares one budget; the next /64 does not.
  expect(await miss("2001:db8:1:2::abcd")).toBe(429);
  expect(await miss("2001:db8:1:3::1")).toBe(404);
  // The next window starts a new budget.
  vi.setSystemTime(Date.UTC(2026, 11, 10, 3, 1, 1));
  expect(await miss("203.0.113.7")).toBe(404);
});
