import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

// /developer/nfse-issuance.ts is a script: importing it runs it. The API refuses a competence after
// the issue month in Brasília (ISSUANCE_COMPETENCE_FUTURE), so the example is run at the turn of
// the month and the body it asks for is read (#1367).
const call = vi.hoisted(() => vi.fn());
vi.mock("@freecorps/freecorpsnfe-sdk", () => ({
  FreecorpsClient: class {
    call = call;
  },
  FreecorpsError: class extends Error {},
}));

const readiness = {
  ready: true,
  fiscalValidity: false,
  blockers: [],
  profile: { issRate: "always", activities: [{ code: "consultoria", label: "Consultoria" }] },
};

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubEnv("FREECORPS_BASE_URL", "https://api.example.invalid");
  vi.stubEnv("FREECORPS_API_KEY", "synthetic-key");
  vi.stubEnv("FREECORPS_COMPANY_ID", "company-1367");
  vi.stubEnv("FREECORPS_IDEMPOTENCY_KEY", "invoice-1367");
  vi.stubGlobal("fetch", async () => Response.json({ data: readiness }));
  vi.spyOn(console, "log").mockImplementation(() => {});
  call.mockReset();
  call.mockResolvedValue({
    data: { issuance: { id: "issuance-1367", state: "rejected", rejections: [] } },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("competência do exemplo de emissão NFS-e", () => {
  it.each([
    ["31/10 às 20h59", "2026-10-31T20:59:59-03:00", "2026-10"],
    ["31/10 às 21h", "2026-10-31T21:00:00-03:00", "2026-10"],
    ["31/10 às 23h59", "2026-10-31T23:59:59-03:00", "2026-10"],
    ["1º/11 à 0h", "2026-11-01T00:00:00-03:00", "2026-11"],
    ["28/02 às 21h", "2027-02-28T21:00:00-03:00", "2027-02"],
    ["31/12 às 21h", "2026-12-31T21:00:00-03:00", "2026-12"],
    ["31/12 às 23h59", "2026-12-31T23:59:59-03:00", "2026-12"],
    ["1º/01 à 0h", "2027-01-01T00:00:00-03:00", "2027-01"],
  ])("%s em Brasília pede o mês de Brasília", async (_, instant, competence) => {
    vi.setSystemTime(new Date(instant));
    await import("../../examples/nfse-issuance.ts");
    expect(call).toHaveBeenCalledExactlyOnceWith(
      "createIssuance",
      expect.objectContaining({ body: expect.objectContaining({ competence }) }),
      { idempotencyKey: "invoice-1367" },
    );
  });
});
