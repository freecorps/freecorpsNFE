// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import type { Organization } from "../organizations/organizations";
import { Billing, PlanBilling, cardState, type BillingOverview } from "./plans-billing";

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
    paymentHeld: false,
    settledWithoutPlan: false,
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
      voidedRenewalCents: null,
      pendingRenewal: null,
      syncedAt: Date.UTC(2026, 9, 10, 12),
      syncError: null,
      ...patch,
    },
  });
const assign = vi.fn();
const address = window.location;
/** Opens the page at a real address, which the page may rewrite. */
function arrive(search: string) {
  vi.stubGlobal("location", address);
  window.history.replaceState({ key: "entry" }, "", `/app/equipe/usage${search}#usage-plans`);
}
beforeEach(() => {
  vi.stubGlobal("location", { href: address.origin, search: "", assign });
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
    screen.getByText("Mudança da renovação para Grande registrada. O mês pago não muda."),
  ).toBeTruthy();
});

it("a troca que o Stripe não confirmou não vira a próxima cobrança, e pode ser pedida de novo (#1250)", async () => {
  // Intermediário asked over Grande, whose price Stripe still charges.
  const pending = subscribed({ renewalTier: "intermediate" });
  pending.account!.subscription!.tier = "large";
  state.data = { ...pending, plan: { tier: "large", endsAt: NOV_10 } };
  show();
  expect(screen.getByText(/R\$\s499,00 em 10\/11\/2026 às 09:00 \(Grande\)/)).toBeTruthy();
  expect(
    screen.getByText(/O Stripe ainda não confirmou a mudança para Intermediário/).textContent,
  ).toMatch(/por R\$\s149,00\. Até lá, a renovação continua como Grande\./);
  // Undoing it is offered too.
  expect(screen.getByRole("button", { name: "Renovar como Grande" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Renovar como Intermediário" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
  });
  expect(state.calls).toEqual([
    { name: "billing:changeRenewal", args: { organizationId: "org-one", change: "intermediate" } },
  ]);
});

it("o retorno do Stripe só pede ao servidor para conferir", async () => {
  arrive("?cobranca=retorno&env=production");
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
  expect(screen.getByRole("button", { name: "Conferindo…" })).toBeTruthy();
  // Stripe has not answered: a reload now still has to ask.
  expect(address.search).toBe("?cobranca=retorno&env=production");
  await act(async () => finish());
  expect(screen.getByText("Assinatura ativa")).toBeTruthy();
  expect(screen.queryByText(/Conferindo o pagamento|Pagamento em confirmação/)).toBeNull();
  expect(state.calls).toEqual([{ name: "billing:refresh", args: { organizationId: "org-one" } }]);
  // Read once: only the return leaves the address, and opening it again asks for nothing (#1403).
  expect(address.search + address.hash).toBe("?env=production#usage-plans");
  expect(window.history.state).toEqual({ key: "entry" });
  view.unmount();
  show();
  expect(state.calls).toHaveLength(1);
});

it("a conferência do retorno que falha ou cai com a conexão fica no endereço até o Stripe responder (#1403)", async () => {
  arrive("?cobranca=retorno");
  const asked = () => state.calls.filter((call) => call.name === "billing:refresh").length;
  const answers: Array<{ resolve: (value: null) => void; reject: (error: unknown) => void }> = [];
  state.results["billing:refresh"] = () =>
    new Promise((resolve, reject) => answers.push({ resolve, reject }));
  state.data = subscribed();
  // The connection drops with the request on its way: the page leaves, and the client rejects it.
  const dropped = show();
  dropped.unmount();
  await act(async () =>
    answers[0]!.reject(new Error("Connection lost while action was in flight")),
  );
  expect(address.search).toBe("?cobranca=retorno");
  // Connected again, the page asks again, once; Stripe does not answer.
  const view = show();
  expect(asked()).toBe(2);
  await act(async () => answers[1]!.reject(new ConvexError({ code: "BILLING_UNAVAILABLE" })));
  expect(screen.getByText(/Não foi possível conferir o pagamento/)).toBeTruthy();
  view.rerender(<PlanBilling org={{ ...owner }} contextKey="test" />);
  expect(asked()).toBe(2);
  expect(address.search).toBe("?cobranca=retorno");
  // A reload asks again, and refused again the person asks by the button: that answer counts too.
  view.unmount();
  show();
  expect(asked()).toBe(3);
  await act(async () => answers[2]!.reject(new ConvexError({ code: "BILLING_UNAVAILABLE" })));
  fireEvent.click(screen.getByRole("button", { name: "Conferir pagamento" }));
  await act(async () => answers[3]!.resolve(null));
  expect(screen.getByText("Situação conferida com o Stripe.")).toBeTruthy();
  expect(address.search).toBe("");
});

it("a volta pelo link de cancelar não afirma nada sobre a cobrança nem consulta o Stripe, e a situação segue a assinatura (#1300)", () => {
  arrive("?cobranca=cancelado&env=production");
  // Still open, or paid in another tab before Stripe's event arrives: the same data.
  state.data = overview({ checkout: annualCheckout });
  const view = show();
  const said = () => screen.getByRole("status").textContent;
  expect(said()).toContain("não confirma se houve cobrança");
  expect(document.body.textContent).not.toMatch(/Nada foi cobrado|não concluído/);
  // The webhook lands while the page is open: the notice does not contradict the plan.
  state.data = subscribed();
  view.rerender(<PlanBilling org={{ ...owner }} contextKey="test" />);
  expect(screen.getByText("Assinatura ativa")).toBeTruthy();
  expect(said()).toContain("não confirma se houve cobrança");
  // Said once: a reload neither repeats it nor asks Stripe (#1403), and who does not manage billing
  // sees none of it.
  expect(address.search + address.hash).toBe("?env=production#usage-plans");
  view.unmount();
  show();
  expect(screen.queryByText(/Você voltou da página de pagamento/)).toBeNull();
  expect(state.calls).toEqual([]);
  cleanup();
  show({ ...owner, role: "viewer" });
  expect(document.body.textContent).toBe("");
});

it("a descrição do cartão segue a assinatura: renova, cancelada, recusada ou nenhuma (#1403)", () => {
  const description = (data: BillingOverview, org = owner) => {
    const view = render(<Billing org={org} data={data} />);
    const text = view.container.querySelector(".ui-card__description")!.textContent;
    view.unmount();
    return text;
  };
  const plan = { tier: "essential", endsAt: NOV_10 } as const;
  const card = (
    subscription: Partial<NonNullable<NonNullable<BillingOverview["account"]>["subscription"]>>,
    patch: Partial<BillingOverview> = {},
  ) => {
    const base = subscribed({ renewalTier: "essential" });
    Object.assign(base.account!.subscription!, { tier: "essential" }, subscription);
    return { ...base, plan, ...patch } as BillingOverview;
  };
  const annualTerm = { plan: { ...plan, annual: true as const }, subscriptionTerm: true };
  const monthly = "Cartão com renovação automática todo mês, no dia e horário da contratação.";
  const yearly = "Cartão com renovação automática todo ano, no dia e horário da contratação.";
  expect(description(card({}))).toBe(monthly);
  expect(description(card({ annual: true }, annualTerm))).toBe(yearly);
  // The role changes the buttons, not what the subscription does.
  expect(description(card({}), { ...owner, role: "viewer" })).toBe(monthly);
  const cancelled = "Cartão sem renovação automática: a renovação está cancelada.";
  expect(description(card({ cancelAtPeriodEnd: true }))).toBe(cancelled);
  expect(description(card({ annual: true, cancelAtPeriodEnd: true }, annualTerm))).toBe(cancelled);
  // Refused: Stripe may still charge it, whether or not it renews after that.
  const pending = " Há um pagamento pendente.";
  const refused = (subscription: Parameters<typeof card>[0]) => {
    const data = card({ status: "past_due", ...subscription });
    data.account!.openInvoice = { id: "in_1", amountDueCents: 5_000, url: null, monthly: true };
    return data;
  };
  expect(description(refused({}))).toBe(monthly + pending);
  expect(description(refused({ annual: true }))).toBe(yearly + pending);
  expect(description(refused({ cancelAtPeriodEnd: true }))).toBe(cancelled + pending);
  // An annual that bought no term yet: "Próxima cobrança" says none meanwhile.
  expect(description(card({ annual: true }))).toBe(
    "Cartão com a cobrança anual em confirmação ou em análise pela equipe.",
  );
  // No subscription: never signed, ended by Stripe, or replaced by an annual.
  const none = "Como a organização paga pelo plano.";
  expect(description(overview())).toBe(none);
  expect(description(overview({ card: false }))).toBe(none);
  expect(description(card({ status: "canceled" }))).toBe(none);
  expect(description(card({ cancelAtPeriodEnd: true }, { plan: null }))).toBe(none);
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

it("a fatura recusada não promete que pagar reativa o plano, mesmo com a assinatura cancelada (#1041)", () => {
  const openInvoice = { id: "in_1", amountDueCents: 14_900, url: "https://invoice.stripe.com/i/1" };
  const active = subscribed({ openInvoice });
  const canceled = subscribed({
    openInvoice,
    subscription: { ...active.account!.subscription!, status: "canceled" },
  });
  for (const data of [active, { ...canceled, plan: null }]) {
    state.data = data;
    const { container } = show();
    expect(container.textContent).toContain("o plano vence no fim do mês pago");
    expect(container.textContent).toContain("fica em análise e não reativa o plano");
    expect(container.textContent).not.toContain("volta quando o pagamento for aprovado");
    expect(screen.getByRole("link", { name: "Pagar fatura no Stripe" }).getAttribute("href")).toBe(
      openInvoice.url,
    );
    cleanup();
  }
});

/** The renewal of 10/11 refused: `periodEnd` already closes the period not paid yet (#1251). */
const DEC_10 = Date.UTC(2026, 11, 10, 12);
const refused = (
  subscription: Partial<NonNullable<NonNullable<BillingOverview["account"]>["subscription"]>> = {},
) => {
  const data = subscribed({
    openInvoice: { id: "in_2", amountDueCents: subscription.annual ? 149_000 : 14_900, url: null },
  });
  Object.assign(data.account!.subscription!, {
    status: "past_due",
    periodEnd: DEC_10,
    ...subscription,
  });
  return { ...data, plan: null };
};
const nextCharge = () => screen.getByText("Próxima cobrança").parentElement!.textContent;
/** Clicks the renewal action and returns the text of its dialog. */
const ask = (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  return screen.getByRole("alertdialog").textContent;
};
const confirmAsked = () =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
  });

it.each([
  {
    cycle: "mensal",
    annual: {},
    amount: /R\$\s149,00 continua em aberto/,
    paid: "Se for paga antes de 10/12/2026 às 09:00, o plano vale até essa data, salvo se o pagamento ficar em análise.",
  },
  {
    cycle: "anual",
    annual: { annual: true as const },
    amount: /R\$\s1\.490,00 continua em aberto/,
    paid: "Se for paga no primeiro mês do período cobrado, o plano anual vale até 10/12/2026 às 09:00, salvo se o pagamento ficar em análise.",
  },
])(
  "cancelar a renovação do $cycle em atraso diz que a cobrança recusada continua, e a tela segue o que foi gravado (#1251)",
  async ({ annual, amount, paid }) => {
    state.data = refused(annual);
    const { rerender } = show();
    const update = (data: BillingOverview) => {
      state.data = data;
      rerender(<PlanBilling org={{ ...owner }} contextKey="test" />);
    };
    expect(nextCharge()).toMatch(/em aberto: a cobrança foi recusada/);
    expect(nextCharge()).not.toContain("10/12/2026");
    expect(nextCharge()).not.toContain("cancelada");

    const dialog = ask("Cancelar renovação");
    expect(dialog).toContain("cancelar não anula a cobrança recusada");
    expect(dialog).toMatch(amount);
    expect(dialog).toContain(paid);
    expect(dialog).not.toMatch(/continua(m)? até o fim/);
    await confirmAsked();
    update(refused({ ...annual, cancelAtPeriodEnd: true }));
    const status = () => screen.getByRole("status").textContent;
    expect(status()).toMatch(/^Renovação cancelada\. A cobrança recusada de/);
    expect(status()).toMatch(amount);
    expect(status()).toContain(paid);
    expect(nextCharge()).toContain("Depois dela, nenhuma: a renovação está cancelada.");
    expect(nextCharge()).not.toContain("termina em");

    // Resuming does not settle it either.
    expect(ask("Retomar renovação")).toMatch(amount);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));

    // Paid right after the cancellation: nothing is left open, here or in the message.
    const settled = refused({ ...annual, status: "active", cancelAtPeriodEnd: true });
    update({
      ...settled,
      account: { ...settled.account!, openInvoice: null },
      plan: { tier: "intermediate", endsAt: DEC_10, ...annual },
      subscriptionTerm: !!annual.annual,
    });
    expect(status()).toBe("Renovação cancelada. O período pago continua até o fim.");
    expect(nextCharge()).toContain("Nenhuma. O plano termina em 10/12/2026 às 09:00");

    // Paid, but held for the team: no plan came from it, and none is announced, even with the
    // Sandbox in force.
    for (const plan of annual.annual ? [] : [null, { tier: "free" as const, endsAt: null }]) {
      update({
        ...settled,
        account: { ...settled.account!, openInvoice: null },
        plan,
        paymentHeld: true,
        reviews: [{ source: "grant", code: "QUOTA_EXCEEDED", amountCents: 14_900, createdAt: 1 }],
      });
      expect(status()).toBe("Renovação cancelada.");
      expect(nextCharge()).toBe("Próxima cobrançaNenhuma");
      // Renewing again, the dialog promises no paid period either.
      const held = refused({ status: "active" });
      update({
        ...held,
        account: { ...held.account!, openInvoice: null },
        plan,
        paymentHeld: true,
        reviews: [{ source: "grant", code: "QUOTA_EXCEEDED", amountCents: 14_900, createdAt: 1 }],
      });
      expect(ask("Cancelar renovação")).toContain("A assinatura deixa de renovar");
      fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    }

    // The attempts ran out instead: Stripe ends the subscription and stops trying.
    const given = refused(annual);
    update({ ...given, account: { ...given.account!, subscription: null } });
    expect(status()).toBe("Renovação cancelada.");
    expect(nextCharge()).toBe("Próxima cobrançaNenhuma");
    expect(screen.getByText("Pagamento recusado")).toBeTruthy();
  },
);

