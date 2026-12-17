// Datas no Chromium com o fuso emulado longe de Brasília (#577). Pacific/Kiritimati é UTC+14: a
// meia-noite UTC de 01/12 já é 14:00 lá, e 21:00 de 30/11 em Brasília, então qualquer conversão
// pelo fuso do navegador muda o dia. Data fiscal e prazo contratado não podem mudar: o prazo sai no horário de Brasília;
// instante do sistema segue o fuso de quem lê, como frontend.md define.
import { afterAll, beforeAll, expect, it, vi } from "vite-plus/test";
import { cdp } from "vite-plus/test/browser";
// Só os tipos: o provider Playwright dá `send` à sessão CDP do `cdp()`.
import type {} from "vite-plus/test/browser-playwright";
import { api } from "../../../../platform/convex/_generated/api";
import type { Organization } from "../organizations/organizations";
import { FakeConvex, render } from "../../test/render";

type Format = typeof import("./format");
let format: Format;
let Usage: typeof import("../billing/usage").Usage;
let FixedProductEnvironment: typeof import("./product-environment").FixedProductEnvironment;
let Billing: typeof import("../billing/plans-billing").Billing;

beforeAll(async () => {
  await cdp().send("Emulation.setTimezoneOverride", { timezoneId: "Pacific/Kiritimati" });
  // Depois do fuso: os formatadores de format.ts resolvem o fuso padrão ao serem criados.
  format = await import("./format");
  ({ Usage } = await import("../billing/usage"));
  ({ FixedProductEnvironment } = await import("./product-environment"));
  ({ Billing } = await import("../billing/plans-billing"));
});
// A página do Chromium é a mesma para os outros arquivos da suíte: o fuso volta ao do sistema.
afterAll(async () => {
  await cdp().send("Emulation.setTimezoneOverride", { timezoneId: "" });
});

const midnightUtc = Date.UTC(2026, 11, 1);

it("o navegador do teste está mesmo em UTC+14", () => {
  expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe("Pacific/Kiritimati");
  expect(new Date(midnightUtc).getTimezoneOffset()).toBe(-14 * 60);
});

it("data fiscal do XML e competência não mudam com o fuso", () => {
  expect(format.formatIsoDate("2026-11-30T23:30:00-03:00")).toBe("30/11/2026");
  expect(format.formatIsoDate("2026-12-01")).toBe("01/12/2026");
  expect(format.formatCompetence("2026-11")).toBe("11/2026");
  expect(format.formatCompetenceLong("2026-11")).toBe("novembro de 2026");
});

it("vigência e período contratados saem no horário de Brasília, em qualquer fuso", () => {
  expect(format.formatBrasiliaInstant(midnightUtc)).toBe("30/11/2026 às 21:00");
});

it("o dia civil de Brasília não muda com o fuso", () => {
  // 01/12 às 02:00 UTC ainda é 30/11 em Brasília, e já é 01/12 em Kiritimati.
  expect(format.todayInBrasilia(Date.UTC(2026, 11, 1, 2))).toBe("2026-11-30");
});

it("instante do sistema segue o fuso de quem lê, no mesmo formato em toda tela", () => {
  expect(format.formatDateTime(midnightUtc)).toBe("01/12/2026, 14:00");
  expect(format.formatDateTimeSeconds(midnightUtc + 7_000)).toBe("01/12/2026, 14:00:07");
});

const owner = {
  id: "org",
  slug: "equipe",
  name: "Equipe",
  role: "owner",
} as unknown as Organization;

it("a cobrança mostra a conferência com o Stripe e a validade do link no horário de Brasília", async () => {
  await using screen = await render(
    <Billing
      org={owner}
      data={{
        card: true,
        account: {
          renewalTier: "intermediate",
          subscription: null,
          openInvoice: null,
          syncedAt: midnightUtc,
          syncError: null,
        },
        checkout: {
          kind: "start",
          cycle: "monthly",
          tier: "intermediate",
          periodStartsAt: null,
          grantCents: 14900,
          url: null,
          expiresAt: midnightUtc + 3_600_000,
        },
        reviews: [],
        catalog: true,
        plan: null,
        planStartsAt: null,
        annualEnabled: false,
        subscriptionTerm: false,
        annualBlocked: false,
        changesAt: null,
      }}
    />,
  );
  const synced = screen.getByText("Última conferência com o Stripe").element().parentElement!;
  expect(synced.textContent).toContain("30/11/2026 às 21:00");
  await expect.element(screen.getByText(/O link vale até 30\/11\/2026 às 22:00\./)).toBeVisible();
});

it("a tela de Uso mostra a vigência no horário de Brasília e a última agregação no fuso de quem lê", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 10, 20, 9, 40));
  const period = { key: "2026-11", startsAt: Date.UTC(2026, 10, 1), endsAt: Date.UTC(2026, 11, 1) };
  const rows = [
    "imports",
    "documents",
    "captures",
    "registry",
    "bytes",
    "deliveries",
    "attempts",
    "issuances",
  ].map((metric) => ({
    metric,
    committed: metric === "imports" ? 1 : 0,
    reserved: 0,
    updatedAt: metric === "imports" ? midnightUtc - 86_400_000 : null,
    startedAt: metric === "imports" ? period.startsAt : null,
  }));
  const convex = new FakeConvex();
  convex.answer(api.usage.overview, {
    plan: {
      name: "Plano de teste",
      startsAt: Date.UTC(2026, 0, 1),
      endsAt: Date.UTC(2027, 0, 1),
      limits: { imports: 5, captures: 1, registry: 1, bytes: 1048576, deliveries: 1 },
      concurrency: 2,
      version: 1,
    },
    period,
    current: period,
    recent: [period],
    environments: { sandbox: rows, production: rows },
    rows,
  });
  const org = owner;
  try {
    await using screen = await render(
      <FixedProductEnvironment environment="sandbox">
        <Usage org={org} contextKey="test" />
      </FixedProductEnvironment>,
      { convex },
    );
    // Em Kiritimati, a meia-noite UTC de 01/01/2026 já é 14:00; em Brasília, ainda 31/12/2025.
    await expect
      .element(screen.getByText("31/12/2025 às 21:00 até 31/12/2026 às 21:00"))
      .toBeVisible();
    // 30/11 às 00:00 UTC, lido em Kiritimati: o mesmo formato de todo instante do sistema.
    const aggregation = screen.getByText("Última agregação").element().parentElement!;
    expect(aggregation.textContent).toContain("30/11/2026, 14:00");
  } finally {
    vi.useRealTimers();
  }
});
