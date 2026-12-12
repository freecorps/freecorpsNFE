// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError, type GenericId } from "convex/values";
import type { Organization } from "../organizations/organizations";
import { PlanCardContext, Plans, type PlansOverview } from "./plans";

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
/** Each message that sends the user to the help channel opens it in one click (#760). */
function expectSupportLink(container: HTMLElement) {
  expect(
    within(container)
      .getAllByRole("link", { name: "suporte@nfe.freecorps.com.br" })
      .map((link) => link.getAttribute("href")),
  ).toContain("mailto:suporte@nfe.freecorps.com.br");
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

it("shows no available offers instead of manufacturing an offer", () => {
  state.data = { ...overview(), offers: [] };
  show();
  expectSupportLink(screen.getByText(/Nenhum plano disponível/));
  expect(screen.queryByRole("button", { name: "Ativar Sandbox" })).toBeNull();
});

it("the archive notices name the help channel, scheduled or archived", () => {
  const eligibleAt = Date.UTC(2027, 1, 1);
  state.data = { ...overview(), archive: { state: "notice", eligibleAt } };
  const view = show();
  expectSupportLink(screen.getByText(/Para manter a operação ativa, escreva para/));
  state.data = { ...overview(), archive: { state: "archived", eligibleAt } };
  view.rerender(<Plans org={{ ...org }} contextKey="entry-one" />);
  expectSupportLink(screen.getByText(/Para recuperar os dados, escreva para/));
});

it("compares real prices, companies and quotas without requiring consulting", () => {
  show();
  const rows = within(screen.getByRole("table", { name: "Planos e limites" })).getAllByRole("row");
  for (const [index, name, value, companies] of [
    [1, "Sandbox", "R$ 0,00", "1"],
    [2, "Essencial", "R$ 50,00", "1"],
    [3, "Intermediário", "R$ 149,00", "5"],
    [4, "Grande", "R$ 499,00", "10"],
  ] as const) {
    expect(within(rows[index]!).getByText(name)).toBeTruthy();
    expect(within(rows[index]!).getByText(value)).toBeTruthy();
    expect(
      within(rows[index]!).getByText(companies, { selector: ".ui-table__value" }),
    ).toBeTruthy();
  }
  expect(screen.getByText("Só Sandbox, sem vencimento")).toBeTruthy();
  expect(screen.getByText(/As cotas de uso renovam a cada mês do plano\./)).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/UTC/);
  expect(screen.getByText(/Consultoria opcional por R\$\s180,00\/hora/)).toBeTruthy();
  // The Personalizado card names the help channel and opens it in one click (#760).
  expect(screen.getByText(/Peça um orçamento por e-mail a/)).toBeTruthy();
  expectSupportLink(screen.getByRole("region", { name: "Personalizado" }));
  expect(document.body.textContent).not.toMatch(/canal de atendimento/);
  expect(document.body.textContent).not.toMatch(/Convex|custódia|checkout|emissão real|Pix/);
});

it("the Sandbox says it has no Production, the Essencial lists new notes in Production; the others keep files and queries", () => {
  show();
  const rows = within(screen.getByRole("table", { name: "Planos e limites" })).getAllByRole("row");
  const sandbox = rows[1]!.textContent!;
  expect(sandbox).toContain("ProduçãoNão inclui");
  expect(sandbox).not.toContain("Notas novas");
  expect(sandbox).toContain("Importações por mês no Sandbox100");
  const essential = rows[2]!.textContent!;
  expect(essential).toContain("Notas novas em Produção por mês100, somando importação e captura");
  expect(essential).toContain("Importações por mês no Sandbox100");
  expect(essential).toContain("Consultas de captura por mês no Sandbox50");
  const paid = rows[3]!.textContent!;
  expect(paid).not.toContain("Notas novas");
  expect(paid).toContain("Importações por mês100");
  expect(paid).toContain("Consultas de captura por mês50");
});

