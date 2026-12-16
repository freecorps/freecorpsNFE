// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { StripeConnections } from "./stripe";
import { configOf, descriptionPreview, draftOf } from "./stripe-config";
import { SetupGuide, stripeWebhookUrl } from "./stripe-setup";
import { takerDocumentOf } from "../issuance/issuance-draft";
import type { Connection, StripeEvent } from "./stripe-shared";
import { apiOrigin } from "../lib/api-origin";

const state = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  events: [] as unknown[],
  mutate: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useAction: () => vi.fn(),
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args?: unknown) =>
    args === "skip" ? undefined : state.queries[getFunctionName(fn)],
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
    state.mutate(getFunctionName(fn), args),
  usePaginatedQuery: () => ({ results: state.events, status: "Exhausted", loadMore: vi.fn() }),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    params,
  }: {
    children: ReactNode;
    to?: string;
    params?: { organizationSlug?: string };
  }) => (
    <a href={to?.replace("$organizationSlug", params?.organizationSlug ?? "") ?? "/rota"}>
      {children}
    </a>
  ),
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  state.queries = {};
  state.events = [];
});

type Props = Parameters<typeof StripeConnections>[0];
const org = { id: "org", slug: "equipe", role: "owner" } as unknown as Props["org"];
const grants = [
  {
    companyId: "company",
    name: "Freecorps Sintética",
    scopes: ["documents:issue", "documents:cancel"],
    environments: ["sandbox"],
    version: 1,
  },
] as unknown as Props["grants"];
const connection = {
  id: "conn1",
  projectId: "p1",
  companyId: "company",
  environment: "sandbox",
  name: "Stripe Loja Exemplo",
  active: true,
  config: {
    market: "domestic",
    domesticActivityCode: "licenca",
    description: "{itens} — cobrança {cobranca}",
    invoices: true,
    checkouts: true,
    foreignWithoutNif: "hold",
    refundPolicy: "notify",
  },
  secretSet: false,
  secretSetAt: null,
  lastEventAt: null,
  lastFailureAt: null,
  lastFailureCode: null,
  paymentLinkMissing: false,
  version: 3,
  createdAt: 1,
} as unknown as Connection;
const profile = {
  issuerEmail: "fiscal@freecorps.example",
  opSimpNac: 3,
  activities: [
    {
      code: "licenca",
      label: "Licenciamento",
      cnae: "6202300",
      lc116Item: "01.05",
      cTribNac: "010501",
    },
    {
      code: "suporte",
      label: "Suporte técnico",
      cnae: "6209100",
      lc116Item: "01.07",
      cTribNac: "010701",
    },
  ],
};
function page(events: unknown[] = [], as: Props["org"] = org, listed: Connection = connection) {
  state.queries = {
    "stripe:listConnections": [listed],
    "nfseProfiles:get": profile,
  };
  state.events = events;
  return render(
    <StripeConnections
      org={as}
      projectId={"p1" as Props["projectId"]}
      contextKey="k"
      grants={grants}
    />,
  );
}

