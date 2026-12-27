// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { FixedProductEnvironment } from "../lib/product-environment";
import { StripeConnections } from "./stripe";
import { EventList, eventCodeText } from "./stripe-events";
import { SetupGuide } from "./stripe-setup";
import type { Connection, StripeEvent } from "./stripe-shared";

const state = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  connections: [] as unknown[],
  connectionStatus: "Exhausted",
  loadMore: vi.fn(),
  events: [] as unknown[],
  /** The status of the events of each situation; "" is the list without a filter. */
  eventStatus: {} as Record<string, string>,
  mutate: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useAction: () => vi.fn(),
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args?: unknown) =>
    args === "skip" ? undefined : state.queries[getFunctionName(fn)],
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
    state.mutate(getFunctionName(fn), args),
  usePaginatedQuery: (fn: Parameters<typeof getFunctionName>[0], args: { state?: string }) =>
    getFunctionName(fn) === "stripe:listConnections"
      ? { results: state.connections, status: state.connectionStatus, loadMore: state.loadMore }
      : {
          results: state.events,
          status: state.eventStatus[args.state ?? ""] ?? "Exhausted",
          loadMore: vi.fn(),
        },
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    params,
    search,
  }: {
    children: ReactNode;
    to?: string;
    params?: { organizationSlug?: string };
    search?: Record<string, string>;
  }) => (
    <a
      href={`${to?.replace("$organizationSlug", params?.organizationSlug ?? "") ?? "/rota"}?${new URLSearchParams(search).toString()}`}
    >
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
  state.connections = [];
  state.connectionStatus = "Exhausted";
  state.events = [];
  state.eventStatus = {};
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
  state: "active",
  reactivated: false,
  releasedAgain: false,
  cancelRefused: false,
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
  secretRevision: null,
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
const element = (as: Props["org"], granted: Props["grants"]) => (
  <StripeConnections
    org={as}
    projectId={"p1" as Props["projectId"]}
    contextKey="k"
    grants={granted}
  />
);
function page(
  events: unknown[] = [],
  as: Props["org"] = org,
  listed: Connection | null = connection,
  granted = grants,
) {
  state.queries = { "nfseProfiles:get": profile };
  state.connections = listed ? [listed] : [];
  state.events = events;
  return render(element(as, granted));
}
describe("lista de conexões", () => {
  it("carrega mais conexões e segue lendo quando a página vem vazia", () => {
    state.connectionStatus = "CanLoadMore";
    page();
    fireEvent.click(screen.getByRole("button", { name: "Carregar mais conexões" }));
    expect(state.loadMore).toHaveBeenCalledTimes(1);
    cleanup();
    // The server left out the connections of companies the member does not reach.
    page([], org, null);
    expect(state.loadMore).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Nenhuma conexão Stripe neste projeto")).toBeNull();
  });
});

describe("ambiente da conexão nova (#1516)", () => {
  const granted = (id: string, environments: string[], extra: object = {}) => ({
    ...grants[0],
    companyId: id,
    name: `Empresa ${id}`,
    environments,
    ...extra,
  });
  function open(
    environment: "sandbox" | "production",
    companies: unknown[],
    { release = "released", base = "sandbox" } = {},
  ) {
    state.queries = {
      "nfseProfiles:get": profile,
      "deployment:current": { environment: base },
      "issuanceFiscal:status": { state: release },
    };
    state.mutate.mockResolvedValue({ id: "conn2" });
    render(
      <FixedProductEnvironment environment={environment}>
        {element(org, companies as Props["grants"])}
      </FixedProductEnvironment>,
    );
    const button = screen.getByRole<HTMLButtonElement>("button", { name: "Nova conexão" });
    fireEvent.click(button);
    return button;
  }
  const offered = () =>
    within(screen.getByLabelText("Empresa que emite"))
      .getAllByRole("option")
      .map((option) => option.textContent);
  async function create() {
    fireEvent.change(screen.getByLabelText("Atividade das vendas nacionais"), {
      target: { value: "licenca" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Criar conexão" }));
    });
  }
  const companies = [
    granted("teste", ["sandbox"]),
    granted("real", ["sandbox", "production"]),
    granted("arquivada", ["sandbox", "production"], { archived: true }),
    granted("exemplo", ["sandbox"], { kind: "demonstration" }),
  ];

  it.each([
    ["sandbox", ["Empresa teste", "Empresa real"], "teste", /simulada, sem validade fiscal/],
    ["production", ["Empresa real"], "real", /pode gerar sozinha uma NFS-e com validade fiscal/],
  ] as const)(
    "nasce no ambiente da lateral, sem campo, só com as empresas dele: %s",
    async (environment, names, companyId, notice) => {
      open(environment, companies);
      expect(screen.queryByLabelText("Ambiente")).toBeNull();
      expect(offered()).toEqual(names);
      expect(screen.getByText(notice)).toBeTruthy();
      await create();
      expect(state.mutate).toHaveBeenCalledExactlyOnceWith(
        "stripe:createConnection",
        expect.objectContaining({ companyId, environment }),
      );
    },
  );

  it("sem empresa concedida em Produção, não abre e diz o que falta", () => {
    const button = open("production", [granted("teste", ["sandbox"])]);
    expect(button.disabled).toBe(true);
    expect(
      screen.getByText(/\(documents:issue\) em Produção\..*emissão real ativada/),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Empresa que emite")).toBeNull();
  });

  it("só com a empresa de demonstração, diz que ela não serve", () => {
    const button = open("sandbox", [granted("exemplo", ["sandbox"], { kind: "demonstration" })]);
    expect(button.disabled).toBe(true);
    expect(screen.getByText(/fora a de demonstração, tem .* no Sandbox/)).toBeTruthy();
  });

  it.each(["none", "withdrawn", "cut"])(
    "em Produção com a emissão real %s, explica e não promete nota",
    (release) => {
      open("production", companies, { release });
      expect(screen.getByText(/A emissão real não está ativada para esta empresa/)).toBeTruthy();
      expect(screen.queryByText(/com validade fiscal/)).toBeNull();
      expect(screen.queryByRole("button", { name: "Criar conexão" })).toBeNull();
    },
  );

  it("num deployment de produção, é Produção, sem depender da liberação do site", async () => {
    open("sandbox", companies, { release: "none", base: "production" });
    expect(offered()).toEqual(["Empresa real"]);
    await create();
    expect(state.mutate).toHaveBeenCalledWith(
      "stripe:createConnection",
      expect.objectContaining({ environment: "production" }),
    );
  });

  it("a lista segue com as conexões dos dois ambientes, cada uma com o seu", () => {
    state.connections = [
      connection,
      { ...connection, id: "conn2", name: "Loja real", environment: "production" },
    ];
    open("sandbox", [granted("teste", ["sandbox"])]);
    const rows = within(screen.getByRole("table", { name: "Conexões Stripe" }));
    expect(rows.getByText("Loja real").closest("tr")!.textContent).toContain("Produção");
    expect(rows.getByText(connection.name).closest("tr")!.textContent).toContain("Sandbox");
  });
});

const archivedGrants = grants.map((g) => ({ ...g, archived: true as const }));

describe("passo a passo do Stripe", () => {
  it("sem login recente, salvar o segredo pede a senha da conta (#1045)", async () => {
    state.mutate.mockRejectedValue(new ConvexError({ code: "RECENT_LOGIN_REQUIRED" }));
    render(<SetupGuide connection={connection} manager companyName="Loja Exemplo" />);
    fireEvent.change(screen.getByLabelText("Signing secret"), { target: { value: "exemplo" } });
    fireEvent.click(screen.getByRole("button", { name: /segredo$/ }));
    expect(await screen.findByLabelText("Senha da conta")).toBeTruthy();
  });

  it("troca feita por outra pessoa durante o preenchimento pede o segredo de novo", async () => {
    state.mutate.mockRejectedValueOnce(new ConvexError({ code: "STRIPE_CONNECTION_CHANGED" }));
    const seen = { ...connection, secretSet: true, secretSetAt: 30 };
    const guide = (secretRevision: string) => (
      <SetupGuide connection={{ ...seen, secretRevision }} manager companyName="Loja Exemplo" />
    );
    const { rerender } = render(guide("a"));
    const field = screen.getByLabelText<HTMLInputElement>("Signing secret");
    const type = (value: string) => fireEvent.change(field, { target: { value } });
    const save = () =>
      act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Trocar segredo" }));
      });
    const sent = (expectedRevision: string, secret: string) => [
      "stripe:setSigningSecret",
      { connectionId: connection.id, expectedRevision, secret },
    ];
    type("meu");
    // The other person's secret arrives by the subscription while this one is still typed.
    rerender(guide("b"));
    await save();
    expect(state.mutate).toHaveBeenLastCalledWith(...sent("a", "meu"));
    expect(screen.getByText(/Outra pessoa trocou o segredo/)).toBeTruthy();
    expect(field.value).toBe("");
    state.mutate.mockResolvedValue({});
    type("de novo");
    await save();
    expect(state.mutate).toHaveBeenLastCalledWith(...sent("b", "de novo"));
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
      expectedRevision: null,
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
      <SetupGuide
        companyName="Loja Exemplo"
        connection={{ ...live, active: false, state: "disabled" }}
        manager
      />,
    );
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("renova a confirmação a cada tentativa de reativar Produção com segredo", async () => {
    state.mutate.mockResolvedValue({});
    page([], org, {
      ...connection,
      environment: "production",
      active: false,
      state: "disabled",
      secretSet: true,
    });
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
});

it("reembolso que não cancela por falta de permissão aparece na situação, com o que fazer (#1059)", () => {
  page([], org, { ...connection, secretSet: true, cancelRefused: true });
  expect(screen.queryByText("Ativa")).toBeNull();
  expect(screen.getAllByText("Falta permissão para cancelar").length).toBeGreaterThan(0);
  expect(screen.getByText("O reembolso não cancela a nota")).toBeTruthy();
  expect(screen.getByText(/ou escolha “Só avisar” abaixo e salve/)).toBeTruthy();
  cleanup();
  const developer = { ...org, role: "developer" } as Props["org"];
  page([], developer, { ...connection, secretSet: true, cancelRefused: true });
  expect(screen.getByText(/Um proprietário ou administrador devolve a permissão/)).toBeTruthy();
});

describe("Configuração salva (#1353)", () => {
  const later = (version: number) => ({ ...connection, version });
  const saved = () => screen.queryByText("Configuração salva.");
  /** The subscription brings another version. */
  const arrive = (view: ReturnType<typeof page>, next: Connection) => {
    state.connections = [next];
    view.rerender(element(org, grants));
  };
  async function save() {
    const view = page();
    // The subscription brings the new version, which remounts the form, before the answer.
    state.mutate.mockImplementation(async () => {
      arrive(view, later(4));
      return later(4);
    });
    const button = screen.getByRole("button", { name: "Salvar configuração" });
    button.focus();
    await act(async () => {
      fireEvent.click(button);
    });
    return view;
  }

  it("fica depois da versão nova, com o foco, e sai na edição seguinte", async () => {
    await save();
    expect(saved()).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("Configuração salva.");
    fireEvent.change(screen.getByLabelText("Nome da conexão"), { target: { value: "Outra" } });
    expect(saved()).toBeNull();
  });

  it("não confirma a versão que outra pessoa salvou depois, nem volta com a tela", async () => {
    const first = await save();
    const other = { ...connection, id: "c2", name: "Outra loja" } as unknown as Connection;
    state.connections = [later(4), other];
    first.rerender(element(org, grants));
    expect(saved()).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Outra loja" }));
    expect(saved()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: later(4).name }));
    expect(saved()).toBeNull();
    cleanup();
    const view = await save();
    arrive(view, later(5));
    expect(saved()).toBeNull();
  });
});

describe("conexão parada pela concessão revogada e concedida de novo (#1008)", () => {
  it("não aparece como ativa e pede para salvar de novo", () => {
    page([], org, { ...connection, state: "needs_confirmation" });
    expect(screen.queryByText("Ativa")).toBeNull();
    expect(screen.getAllByText("Precisa confirmar").length).toBeGreaterThan(0);
    expect(screen.getByText("Conexão parada")).toBeTruthy();
    expect(screen.getByText(/você conferir a configuração abaixo e salvá-la/)).toBeTruthy();
  });

  it("em Produção, salvar com a conexão ativa pede a confirmação da reativação", () => {
    page([], org, {
      ...connection,
      environment: "production",
      secretSet: true,
      state: "needs_confirmation",
    });
    expect(screen.getByLabelText(/Entendo que reativar/)).toBeTruthy();
  });

  it("salvar só o segredo não promete emissão de uma conexão parada", async () => {
    state.mutate.mockResolvedValue({});
    render(
      <SetupGuide
        connection={{ ...connection, environment: "production", state: "needs_confirmation" }}
        manager
        companyName="Loja Exemplo"
      />,
    );
    expect(screen.queryByRole("button", { name: "Salvar e ativar" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Signing secret"), { target: { value: "exemplo" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Salvar segredo" }));
    });
    expect(screen.getByText(/Segredo salvo\. A conexão continua parada/)).toBeTruthy();
  });

  it("sem acesso à empresa, a situação diz por que não emite", () => {
    page([], org, { ...connection, state: "access_revoked" });
    expect(screen.queryByText("Ativa")).toBeNull();
    expect(screen.getAllByText(/Sem acesso/).length).toBeGreaterThan(0);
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

  it("mostra na prévia a descrição que o servidor monta, com o mesmo corte (#1354)", () => {
    page();
    const preview = (value: string) => {
      fireEvent.change(screen.getByLabelText(/^Descrição do serviço/), { target: { value } });
      return screen.getByText(/^Prévia:/).textContent;
    };
    expect(preview("$& {itens}  {cobranca} {outro}")).toBe(
      "Prévia: $& Plano Pro (mensal) A1B2C3-0001 {outro}",
    );
    expect(preview(`${"a".repeat(1990)} {itens}`)).toBe(`Prévia: ${"a".repeat(1990)} Plano Pro`);
    expect(preview(" ")).toBe("Prévia: Serviço");
  });

  it("envia a configuração com os dois mercados, as atividades e a política de reembolso", async () => {
    state.mutate.mockResolvedValue(connection);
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
    fireEvent.click(
      within(list).getByRole("button", { name: /^Completar dados de .+, A1B2C3-0001, / }),
    );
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

  it("de empresa arquivada, a cobrança parada não oferece completar nem repetir (#1040)", () => {
    page([pending, { ...pending, id: "ev2", state: "failed", code: "VALIDATION_ERROR" }]);
    expect(screen.getAllByRole("button", { name: /^Completar dados/ }).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /^Tentar novamente/ })).toBeTruthy();
    cleanup();
    page(
      [pending, { ...pending, id: "ev2", state: "failed", code: "VALIDATION_ERROR" }],
      org,
      connection,
      archivedGrants,
    );
    expect(screen.queryByRole("button", { name: /^Completar dados/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Tentar novamente/ })).toBeNull();
    expect(screen.getAllByText("Pendente de dados").length).toBeGreaterThan(0);
  });

  // Synthetic documents: the alphanumeric CNPJ example of the Receita, a valid numeric CNPJ and a
  // valid CPF.
  it("envia o NIF do tomador estrangeiro como digitado", async () => {
    state.mutate.mockResolvedValue(null);
    page([pending]);
    fireEvent.click(screen.getByRole("button", { name: /^Completar dados de .+, A1B2C3-0001, / }));
    fireEvent.click(screen.getByLabelText("Tomador no exterior"));
    expect(screen.queryByLabelText("CPF ou CNPJ")).toBeNull();
    fireEvent.change(screen.getByLabelText("NIF (tax ID)"), { target: { value: "ab-12.345/6" } });
    fireEvent.change(screen.getByLabelText("País (ISO, 2 letras)"), { target: { value: "us" } });
    expect(screen.getByText("Estados Unidos (US)")).toBeTruthy();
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
  const issuance = {
    id: "is1",
    state: "rejected",
    series: "1",
    number: 7,
    nfseNumber: null,
    code: "ADN_REJECTED",
  };
  describe("nota rejeitada (#1352)", () => {
    const sent = {
      kind: "national",
      document: "11444777000161",
      name: "Mercado Sintético Ltda",
      address: {
        municipalityCode: "3509502",
        postalCode: "13010000",
        street: "Rua das Flores",
        number: "S/N",
        district: "Centro",
      },
    };
    const rejected = {
      ...pending,
      state: "issued",
      missing: [],
      taker: sent,
      issuance,
      previous: [{ id: "is0", series: "1", number: 5 }],
    };
    const correct = () => screen.queryByRole("button", { name: /^Corrigir dados de / });

    it("corrige a partir do que foi enviado e mostra as DPS rejeitadas antes", async () => {
      state.mutate.mockResolvedValue(null);
      page([rejected]);
      expect(screen.getByRole("link", { name: "DPS 1-5" })).toBeTruthy();
      expect(screen.getByRole("button", { name: /^Tentar novamente/ })).toBeTruthy();
      fireEvent.click(correct()!);
      expect(screen.getByLabelText<HTMLInputElement>("Número").value).toBe("S/N");
      expect(screen.getByText(/o novo pedido usa outro número de DPS/)).toBeTruthy();
      fireEvent.change(screen.getByLabelText("CEP"), { target: { value: "13010-111" } });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Emitir de novo" }));
      });
      expect(state.mutate).toHaveBeenCalledExactlyOnceWith("stripe:completeEvent", {
        eventId: "ev1",
        taker: { ...sent, address: { ...sent.address, postalCode: "13010111" } },
      });
    });

    it("o formulário aberto sai quando outra pessoa já fez o novo pedido", () => {
      const list = (event: object) => {
        state.events = [event];
        return <EventList org={org} connection={connection} />;
      };
      const { rerender } = render(list(rejected));
      fireEvent.click(correct()!);
      rerender(list({ ...rejected, state: "queued", issuance: null }));
      expect(screen.queryByRole("button", { name: "Emitir de novo" })).toBeNull();
      expect(correct()).toBeNull();
      // Rejected again, it is another NFS-e: the form waits for the person to open it.
      rerender(list({ ...rejected, issuance: { ...issuance, id: "is2", number: 8 } }));
      expect(correct()).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Emitir de novo" })).toBeNull();
    });

    it.each([
      ["disabled", /desativada e não emite.*precisa ativá-la/],
      ["access_revoked", /sem acesso à empresa.*restabelecer a concessão/],
      ["needs_confirmation", /precisa de confirmação/],
    ] as const)("com a conexão %s, diz o que fazer e não oferece ação", (stopped, text) => {
      page([rejected, { ...pending, id: "ev2" }], org, { ...connection, state: stopped });
      expect(screen.getByText(text)).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: /^(Corrigir|Completar) dados|^Tentar novamente/ }),
      ).toBeNull();
    });

    it("mostra o código e a mensagem do fisco, literal, sem culpar a plataforma (#1353)", () => {
      const message = "CEP <b>inválido</b> (tomador)";
      page([{ ...rejected, issuance: { ...issuance, rejections: [{ code: "E0240", message }] } }]);
      expect(screen.getByText("O simulador rejeitou a nota.")).toBeTruthy();
      expect(screen.getByText("E0240").closest("li")!.textContent).toBe(`E0240 ${message}`);
      expect(document.body.textContent).not.toContain("A plataforma recusou");
    });

    it("a recusa antes do envio leva o rótulo de Emissões e não é do fisco (#1353)", () => {
      page([{ ...rejected, issuance: { ...issuance, code: "DPS_SCHEMA_INVALID" } }]);
      expect(screen.getByText("A nota foi recusada antes de ir ao fisco.")).toBeTruthy();
      expect(screen.getByText(/DPS fora do XSD oficial, não enviada/)).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/rejeitou a nota|A plataforma recusou/);
    });

    it.each(["sandbox", "production"] as const)(
      "a DPS abre no ambiente da conexão: %s (#1353)",
      (environment) => {
        page([rejected], org, { ...connection, environment });
        for (const link of screen.getAllByRole("link", { name: /^DPS 1-/ }))
          expect(link.getAttribute("href")).toContain(`env=${environment}`);
      },
    );

    it.each([
      ["developer", false],
      ["viewer", true],
      ["operator", true],
      ["admin", true],
    ] as const)("%s só vê o que o servidor aceita (#1353)", (role, reads) => {
      const failed = { ...pending, id: "ev3", state: "failed", code: "STRIPE_SCOPE_MIXED" };
      page([rejected, pending, failed], { ...org, role } as Props["org"]);
      const acts = role === "operator" || role === "admin";
      expect(
        screen.queryAllByRole("button", {
          name: /^(Corrigir|Completar) dados|^Tentar novamente/,
        }).length,
      ).toBe(acts ? 4 : 0);
      expect(Boolean(screen.queryByText(/modo leitura.*Operador, Administrador/))).toBe(!acts);
      expect(screen.queryAllByRole("link", { name: /^DPS/ }).length).toBe(reads ? 2 : 0);
      expect(document.body.textContent).toContain("DPS 1-7");
      expect(document.body.textContent!.includes("use “Tentar")).toBe(acts);
    });

    it("cobrança devolvida não se corrige", () => {
      page([{ ...rejected, reversed: true }]);
      expect(correct()).toBeNull();
    });
  });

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

  describe("desfecho do cancelamento por reembolso (#1351)", () => {
    const refunded = {
      ...pending,
      type: "charge.refunded",
      state: "refund",
      code: "CANCEL_REQUESTED",
      charge: null,
      missing: [],
      issuance: { ...issuance, state: "authorized", code: null },
    };
    const outcome = (fields: object) => ({
      state: "processing",
      sent: true,
      operation: null,
      code: null,
      rejections: [],
      ...fields,
    });
    const running = (state: string, uncertain: boolean, byIntegration = true, sent = uncertain) =>
      outcome({ sent, operation: { id: "op1", state, uncertain, byIntegration } });
    const row = (cancellation: unknown, as: Props["org"] = org, fields: object = {}) => {
      cleanup();
      page([{ ...refunded, cancellation, ...fields }], as);
      return screen.getByRole("link", { name: /DPS 1-7/ }).closest("li")!.textContent!;
    };

    it.each([
      ["pedido", running("queued", false), "Cancelamento pedido", /ainda não teve resposta/],
      [
        "confirmado",
        outcome({ state: "registered" }),
        "Cancelamento confirmado",
        /cancelamento da nota foi registrado/,
      ],
      [
        "sem resposta",
        running("reconciling", true),
        "Cancelamento em reconciliação",
        /plataforma confere sozinha; não peça outro/,
      ],
      [
        "tentando de novo depois de um envio sem resposta",
        running("running", true),
        "Cancelamento em reconciliação",
        /não peça outro/,
      ],
      [
        "parado antes de sair",
        running("paused", false),
        "Cancelamento parado",
        /nota segue válida.*Se a retomada for recusada, procure o suporte com a operação op1/,
      ],
      [
        "parado sem envio, com a tentativa dada como incerta",
        running("paused", true, true, false),
        "Cancelamento parado",
        /nota segue válida/,
      ],
      [
        "parado depois da resposta do fisco, antes de gravá-la",
        running("paused", false, true, true),
        "Cancelamento sem desfecho",
        /pode estar cancelada ou não/,
      ],
      [
        "tentando de novo sem nenhum envio",
        running("queued", true, true, false),
        "Cancelamento pedido",
        /ainda não teve resposta/,
      ],
      [
        "pausado",
        running("paused", true),
        "Cancelamento sem desfecho",
        /pode estar cancelada ou não.*retoma pela API.*POST \/v1\/operations\/op1\/retry.*expectedGeneration/,
      ],
      [
        "pausado, pedido por uma pessoa",
        running("paused", true, false),
        "Cancelamento sem desfecho",
        /Retomar em Operação e suporte/,
      ],
      [
        "rejeitado",
        outcome({
          state: "rejected",
          code: "ADN_REJECTED",
          rejections: [{ code: "E0840", message: "Prazo de cancelamento vencido." }],
        }),
        "Cancelamento rejeitado",
        /O simulador rejeitou o cancelamento\..*E0840 Prazo de cancelamento vencido\..*nota segue válida.*abra a DPS/,
      ],
      [
        "encerrado sem transporte",
        outcome({ state: "rejected", sent: false, code: "ISSUANCE_TRANSPORT_DISABLED" }),
        "Cancelamento não enviado",
        /sem ir ao fisco.*sem transporte fiscal disponível.*Resolvido o motivo, abra a DPS/,
      ],
      ["gravado pela plataforma anterior", undefined, "", /foi pedido ao fisco/],
    ])("%s", (_, cancellation, badge, text) => {
      const shown = row(cancellation);
      expect(shown).toContain(badge);
      expect(shown).toMatch(text);
      expect(shown).not.toContain("Cancelamento falhou");
    });

    it("a nota recusada antes do envio não vira rejeição do fisco no reembolso (#1353)", () => {
      const unsent = { ...issuance, state: "rejected", code: "DPS_SCHEMA_INVALID" };
      const shown = row(null, org, { code: "ISSUANCE_REJECTED", issuance: unsent });
      expect(shown).toContain("foi rejeitada: não há nota a cancelar");
      expect(shown).not.toMatch(/fisco rejeitou/);
      const simulated = { ...unsent, code: "ADN_REJECTED" };
      expect(row(null, org, { code: "ISSUANCE_REJECTED", issuance: simulated })).not.toMatch(
        /pelo fisco|ADN_REJECTED/,
      );
    });

    it("o pedido recusado deixa de mandar cancelar depois que a nota foi cancelada", () => {
      const failed = { refundAction: "failed", code: "SCOPE_DENIED" };
      expect(row(null, org, failed)).toMatch(/Cancelamento falhou.*abra a DPS acima e cancele/);
      const settled = row(outcome({ state: "registered" }), org, failed);
      expect(settled).toContain("Cancelamento confirmado");
      expect(settled).not.toMatch(/Cancelamento falhou|cancele/);
    });

    it("quem não opera documentos lê quem pode agir, sem a ação que o servidor recusa", () => {
      const viewer = { ...org, role: "viewer" } as Props["org"];
      for (const shown of [
        row(outcome({ state: "rejected", code: "ADN_REJECTED" }), viewer),
        row(running("paused", true, false), viewer),
        row(null, viewer, { refundAction: "failed", code: "SCOPE_DENIED" }),
      ]) {
        expect(shown).toMatch(/um (operador, )?administrador ou proprietário/i);
        expect(shown).not.toMatch(/abra a DPS|Retomar em/);
      }
      // Operação e suporte opens only for owners and admins; the operator still cancels.
      const operator = { ...org, role: "operator" } as Props["org"];
      expect(row(running("paused", true, false), operator)).toMatch(
        /Um Administrador ou Proprietário retoma/,
      );
      expect(row(outcome({ state: "rejected", code: "ADN_REJECTED" }), operator)).toMatch(
        /abra a DPS acima/,
      );
    });
  });
});

