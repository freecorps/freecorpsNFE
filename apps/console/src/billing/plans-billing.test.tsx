// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import type { Organization } from "../organizations/organizations";
import { PlanBilling, type BillingOverview } from "./plans-billing";

const state = vi.hoisted(() => ({
  data: undefined as unknown,
  queryError: null as unknown,
  calls: [] as Array<{ name: string; args: unknown }>,
  results: {} as Record<string, () => Promise<unknown>>,
  answers: {} as Record<number, unknown>,
}));
// O useQuery real redesenha a tela pela assinatura; este lê os dados no render. Com o React
// Compiler (#166), um rerender com as mesmas props devolve a árvore memorizada e a tela não
// relê o mock: o rerender que troca os dados passa uma organização nova.
vi.mock("../lib/convex-query", () => ({
  useQuery: (_fn: unknown, args: { asOf: number }) => {
    if (state.queryError) throw state.queryError;
    if (typeof state.data !== "function") return state.data;
    // The real subscription keeps one result per arguments; a new object per render would loop.
    return (state.answers[args.asOf] ??= state.data(args));
  },
}));
vi.mock("convex/react", () => ({
  useAction: (fn: Parameters<typeof getFunctionName>[0]) => {
    const name = getFunctionName(fn);
    return (args: unknown) => {
      state.calls.push({ name, args });
      return (state.results[name] ?? (() => Promise.resolve(null)))();
    };
  },
}));
const owner = { id: "org-one", slug: "equipe", name: "Equipe", role: "owner" } as Organization;
/** The anniversary of a monthly card signed on 10/10/2026 at 12:00 UTC (ADR 0012, slice 2a). */
const NOV_10 = Date.UTC(2026, 10, 10, 12);
/** The anniversary of an annual card signed on 10/10/2026 at 12:00 UTC (ADR 0012, slice 2b). */
function overview(patch: Partial<BillingOverview> = {}): BillingOverview {
  return {
    card: true,
    account: null,
    checkout: null,
    reviews: [],
    plan: null,
    planStartsAt: null,
    catalog: true,
    annualEnabled: false,
    subscriptionTerm: false,
    annualBlocked: false,
    changesAt: null,
    ...patch,
  };
}
const subscribed = (patch: Partial<NonNullable<BillingOverview["account"]>> = {}) =>
  overview({
    plan: { tier: "intermediate", endsAt: NOV_10 },
    account: {
      renewalTier: "intermediate",
      subscription: {
        id: "sub_1",
        status: "active",
        tier: "intermediate",
        cancelAtPeriodEnd: false,
        periodEnd: NOV_10,
      },
      openInvoice: null,
      syncedAt: Date.UTC(2026, 9, 10, 12),
      syncError: null,
      ...patch,
    },
  });
const assign = vi.fn();
beforeEach(() => {
  vi.stubGlobal("location", { search: "", assign });
});
afterEach(() => {
  cleanup();
  state.data = undefined;
  state.queryError = null;
  state.calls = [];
  state.results = {};
  state.answers = {};
  assign.mockReset();
  vi.useRealTimers();
});
const show = (org: Organization = owner) => render(<PlanBilling org={org} contextKey="test" />);

it("leva ao Checkout do servidor e reusa a mesma intenção depois de uma resposta incerta", async () => {
  state.data = overview();
  state.results["billing:checkout"] = () =>
    Promise.reject(new ConvexError({ code: "BILLING_UNAVAILABLE" }));
  show();
  fireEvent.click(screen.getByRole("button", { name: "Assinar Intermediário no cartão" }));
  // Charged at the signing, renewed on its anniversary (ADR 0012, slice 2a).
  const dialog = screen.getByRole("alertdialog").textContent;
  expect(dialog).toMatch(/R\$\s149,00 são cobrados no pagamento, integrais e sem pró-rata/);
  expect(dialog).toContain("até o mesmo dia e horário do mês seguinte.");
  expect(dialog).not.toContain("dia 1");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Ir para o Stripe" }));
  });
  expect(screen.getByText(/O Stripe não respondeu/)).toBeTruthy();
  state.results["billing:checkout"] = () =>
    Promise.resolve({ url: "https://checkout.stripe.com/c/pay/cs_1" });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Ir para o Stripe" }));
  });
  const keys = state.calls.map((call) => (call.args as { key: string }).key);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
  expect(assign).toHaveBeenCalledWith("https://checkout.stripe.com/c/pay/cs_1");
});