describe("passo a passo do Stripe", () => {
  it("sem concessão mostra o aviso em vez de oferecer a ativação", () => {
    page([], org, {
      ...connection,
      companyId: "outra" as Connection["companyId"],
      environment: "production",
    });
    expect(screen.getByText(/não está mais concedida/)).toBeTruthy();
    expect(screen.queryByLabelText("Signing secret")).toBeNull();
    expect(screen.queryByRole("button", { name: "Salvar e ativar" })).toBeNull();
  });
  it("exige confirmação para salvar o primeiro segredo ativo de Produção", async () => {
    state.mutate.mockResolvedValue({});
    const live = { ...connection, environment: "production" as const };
    const { rerender } = render(
      <SetupGuide connection={live} manager companyName="Loja Exemplo" />,
    );
    expect(screen.getByText("Loja Exemplo")).toBeTruthy();
    expect(screen.getByText("Acompanhe a primeira venda real")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Signing secret"), { target: { value: "exemplo" } });
    const save = screen.getByRole("button", { name: "Salvar e ativar" });
    fireEvent.click(save);
    expect(state.mutate).not.toHaveBeenCalled();
    fireEvent.submit(save.closest("form")!);
    expect(state.mutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: /ao salvar o segredo/ }));
    await act(async () => {
      fireEvent.click(save);
    });
    expect(state.mutate).toHaveBeenCalledWith("stripe:setSigningSecret", {
      connectionId: live.id,
      secret: "exemplo",
    });
    rerender(
      <SetupGuide
        companyName="Loja Exemplo"
        connection={{
          ...live,
          secretSet: true,
          secretSetAt: 30,
          lastEventAt: 10,
          lastFailureAt: 20,
          lastFailureCode: "SIGNATURE_INVALID",
        }}
        manager
      />,
    );
    expect(screen.getAllByText("Aguardando evento").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Trocar segredo" })).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    rerender(
      <SetupGuide companyName="Loja Exemplo" connection={{ ...live, active: false }} manager />,
    );
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("renova a confirmação a cada tentativa de reativar Produção com segredo", async () => {
    state.mutate.mockResolvedValue({});
    page([], org, { ...connection, environment: "production", active: false, secretSet: true });
    const active = screen.getByLabelText(/Conexão ativa/);
    const save = screen.getByRole("button", { name: "Salvar configuração" });
    fireEvent.click(active);
    fireEvent.click(screen.getByLabelText(/Entendo que reativar/));
    fireEvent.click(active);
    fireEvent.click(active);
    fireEvent.click(save);
    expect(state.mutate).not.toHaveBeenCalled();
    fireEvent.submit(save.closest("form")!);
    expect(state.mutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText(/Entendo que reativar/));
    await act(async () => {
      fireEvent.click(save);
    });
    expect(state.mutate).toHaveBeenCalledWith(
      "stripe:updateConnection",
      expect.objectContaining({ active: true }),
    );
  });

  it("mostra a URL com o id da conexão e copia a lista exata de eventos", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<SetupGuide companyName="Loja Exemplo" connection={connection} manager />);
    expect(screen.getByRole("region", { name: "URL do endpoint" }).textContent).toBe(
      `${apiOrigin()}/v1/stripe/connections/conn1/events`,
    );
    expect(stripeWebhookUrl("conn1", "https://api.nfe.freecorps.com.br")).toBe(
      "https://api.nfe.freecorps.com.br/v1/stripe/connections/conn1/events",
    );
    expect(screen.getByRole("region", { name: "Lista de eventos" }).textContent).toBe(
      "invoice.paid\ncheckout.session.completed\ncheckout.session.async_payment_succeeded\ncharge.refunded\ncharge.dispute.closed\ninvoice_payment.paid",
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copiar lista de eventos" }));
    });
    expect(writeText).toHaveBeenCalledWith(
      "invoice.paid\ncheckout.session.completed\ncheckout.session.async_payment_succeeded\ncharge.refunded\ncharge.dispute.closed\ninvoice_payment.paid",
    );
    // Sem segredo, o passo 4 e a situação dizem o que falta.
    expect(screen.getAllByText("Falta o segredo de assinatura").length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Signing secret")).toBeTruthy();
  });

  it("orienta a seleção dos eventos da modalidade sem perder vínculos e estornos", () => {
    const config = { ...connection.config, checkouts: false, subscriptionsOnly: true as const };
    const { rerender } = render(
      <SetupGuide companyName="Loja Exemplo" connection={{ ...connection, config }} manager />,
    );
    const list = () => screen.getByRole("region", { name: "Lista de eventos" }).textContent;
    expect(list()).toBe(
      "invoice.paid\ncharge.refunded\ncharge.dispute.closed\ninvoice_payment.paid",
    );
    rerender(
      <SetupGuide
        companyName="Loja Exemplo"
        connection={{ ...connection, config: { ...connection.config, invoices: false } }}
        manager
      />,
    );
    expect(list()).toBe(
      "checkout.session.completed\ncheckout.session.async_payment_succeeded\ncharge.refunded\ncharge.dispute.closed\ninvoice_payment.paid",
    );
  });

  it("explica a última assinatura recusada e recolhe o guia depois do primeiro evento", () => {
    const failing = {
      ...connection,
      secretSet: true,
      lastFailureAt: 20,
      lastFailureCode: "SIGNATURE_INVALID",
    };
    const { rerender } = render(
      <SetupGuide companyName="Loja Exemplo" connection={failing} manager />,
    );
    expect(screen.getByText(/o segredo colado não é o deste endpoint/)).toBeTruthy();
    rerender(
      <SetupGuide
        companyName="Loja Exemplo"
        connection={{ ...failing, lastEventAt: 30 }}
        manager
      />,
    );
    expect(screen.getByText(/^Último em/)).toBeTruthy();
    expect(screen.queryByText(/não é o deste endpoint/)).toBeNull();
    expect(screen.getByText("Rever o passo a passo").closest("details")?.open).toBe(false);
  });

  it("pede o invoice_payment.paid quando faturas chegam sem a ligação do pagamento", () => {
    const linked = { ...connection, secretSet: true, lastEventAt: 30 };
    const { rerender } = render(
      <SetupGuide companyName="Loja Exemplo" connection={linked} manager />,
    );
    expect(screen.queryByText("Falta o evento invoice_payment.paid no endpoint")).toBeNull();
    rerender(
      <SetupGuide
        companyName="Loja Exemplo"
        connection={{ ...linked, paymentLinkMissing: true }}
        manager
      />,
    );
    expect(screen.getByText("Falta o evento invoice_payment.paid no endpoint")).toBeTruthy();
  });
});

