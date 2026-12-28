// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import type { Organization } from "../organizations/organizations";
import type { BillingOverview } from "./plans-billing";
import { Hire } from "./hire";

const state = vi.hoisted(() => ({
  calls: [] as Array<{ name: string; args: unknown }>,
  results: {} as Record<string, () => Promise<unknown>>,
  navigate: vi.fn(),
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
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => state.navigate,
  Link: ({
    to,
    params,
    className,
    children,
  }: {
    to: string;
    params: { organizationSlug: string };
    className?: string;
    children: ReactNode;
  }) => (
    <a className={className} href={to.replace("$organizationSlug", params.organizationSlug)}>
      {children}
    </a>
  ),
}));

const owner = { id: "org-one", slug: "loja", name: "Loja Exemplo", role: "owner" } as Organization;
const NOV_10 = Date.UTC(2026, 10, 10, 12);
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
const assign = vi.fn();
beforeEach(() => {
  vi.stubGlobal("location", { search: "", assign });
});
afterEach(() => {
  cleanup();
  state.calls = [];
  state.results = {};
  state.navigate.mockReset();
  assign.mockReset();
});
type Props = Partial<Parameters<typeof Hire>[0]>;
const show = (props: Props = {}) =>
  render(
    <Hire
      org={owner}
      data={overview()}
      tier="intermediate"
      cycle="monthly"
      back={undefined}
      {...props}
    />,
  );
const pay = () => screen.getByRole("button", { name: "Pagar com cartão no Stripe" });

it("mostra o plano, o preço e leva ao Stripe, que volta à etapa", async () => {
  state.results["billing:checkout"] = () =>
    Promise.resolve({ url: "https://checkout.stripe.com/c/pay/cs_1" });
  show();
  expect(screen.getByText("R$ 149,00, no pagamento")).toBeTruthy();
  await act(async () => {
    fireEvent.click(pay());
  });
  expect(state.calls).toEqual([
    {
      name: "billing:checkout",
      args: {
        organizationId: "org-one",
        tier: "intermediate",
        key: expect.any(String),
        back: "contratar",
      },
    },
  ]);
  expect(assign).toHaveBeenCalledWith("https://checkout.stripe.com/c/pay/cs_1");
});