it("desfaz a troca para um plano menor agendada na renovação, sem cobrança", async () => {
  // Grande paid until the anniversary, renewal scheduled at Intermediário (#402).
  state.data = {
    ...subscribed({ renewalTier: "intermediate" }),
    plan: { tier: "large", endsAt: NOV_10 },
  };
  show();
  expect(screen.getByText(/R\$\s149,00 em 10\/11\/2026 às 09:00 \(Intermediário\)/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Mudar para/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Renovar como Intermediário" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Renovar como Grande" }));
  const dialog = screen.getByRole("alertdialog").textContent;
  expect(dialog).toContain("Desfaz a troca agendada");
  expect(dialog).toContain("Nada é cobrado agora");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
  });
  expect(state.calls).toEqual([
    { name: "billing:changeRenewal", args: { organizationId: "org-one", change: "large" } },
  ]);
  expect(
    screen.getByText("A próxima renovação será como Grande. O mês pago não muda."),
  ).toBeTruthy();
});

it("o retorno do Stripe só pede ao servidor para conferir", async () => {
  vi.stubGlobal("location", { search: "?cobranca=retorno", assign });
  let finish!: () => void;
  state.results["billing:refresh"] = () =>
    new Promise<void>((resolve) => {
      finish = resolve;
    });
  state.data = overview();
  const view = show();
  expect(screen.getByText(/Conferindo o pagamento/)).toBeTruthy();
  state.data = subscribed();
  view.rerender(<PlanBilling org={{ ...owner }} contextKey="test" />);
  expect(screen.getByText("Assinatura ativa")).toBeTruthy();
  expect(screen.getByText(/Conferindo o pagamento/)).toBeTruthy();
  await act(async () => finish());
  expect(screen.getByText("Assinatura ativa")).toBeTruthy();
  expect(screen.queryByText(/Conferindo o pagamento|Pagamento em confirmação/)).toBeNull();
  expect(state.calls).toEqual([{ name: "billing:refresh", args: { organizationId: "org-one" } }]);
});

// The annual plan on the card (ADR 0010, decision 9, and ADR 0012, slice 2b). "Now" is 10 October
// 2026 at 12:00 UTC.
const NOW = Date.UTC(2026, 9, 10, 12);

it("sells the annual card only with the switch on: charged at the payment, renewed on its anniversary", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  state.data = overview();
  show();
  expect(screen.queryByRole("button", { name: /anual no cartão/ })).toBeNull();
  cleanup();
  state.data = overview({ annualEnabled: true });
  show();
  fireEvent.click(screen.getByRole("button", { name: "Assinar Grande anual no cartão" }));
  const dialog = screen.getByRole("alertdialog").textContent;
  expect(dialog).toMatch(/R\$\s4\.990,00 são cobrados no pagamento/);
  expect(dialog).toContain("até o mesmo dia e horário do ano seguinte.");
  expect(dialog).not.toMatch(/Nada é cobrado agora|dia 1|Pix/);
  state.results["billing:checkout"] = () =>
    Promise.resolve({ url: "https://checkout.stripe.com/c/pay/cs_annual" });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Ir para o Stripe" }));
  });
  expect(state.calls).toEqual([
    {
      name: "billing:checkout",
      args: { organizationId: "org-one", tier: "large", key: expect.any(String), cycle: "annual" },
    },
  ]);
  expect(assign).toHaveBeenCalledWith("https://checkout.stripe.com/c/pay/cs_annual");
});

