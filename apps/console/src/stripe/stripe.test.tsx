// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { StripeConnections } from "./stripe";
import { configOf, descriptionPreview, draftOf } from "./stripe-config";
import { SetupGuide } from "./stripe-setup";
import { takerDocumentOf } from "../issuance/issuance-draft";
import type { Connection, StripeEvent } from "./stripe-shared";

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
});