it("diz que a organização está no Sandbox só quando ela está", () => {
  const free = { tier: "free", endsAt: null } as const;
  for (const card of [true, false]) {
    show({ data: overview({ card, plan: free }) });
    expect(screen.getByText(/no Sandbox, sem cobrança/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Continuar no Sandbox por enquanto" })).toBeTruthy();
    cleanup();
    show({ data: overview({ card, plan: null }) });
    expect(screen.getByText(/ainda sem plano/)).toBeTruthy();
    expect(screen.queryByText(/no Sandbox/)).toBeNull();
    cleanup();
  }
});

it("o resumo antes de pagar conta o que o plano limita em Produção, como Uso e plano (#1403)", () => {
  const included = () => screen.getByText(/^Produção fiscal/).textContent;
  for (const cycle of ["monthly", "annual"] as const) {
    show({ tier: "essential", cycle, data: overview({ annualEnabled: true }) });
    expect(included()).toBe(
      "Produção fiscal, 1 empresa, 2 membros e 100 notas novas em Produção por mês, somando importação e captura",
    );
    cleanup();
  }
  // The others have no quota of notes: imports are the limit in Production too.
  show();
  expect(included()).toBe(
    "Produção fiscal, 5 empresas, 5 membros e 1.000 arquivos importados por mês",
  );
});

it("sem saber se o Checkout vencido foi pago, a tela diz o que houve e deixa tentar de novo (#1231)", async () => {
  state.results["billing:checkout"] = () =>
    Promise.reject(new ConvexError({ code: "CHECKOUT_UNCONFIRMED" }));
  show({ data: overview() });
  await act(async () => {
    fireEvent.click(pay());
  });
  expect(document.activeElement!.textContent).toContain("ainda não confirmou se ele foi pago");
  await act(async () => {
    fireEvent.click(pay());
  });
  expect(state.calls).toHaveLength(2);
});

it("o anual pede o ciclo, e uma falha do Stripe repete a mesma chave", async () => {
  state.results["billing:checkout"] = () =>
    Promise.reject(new ConvexError({ code: "BILLING_UNAVAILABLE" }));
  show({ data: overview({ annualEnabled: true }), tier: "large", cycle: "annual" });
  expect(screen.getByText("R$ 4.990,00 por ano, renovado no mesmo dia e horário")).toBeTruthy();
  await act(async () => {
    fireEvent.click(pay());
  });
  // The refusal has the focus, which reads it out, right after the buttons.
  expect(document.activeElement!.textContent).toContain("O Stripe não respondeu");
  expect(pay().parentElement!.nextElementSibling).toBe(document.activeElement);
  expect(screen.queryByRole("alert")).toBeNull();
  await act(async () => {
    fireEvent.click(pay());
  });
  const [first, second] = state.calls.map((call) => call.args as { key: string; cycle: string });
  expect(first).toMatchObject({ tier: "large", cycle: "annual", back: "contratar" });
  expect(second!.key).toBe(first!.key);
  expect(assign).not.toHaveBeenCalled();
});

it("de volta do Stripe, confere uma vez, espera a confirmação e então abre Uso e plano", () => {
  const view = show({ back: "retorno" });
  expect(screen.getByText("Esperando a confirmação do Stripe…")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Pagar com cartão no Stripe" })).toBeNull();
  expect(state.calls).toEqual([{ name: "billing:refresh", args: { organizationId: "org-one" } }]);
  expect(state.navigate).not.toHaveBeenCalled();
  // The webhook grants the plan; the subscription brings it here.
  view.rerender(
    <Hire
      org={{ ...owner }}
      data={overview({ plan: { tier: "intermediate", endsAt: NOV_10 } })}
      tier="intermediate"
      cycle="monthly"
      back="retorno"
    />,
  );
  expect(state.navigate).toHaveBeenCalledWith({
    to: "/app/$organizationSlug/usage",
    params: { organizationSlug: "loja" },
    search: {},
    replace: true,
  });
  expect(state.calls.filter((call) => call.name === "billing:refresh")).toHaveLength(1);
});

it("o Checkout registrado antes da resposta do Stripe não esconde a espera, a recusa nem a nova tentativa", async () => {
  let refuse!: (error: unknown) => void;
  state.results["billing:checkout"] = () =>
    new Promise((_, reject) => {
      refuse = reject;
    });
  const screenWith = (data: BillingOverview) => (
    <Hire org={{ ...owner }} data={data} tier="intermediate" cycle="monthly" back={undefined} />
  );
  // As `billing.overview` shows it while Stripe has not answered: no link yet.
  const creating = overview({
    checkout: {
      tier: "intermediate",
      cycle: "monthly",
      kind: "start",
      grantCents: 14900,
      url: null,
      expiresAt: NOV_10,
    },
  } as Partial<BillingOverview>);
  const view = render(screenWith(overview()));
  fireEvent.click(pay());
  view.rerender(screenWith(creating));
  const waiting = screen.getByRole<HTMLButtonElement>("button", { name: "Abrindo o Stripe…" });
  fireEvent.click(waiting);
  expect(state.calls).toHaveLength(1);
  await act(async () => refuse(new ConvexError({ code: "BILLING_UNAVAILABLE" })));
  expect(document.activeElement!.textContent).toContain("O Stripe não respondeu");
  expect(screen.getByRole("link", { name: "Ir para Uso e plano" })).toBeTruthy();
  // The Checkout may exist at Stripe: the retry asks for the same one.
  fireEvent.click(pay());
  // Refused for good, the server closes it: only a new key can start another.
  view.rerender(screenWith(overview()));
  await act(async () => refuse(new ConvexError({ code: "BILLING_UNAVAILABLE" })));
  fireEvent.click(pay());
  const [first, second, third] = state.calls.map((call) => (call.args as { key: string }).key);
  expect(second).toBe(first);
  expect(third).not.toBe(first);
  // With a link to pay, the way on is that link, not another attempt.
  await act(async () => refuse(new ConvexError({ code: "CHECKOUT_PENDING" })));
  view.rerender(
    screenWith({
      ...creating,
      checkout: { ...creating.checkout!, url: "https://checkout.stripe.com/c/pay/cs_open" },
    }),
  );
  expect(screen.getByRole("link", { name: "Continuar no Stripe" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Pagar com cartão no Stripe" })).toBeNull();
});

it("esperando a confirmação, a recusa de Conferir pagamento fica junto dos botões, com o foco", async () => {
  show({ back: "retorno" });
  state.results["billing:refresh"] = () =>
    Promise.reject(new ConvexError({ code: "RATE_LIMITED" }));
  const check = screen.getByRole("button", { name: "Conferir pagamento" });
  await act(async () => {
    fireEvent.click(check);
  });
  const notice = document.activeElement!;
  expect(notice.textContent).toBe("Muitas tentativas. Aguarde um minuto e tente novamente.");
  expect(check.parentElement!.nextElementSibling).toBe(notice);
  // The next attempt takes the refusal away.
  state.results["billing:refresh"] = () => Promise.resolve(null);
  await act(async () => {
    fireEvent.click(check);
  });
  expect(screen.queryByText(/Muitas tentativas/)).toBeNull();
});

it("um pagamento em análise não promete o plano", () => {
  show({
    back: "retorno",
    data: overview({
      paymentHeld: true,
      reviews: [{ source: "grant", code: "AMOUNT_MISMATCH", amountCents: 14900, createdAt: 1 }],
    } as Partial<BillingOverview>),
  });
  expect(screen.getByText("Pagamento em análise pela equipe")).toBeTruthy();
  expect(screen.queryByText("Esperando a confirmação do Stripe…")).toBeNull();
  expect(screen.queryByRole("heading", { name: /Confirmando o pagamento/ })).toBeNull();
});

it("a volta pelo link de cancelar não afirma nada sobre a cobrança nem consulta o Stripe (#1300)", () => {
  const claims = /Nada foi cobrado|não concluído|Falta o pagamento|sem cobrança|continua aberto/;
  // Still open, or paid in another tab before Stripe's event arrives: the same data.
  const open = {
    tier: "intermediate",
    cycle: "monthly",
    kind: "start",
    grantCents: 14900,
    url: "https://checkout.stripe.com/c/pay/cs_open",
    expiresAt: NOV_10,
  };
  show({ back: "cancelado", data: overview({ checkout: open } as Partial<BillingOverview>) });
  expect(screen.getByRole("status").textContent).toContain("não confirma se houve cobrança");
  expect(screen.getByRole("link", { name: "Continuar no Stripe" })).toBeTruthy();
  expect(document.body.textContent).not.toMatch(claims);
  cleanup();
  // Expired: paid in the last minute or not, nobody read it yet.
  const view = show({ back: "cancelado" });
  expect(screen.getByRole("status").textContent).toContain("não confirma se houve cobrança");
  expect(document.body.textContent).not.toMatch(claims);
  expect(screen.getByRole("link", { name: "Ir para Uso e plano" })).toBeTruthy();
  expect(pay()).toBeTruthy();
  view.unmount();
  // Paid, and held for the team, with another Checkout open: neither is offered beside the review.
  show({
    back: "cancelado",
    data: overview({
      checkout: open,
      paymentHeld: true,
      reviews: [{ source: "grant", code: "AMOUNT_MISMATCH", amountCents: 14900, createdAt: 1 }],
    } as Partial<BillingOverview>),
  });
  expect(screen.getByText("Pagamento em análise pela equipe")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Pagar com cartão no Stripe" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Continuar no Stripe" })).toBeNull();
  expect(document.body.textContent).not.toMatch(claims);
  cleanup();
  // Nothing to sell now: the step still does not say that nothing was charged.
  show({ back: "cancelado", data: overview({ catalog: false }) });
  expect(document.body.textContent).not.toMatch(claims);
  expect(state.calls).toEqual([]);
});

it.each([
  ["checkout", "CHECKOUT_EXPIRY_FAILED"],
  ["event", "REFUND_FULL"],
  ["event", "DISPUTE_OPENED"],
])(
  "%s com %s não passa por pagamento em análise nem impede contratar (#1203, #1333)",
  (source, code) => {
    const data = overview({
      reviews: [{ source, code, amountCents: null, createdAt: 1 }],
    } as Partial<BillingOverview>);
    show({ back: "retorno", data });
    expect(screen.getByText("Esperando a confirmação do Stripe…")).toBeTruthy();
    cleanup();
    show({ back: "cancelado", data });
    expect(pay()).toBeTruthy();
    cleanup();
    show({ data });
    expect(pay()).toBeTruthy();
    expect(screen.queryByText("Pagamento em análise pela equipe")).toBeNull();
  },
);

it("aberta direto pelo endereço com um pagamento em análise, explica a espera em vez de vender (#1333)", () => {
  const held = overview({ paymentHeld: true });
  // Also with the subscription of the held payment still active at Stripe, which is not a plan.
  const active = overview({
    paymentHeld: true,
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
      syncedAt: null,
      syncError: null,
    },
  });
  for (const data of [held, active])
    for (const cycle of ["monthly", "annual"] as const) {
      show({ data: { ...data, annualEnabled: true }, cycle });
      const text = document.body.textContent;
      expect(text).toContain("para você não pagar duas vezes");
      expect(text).toContain("fale com o suporte");
      expect(screen.queryByRole("button", { name: "Pagar com cartão no Stripe" })).toBeNull();
      cleanup();
    }
  // Settled by the team, the step sells again, also back from Stripe, where nothing is awaited.
  for (const back of [undefined, "retorno"] as const) {
    const view = show({ data: held, back });
    view.rerender(
      <Hire org={{ ...owner }} data={overview()} tier="intermediate" cycle="monthly" back={back} />,
    );
    expect(pay()).toBeTruthy();
    cleanup();
  }
  // Unless its subscription still renews: that is not a plan, and it has a way out.
  show({ data: { ...active, paymentHeld: false, settledWithoutPlan: true } });
  expect(screen.getByRole("heading", { name: "A assinatura anterior ainda renova" })).toBeTruthy();
  expect(document.body.textContent).toContain("use antes “Cancelar renovação”");
});

it("com a cobrança recusada de uma assinatura encerrada, contratar avisa da anulação nos dois ciclos (#1414, #1437)", () => {
  const data = overview({
    annualEnabled: true,
    account: {
      renewalTier: "intermediate",
      subscription: null,
      openInvoice: { id: "in_1", amountDueCents: 14_900, url: null, monthly: true },
      voidedRenewalCents: null,
      pendingRenewal: null,
      syncedAt: null,
      syncError: null,
    },
  });
  for (const cycle of ["monthly", "annual"] as const) {
    show({ data, cycle });
    expect(screen.getByRole("button", { name: "Pagar com cartão no Stripe" })).toBeTruthy();
    expect(document.body.textContent).toMatch(
      cycle === "annual"
        ? /confirmado o pagamento do anual, pedimos ao Stripe que anule/
        : /não precisa pagar a mensalidade recusada de R\$\s149,00: confirmado o pagamento da nova assinatura/,
    );
    // Stripe gave up on it: neither charged again nor a month to buy.
    expect(document.body.textContent).not.toContain("ainda pode cobrá-la");
    cleanup();
  }
});

it("sem cartão, com plano pago ou com um pagamento aberto, não oferece outro Checkout", () => {
  show({ data: overview({ card: false }) });
  expect(screen.queryByRole("button", { name: "Pagar com cartão no Stripe" })).toBeNull();
  cleanup();
  show({ data: overview({ plan: { tier: "essential", endsAt: NOV_10 } }) });
  expect(screen.getByRole("heading", { name: "Esta organização já tem plano pago" })).toBeTruthy();
  cleanup();
  show({
    data: overview({
      checkout: {
        tier: "intermediate",
        cycle: "monthly",
        kind: "start",
        grantCents: 14900,
        url: "https://checkout.stripe.com/c/pay/cs_open",
        expiresAt: NOV_10,
      },
    } as Partial<BillingOverview>),
  });
  expect(screen.getByRole("link", { name: "Continuar no Stripe" }).getAttribute("href")).toBe(
    "https://checkout.stripe.com/c/pay/cs_open",
  );
  expect(state.calls).toEqual([]);
});