it("a monthly card that still renews holds the annual until “Cancelar renovação”; then it replaces the month, or a smaller one waits with the date", async () => {
  state.data = { ...subscribed(), annualEnabled: true };
  show();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Assinar Intermediário anual no cartão" })
      .disabled,
  ).toBe(true);
  expect(screen.getByText(/use “Cancelar renovação” antes/)).toBeTruthy();
  expect(screen.getByText(/substitui o mês pago sem desconto/)).toBeTruthy();
  cleanup();
  // With the renewal cancelled the server still has the last word.
  state.data = {
    ...subscribed({
      subscription: {
        id: "sub_1",
        status: "active",
        tier: "intermediate",
        cancelAtPeriodEnd: true,
        periodEnd: NOV_10,
      },
    }),
    annualEnabled: true,
  };
  state.results["billing:checkout"] = () =>
    Promise.reject(new ConvexError({ code: "SUBSCRIPTION_RENEWING" }));
  show();
  fireEvent.click(screen.getByRole("button", { name: "Assinar Intermediário anual no cartão" }));
  expect(screen.getByRole("alertdialog").textContent).toContain(
    "O Intermediário mensal em vigor é substituído na hora, sem desconto dos dias restantes.",
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Ir para o Stripe" }));
  });
  expect(screen.getByRole("alert").textContent).toContain(
    "Use “Cancelar renovação” antes de assinar o anual no cartão; ele é cobrado e começa no pagamento",
  );
  state.results["billing:checkout"] = () =>
    Promise.reject(new ConvexError({ code: "PLAN_UNAVAILABLE", availableAt: NOV_10 }));
  fireEvent.click(screen.getByRole("button", { name: "Assinar Intermediário anual no cartão" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Ir para o Stripe" }));
  });
  expect(screen.getByRole("alert").textContent).toContain(
    "Disponível a partir de 10/11/2026 às 09:00.",
  );
});
it("mostra meio, período, próxima cobrança no horário de Brasília e as ações da assinatura", async () => {
  state.data = subscribed();
  show();
  expect(screen.getByText("Cartão, pelo Stripe")).toBeTruthy();
  expect(screen.getByText("Assinatura ativa")).toBeTruthy();
  // The card renews on the anniversary of the signing, an instant in UTC, never "day 1".
  expect(screen.getByText(/R\$\s149,00 em 10\/11\/2026 às 09:00 \(Intermediário\)/)).toBeTruthy();
  expect(screen.getByText("Intermediário, até 10/11/2026 às 09:00")).toBeTruthy();
  expect(screen.queryByText(/dia 1/)).toBeNull();
  expect(screen.getByRole("button", { name: "Mudar para Grande" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Assinar/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Mudar para Grande" }));
  expect(screen.getByRole("alertdialog").textContent).toContain(
    "a diferença integral do mês do plano, que termina em 10/11/2026 às 09:00",
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancelar renovação" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
  });
  expect(state.calls).toEqual([
    { name: "billing:changeRenewal", args: { organizationId: "org-one", change: "cancel" } },
  ]);
  expect(screen.getByText("Renovação cancelada. O período pago continua até o fim.")).toBeTruthy();
});
it("uma recusa que espera o plano em vigor termina com a data no horário de Brasília", async () => {
  state.data = subscribed();
  state.results["billing:checkout"] = () =>
    Promise.reject(new ConvexError({ code: "PERIOD_CLOSING", availableAt: NOV_10 }));
  show();
  fireEvent.click(screen.getByRole("button", { name: "Mudar para Grande" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Ir para o Stripe" }));
  });
  expect(
    screen.getByText(
      /a mudança de plano fecha 45 minutos antes da renovação.*Disponível a partir de 10\/11\/2026 às 09:00\./,
    ),
  ).toBeTruthy();
  expect(screen.queryByText(/dia 1/)).toBeNull();
});
it("a term in force holds the annual card until it ends", () => {
  state.data = overview({ annualEnabled: true, annualBlocked: true });
  show();
  for (const name of ["Assinar Intermediário anual no cartão", "Assinar Grande anual no cartão"])
    expect(screen.getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(true);
  expect(screen.getByText(/só pode ser assinado depois que ele terminar/)).toBeTruthy();
});

it("a fatura recusada de uma organização inadimplente não promete a volta do plano nem a guarda dos documentos (#1041)", () => {
  state.data = {
    ...subscribed({
      openInvoice: { id: "in_1", amountDueCents: 14_900, url: "https://invoice.stripe.com/i/1" },
    }),
    plan: null,
  };
  const view = show();
  expect(view.container.textContent).toContain("Os documentos continuam guardados");
  view.rerender(
    <PlanBilling
      org={{ ...owner, delinquency: { canAct: true, dueAt: NOV_10, closeAt: NOV_10, covered: [] } }}
      contextKey="test"
    />,
  );
  expect(view.container.textContent).toContain("não reativa o plano");
  expect(view.container.textContent).not.toContain("volta quando o pagamento for aprovado");
  expect(view.container.textContent).not.toContain("Os documentos continuam guardados");
  expect(screen.getByRole("link", { name: "Pagar fatura no Stripe" }).getAttribute("href")).toBe(
    "https://invoice.stripe.com/i/1",
  );
});