it("outra situação dos eventos, já em cache, não herda o pedido da anterior (#1027)", () => {
  state.eventStatus = { "": "CanLoadMore", failed: "CanLoadMore" };
  const page = () => <EventList org={org} connection={connection} />;
  const view = render(page());
  fireEvent.click(screen.getByRole("button", { name: "Carregar mais eventos" }));
  state.eventStatus[""] = "LoadingMore";
  view.rerender(page());
  fireEvent.change(screen.getByLabelText("Situação"), { target: { value: "failed" } });
  expect(screen.getByRole("button", { name: "Carregar mais eventos" })).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("");
});

describe("empresa reativada, conexão à espera de confirmação (#1040)", () => {
  const held = { ...connection, state: "needs_confirmation" as const, reactivated: true };
  const failed = {
    id: "e1",
    type: "invoice.paid",
    state: "failed",
    code: "STRIPE_CONNECTION_UNCONFIRMED",
    livemode: false,
    missing: [],
    charge: { id: "in_1", reference: null, amount: "10.00", currency: "brl", customer: null },
    issuance: null,
    refundAction: null,
    reversed: false,
    receivedAt: 1,
    updatedAt: 1,
  } as unknown as StripeEvent;

  it("diz por que parou, e a cobrança em espera só se tenta depois de confirmar", () => {
    page([failed], org, held);
    expect(screen.getByText("Conexão parada").closest(".ui-callout")!.textContent).toMatch(
      /a empresa foi reativada.*reembolsos continuam valendo.*salvá-la com a conexão ativa/,
    );
    expect(screen.queryByText(/revogado e concedido de novo/)).toBeNull();
    expect(screen.getByText(/a cobrança espera um proprietário/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Tentar novamente|Completar dados/ })).toBeNull();
    cleanup();
    page([failed], org, connection);
    expect(screen.getByRole("button", { name: /Tentar novamente/ })).toBeTruthy();
  });

  it("arquivada de novo, editar não a desliga nem a confirma, qualquer que seja o motivo", () => {
    for (const reactivated of [true, false]) {
      const waiting = { ...held, reactivated, releasedAgain: !reactivated };
      page([], org, { ...waiting, environment: "production", secretSet: true }, archivedGrants);
      const active = screen.getByLabelText<HTMLInputElement>(/Conexão ativa/);
      expect([active.checked, active.disabled]).toEqual([true, false]);
      expect(screen.queryByLabelText(/Entendo que reativar/)).toBeNull();
      cleanup();
    }
  });

  it("parada pela emissão real ativada de novo: diz o motivo, o destino das cobranças e a quem pedir (#1355)", () => {
    const waiting = {
      ...held,
      environment: "production" as const,
      secretSet: true,
      reactivated: false,
      releasedAgain: true,
    };
    const text = () => screen.getByText("Conexão parada").closest(".ui-callout")!.textContent;
    page([failed], org, waiting);
    expect(text()).toMatch(
      /emissão real foi ativada de novo.*não saem sozinhos.*libera cada um.*nota já enviada.*diz como retomar.*você conferir/,
    );
    expect(screen.getByLabelText(/Entendo que reativar/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Tentar novamente/ })).toBeNull();
    cleanup();
    page([failed], { ...org, role: "operator" } as typeof org, waiting);
    expect(text()).toMatch(/até um proprietário ou administrador conferir/);
    expect(screen.queryByRole("button", { name: "Salvar configuração" })).toBeNull();
  });
});