it.each(["developer", "operator", "viewer"] as const)("%s can read but cannot contract", (role) => {
  show(role);
  expect(screen.getByRole("table")).toBeTruthy();
  expect(screen.getByText(/Apenas o proprietário e administradores/)).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Ativar Sandbox" }).disabled).toBe(
    true,
  );
  // Cobrança is not shown to them: no pointer to it.
  expect(screen.queryByText("Assine pelo cartão em Cobrança.")).toBeNull();
});

it("gives each paid row the card action of its tier and cycle, only to managers", async () => {
  state.data = annualOn();
  const cardAction = (tier: string, cycle: string) => <span>{`ação ${tier} ${cycle}`}</span>;
  const view = render(
    <PlanCardContext value={cardAction}>
      <Plans org={org} contextKey="entry-one" />
    </PlanCardContext>,
  );
  for (const tier of ["essential", "intermediate", "large"])
    expect(screen.getByText(`ação ${tier} monthly`)).toBeTruthy();
  expect(screen.queryByText(/ação free/)).toBeNull();
  await chooseAnnual();
  expect(screen.getByText("ação large annual")).toBeTruthy();
  view.rerender(
    <PlanCardContext value={cardAction}>
      <Plans org={{ ...org, role: "viewer" }} contextKey="entry-one" />
    </PlanCardContext>,
  );
  expect(screen.queryByText(/^ação/)).toBeNull();
});