it.each([
  { cycle: "mensal", annual: {}, cents: 14_900, amount: /R\$\s149,00/, refund: true },
  {
    cycle: "anual",
    annual: { annual: true as const },
    cents: 149_000,
    amount: /R\$\s1\.490,00/,
    refund: false,
  },
])(
  "logo após o aniversário do $cycle, cancelar diz que a cobrança do novo período ainda vem (#1415)",
  async ({ annual, cents, amount, refund }) => {
    const started = (cancelAtPeriodEnd = false): BillingOverview => {
      const data = refused({ ...annual, status: "active", cancelAtPeriodEnd });
      return {
        ...data,
        annualEnabled: true,
        account: {
          ...data.account!,
          openInvoice: null,
          pendingRenewal: { amountDueCents: cents, current: true },
        },
      };
    };
    state.data = started();
    const { rerender } = show();
    expect(nextCharge()).toMatch(amount);
    expect(nextCharge()).toContain("o Stripe ainda vai cobrar");
    const dialog = ask("Cancelar renovação");
    expect(dialog).toContain("cancelar agora não evita a cobrança");
    expect(dialog).toMatch(amount);
    expect(dialog).toContain("até 10/12/2026 às 09:00");
    expect(dialog.includes("Não há reembolso proporcional")).toBe(refund);
    await confirmAsked();
    state.data = started(true);
    rerender(<PlanBilling org={{ ...owner }} contextKey="test" />);
    expect(screen.getByRole("status").textContent).toMatch(
      /^Renovação cancelada\. Isso não evita a cobrança de/,
    );
    expect(nextCharge()).toContain("Depois dela, nenhuma: a renovação está cancelada.");
    // Not taken for a monthly an annual replaced: it can still be resumed, and no other is sold.
    expect(screen.getByRole("button", { name: "Retomar renovação" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Assinar Intermediário no cartão" })).toBeNull();
    if (!annual.annual) {
      const annualDialog = ask("Assinar Intermediário anual no cartão");
      expect(annualDialog).toMatch(/ainda vai cobrar a mensalidade de R\$\s149,00/);
      expect(annualDialog).toContain("o substitui sem desconto: para aproveitar o mês pago");
      expect(annualDialog).toContain(
        "Se o anual for pago antes, pedimos ao Stripe que cancele essa cobrança",
      );
    }
  },
);

it("pago o anual com a mensalidade do novo mês ainda por cobrar, a tela só diz que foi cancelada depois do Stripe (#1415)", () => {
  const signed = subscribed().account!;
  state.data = overview({
    plan: { tier: "intermediate", endsAt: DEC_10, annual: true },
    subscriptionTerm: true,
    annualBlocked: true,
    account: {
      ...signed,
      subscription: { ...signed.subscription!, annual: true },
      pendingRenewal: { amountDueCents: 14_900, current: false, replaced: true },
    },
  });
  const { container } = show();
  expect(container.textContent).toMatch(/substituiu a cobrança de R\$\s149,00/);
  expect(container.textContent).toContain("ainda não confirmou o cancelamento");
  expect(nextCharge()).toMatch(/^Próxima cobrançaR\$\s149,00 .*Depois dela: R\$\s1\.490,00 em/);
  // Neither the annual cancelled right after nor one not granted hides it.
  const data = state.data as BillingOverview;
  const cancelled = { ...data.account!.subscription!, cancelAtPeriodEnd: true };
  for (const [patch, after] of [
    [{ account: { ...data.account!, subscription: cancelled } }, "nenhuma. O plano termina em"],
    [
      {
        plan: null,
        subscriptionTerm: false,
        annualBlocked: false,
        account: { ...data.account!, pendingRenewal: { amountDueCents: 14_900, current: false } },
      },
      "nenhuma enquanto a cobrança",
    ],
  ] as const) {
    cleanup();
    state.data = { ...data, ...patch };
    const text = show().container.textContent;
    expect(nextCharge()).toMatch(/^Próxima cobrançaR\$\s149,00/);
    expect(nextCharge()).toContain(`Depois dela: ${after}`);
    expect(text).toMatch(
      "plan" in patch ? /ainda pode cobrar R\$\s149,00/ : /substituiu a cobrança de R\$\s149,00/,
    );
  }
  cleanup();
  state.data = {
    ...data,
    account: { ...data.account!, pendingRenewal: null, voidedRenewalCents: 14_900 },
  };
  expect(show().container.textContent).toMatch(/Cobrança anuladaR\$\s149,00/);
  expect(nextCharge()).toMatch(/^Próxima cobrançaR\$\s1\.490,00 em/);
});

it("com a mensalidade recusada, assinar o anual avisa da anulação antes, e a tela só a afirma depois do Stripe (#1414)", () => {
  const promise = /confirmado o pagamento do anual, pedimos ao Stripe que anule essa fatura/;
  const url = "https://invoice.stripe.com/i/2";
  const invoice = { id: "in_2", amountDueCents: 14_900, url };
  const owing = refused({ cancelAtPeriodEnd: true });
  const show1414 = (patch: Partial<BillingOverview>, monthly = true) => {
    cleanup();
    state.data = {
      ...owing,
      annualEnabled: true,
      account: {
        ...owing.account!,
        openInvoice: { ...invoice, ...(monthly ? { monthly: true as const } : {}) },
      },
      ...patch,
    };
    return show().container;
  };
  // Before: said beside the refused charge and in the confirmation of the annual.
  expect(show1414({}).textContent).toMatch(promise);
  const asked = ask("Assinar Intermediário anual no cartão");
  expect(asked).toMatch(promise);
  expect(asked).toContain("Cobrada antes do pagamento do anual, ela paga o mês atual");
  // Nothing is promised of another invoice, nor with the annual off sale.
  expect(show1414({}, false).textContent).not.toMatch(promise);
  expect(ask("Assinar Intermediário anual no cartão")).not.toMatch(/anule|anula/);
  expect(show1414({ annualEnabled: false }).textContent).not.toMatch(promise);

  // Paid, and not void yet: neither a promise nor a link to pay what would buy nothing.
  const signed = subscribed().account!;
  const annualSub = { ...signed.subscription!, id: "sub_2", annual: true as const };
  const paid = { plan: owing.plan, subscriptionTerm: true, annualBlocked: true };
  const waiting = show1414({
    ...paid,
    account: {
      ...signed,
      subscription: annualSub,
      openInvoice: { ...invoice, monthly: true, replaced: true },
    },
  });
  expect(waiting.textContent).toContain("ainda não confirmou a anulação dessa fatura");
  expect(waiting.textContent).not.toContain("confirmou a anulação, e ela");
  expect(screen.queryByRole("link", { name: "Pagar fatura no Stripe" })).toBeNull();
  // Stripe may still charge it, whatever became of the annual.
  for (const [annual, cancelAtPeriodEnd, after] of [
    [paid, false, /R\$\s1\.490,00 em/],
    [paid, true, /nenhuma$/],
    [{}, false, /nenhuma enquanto a cobrança anual/],
  ] as const) {
    show1414({
      ...annual,
      account: {
        ...signed,
        subscription: { ...annualSub, cancelAtPeriodEnd },
        openInvoice: { ...invoice, monthly: true, ...("plan" in annual ? { replaced: true } : {}) },
      },
    });
    expect(nextCharge()).toMatch(/^Próxima cobrançaR\$\s149,00 da mensalidade recusada/);
    expect(nextCharge()).toMatch(after);
  }
  const done = show1414({
    ...paid,
    account: { ...signed, subscription: annualSub, voidedRenewalCents: 14_900 },
  });
  expect(done.textContent).toMatch(/Cobrança anuladaR\$\s149,00 da assinatura anterior/);
  expect(done.textContent).not.toContain("ainda não confirmou");
});

it.each([
  { from: "mensal", flag: { monthly: true as const }, cents: 14_900, name: "mensalidade recusada" },
  {
    from: "anual",
    flag: { annual: true as const },
    cents: 149_000,
    name: "cobrança anual recusada",
  },
])(
  "com a cobrança recusada de um $from encerrado, assinar o mensal avisa da anulação e depois a mostra (#1437)",
  ({ flag, cents, name }) => {
    const openInvoice = {
      id: "in_2",
      amountDueCents: cents,
      url: "https://invoice.stripe.com/i/2",
      ...flag,
    };
    const signed = subscribed().account!;
    state.data = overview({ account: { ...signed, subscription: null, openInvoice } });
    const promise = `não precisa pagar a ${name} de`;
    expect(show().container.textContent).toContain(promise);
    expect(ask("Assinar Intermediário no cartão")).toContain(promise);
    // Paid: no promise, no link, and what Stripe may still charge comes first.
    cleanup();
    state.data = subscribed({ openInvoice: { ...openInvoice, replaced: true } });
    const waiting = show().container.textContent;
    expect(waiting).toContain(`A assinatura atual substituiu a ${name} de`);
    expect(waiting).not.toContain(promise);
    expect(screen.queryByRole("link", { name: "Pagar fatura no Stripe" })).toBeNull();
    expect(nextCharge()).toContain(`da ${name} da assinatura anterior`);
    cleanup();
    state.data = subscribed({ voidedRenewalCents: cents });
    expect(show().container.textContent).toMatch(/Cobrança anuladaR\$/);
    expect(nextCharge()).not.toContain("assinatura anterior");
  },
);

it("a fatura aberta de uma assinatura anterior não vira a próxima cobrança da que está em dia (#1251)", () => {
  state.data = subscribed({ openInvoice: { id: "in_old", amountDueCents: 5_000, url: null } });
  show();
  expect(nextCharge()).toMatch(/R\$\s149,00 em 10\/11\/2026 às 09:00/);
  expect(ask("Cancelar renovação")).toContain("O período pago continua até o fim");
});

/** An answer the test gives when it wants, as the server does. */
function pendingAnswer(name: string) {
  let resolve!: (value: unknown) => void, reject!: (error: unknown) => void;
  state.results[name] = () =>
    new Promise((yes, no) => {
      resolve = yes;
      reject = no;
    });
  return { resolve: (value: unknown) => resolve(value), reject: (error: unknown) => reject(error) };
}
it.each([
  {
    fn: "billing:portal",
    name: "Cartão e faturas",
    waiting: "Abrindo o Stripe…",
    other: "Conferir pagamento",
    answer: { url: "https://billing.stripe.com/p/session/1" },
    done: () => expect(assign).toHaveBeenCalledWith("https://billing.stripe.com/p/session/1"),
  },
  {
    fn: "billing:refresh",
    name: "Conferir pagamento",
    waiting: "Conferindo…",
    other: "Cartão e faturas",
    answer: null,
    done: () => expect(screen.getByText("Situação conferida com o Stripe.")).toBeTruthy(),
  },
])(
  "“$name” espera só no próprio botão, mostra a recusa junto dele com o foco e aceita outra tentativa (#1137)",
  async ({ fn, name, waiting, other, answer, done }) => {
    state.data = subscribed();
    const server = pendingAnswer(fn);
    show();
    const button = screen.getByRole<HTMLButtonElement>("button", { name });
    const row = [...button.parentElement!.querySelectorAll("button")];
    const names = row.map((item) => item.textContent);
    fireEvent.click(button);
    expect(button.textContent).toBe(waiting);
    // Every other action waits, with its own name and without the spinner.
    expect(row.every((item) => item.disabled)).toBe(true);
    expect(row.filter((item) => item.getAttribute("aria-busy"))).toEqual([button]);
    expect(row.filter((item) => item !== button).map((item) => item.textContent)).toEqual(
      names.filter((text) => text !== name),
    );
    // A second click, on it or on the neighbour, asks nothing more.
    fireEvent.click(button);
    fireEvent.click(screen.getByRole("button", { name: other }));
    expect(state.calls).toEqual([{ name: fn, args: { organizationId: "org-one" } }]);

    await act(async () => server.reject(new ConvexError({ code: "BILLING_UNAVAILABLE" })));
    const notice = document.activeElement!;
    expect(notice.textContent).toContain("O Stripe não respondeu");
    expect(button.parentElement!.nextElementSibling).toBe(notice);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(row.map((item) => item.textContent)).toEqual(names);
    expect(button.disabled).toBe(false);

    fireEvent.click(button);
    expect(screen.queryByText(/O Stripe não respondeu/)).toBeNull();
    await act(async () => server.resolve(answer));
    done();
    expect(state.calls).toHaveLength(2);
  },
);

it("uma recusa não fica ao lado do resultado de uma conferência anterior", async () => {
  state.data = subscribed();
  show();
  const check = screen.getByRole("button", { name: "Conferir pagamento" });
  await act(async () => {
    fireEvent.click(check);
  });
  expect(screen.getByText("Situação conferida com o Stripe.")).toBeTruthy();
  state.results["billing:refresh"] = () =>
    Promise.reject(new ConvexError({ code: "RATE_LIMITED" }));
  await act(async () => {
    fireEvent.click(check);
  });
  expect(screen.getByText(/Muitas tentativas/)).toBeTruthy();
  expect(screen.queryByText("Situação conferida com o Stripe.")).toBeNull();
});

it("a confirmação de um diálogo não faz outro botão parecer em andamento", async () => {
  state.data = subscribed();
  show();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Conferir pagamento" }));
  });
  pendingAnswer("billing:changeRenewal");
  fireEvent.click(screen.getByRole("button", { name: "Cancelar renovação" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
  expect(screen.getByText("Cancelando a renovação…")).toBeTruthy();
  expect(screen.queryByText("Conferindo…")).toBeNull();
});

it("só um pagamento retido traz de volta a mensal que um anual substituiu (#1203, #1333)", () => {
  const { account } = subscribed();
  const shown = (patch: Partial<BillingOverview>) =>
    cardState(
      overview({
        account: {
          ...account!,
          subscription: { ...account!.subscription!, cancelAtPeriodEnd: true },
        },
        ...patch,
      }),
    ).live;
  for (const [source, code] of [
    ["checkout", "CHECKOUT_EXPIRY_FAILED"],
    ["event", "REFUND_FULL"],
  ] as const)
    expect(shown({ reviews: [{ source, code, amountCents: null, createdAt: 1 }] })).toBeNull();
  expect(shown({ paymentHeld: true })).not.toBeNull();
});

const contracts = () =>
  screen.getAllByRole<HTMLButtonElement>("button", { name: /^(Assinar|Mudar para) / });
it("com um pagamento em análise, Cobrança não vende, diz por quê e o que fazer, e volta a vender quando a equipe conclui (#1333)", () => {
  state.data = overview({
    annualEnabled: true,
    paymentHeld: true,
    checkout: annualCheckout,
    reviews: [{ source: "grant", code: "AMOUNT_MISMATCH", amountCents: 14900, createdAt: 1 }],
  });
  const { rerender } = show();
  expect(contracts()).toHaveLength(6);
  expect(contracts().every((button) => button.disabled)).toBe(true);
  // A link opened before the review came is not offered either; giving it up is.
  expect(screen.queryByRole("link", { name: "Continuar no Stripe" })).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Desistir" }).disabled).toBe(false);
  const text = document.body.textContent;
  expect(text).toContain("para você não pagar duas vezes");
  expect(text).toContain("assim que a equipe concluir");
  expect(text).toContain("fale com o suporte");
  state.data = overview({ annualEnabled: true });
  rerender(<PlanBilling org={{ ...owner }} contextKey="test" />);
  expect(contracts().every((button) => !button.disabled)).toBe(true);
});

it("com um pagamento em análise, descer o plano na renovação continua disponível (#1333)", () => {
  state.data = { ...subscribed(), paymentHeld: true };
  show();
  const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
  expect(button("Mudar para Grande").disabled).toBe(true);
  expect(button("Renovar como Essencial").disabled).toBe(false);
});

it("resolvida a análise com a mensal ainda renovando, a tela diz como contratar de novo (#1333)", () => {
  // Between the anniversary and the payment of the renewal, a healthy monthly has no plan either:
  // cancelling would not stop that charge, so nothing tells it to.
  state.data = { ...subscribed(), plan: null };
  const { rerender } = show();
  expect(screen.queryByText(/Para contratar de novo/)).toBeNull();
  state.data = { ...subscribed(), plan: null, settledWithoutPlan: true };
  rerender(<PlanBilling org={{ ...owner }} contextKey="test" />);
  expect(screen.getByText(/Para contratar de novo, use antes “Cancelar renovação”/)).toBeTruthy();
  state.data = cancelled({ plan: null });
  rerender(<PlanBilling org={{ ...owner }} contextKey="test" />);
  expect(contracts().every((item) => !item.disabled)).toBe(true);
});

it.each([
  ["mensal", false, null],
  ["mensal", false, { tier: "free", endsAt: null }],
  ["anual", true, null],
  ["anual", true, { tier: "free", endsAt: null }],
] as const)(
  "o %s que a equipe resolveu sem plano tem saída: cancelar e contratar de novo (anual %s, plano %j) (#1333)",
  (_cycle, annual, plan) => {
    const settled = (cancelAtPeriodEnd: boolean, settledWithoutPlan = true) => {
      const { account } = subscribed();
      return overview({
        annualEnabled: true,
        settledWithoutPlan,
        plan,
        account: {
          ...account!,
          subscription: {
            ...account!.subscription!,
            ...(annual ? { annual } : {}),
            cancelAtPeriodEnd,
          },
        },
      });
    };
    state.data = settled(false);
    const { rerender } = show();
    expect(screen.getByText(/Para contratar de novo, use antes “Cancelar renovação”/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("em análise pela equipe");
    const dialog = ask("Cancelar renovação");
    expect(dialog).toContain("A assinatura deixa de renovar");
    expect(dialog).not.toMatch(/em análise|continua(m)? até o fim/);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    state.data = settled(true);
    rerender(<PlanBilling org={{ ...owner }} contextKey="test" />);
    expect(contracts()).toHaveLength(6);
    expect(contracts().every((item) => !item.disabled)).toBe(true);
    if (!annual) return;
    // Cancelled while its charge is still being read, it may yet bring the plan: nothing is sold.
    state.data = settled(true, false);
    rerender(<PlanBilling org={{ ...owner }} contextKey="test" />);
    expect(screen.queryAllByRole("button", { name: /^Assinar / })).toHaveLength(0);
  },
);

it("com um pagamento em análise, a fatura recusada pede para falar com o suporte antes de pagar (#1333)", () => {
  const invoice = { id: "in_open", amountDueCents: 14_900, url: "https://invoice.stripe.com/i" };
  state.data = subscribed({ openInvoice: invoice });
  const { rerender } = show();
  expect(screen.queryByText(/Já há outro pagamento em análise/)).toBeNull();
  state.data = { ...subscribed({ openInvoice: invoice }), paymentHeld: true };
  rerender(<PlanBilling org={{ ...owner }} contextKey="test" />);
  expect(screen.getByText(/Já há outro pagamento em análise/)).toBeTruthy();
});

it("um reembolso ou uma contestação em análise não impede contratar (#1333)", () => {
  state.data = overview({
    annualEnabled: true,
    reviews: [
      { source: "event", code: "REFUND_PARTIAL", amountCents: 5000, createdAt: 2 },
      { source: "event", code: "DISPUTE_OPENED", amountCents: 14900, createdAt: 1 },
    ],
  });
  show();
  expect(screen.getByText("Em análise pela equipe")).toBeTruthy();
  expect(contracts().every((button) => !button.disabled)).toBe(true);
  expect(document.body.textContent).not.toContain("para você não pagar duas vezes");
});

it("a análise que chega com a confirmação aberta vira uma recusa que explica a espera (#1333)", async () => {
  state.data = overview();
  state.results["billing:checkout"] = () =>
    Promise.reject(new ConvexError({ code: "PAYMENT_UNDER_REVIEW" }));
  show();
  fireEvent.click(screen.getByRole("button", { name: "Assinar Intermediário no cartão" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Ir para o Stripe" }));
  });
  expect(screen.getByText(/já foi recebido e está em análise.*Nada foi cobrado/)).toBeTruthy();
  expect(assign).not.toHaveBeenCalled();
});

const cancelled = (patch: Partial<BillingOverview> = {}): BillingOverview => {
  const data = subscribed();
  return {
    ...data,
    annualEnabled: true,
    account: {
      ...data.account!,
      subscription: { ...data.account!.subscription!, cancelAtPeriodEnd: true },
    },
    ...patch,
  };
};
const annualCheckout: NonNullable<BillingOverview["checkout"]> = {
  id: "checkout-one" as NonNullable<BillingOverview["checkout"]>["id"],
  kind: "start",
  tier: "intermediate",
  cycle: "annual",
  periodStartsAt: null,
  grantCents: 149000,
  url: "https://checkout.stripe.com/c/pay/cs_annual",
  expiresAt: NOV_10,
};

it("com o Checkout do anual aberto, a retomada da mensal espera e a tela diz como sair (#1249)", () => {
  state.data = cancelled({ checkout: annualCheckout });
  const { rerender } = show();
  const resume = () => screen.getByRole<HTMLButtonElement>("button", { name: "Retomar renovação" });
  expect(resume().disabled).toBe(true);
  expect(screen.getByText(/Para retomar a renovação.*use antes “Desistir”/)).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Desistir" }).disabled).toBe(false);
  // Given up, here or in another tab.
  state.data = cancelled();
  rerender(<PlanBilling org={{ ...owner }} contextKey="test" />);
  expect(resume().disabled).toBe(false);
  expect(screen.queryByText(/use antes “Desistir”/)).toBeNull();
  // An upgrade starts no other subscription.
  state.data = cancelled({
    checkout: { ...annualCheckout, kind: "upgrade", periodStartsAt: NOV_10 },
  });
  rerender(<PlanBilling org={{ ...owner }} contextKey="test" />);
  expect(resume().disabled).toBe(false);
});

it.each([
  ["CHECKOUT_PENDING", /Conclua-o no Stripe ou use “Desistir”/],
  ["RENEWAL_RESUMING", /A retomada da renovação.*ainda não foi confirmada.*Disponível a partir de/],
])("a recusa %s em abas concorrentes diz o que fazer (#1249)", async (code, text) => {
  state.data = cancelled();
  state.results["billing:changeRenewal"] = () =>
    Promise.reject(
      new ConvexError({ code, ...(code === "RENEWAL_RESUMING" ? { availableAt: NOV_10 } : {}) }),
    );
  show();
  fireEvent.click(screen.getByRole("button", { name: "Retomar renovação" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
  });
  expect(screen.getByText(text)).toBeTruthy();
});

it("com mais de uma assinatura que renova, manda falar com o suporte em vez de dizer que a equipe já sabe (#1249)", () => {
  state.data = subscribed({ syncError: "SUBSCRIPTION_DUPLICATE" });
  show();
  const notice = screen.getByText(/Há mais de uma assinatura ativa no Stripe/);
  expect(notice.textContent).toContain("Fale com o suporte");
  expect(notice.textContent).not.toContain("sinalizada");
});

async function giveUp() {
  state.data = cancelled({ checkout: annualCheckout });
  show();
  fireEvent.click(screen.getByRole("button", { name: "Desistir" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
  });
}
it.each([
  ["expired", /Pagamento por cartão abandonado\. Nada foi cobrado por ele\./],
  ["unopened", /abandonado antes de o link ficar pronto/],
  ["paid", /o pagamento já tinha sido concluído no Stripe/],
  ["processing", /o pagamento já estava em processamento no Stripe/],
  ["closed", /encerrado sem a cobrança ser confirmada/],
])(
  "ao desistir, %s diz o que aconteceu, e só a sessão expirada diz que nada foi cobrado (#1232)",
  async (outcome, text) => {
    state.results["billing:abandonCheckout"] = () => Promise.resolve({ outcome });
    await giveUp();
    expect(state.calls).toEqual([
      {
        name: "billing:abandonCheckout",
        args: { organizationId: "org-one", checkoutId: "checkout-one" },
      },
    ]);
    expect(screen.getByRole("status").textContent).toMatch(text);
    expect(/Nada foi cobrado/.test(document.body.textContent)).toBe(outcome === "expired");
  },
);

it("sem confirmação do Stripe, a desistência não diz que nada foi cobrado (#1232)", async () => {
  state.results["billing:abandonCheckout"] = () =>
    Promise.reject(new ConvexError({ code: "CHECKOUT_ABANDON_UNCONFIRMED" }));
  await giveUp();
  expect(screen.getByText(/O Stripe não confirmou a desistência/)).toBeTruthy();
  expect(document.body.textContent).not.toContain("Nada foi cobrado");
});