describe("empresa arquivada (#1040)", () => {
  it("não recebe conexão nova", () => {
    page([], org, null, archivedGrants);
    expect(screen.getAllByText(/Nenhuma empresa ativa deste/).length).toBeGreaterThan(0);
    const create = screen.queryByRole<HTMLButtonElement>("button", { name: /Nova conexão/ });
    expect(create?.disabled ?? true).toBe(true);
  });

  it("a conexão ativa ainda se desativa, e não pede o primeiro segredo", async () => {
    state.mutate.mockResolvedValue({});
    page([], org, connection, archivedGrants);
    expect(screen.getByText("Empresa arquivada")).toBeTruthy();
    expect(screen.queryByLabelText("Signing secret")).toBeNull();
    const active = screen.getByLabelText<HTMLInputElement>(/Conexão ativa/);
    expect([active.checked, active.disabled]).toEqual([true, false]);
    fireEvent.click(active);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Salvar configuração" }));
    });
    expect(state.mutate).toHaveBeenCalledWith(
      "stripe:updateConnection",
      expect.objectContaining({ active: false }),
    );
  });

  it("a desligada ou parada não volta: a caixa fica desmarcada e sem confirmação", () => {
    for (const stopped of [
      { active: false, state: "disabled" },
      { active: true, state: "needs_confirmation" },
    ] as const) {
      page(
        [],
        org,
        { ...connection, ...stopped, environment: "production", secretSet: true },
        archivedGrants,
      );
      const active = screen.getByLabelText<HTMLInputElement>(/Conexão ativa/);
      expect([active.checked, active.disabled]).toEqual([false, true]);
      expect(screen.queryByLabelText(/Entendo que reativar/)).toBeNull();
      expect(screen.queryByText("Conexão parada")).toBeNull();
      cleanup();
    }
  });
});

it("o evento recusado por CNPJ com letras diz o motivo, não só o código (#1374)", () => {
  for (const [code, whose] of [
    ["ISSUANCE_ISSUER_CNPJ_UNSUPPORTED", "o da empresa"],
    ["ISSUANCE_TAKER_CNPJ_UNSUPPORTED", "o do cliente"],
  ] as const) {
    expect(eventCodeText(code)).toContain("só aceita CNPJ numérico");
    expect(eventCodeText(code)).toContain(whose);
  }
});