it("sells the paid tiers by card in Cobrança, in either cycle, and only the free tier here", async () => {
  state.data = annualOn();
  show();
  expect(screen.getAllByText("Assine pelo cartão em Cobrança.")).toHaveLength(3);
  expect(screen.queryByRole("button", { name: /^Solicitar/ })).toBeNull();
  await chooseAnnual();
  expect(screen.getAllByText("Assine pelo cartão em Cobrança.")).toHaveLength(3);
  expect(screen.getByRole("button", { name: "Ativar Sandbox" })).toBeTruthy();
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

it("keeps the disabled action with its reason when the Sandbox is unavailable for another reason", () => {
  state.data = {
    ...overview(),
    subscription: { tier: "essential", endsAt: null, version: 1 },
    availability: { canClaimFree: false, reason: "ALREADY_ACTIVE" },
  };
  show();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Ativar Sandbox" }).disabled).toBe(
    true,
  );
  expect(screen.getByText(/Sandbox indisponível para esta organização/)).toBeTruthy();
  expect(screen.queryByText("Ativo")).toBeNull();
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

it("handles unavailable free tier without exposing an internal reason", () => {
  state.data = {
    ...overview(),
    availability: { canClaimFree: false, reason: "private-internal-reason" },
  };
  show();
  expectSupportLink(screen.getByText(/Sandbox indisponível para esta organização/));
  expect(document.body.textContent).not.toContain("private-internal-reason");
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
async function chooseAnnual() {
  await act(async () => {
    fireEvent.click(screen.getByRole("radio", { name: /Anual/ }));
  });
}

it("with the annual switch off, nothing annual is shown", () => {
  show();
  expect(screen.queryByRole("radiogroup", { name: "Ciclo de pagamento" })).toBeNull();
  expect(document.body.textContent).not.toMatch(/anual|Economia/);
});

it("the annual selector shows the catalog price and the savings over 12 months", async () => {
  state.data = annualOn();
  show();
  const table = () => screen.getByRole("table", { name: "Planos e limites" });
  expect(within(table()).getByText("R$ 149,00")).toBeTruthy();
  await chooseAnnual();
  const rows = within(table()).getAllByRole("row");
  expect(rows[3]!.textContent).toMatch(/R\$\s1\.490,00por 12 meses/);
  expect(rows[3]!.textContent).toMatch(/Economia de R\$\s298,00 sobre 12 mensalidades/);
  expect(rows[4]!.textContent).toMatch(/R\$\s4\.990,00por 12 meses/);
  expect(rows[4]!.textContent).toMatch(/Economia de R\$\s998,00/);
  // The Sandbox has no annual; the Essencial's is 12 months for the price of 10 (#720).
  expect(rows[1]!.textContent).toContain("Só Sandbox, sem vencimento");
  expect(rows[2]!.textContent).toMatch(/R\$\s500,00por 12 meses/);
  expect(rows[2]!.textContent).toMatch(/Economia de R\$\s100,00 sobre 12 mensalidades/);
});

it("shows the term in force with its payment method, start, end and the support rule to rescind", () => {
  state.data = { ...annualOn(), terms: [term()] };
  show();
  const card = screen.getByRole("region", { name: "Plano anual em vigor" });
  expect(within(card).getByText("Em vigor")).toBeTruthy();
  expect(within(card).getByText("Intermediário anual")).toBeTruthy();
  expect(within(card).getByText("Cartão, pelo Stripe")).toBeTruthy();
  expect(within(card).getByText("30/09/2026 às 21:00")).toBeTruthy();
  expect(within(card).getByText("30/09/2027 às 21:00")).toBeTruthy();
  // Its subscription no longer renews it.
  expect(within(card).getByText("Fim")).toBeTruthy();
  expect(within(card).queryByText("Fim e renovação")).toBeNull();
  expect(card.textContent).toContain("Rescindir, com reembolso, é pelo suporte da Freecorps");
  expectSupportLink(card);
  expect(card.textContent).toContain("até 7 dias da cobrança, o reembolso é integral");
  expect(card.textContent).toContain("menos os meses usados, pelo preço mensal cheio");
  expect(card.textContent).not.toContain("Pix");
  // Rescission is the operator's: no button for it, nor for an upgrade not on sale.
  expect(within(card).queryByRole("button")).toBeNull();
});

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

it("an Essencial term offers the Intermediário and the Grande, each at its own price (#720)", async () => {
  clock();
  vi.stubGlobal("location", { search: "", assign: vi.fn() });
  state.data = {
    ...annualOn(),
    terms: [
      term({
        tier: "essential",
        renews: true,
        upgrades: [
          upgrade({ tier: "intermediate", amountCents: 99000 }),
          upgrade({ tier: "large", amountCents: 449000 }),
        ],
      }),
    ],
  };
  show();
  expect(
    screen.getByText(
      /Intermediário por R\$\s990,00 ou Grande por R\$\s4\.490,00, pelos 12 meses restantes/,
    ),
  ).toBeTruthy();
  await click("Mudar para Intermediário anual");
  const dialog = screen.getByRole("alertdialog");
  expect(dialog.textContent).toContain("Mudar para Intermediário anual?");
  expect(dialog.textContent).toMatch(/R\$\s990,00 pelos 12 meses restantes do plano anual/);
  expect(dialog.textContent).toContain("a renovação passa a ser do Intermediário anual");
  await click("Ir para o Stripe");
  expect(state.checkout.mock.calls[0]![0]).toMatchObject({
    tier: "intermediate",
    cycle: "annual",
    start: "upgrade",
  });
  vi.unstubAllGlobals();
});

it("each upgrade button follows its own window and months", () => {
  clock();
  const offers = (intermediateClosesAt: number) => ({
    ...annualOn(),
    terms: [
      term({
        tier: "essential",
        upgrades: [
          upgrade({ tier: "intermediate", amountCents: 99000, closesAt: intermediateClosesAt }),
          upgrade({ tier: "large", amountCents: 449000, months: 11 }),
        ],
      }),
    ],
  });
  state.data = offers(END - 72 * 3600_000);
  const view = show();
  const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
  expect(
    screen.getByText(
      /^Intermediário por R\$\s990,00 pelos 12 meses restantes ou Grande por R\$\s4\.490,00 pelos 11 meses restantes, com o mês/,
    ),
  ).toBeTruthy();
  state.data = offers(NOW);
  view.rerender(<Plans org={org} contextKey="entry-one" />);
  expect(button("Mudar para Intermediário anual").disabled).toBe(true);
  expect(button("Mudar para Grande anual").disabled).toBe(false);
  expect(
    screen.getByText(/^Grande por R\$\s4\.490,00, pelos 11 meses restantes, com o mês/),
  ).toBeTruthy();
});

it("only managers see the upgrade", () => {
  state.data = { ...annualOn(), terms: [term({ upgrades: [upgrade()] })] };
  show("viewer");
  expect(screen.queryByRole("button", { name: /Mudar para/ })).toBeNull();
});

it.each([
  ["ANNUAL_DISABLED", "O plano anual não está à venda no momento"],
  ["ANNUAL_TERM_ACTIVE", "tem um plano anual em vigor ou agendado"],
  ["ANNUAL_TERM_REQUIRED", "Não há plano anual em vigor agora"],
  ["ANNUAL_TERM_SCHEDULED", "Há um plano anual agendado"],
  ["SUBSCRIPTION_REQUIRED", "A assinatura anual por cartão deste plano não está mais ativa"],
  ["PERIOD_CLOSING", "a mudança fecha 45 minutos antes do fim de cada mês do plano anual"],
  ["RATE_LIMITED", "Muitas tentativas. Aguarde um minuto e tente novamente."],
])("explains %s in Portuguese", async (refusal, text) => {
  clock();
  state.data = { ...annualOn(), terms: [term({ renews: true, upgrades: [upgrade()] })] };
  state.checkout.mockRejectedValueOnce(new ConvexError({ code: refusal }));
  show();
  await click("Mudar para Grande anual");
  await click("Ir para o Stripe");
  expect(screen.getByRole("alert").textContent).toContain(text);
  expect(screen.getByRole("alert").textContent).not.toContain(refusal);
});

it("a sale that waits for the plan in force says when it becomes available", async () => {
  clock();
  state.data = { ...annualOn(), terms: [term({ renews: true, upgrades: [upgrade()] })] };
  state.checkout.mockRejectedValueOnce(
    new ConvexError({ code: "PLAN_UNAVAILABLE", availableAt: Date.UTC(2026, 10, 1) }),
  );
  show();
  await click("Mudar para Grande anual");
  await click("Ir para o Stripe");
  expect(screen.getByRole("alert").textContent).toContain(
    "Este plano está indisponível. Confira as opções atualizadas. Disponível a partir de 31/10/2026 às 21:00.",
  );
});

it("a card term that no longer renews says so, and its upgrade does not promise a renewal", async () => {
  clock();
  state.data = {
    ...annualOn(),
    terms: [term({ renews: false, upgrades: [upgrade()] })],
  };
  show();
  const card = screen.getByRole("region", { name: "Plano anual em vigor" });
  expect(within(card).getByText("Fim")).toBeTruthy();
  expect(card.textContent).toContain("No cartão, este plano anual não renova");
  expect(card.textContent).not.toContain("são cobrados nessa data");
  await click("Mudar para Grande anual");
  const dialog = screen.getByRole("alertdialog");
  expect(dialog.textContent).toContain("continua terminando em 30/09/2027 às 21:00, sem renovação");
  expect(dialog.textContent).not.toContain("a renovação passa a ser");
});

it("a rescinded term words the refund without promises", () => {
  state.data = {
    ...overview(),
    terms: [term({ state: "rescinded", accessEndsAt: Date.UTC(2027, 1, 1) })],
  };
  show();
  expect(screen.getByText(/Se houver reembolso, a equipe o devolve/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Mudar para/ })).toBeNull();
});

it("after the card Checkout goes away, the upgrade is a new intention", async () => {
  clock();
  state.data = {
    ...annualOn(),
    terms: [term({ renews: true, upgrades: [upgrade({ closesAt: END })] })],
  };
  state.checkout.mockRejectedValue(new ConvexError({ code: "BILLING_UNAVAILABLE" }));
  const view = show();
  await click("Mudar para Grande anual");
  await click("Ir para o Stripe");
  await click("Ir para o Stripe");
  const keys = () => state.checkout.mock.calls.map((call) => (call[0] as { key: string }).key);
  expect(keys()[0]).toBe(keys()[1]);
  // The Checkout opened and was abandoned in Cobrança.
  state.data = { ...(state.data as PlansOverview), checkout: true };
  view.rerender(<Plans org={{ ...org }} contextKey="entry-one" />);
  state.data = { ...(state.data as PlansOverview), checkout: false };
  view.rerender(<Plans org={{ ...org }} contextKey="entry-one" />);
  await click("Ir para o Stripe");
  expect(keys()[2]).not.toBe(keys()[0]);
});