describe("configuração da conexão", () => {
  it("preserva todas as faturas de uma conexão antiga até a escolha explícita de só assinaturas", async () => {
    state.mutate.mockResolvedValue({});
    page([], org, { ...connection, config: { ...connection.config, checkouts: false } });
    const modes = within(screen.getByRole("radiogroup", { name: "Para quais cobranças emitir?" }));
    expect(modes.getAllByRole("radio")).toHaveLength(4);
    expect(modes.getByRole("radio", { name: /^Todas as faturas/ })).toHaveProperty("checked", true);
    fireEvent.click(screen.getByRole("radio", { name: /^Só assinaturas/ }));
    expect(screen.getByText(/Confira os eventos do webhook/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Salvar configuração" }));
    });
    expect(state.mutate).toHaveBeenCalledWith(
      "stripe:updateConnection",
      expect.objectContaining({
        config: { ...connection.config, checkouts: false, subscriptionsOnly: true },
      }),
    );
  });

  it("mostra o corte fixo em Brasília e envia a data só na criação", async () => {
    state.mutate.mockResolvedValue({ id: "new" });
    page([], org, { ...connection, paidFrom: Date.UTC(2026, 9, 8, 3) });
    expect(screen.getAllByText(/08\/10\/2026 às 00:00/)).toHaveLength(2);
    expect(screen.queryByLabelText(/Emitir para pagamentos/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Nova conexão/ }));
    expect(screen.getByText(/A mesma cobrança pode gerar duas notas/)).toBeTruthy();
    const date = screen.getByLabelText(/Emitir para pagamentos/);
    expect(date).toHaveProperty("value", "");
    fireEvent.change(date, { target: { value: "2026-10-08" } });
    fireEvent.change(screen.getByLabelText("Atividade das vendas nacionais"), {
      target: { value: "licenca" },
    });
    await act(async () => {
      fireEvent.submit(date.closest("form")!);
    });
    expect(state.mutate).toHaveBeenCalledWith(
      "stripe:createConnection",
      expect.objectContaining({ startDay: "2026-10-08" }),
    );
  });

  it("avisa antes de revogar dispensas ocultas ao mudar o mercado ou a política", () => {
    page([], org, {
      ...connection,
      config: {
        ...connection.config,
        market: "both",
        exportActivityCode: "suporte",
        nifExceptions: ["cus_A real"],
      },
    });
    const warning = /Ao salvar, você revoga todas as dispensas individuais/;
    expect(screen.queryByText(warning)).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /^Nacional/ }));
    expect(screen.getByText(warning)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /^Os dois/ }));
    expect(screen.queryByText(warning)).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /Emitir como “NIF não exigido”/ }));
    expect(screen.getByText(warning)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /^Segurar o evento/ }));
    expect(screen.queryByText(warning)).toBeNull();
    expect(screen.getByDisplayValue("cus_A real")).toBeTruthy();
  });

  it("confirma a dispensa individual só no modo de espera e permite removê-la", async () => {
    state.mutate.mockResolvedValue({});
    page();
    fireEvent.click(screen.getByRole("radio", { name: /^Os dois/ }));
    fireEvent.change(screen.getByLabelText("Atividade das vendas ao exterior"), {
      target: { value: "suporte" },
    });
    fireEvent.change(screen.getByLabelText(/Clientes dispensados de NIF/), {
      target: { value: " cus_ABC real  acct_XYZ\n\ncus_DEF teste " },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Salvar configuração" }));
    });
    expect(state.mutate).toHaveBeenCalledWith(
      "stripe:updateConnection",
      expect.objectContaining({
        config: expect.objectContaining({
          foreignWithoutNif: "hold",
          nifExceptions: ["cus_ABC real acct_XYZ", "cus_DEF teste"],
        }),
      }),
    );
    const draft = draftOf({
      ...connection,
      config: { ...connection.config, market: "both", nifExceptions: ["cus_A real"] },
    });
    expect(draft.nifExceptions).toBe("cus_A real");
    expect(configOf({ ...draft, nifExceptions: "" }).nifExceptions).toBeUndefined();
    expect(configOf({ ...draft, foreignWithoutNif: "not_required" }).nifExceptions).toBeUndefined();
  });

  it("envia a configuração com os dois mercados, as atividades e a política de reembolso", async () => {
    state.mutate.mockResolvedValue({});
    page();
    fireEvent.click(screen.getByRole("radio", { name: /^Os dois/ }));
    fireEvent.change(screen.getByLabelText("Atividade das vendas ao exterior"), {
      target: { value: "suporte" },
    });
    fireEvent.change(screen.getByLabelText(/Alíquota do ISS/), { target: { value: "2,5" } });
    fireEvent.click(screen.getByRole("radio", { name: /^Todas as faturas/ }));
    fireEvent.click(screen.getByRole("radio", { name: /Emitir como “NIF não exigido”/ }));
    fireEvent.click(screen.getByRole("radio", { name: /Cancelar a nota automaticamente/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Salvar configuração" }));
    });
    expect(state.mutate).toHaveBeenCalledWith("stripe:updateConnection", {
      connectionId: "conn1",
      expectedVersion: 3,
      name: "Stripe Loja Exemplo",
      active: true,
      config: {
        market: "both",
        domesticActivityCode: "licenca",
        exportActivityCode: "suporte",
        description: "{itens} — cobrança {cobranca}",
        issRate: "2.5",
        invoices: true,
        checkouts: false,
        foreignWithoutNif: "not_required",
        refundPolicy: "cancel",
      },
    });
    expect(screen.getByText("Configuração salva.")).toBeTruthy();
  });

  it("uma recusa libera o formulário com o motivo e a nova tentativa salva", async () => {
    state.mutate.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({});
    page();
    const save = () => screen.getByRole("button", { name: "Salvar configuração" });
    await act(async () => {
      fireEvent.click(save());
    });
    expect(screen.getByText(/Não foi possível concluir/)).toBeTruthy();
    expect(screen.queryByText("Configuração salva.")).toBeNull();
    expect((save() as HTMLButtonElement).disabled).toBe(false);
    await act(async () => {
      fireEvent.click(save());
    });
    expect(screen.queryByText(/Não foi possível concluir/)).toBeNull();
    expect(screen.getByText("Configuração salva.")).toBeTruthy();
  });

  it("reativar em produção sem a emissão liberada explica a recusa", async () => {
    state.mutate.mockRejectedValueOnce(new ConvexError({ code: "ISSUANCE_PRODUCTION_DISABLED" }));
    page();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Salvar configuração" }));
    });
    expect(screen.getByText(/só é criada ou reativada com ela liberada/)).toBeTruthy();
    expect(screen.queryByText("Configuração salva.")).toBeNull();
  });

  it("deixa fora os campos do mercado que a conexão não atende e mostra a prévia", () => {
    const draft = {
      ...draftOf(connection),
      market: "export" as const,
      exportActivityCode: "suporte",
      issRate: "2",
    };
    expect(configOf(draft)).toEqual({
      market: "export",
      exportActivityCode: "suporte",
      description: "{itens} — cobrança {cobranca}",
      invoices: true,
      checkouts: true,
      foreignWithoutNif: "hold",
      refundPolicy: "notify",
    });
    expect(descriptionPreview("{itens} — {cobranca}, {periodo}", Date.UTC(2026, 9, 11, 15))).toBe(
      "Plano Pro (mensal) — A1B2C3-0001, 10/2026",
    );
  });

  it("envia a lista de produtos sem repetição e omite a lista vazia (#745)", () => {
    const draft = { ...draftOf(connection), products: " prod_A1,prod_B2\nprod_A1  ;" };
    expect(configOf(draft).products).toEqual(["prod_A1", "prod_B2"]);
    expect(draftOf({ ...connection, config: configOf(draft) }).products).toBe("prod_A1\nprod_B2");
    expect("products" in configOf({ ...draft, products: " \n " })).toBe(false);
  });

  it("mostra a configuração só para leitura a quem não é gestor", () => {
    state.queries = { "stripe:listConnections": [connection], "nfseProfiles:get": profile };
    render(
      <StripeConnections
        org={{ ...org, role: "developer" } as Props["org"]}
        projectId={"p1" as Props["projectId"]}
        contextKey="k"
        grants={grants}
      />,
    );
    expect(screen.getByText(/Você vê a configuração em modo leitura/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Salvar configuração" })).toBeNull();
    expect(screen.getByRole("button", { name: /Nova conexão/ })).toHaveProperty("disabled", true);
  });
});

