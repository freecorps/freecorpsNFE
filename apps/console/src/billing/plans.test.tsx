// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError, type GenericId } from "convex/values";
import type { Organization } from "../organizations/organizations";
import { Plans, type PlansOverview } from "./plans";

const state = vi.hoisted(() => ({
  data: undefined as unknown,
  queryError: null as unknown,
  queries: [] as Array<{ name: string; args: unknown }>,
  claim: vi.fn(),
  checkout: vi.fn(),
}));
// O useQuery real redesenha a tela pela assinatura; este lê os dados no render. Com o React
// Compiler (#166), um rerender com as mesmas props devolve a árvore memorizada e a tela não
// relê o mock: o rerender que troca os dados passa uma organização nova.
vi.mock("../lib/convex-query", () => ({
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
    state.queries.push({ name: getFunctionName(fn), args });
    if (state.queryError) throw state.queryError;
    return state.data;
  },
}));
vi.mock("convex/react", () => ({
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => {
    const name = getFunctionName(fn);
    if (name === "plans:claimFree") return state.claim;
    throw new Error(`Unexpected mutation: ${name}`);
  },
  useAction: (fn: Parameters<typeof getFunctionName>[0]) => {
    const name = getFunctionName(fn);
    if (name === "billing:checkout") return state.checkout;
    throw new Error(`Unexpected action: ${name}`);
  },
}));
const org = { id: "org-one", slug: "equipe", name: "Equipe", role: "owner" } as Organization;
function overview(): PlansOverview {
  return {
    enabled: true,
    changesAt: null,
    offers: (["free", "essential", "intermediate", "large"] as const).map((tier, index) => ({
      tier,
      name: ["Sandbox", "Essencial", "Intermediário", "Grande"][index]!,
      monthlyCents: [0, 5000, 14900, 49900][index]!,
      limits: {
        imports: 100,
        captures: 50,
        registry: 10,
        bytes: 1048576,
        deliveries: 100,
        ...(tier === "free" ? { notes: 0 } : tier === "essential" ? { notes: 100 } : {}),
      },
      concurrency: 2,
      capacity: {
        companies: [1, 1, 5, 10][index]!,
        members: 2,
        projects: 1,
        filesBytes: 1048576,
        databaseBytes: 1048576,
        downloadsBytes: 1048576,
        exportsBytes: 1048576,
        exportsCount: 2,
        restReads: 100,
      },
    })),
    subscription: null,
    availability: { canClaimFree: true, reason: null },
    annualEnabled: false,
    checkout: false,
    paymentHeld: false,
    terms: [],
  };
}
beforeEach(() => {
  state.data = overview();
  state.queryError = null;
  state.queries = [];
  state.claim.mockReset().mockResolvedValue(null);
  state.checkout.mockReset().mockResolvedValue({ url: "https://checkout.stripe.com/c/pay/cs_up" });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
function show(role: Organization["role"] = "owner") {
  return render(<Plans org={{ ...org, role }} contextKey="entry-one" />);
}
async function click(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}

it("owner activates free only after confirmation and reflects the subscription", async () => {
  const view = show();
  await click("Ativar Sandbox");
  expect(state.claim).not.toHaveBeenCalled();
  const dialog = screen.getByRole("alertdialog").textContent;
  expect(dialog).toContain("sem vencimento, para 1 empresa");
  // O mês civil do Sandbox começa às 00:00 UTC, que é 21:00 do último dia em Brasília (#732).
  expect(dialog).toContain(
    "As cotas de uso renovam todo mês, às 21:00 do último dia, no horário de Brasília.",
  );
  expect(dialog).not.toContain("UTC");
  await click("Confirmar ativação");
  expect(state.claim).toHaveBeenCalledWith({ organizationId: "org-one" });
  expect(screen.getByRole("status").textContent).toContain("Plano Sandbox ativado");
  state.data = {
    ...overview(),
    subscription: { tier: "free", endsAt: null, version: 1 },
    availability: { canClaimFree: false, reason: "ALREADY_ACTIVE" },
  };
  view.rerender(<Plans org={{ ...org }} contextKey="entry-one" />);
  expect(screen.getByText("Plano atual")).toBeTruthy();
  // O estado ocupa o lugar da ação: sem botão desabilitado nem ajuda que o explique (#764).
  const sandbox = within(screen.getByRole("table", { name: "Planos e limites" })).getAllByRole(
    "row",
  )[1]!;
  expect(within(sandbox).getByText("Ativo")).toBeTruthy();
  expect(within(sandbox).queryByRole("button")).toBeNull();
  expect(screen.queryByText(/já está ativo/)).toBeNull();
});

// #1515: the offer names each quota by the unit the server counts, as "Consumo no período" does.
it("names the quotas of an offer by the unit counted", () => {
  show();
  const terms = screen
    .getAllByText("Ver cotas e capacidade")
    .map((summary) =>
      [...summary.closest("details")!.querySelectorAll("dt")].map((term) => term.textContent),
    );
  const sandbox = [
    "Arquivos importados por mês no Sandbox",
    "Consultas de captura por mês no Sandbox",
  ];
  const [free, essential, intermediate] = terms;
  expect(free!.slice(0, 3)).toEqual(["Produção", ...sandbox]);
  expect(essential!.slice(0, 3)).toEqual(["Notas novas em Produção por mês", ...sandbox]);
  expect(intermediate!.slice(0, 6)).toEqual([
    "Arquivos importados por mês",
    "Consultas de captura por mês",
    "Consultas de CNPJ por mês",
    "Volume recebido por mês",
    "Avisos por webhook por mês",
    "Operações simultâneas",
  ]);
});

it("tells who activates the Sandbox apart from who cannot have it (#1444)", () => {
  const unavailable = /Sandbox indisponível para esta organização/;
  const ownerActivates = /^O Proprietário ativa o plano Sandbox, se disponível\.$/;
  const button = () => screen.getByRole<HTMLButtonElement>("button", { name: "Ativar Sandbox" });
  state.data = { ...overview(), availability: { canClaimFree: false, reason: "OWNER_ONLY" } };
  show("admin");
  expect(screen.getByText(ownerActivates)).toBeTruthy();
  expect(screen.queryByText(unavailable)).toBeNull();
  expect(button().disabled).toBe(true);
  cleanup();
  // The owner who cannot have it, and the admin of an organization nobody can activate.
  state.data = { ...overview(), availability: { canClaimFree: false, reason: "Outro motivo" } };
  for (const role of ["owner", "admin"] as const) {
    show(role);
    expect(screen.getByText(unavailable), role).toBeTruthy();
    expect(screen.queryByText(ownerActivates), role).toBeNull();
    expect(button().disabled).toBe(true);
    cleanup();
  }
});

it("refusal leaves the dialog open and makes retry possible without claiming success", async () => {
  state.claim.mockRejectedValueOnce(new ConvexError({ code: "ACCESS_DENIED" }));
  show();
  await click("Ativar Sandbox");
  await click("Confirmar ativação");
  expect(screen.getByRole("alert").textContent).toContain("Seu acesso mudou");
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Confirmar ativação" }).disabled,
  ).toBe(false);
  expect(screen.queryByText(/Plano Sandbox ativado/)).toBeNull();
  await click("Confirmar ativação");
  expect(state.claim).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("isolates query arguments, dialogs and late mutation results when the organization changes", async () => {
  let finish: (() => void) | undefined;
  state.claim.mockImplementation(
    () =>
      new Promise<null>((resolve) => {
        finish = () => resolve(null);
      }),
  );
  const view = show();
  await click("Ativar Sandbox");
  await click("Confirmar ativação");
  expect(screen.getByRole("alertdialog").getAttribute("aria-busy")).toBe("true");
  view.rerender(
    <Plans org={{ ...org, id: "org-two" as Organization["id"] }} contextKey="entry-two" />,
  );
  await act(async () => {
    finish?.();
  });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.queryByText(/Plano Sandbox ativado/)).toBeNull();
  expect(state.queries.at(-1)).toEqual({
    name: "plans:overview",
    args: { organizationId: "org-two", contextKey: "entry-two", asOf: expect.any(Number) },
  });
});

// The annual plan (ADR 0010, decision 9). Dates are UTC; "now" is 10 October 2026.
type Term = PlansOverview["terms"][number];
const NOW = Date.UTC(2026, 9, 10, 12);
const OCT_1 = Date.UTC(2026, 9, 1);
const END = Date.UTC(2027, 9, 1);
function annualOn(): PlansOverview {
  const base = overview();
  return {
    ...base,
    annualEnabled: true,
    offers: base.offers.map((offer) =>
      offer.tier === "free"
        ? offer
        : {
            ...offer,
            annualCents: { essential: 50000, intermediate: 149000, large: 499000 }[offer.tier],
          },
    ),
  };
}
function term(patch: Partial<Term> = {}): Term {
  return {
    id: "term-one" as GenericId<"platformPlanTerms">,
    tier: "intermediate",
    segments: [],
    firstPeriod: OCT_1,
    endsAt: END,
    state: "active",
    blocked: false,
    accessEndsAt: null,
    renews: false,
    upgrades: [],
    ...patch,
  };
}
const upgrade = (patch: Partial<Term["upgrades"][number]> = {}) => ({
  tier: "large" as const,
  amountCents: 349999,
  months: 12,
  from: OCT_1,
  closesAt: END - 72 * 3600_000,
  ...patch,
});
it("upgrades a card term in the Stripe Checkout, and closes it in the last 72 hours", async () => {
  // The page's clock is a timer: the window closes with the page open, without a render.
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(NOW);
  const assign = vi.fn();
  vi.stubGlobal("location", { search: "", assign });
  state.data = {
    ...annualOn(),
    terms: [
      term({
        renews: true,
        upgrades: [upgrade({ months: 1, amountCents: 29166, closesAt: NOW + 1 })],
      }),
    ],
  };
  show();
  expect(screen.getByText(/Grande por R\$\s291,66, pelo último mês/)).toBeTruthy();
  await click("Mudar para Grande anual");
  expect(screen.getByRole("alertdialog").textContent).toContain("Você será levado ao Stripe");
  expect(screen.getByRole("alertdialog").textContent).toContain(
    "A data de renovação continua 30/09/2027 às 21:00, e a renovação passa a ser do Grande anual",
  );
  state.checkout.mockRejectedValueOnce(new ConvexError({ code: "PERIOD_CLOSING" }));
  await click("Ir para o Stripe");
  expect(screen.getByRole("alert").textContent).toContain("nas últimas 72 horas do plano anual");
  await click("Ir para o Stripe");
  const calls = state.checkout.mock.calls.map((call) => call[0] as Record<string, unknown>);
  expect(calls[1]).toEqual({
    organizationId: "org-one",
    tier: "large",
    key: calls[0]!.key,
    cycle: "annual",
    start: "upgrade",
  });
  expect(assign).toHaveBeenCalledWith("https://checkout.stripe.com/c/pay/cs_up");
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Mudar para Grande anual" }).disabled,
  ).toBe(false);
  act(() => {
    vi.advanceTimersByTime(100);
  });
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Mudar para Grande anual" }).disabled,
  ).toBe(true);
  expect(screen.getByText(/Pelo cartão, a mudança fecha nas últimas 72 horas/)).toBeTruthy();
  vi.unstubAllGlobals();
});

it("um pagamento em análise segura a mudança do plano anual e diz o que ela espera (#1333)", () => {
  state.data = { ...annualOn(), terms: [term({ upgrades: [upgrade()] })], paymentHeld: true };
  show();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Mudar para Grande anual" }).disabled,
  ).toBe(true);
  expect(screen.getByText(/Disponível quando terminar a análise do pagamento/)).toBeTruthy();
});
