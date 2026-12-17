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

it("loads without publishing an offer and hides contracting while disabled", () => {
  state.data = undefined;
  const view = show();
  expect(screen.getByText("Carregando planos…")).toBeTruthy();
  expect(screen.queryByText("Escolha seu plano")).toBeNull();
  state.data = { ...overview(), enabled: false };
  view.rerender(<Plans org={{ ...org }} contextKey="entry-one" />);
  // One notice, with what the organization can do meanwhile (#761).
  expect(screen.getAllByText(/indisponível/)).toHaveLength(1);
  expect(screen.getByText("Contratação de planos indisponível")).toBeTruthy();
  expect(screen.getByText(/pode operar no ambiente Sandbox sem plano/)).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByRole("button", { name: "Ativar Sandbox" })).toBeNull();
  state.data = {
    ...overview(),
    enabled: false,
    subscription: { tier: "essential", endsAt: null, version: 1 },
  };
  view.rerender(<Plans org={{ ...org }} contextKey="entry-one" />);
  // A plan row, even out of its period, is refused without the catalog: no Sandbox promise.
  expect(screen.getByText(/não é possível assinar nem mudar de plano/)).toBeTruthy();
  expect(screen.queryByText(/pode operar no ambiente Sandbox/)).toBeNull();
  // The next action names the channel of #760, one click away.
  expect(
    screen.getByRole("link", { name: "suporte@nfe.freecorps.com.br" }).getAttribute("href"),
  ).toBe("mailto:suporte@nfe.freecorps.com.br");
});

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

it("replaces a revoked offer with availability", async () => {
  const view = show();
  await click("Ativar Sandbox");
  state.data = { ...overview(), enabled: false };
  view.rerender(<Plans org={{ ...org }} contextKey="entry-one" />);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.queryByRole("table")).toBeNull();
  expect(state.claim).not.toHaveBeenCalled();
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

it("a failed catalog read can retry without rendering stale offers", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  state.queryError = new Error("Offline");
  show();
  expect(screen.getByText("Não foi possível carregar os planos")).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
  state.queryError = null;
  await click("Tentar novamente");
  expect(screen.getByRole("table")).toBeTruthy();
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
function clock() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
}

it("shows upgrades, scheduled, blocked and rescinded terms", () => {
  state.data = {
    ...annualOn(),
    terms: [
      term({
        renews: true,
        segments: [{ tier: "large", fromPeriod: Date.UTC(2027, 1, 1) }],
      }),
      term({
        id: "term-two" as Term["id"],
        state: "scheduled",
        firstPeriod: END,
        endsAt: Date.UTC(2028, 9, 1),
      }),
    ],
  };
  const view = show();
  const active = screen.getByRole("region", { name: "Plano anual em vigor" });
  expect(within(active).getByText("Grande anual a partir de 31/01/2027 às 21:00")).toBeTruthy();
  expect(within(active).getByText("Cartão, pelo Stripe")).toBeTruthy();
  expect(active.textContent).toContain("pelo Grande anual, são cobrados nessa data");
  const scheduled = screen.getByRole("region", { name: "Plano anual agendado" });
  expect(within(scheduled).getByText("Agendado")).toBeTruthy();
  expect(scheduled.textContent).toContain("O plano atual continua até o início do plano anual");
  state.data = { ...annualOn(), terms: [term({ state: "scheduled", blocked: true })] };
  view.rerender(<Plans org={{ ...org }} contextKey="entry-one" />);
  expect(screen.getByText("Início pendente")).toBeTruthy();
  expect(screen.getByText(/o início do plano aguarda a equipe da Freecorps/)).toBeTruthy();
  state.data = {
    ...overview(),
    terms: [term({ state: "rescinded", accessEndsAt: Date.UTC(2027, 1, 1) })],
  };
  view.rerender(<Plans org={{ ...org }} contextKey="entry-one" />);
  const rescinded = screen.getByRole("region", { name: "Plano anual rescindido" });
  expect(within(rescinded).getByText("Rescindido")).toBeTruthy();
  expect(within(rescinded).getByText("Acesso até")).toBeTruthy();
  expect(rescinded.textContent).toContain("31/01/2027 às 21:00");
  expect(rescinded.textContent).not.toContain("Rescindir, com reembolso");
});

it("upgrades a card term in the Stripe Checkout, and closes it in the last 72 hours", async () => {
  clock();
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
  const view = show();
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
  vi.setSystemTime(NOW + 1);
  view.rerender(<Plans org={org} contextKey="entry-one" />);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Mudar para Grande anual" }).disabled,
  ).toBe(true);
  expect(screen.getByText(/Pelo cartão, a mudança fecha nas últimas 72 horas/)).toBeTruthy();
  vi.unstubAllGlobals();
});