describe("eventos recebidos", () => {
  const pending = {
    id: "ev1",
    stripeEventId: "evt_1",
    type: "invoice.paid",
    livemode: false,
    state: "pending_data",
    code: null,
    charge: {
      kind: "invoice",
      id: "in_1",
      reference: "A1B2C3-0001",
      currency: "BRL",
      amount: "149.90",
      paidAt: 1,
      items: ["Plano Pro"],
      customer: {
        name: "Mercado Sintético Ltda",
        email: "financeiro@mercado.example",
        country: "BR",
        state: "SP",
        city: "Campinas",
        postalCode: "13010-000",
        line1: "Rua das Flores, 120",
        line2: "Centro",
        taxIds: [{ type: "br_cnpj", value: "11.444.777/0001-61" }],
      },
    },
    reversal: null,
    missing: ["municipality"],
    taker: null,
    issuance: null,
    refundAction: null,
    reversed: false,
    receivedAt: 1,
    updatedAt: 1,
  } as unknown as StripeEvent;

  it("pede os dados que faltam e libera a emissão com o tomador completo", async () => {
    state.mutate.mockResolvedValue(null);
    page([pending]);
    const list = screen.getByRole("heading", { name: "Eventos recebidos" }).closest("section")!;
    expect(within(list).getByText("Pendente de dados")).toBeTruthy();
    expect(within(list).getByText(/Faltou do Stripe: município \(cidade e UF\)/)).toBeTruthy();
    expect(within(list).getByText(/R\$\s149,90/)).toBeTruthy();
    fireEvent.click(within(list).getByRole("button", { name: "Completar dados" }));
    // Preenchido com o que veio do Stripe; só falta o município.
    expect((screen.getByLabelText("CPF ou CNPJ") as HTMLInputElement).value).toBe(
      "11.444.777/0001-61",
    );
    expect((screen.getByLabelText("Logradouro") as HTMLInputElement).value).toBe("Rua das Flores");
    fireEvent.change(screen.getByLabelText("Código IBGE do município"), {
      target: { value: "3509502" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Liberar a emissão" }));
    });
    expect(state.mutate).toHaveBeenCalledWith("stripe:completeEvent", {
      eventId: "ev1",
      taker: {
        kind: "national",
        document: "11444777000161",
        name: "Mercado Sintético Ltda",
        email: "financeiro@mercado.example",
        address: {
          municipalityCode: "3509502",
          postalCode: "13010000",
          street: "Rua das Flores",
          number: "120",
          district: "Centro",
        },
      },
    });
    expect(screen.queryByRole("button", { name: "Liberar a emissão" })).toBeNull();
  });

  // Synthetic documents: the alphanumeric CNPJ example of the Receita, a valid numeric CNPJ and a
  // valid CPF.
  it.each([
    ["CNPJ alfanumérico formatado, em minúsculas", "12.abc.345/01de-35", "12ABC34501DE35"],
    ["CNPJ alfanumérico em maiúsculas", "12ABC34501DE35", "12ABC34501DE35"],
    ["CNPJ numérico", "11.444.777/0001-61", "11444777000161"],
    ["CPF", "529.982.247-25", "52998224725"],
  ])("envia o %s como o servidor espera", async (_, typed, sent) => {
    expect(takerDocumentOf(typed)).toBe(sent);
    state.mutate.mockResolvedValue(null);
    page([pending]);
    fireEvent.click(screen.getByRole("button", { name: "Completar dados" }));
    const document = screen.getByLabelText("CPF ou CNPJ") as HTMLInputElement;
    // Letters are allowed: no numeric keyboard, and the length still fits a formatted CNPJ.
    expect(document.getAttribute("inputmode")).toBeNull();
    expect(document.getAttribute("autocapitalize")).toBe("characters");
    expect(document.maxLength).toBe(18);
    fireEvent.change(document, { target: { value: typed } });
    fireEvent.change(screen.getByLabelText("Código IBGE do município"), {
      target: { value: "3509502" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Liberar a emissão" }));
    });
    expect(state.mutate).toHaveBeenCalledWith(
      "stripe:completeEvent",
      expect.objectContaining({
        taker: expect.objectContaining({ kind: "national", document: sent }),
      }),
    );
  });

  it("envia o NIF do tomador estrangeiro como digitado", async () => {
    state.mutate.mockResolvedValue(null);
    page([pending]);
    fireEvent.click(screen.getByRole("button", { name: "Completar dados" }));
    fireEvent.click(screen.getByLabelText("Tomador no exterior"));
    expect(screen.queryByLabelText("CPF ou CNPJ")).toBeNull();
    fireEvent.change(screen.getByLabelText("NIF (tax ID)"), { target: { value: "ab-12.345/6" } });
    fireEvent.change(screen.getByLabelText("País (ISO, 2 letras)"), { target: { value: "us" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Liberar a emissão" }));
    });
    expect(state.mutate).toHaveBeenCalledWith("stripe:completeEvent", {
      eventId: "ev1",
      taker: {
        kind: "foreign",
        nif: "ab-12.345/6",
        name: "Mercado Sintético Ltda",
        email: "financeiro@mercado.example",
        address: {
          country: "US",
          city: "Campinas",
          postalCode: "13010-000",
          state: "SP",
          street: "Rua das Flores",
          number: "120",
          // Line 2 abroad is the complement (#744); the district takes the default.
          complement: "Centro",
          district: "N/A",
        },
      },
    });
  });

  // Synthetic address abroad (#744): line 2 is the unit, never the district.
  const abroad = {
    ...pending,
    missing: ["nif"],
    charge: {
      ...pending.charge!,
      currency: "CAD",
      customer: {
        name: "Example Grocery Inc.",
        country: "CA",
        state: "ON",
        city: "Toronto",
        postalCode: "M5V 2T6",
        line1: "123 Example Rd",
        line2: "Unit 42",
        taxIds: [],
      },
    },
  } as unknown as StripeEvent;
  const exporting = {
    ...connection,
    config: { ...connection.config, market: "both", exportActivityCode: "licenca" },
  } as unknown as Connection;

  it("no exterior, a linha 2 vem como complemento e o bairro em branco vira N/A (#744)", async () => {
    state.mutate.mockResolvedValue(null);
    page([abroad], org, exporting);
    fireEvent.click(screen.getByRole("button", { name: "Completar dados" }));
    expect((screen.getByLabelText("Complemento") as HTMLInputElement).value).toBe("Unit 42");
    const district = screen.getByLabelText("Bairro ou região") as HTMLInputElement;
    expect(district.value).toBe("");
    expect(district.required).toBe(false);
    fireEvent.change(screen.getByLabelText("Motivo da ausência do NIF"), {
      target: { value: "2" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Liberar a emissão" }));
    });
    expect(state.mutate).toHaveBeenCalledWith("stripe:completeEvent", {
      eventId: "ev1",
      taker: {
        kind: "foreign",
        nifAbsence: 2,
        name: "Example Grocery Inc.",
        address: {
          country: "CA",
          city: "Toronto",
          postalCode: "M5V 2T6",
          state: "ON",
          street: "Example Rd",
          number: "123",
          complement: "Unit 42",
          district: "N/A",
        },
      },
    });
  });

  it("reabre o tomador salvo com o complemento editado e o preserva (#744)", async () => {
    state.mutate.mockResolvedValue(null);
    const saved = {
      ...abroad,
      state: "failed",
      code: "CERTIFICATE_UNAVAILABLE",
      missing: [],
      taker: {
        kind: "foreign",
        nifAbsence: 2,
        name: "Example Grocery Inc.",
        address: {
          country: "CA",
          city: "Toronto",
          postalCode: "M5V 2T6",
          state: "ON",
          street: "Example Rd",
          number: "123",
          complement: "Floor 3",
          district: "N/A",
        },
      },
    } as unknown as StripeEvent;
    page([saved], org, exporting);
    fireEvent.click(screen.getByRole("button", { name: "Completar dados" }));
    const complement = screen.getByLabelText("Complemento") as HTMLInputElement;
    expect(complement.value).toBe("Floor 3");
    expect(complement.maxLength).toBe(156);
    expect((screen.getByLabelText("Bairro ou região") as HTMLInputElement).value).toBe("");
    fireEvent.change(complement, { target: { value: " Floor  4 " } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Liberar a emissão" }));
    });
    expect(state.mutate).toHaveBeenCalledWith(
      "stripe:completeEvent",
      expect.objectContaining({
        taker: expect.objectContaining({
          address: expect.objectContaining({ complement: "Floor 4", district: "N/A" }),
        }),
      }),
    );
  });

  it("sem país no Stripe, marcar o exterior leva a linha 2 do bairro ao complemento (#744)", async () => {
    state.mutate.mockResolvedValue(null);
    const noCountry = {
      ...abroad,
      missing: ["country"],
      charge: {
        ...abroad.charge!,
        customer: { ...abroad.charge!.customer, country: undefined },
      },
    } as unknown as StripeEvent;
    page([noCountry], org, exporting);
    fireEvent.click(screen.getByRole("button", { name: "Completar dados" }));
    // Without a country, the form opens as national: line 2 is the district.
    expect((screen.getByLabelText("Bairro") as HTMLInputElement).value).toBe("Unit 42");
    fireEvent.click(screen.getByLabelText("Tomador no exterior"));
    expect((screen.getByLabelText("Complemento") as HTMLInputElement).value).toBe("Unit 42");
    expect((screen.getByLabelText("Bairro ou região") as HTMLInputElement).value).toBe("");
    // Back to national, it returns to the district; an edited field stays where it is.
    fireEvent.click(screen.getByLabelText("Tomador no exterior"));
    expect((screen.getByLabelText("Bairro") as HTMLInputElement).value).toBe("Unit 42");
    expect((screen.getByLabelText("Complemento") as HTMLInputElement).value).toBe("");
    fireEvent.change(screen.getByLabelText("Bairro"), { target: { value: "Downtown" } });
    fireEvent.click(screen.getByLabelText("Tomador no exterior"));
    expect((screen.getByLabelText("Bairro ou região") as HTMLInputElement).value).toBe("Downtown");
    expect((screen.getByLabelText("Complemento") as HTMLInputElement).value).toBe("");
  });

  it("explica a linha 2 longa demais e só libera com o complemento encurtado (#744)", async () => {
    state.mutate.mockResolvedValue(null);
    const long = `Unit 42, ${"b".repeat(150)}`;
    const held = {
      ...abroad,
      missing: ["complement"],
      charge: { ...abroad.charge!, customer: { ...abroad.charge!.customer, line2: long } },
    } as unknown as StripeEvent;
    page([held], org, exporting);
    expect(
      screen.getByText(/Faltou do Stripe: complemento \(a linha 2 passa de 156 caracteres\)/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Completar dados" }));
    const complement = screen.getByLabelText("Complemento") as HTMLInputElement;
    expect(complement.value).toBe(long);
    expect(complement.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Encurte o complemento para até 156 caracteres.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Motivo da ausência do NIF"), {
      target: { value: "2" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Liberar a emissão" }));
    });
    expect(state.mutate).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(complement);
    fireEvent.change(complement, { target: { value: "Unit 42" } });
    expect(screen.queryByText("Encurte o complemento para até 156 caracteres.")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Liberar a emissão" }));
    });
    expect(state.mutate).toHaveBeenCalledWith(
      "stripe:completeEvent",
      expect.objectContaining({
        taker: expect.objectContaining({
          address: expect.objectContaining({ complement: "Unit 42", district: "N/A" }),
        }),
      }),
    );
  });

  it("no Brasil, a linha 2 segue como bairro e o complemento é opcional", async () => {
    state.mutate.mockResolvedValue(null);
    page([pending]);
    fireEvent.click(screen.getByRole("button", { name: "Completar dados" }));
    expect((screen.getByLabelText("Bairro") as HTMLInputElement).value).toBe("Centro");
    expect((screen.getByLabelText("Complemento") as HTMLInputElement).value).toBe("");
    fireEvent.change(screen.getByLabelText("Código IBGE do município"), {
      target: { value: "3509502" },
    });
    fireEvent.change(screen.getByLabelText("Complemento"), { target: { value: "Sala 12" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Liberar a emissão" }));
    });
    expect(state.mutate).toHaveBeenCalledWith(
      "stripe:completeEvent",
      expect.objectContaining({
        taker: expect.objectContaining({
          address: expect.objectContaining({ complement: "Sala 12", district: "Centro" }),
        }),
      }),
    );
  });

  it("explica o código de um evento ignorado e oferece nova tentativa só para falhas", () => {
    page([
      { ...pending, id: "ev2", state: "ignored", code: "LIVEMODE_MISMATCH", missing: [] },
      { ...pending, id: "ev3", state: "failed", code: "CERTIFICATE_UNAVAILABLE", missing: [] },
    ]);
    expect(screen.getByText(/Evento de teste numa conexão de Produção/)).toBeTruthy();
    expect(
      screen.getByText(/A plataforma recusou o pedido \(CERTIFICATE_UNAVAILABLE\)/),
    ).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Tentar novamente" })).toHaveLength(1);
  });

  it("explica a conexão sem a concessão em dia e mostra valores fora de duas casas (#397)", () => {
    page([
      { ...pending, id: "ev4", state: "failed", code: "NOT_FOUND", missing: [] },
      {
        ...pending,
        id: "ev5",
        state: "failed",
        code: "STRIPE_CURRENCY_UNSUPPORTED",
        missing: [],
        charge: { ...pending.charge!, currency: "JPY", amount: "1000" },
      },
    ]);
    expect(screen.getByText(/A conexão perdeu a autorização/)).toBeTruthy();
    expect(screen.queryByText(/indisponível para o seu acesso/)).toBeNull();
    expect(screen.getByText(/JPY 1\.000(?!,)/)).toBeTruthy();
  });

  // The issuance refused by the plan (`PLAN_INACTIVE` from `operations.reserve`) fails the event
  // with the code; the row explains it by role.
  it.each([
    ["gestor", "owner", true],
    ["operador", "operator", false],
  ])("evento recusado pela vigência do plano: aviso pelo papel (%s)", (_, role, manager) => {
    page([{ ...pending, id: "ev6", state: "failed", code: "PLAN_INACTIVE", missing: [] }], {
      ...org,
      role,
      capabilities: { manageOrganization: manager },
    } as unknown as Props["org"]);
    const notice = screen.getByText(/O plano está fora da vigência/).closest(".ui-callout")!;
    expect(notice.querySelector("code")?.textContent).toBe("PLAN_INACTIVE");
    const link = within(notice as HTMLElement).queryByRole("link");
    if (manager) {
      expect(notice.textContent).toMatch(/Organização › Uso e plano/);
      expect(link?.textContent).toBe("Abrir Uso e plano");
      expect(link?.getAttribute("href")).toBe("/app/equipe/usage");
    } else {
      expect(notice.textContent).toMatch(/Fale com um gestor da organização/);
      expect(link).toBeNull();
    }
  });

  const issuance = {
    id: "is1",
    state: "rejected",
    series: "1",
    number: 7,
    nfseNumber: null,
    code: "ADN_REJECTED",
  };
  it("distingue o pedido de emissão da autorização simulada e da autorização real", () => {
    const event = {
      ...pending,
      state: "issued",
      missing: [],
      issuance: { ...issuance, state: "authorized", code: null },
    };
    const sandbox = page([
      event,
      { ...event, id: "rejected", issuance: { ...issuance, number: 8, state: "rejected" } },
    ]);
    expect(screen.getByText("Simule uma cobrança paga")).toBeTruthy();
    expect(screen.queryByLabelText(/ao salvar o segredo/)).toBeNull();
    const authorizedRow = within(screen.getByRole("link", { name: /DPS 1-7/ }).closest("li")!);
    const rejectedRow = within(screen.getByRole("link", { name: /DPS 1-8/ }).closest("li")!);
    for (const row of [authorizedRow, rejectedRow]) {
      expect(row.getByText("Emissão solicitada")).toBeTruthy();
      expect(row.getByText(/Sem validade fiscal/)).toBeTruthy();
    }
    expect(authorizedRow.getByText("Simulação autorizada")).toBeTruthy();
    expect(rejectedRow.queryByText("Simulação autorizada")).toBeNull();
    expect(rejectedRow.getByText(/O simulador rejeitou/)).toBeTruthy();
    sandbox.unmount();
    page([{ ...event, livemode: true }], org, { ...connection, environment: "production" });
    expect(screen.queryByText(/Simulação autorizada/)).toBeNull();
    expect(screen.queryByText(/Sem validade fiscal/)).toBeNull();
    expect(screen.getByText("Autorizada")).toBeTruthy();
  });

  it("cancelamento recusado aparece como perigo, com o caminho para cancelar pela DPS", () => {
    page([
      {
        ...pending,
        id: "ev7",
        type: "charge.refunded",
        state: "refund",
        charge: null,
        missing: [],
        code: "ISSUANCE_NOT_CANCELLABLE",
        refundAction: "failed",
        issuance: { ...issuance, state: "authorized", code: null },
      },
    ]);
    expect(screen.getByText("Cancelamento falhou")).toBeTruthy();
    const notice = screen.getByText(/cancele por ela/).closest(".ui-callout")!;
    expect(notice.className).toContain("ui-callout--danger");
    expect(screen.getByRole("link", { name: /DPS 1-7/ })).toBeTruthy();
  });

  it("cobrança reembolsada com nota rejeitada não oferece emitir de novo nem mostra falha", () => {
    page([
      { ...pending, id: "ev8", state: "issued", missing: [], reversed: true, issuance },
      {
        ...pending,
        id: "ev9",
        type: "charge.refunded",
        state: "refund",
        charge: null,
        missing: [],
        code: "ISSUANCE_REJECTED",
        issuance,
      },
    ]);
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
    expect(screen.queryByText("Cancelamento falhou")).toBeNull();
    expect(screen.queryByText(/Corrija o motivo/)).toBeNull();
    expect(screen.getByText(/não há nota a cancelar/)).toBeTruthy();
  });

  it("mostra um estado que o console ainda não conhece sem derrubar a lista", () => {
    page([
      { ...pending, id: "ev4", state: "archived" as never, missing: [] },
      { ...pending, id: "ev5", state: "refund", refundAction: "reverted" as never, missing: [] },
    ]);
    expect(screen.getByText("archived")).toBeTruthy();
    expect(screen.getByText("reverted")).toBeTruthy();
  });
});
