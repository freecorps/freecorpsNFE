// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { ExportDocument, Exports } from "./exports";
import { CompetenceExport, previousCompetence } from "../issuance/competence-export";
import { UsageErrorNotice, usageErrorMessage } from "../billing/usage-errors";

const state = vi.hoisted(() => ({
  results: [] as unknown[],
  mutate: vi.fn(),
  environments: undefined as string[] | undefined,
  /** The environment chosen in the shell. */
  environment: "sandbox" as "sandbox" | "production",
}));
vi.mock("../lib/product-environment", () => ({
  useProductEnvironment: () => ({
    environment: state.environment,
    offered: ["sandbox", "production"],
    choose: () => undefined,
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  useParams: () => ({ organizationSlug: "equipe" }),
  Link: ({
    children,
    to,
    params,
  }: {
    children: React.ReactNode;
    to: string;
    params: { organizationSlug: string };
  }) => <a href={to.replace("$organizationSlug", params.organizationSlug)}>{children}</a>,
}));
vi.mock("convex/react", () => ({
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
    state.mutate(getFunctionName(fn), args),
  usePaginatedQuery: () => ({ results: state.results, status: "Exhausted", loadMore: vi.fn() }),
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args?: unknown) =>
    args !== "skip" && getFunctionName(fn) === "exports:environments"
      ? state.environments
      : undefined,
}));
const NOW = Date.UTC(2026, 9, 9, 15);
const org = (manageOrganization: boolean) =>
  ({
    id: "org",
    slug: "equipe",
    name: "Equipe Sintética",
    capabilities: { manageOrganization },
  }) as unknown as Parameters<typeof Exports>[0]["org"];
const job = (overrides: Record<string, unknown> = {}) => ({
  id: "exp1",
  selection: { kind: "organization" },
  environment: "sandbox",
  state: "running",
  createdAt: NOW - 1000,
  expiresAt: NOW + 86_400_000,
  parts: 0,
  bytes: 0,
  code: null,
  description: null,
  ...overrides,
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  state.results = [];
  state.environments = undefined;
  state.environment = "sandbox";
  state.mutate.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("exportar a organização pede confirmação e mostra o estado do pedido", async () => {
  state.mutate.mockResolvedValue(job());
  const view = render(<Exports org={org(true)} />);
  fireEvent.click(screen.getByRole("button", { name: "Exportar organização" }));
  expect(state.mutate).not.toHaveBeenCalled();
  const dialog = screen.getByRole("alertdialog", {
    name: "Exportar todos os documentos da organização?",
  });
  // O foco abre na opção segura.
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancelar" }));
  // Esc volta sem exportar.
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.queryByRole("alertdialog", { name: /Exportar todos/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Exportar organização" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar exportação" }));
  });
  // The package is of the environment chosen in the shell; the server checks it again.
  expect(state.mutate).toHaveBeenCalledWith("exports:create", {
    organizationId: "org",
    key: expect.any(String),
    selection: { kind: "organization" },
    environment: "sandbox",
  });
  expect(screen.getByText(/Exportação solicitada e na fila/)).toBeTruthy();
  state.results = [job({ parts: 2, bytes: 10 })];
  view.rerender(<Exports org={org(true)} />);
  expect(screen.getByText("Processando: 2 partes prontas até agora.")).toBeTruthy();
  state.results = [job({ state: "succeeded", parts: 2, bytes: 10 })];
  view.rerender(<Exports org={org(true)} />);
  expect(screen.getByText("Exportação pronta: 2 partes para baixar.")).toBeTruthy();
  expect(screen.getByText(/Equipe Sintética: documentos publicados até/)).toBeTruthy();
});

it("falha ao exportar mostra erro com estilo e preserva a chave para retentativa", async () => {
  state.mutate.mockRejectedValueOnce(new Error("rede")).mockResolvedValueOnce(job());
  render(<Exports org={org(true)} />);
  fireEvent.click(screen.getByRole("button", { name: "Exportar organização" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar exportação" }));
  });
  // A recusa fica no diálogo, que continua aberto para a retentativa.
  expect(screen.getByRole("alert").className).toContain("error");
  expect(screen.getByRole("alertdialog", { name: /Exportar todos/ })).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar exportação" }));
  });
  const [first, second] = state.mutate.mock.calls.map(([, args]) => args.key);
  expect(second).toBe(first);
});

/** Pede a exportação da organização com o servidor recusando `error` e devolve o aviso. */
async function refuseOrganizationExport(error: unknown, manager = true) {
  state.mutate.mockRejectedValueOnce(error);
  render(<Exports org={org(manager)} />);
  fireEvent.click(screen.getByRole("button", { name: "Exportar organização" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar exportação" }));
  });
  return screen.getByRole("alert").textContent;
}

it.each([
  [
    "RATE_LIMITED",
    "A organização chegou ao limite de exportações: duas por minuto e duas em preparo ao mesmo tempo. Aguarde um minuto, ou o fim de uma exportação em preparo na lista, e solicite de novo.",
  ],
  ["ACCESS_DENIED", "Só proprietários e administradores exportam a organização inteira."],
  [
    "ENVIRONMENT_DENIED",
    "Este ambiente não tem dados para exportar nesta organização. Escolha outro ambiente no topo da página.",
  ],
  ["UNAUTHENTICATED", "Sua sessão terminou. Entre novamente para continuar."],
  ["EMAIL_UNVERIFIED", "Verifique seu e-mail antes de continuar."],
  ["ORGANIZATION_CLOSED", "O prazo para exportar os dados desta organização encerrada terminou."],
  ["OUTRO_CODIGO", "O servidor recusou a exportação. Recarregue a página e tente novamente."],
])("a recusa %s da exportação da organização diz a causa e a ação", async (code, message) => {
  expect(await refuseOrganizationExport(new ConvexError({ code }))).toContain(message);
});

it("sem resposta do servidor, a exportação fala da conexão e da retentativa segura", async () => {
  const text = await refuseOrganizationExport(new Error("rede"));
  expect(text).toContain("Confira sua conexão e tente novamente");
  expect(text).not.toContain("acesso");
});

it("a cota da exportação orienta pelo papel de quem pediu", async () => {
  expect(await refuseOrganizationExport(new ConvexError({ code: "QUOTA_EXCEEDED" }))).toContain(
    "Confira o consumo em Organização › Uso e plano",
  );
});

it.each([
  [
    "RATE_LIMITED",
    "A organização chegou ao limite de exportações: duas por minuto e duas em preparo ao mesmo tempo. Aguarde um minuto, ou o fim de uma exportação em preparo na lista, e solicite de novo.",
  ],
  ["NOT_FOUND", "Documento indisponível ou seu acesso a ele mudou. Recarregue a página."],
  ["QUOTA_EXCEEDED", "Esta operação atingiu o limite do plano."],
  ["UNAUTHENTICATED", "Sua sessão terminou. Entre novamente para continuar."],
  // Membro removido: não é a regra de gestor da exportação da organização.
  ["ACCESS_DENIED", "Seu acesso mudou ou esta ação não está disponível para seu papel."],
])("a recusa %s da exportação de um documento diz a causa e a ação", async (code, message) => {
  state.mutate.mockRejectedValueOnce(new ConvexError({ code }));
  render(
    <ExportDocument
      scope={{ organizationId: "org", companyId: "c1", environment: "sandbox" } as never}
      documentId="d1"
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Exportar documento e histórico" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar exportação" }));
  });
  expect(screen.getByRole("alert").textContent).toContain(message);
});

it("revogar exige confirmação e descreve o documento exportado", async () => {
  state.mutate.mockResolvedValue(null);
  state.results = [
    job({
      state: "succeeded",
      parts: 1,
      selection: { kind: "document", documentId: "doc1", companyId: "c1", projectId: "p1" },
      description: { companyName: "Padaria Sintética", model: "55", fiscalKey: "3526" },
    }),
  ];
  render(<Exports org={org(false)} />);
  expect(screen.getByRole("heading", { name: "NF-e e histórico" })).toBeTruthy();
  expect(screen.getByText("Padaria Sintética, chave 3526.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Revogar exportação" }));
  expect(state.mutate).not.toHaveBeenCalled();
  expect(screen.getByRole("alertdialog", { name: "Revogar esta exportação?" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
  expect(state.mutate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Revogar exportação" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar revogação" }));
  });
  expect(state.mutate).toHaveBeenCalledWith("exports:revoke", { exportId: "exp1" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("revogar uma exportação que já não existe pede para recarregar, e a falha sem resposta fala da conexão", async () => {
  state.results = [job({ state: "succeeded", parts: 1 })];
  render(<Exports org={org(true)} />);
  for (const [error, text] of [
    [new ConvexError({ code: "NOT_FOUND" }), "Esta exportação não está mais disponível."],
    [new Error("rede"), "Confira sua conexão"],
  ] as const) {
    state.mutate.mockRejectedValueOnce(error);
    fireEvent.click(screen.getByRole("button", { name: "Revogar exportação" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirmar revogação" }));
    });
    expect(screen.getByRole("alertdialog").textContent).toContain(text);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
  }
});

it.each([
  [
    "a cota do plano na resposta",
    () =>
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          Response.json({ error: { code: "RATE_LIMITED", retryable: false } }, { status: 429 }),
        ),
      ),
    "Esta operação atingiu o limite do plano.",
  ],
  [
    "o prazo vencido no ticket",
    () => state.mutate.mockRejectedValueOnce(new ConvexError({ code: "NOT_FOUND" })),
    "O prazo desta exportação terminou ou seu acesso mudou. Recarregue a página.",
  ],
])("baixar uma parte recusada por %s diz a causa", async (_case, refuse, text) => {
  // The mocked paginated query answers the job rows for the parts list too; a part needs only
  // id, sequence, size and sha256.
  state.results = [job({ state: "succeeded", parts: 1, sequence: 0, size: 1, sha256: "00" })];
  state.mutate.mockResolvedValue({ token: "t".repeat(72) });
  refuse();
  render(<Exports org={org(true)} />);
  fireEvent.click(screen.getByRole("button", { name: "Ver arquivos para download" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Baixar parte 1" }));
  });
  expect(screen.getByRole("alert").textContent).toContain(text);
  vi.unstubAllGlobals();
});

it("quem não pode exportar a organização vê a explicação de quem pode", () => {
  render(<Exports org={org(false)} />);
  expect(screen.queryByRole("button", { name: "Exportar organização" })).toBeNull();
  expect(
    screen.getByText(/Exportar a organização inteira é restrito a proprietários e administradores/),
  ).toBeTruthy();
});

it("mensagem de cota muda pelo papel: gestor recebe o link, os demais falam com um gestor", () => {
  const quota = new ConvexError({ code: "QUOTA_EXCEEDED" });
  // The manager is sent to the page; the member never is, since the page is not theirs.
  expect(usageErrorMessage(quota, "manager")).toMatch(/Organização › Uso e plano/);
  expect(usageErrorMessage(quota, "member")).toMatch(/Fale com um gestor da organização/);
  expect(usageErrorMessage(quota, "member")).not.toMatch(/Uso e plano/);
  expect(usageErrorMessage(new ConvexError({ code: "OUTRO" }), "manager")).toBeUndefined();
  const { rerender } = render(<UsageErrorNotice error={quota} org={org(true)} />);
  expect(screen.getByRole("link", { name: "Abrir Uso e plano" }).getAttribute("href")).toBe(
    "/app/equipe/usage",
  );
  rerender(<UsageErrorNotice error={quota} org={org(false)} />);
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.getByRole("alert").textContent).toMatch(/Fale com um gestor/);
  // Other errors are not the notice's: nothing without a fallback.
  rerender(<UsageErrorNotice error={new ConvexError({ code: "OUTRO" })} org={org(true)} />);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("em Produção na lateral, a exportação da organização é de Produção", async () => {
  state.environments = ["sandbox", "production"];
  state.environment = "production";
  state.mutate.mockResolvedValue(job({ environment: "production" }));
  const view = render(<Exports org={org(true)} />);
  fireEvent.click(screen.getByRole("button", { name: "Exportar organização" }));
  // The dialog says which environment, with what it holds; no choice inside it.
  expect(screen.queryByLabelText("Ambiente")).toBeNull();
  expect(
    screen.getByText(
      /Ambiente: Produção\. Documentos reais das empresas com captura fiscal, inclusive as já desativadas\./,
    ),
  ).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar exportação" }));
  });
  expect(state.mutate).toHaveBeenCalledWith("exports:create", {
    organizationId: "org",
    key: expect.any(String),
    selection: { kind: "organization" },
    environment: "production",
  });
  state.results = [job({ environment: "production" })];
  view.rerender(<Exports org={org(true)} />);
  expect(screen.getByText("Ambiente").nextElementSibling!.textContent).toBe("Produção");
});

it("no Sandbox na lateral, com a Produção oferecida, a exportação é do Sandbox", async () => {
  state.environments = ["sandbox", "production"];
  state.mutate.mockResolvedValue(job());
  render(<Exports org={org(true)} />);
  fireEvent.click(screen.getByRole("button", { name: "Exportar organização" }));
  expect(
    screen.getByText(/Ambiente: Sandbox\. Documentos importados no Sandbox e NFS-e do simulador\./),
  ).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar exportação" }));
  });
  expect(state.mutate).toHaveBeenCalledWith(
    "exports:create",
    expect.objectContaining({ environment: "sandbox" }),
  );
});

it("sem a captura fiscal, o diálogo não fala de ambiente", () => {
  state.environments = ["sandbox"];
  render(<Exports org={org(true)} />);
  fireEvent.click(screen.getByRole("button", { name: "Exportar organização" }));
  expect(screen.queryByLabelText("Ambiente")).toBeNull();
  expect(screen.queryByText(/Ambiente: /)).toBeNull();
});

it("o aviso da exportação de um documento diz que ela expirou quando o prazo passa", async () => {
  state.results = [
    job({ id: "exp2", state: "succeeded", parts: 2, bytes: 10, expiresAt: NOW + 100 }),
  ];
  state.mutate.mockResolvedValue({ id: "exp2" });
  render(
    <ExportDocument
      scope={{ organizationId: "org", companyId: "c1", environment: "sandbox" } as never}
      documentId="d1"
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Exportar documento e histórico" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar exportação" }));
  });
  expect(screen.getByText(/Exportação pronta para baixar/)).toBeTruthy();
  // The page stays open past the package's 24 hours: nothing else renders it again.
  vi.setSystemTime(NOW + 200);
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toMatch(/A exportação expirada/),
  );
});

it("lote de NFS-e: pede a competência escolhida e propõe o mês anterior em Brasília", async () => {
  // 09/10/2026 em Brasília: o fechamento padrão é setembro.
  expect(previousCompetence("2026-10-09")).toBe("2026-09");
  expect(previousCompetence("2027-01-02")).toBe("2026-12");
  state.mutate.mockResolvedValue(job({ selection: { kind: "nfse-competence" } }));
  render(
    <CompetenceExport
      scope={{
        organizationId: "org" as never,
        companyId: "empresa" as never,
        environment: "sandbox",
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Exportar XMLs da competência" }));
  const month = screen.getByLabelText("Competência") as HTMLInputElement;
  expect(month.value).toBe("2026-09");
  // O campo recebe o foco; vazio, a confirmação fica indisponível.
  expect(document.activeElement).toBe(month);
  fireEvent.change(month, { target: { value: "" } });
  expect(
    (screen.getByRole("button", { name: "Confirmar exportação" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  fireEvent.change(month, { target: { value: "2026-10" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar exportação" }));
  });
  expect(state.mutate).toHaveBeenCalledWith("exports:create", {
    organizationId: "org",
    environment: "sandbox",
    key: expect.any(String),
    selection: { kind: "nfse-competence", companyId: "empresa", competence: "2026-10" },
  });
  expect(screen.getByRole("status").textContent).toContain(
    "Exportação de outubro de 2026 solicitada",
  );
});

it("lote de NFS-e pronto mostra a conferência, avisa o lote incompleto e oferece o relatório", () => {
  state.results = [
    job({
      state: "succeeded",
      parts: 1,
      selection: { kind: "nfse-competence", companyId: "empresa", competence: "2026-09" },
      description: { companyName: "Prestadora Sintética", cnpj: "11222333000181" },
      conference: {
        notes: 3,
        authorized: 2,
        cancelled: 0,
        processing: 1,
        rejected: 0,
        cancellationPending: 0,
        unavailable: 0,
        complete: false,
        totals: [
          { situation: "authorized", currency: "BRL", count: 1, amount: "10.00", brl: "10.00" },
          { situation: "authorized", currency: "USD", count: 1, amount: "2.00", brl: "10.40" },
        ],
      },
      // The mocked paginated query answers the job rows for the parts list too.
      format: "csv",
      sequence: 0,
      size: 1,
      sha256: "00",
    }),
  ];
  render(<Exports org={org(true)} />);
  expect(screen.getByText("XMLs das NFS-e de setembro de 2026")).toBeTruthy();
  expect(screen.getByText(/Prestadora Sintética, CNPJ 11\.222\.333\/0001-81/)).toBeTruthy();
  expect(screen.getByText(/Lote incompleto: 1 nota aguarda o fisco/)).toBeTruthy();
  expect(screen.getByText("USD 2,00 (R$ 10,40)")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Ver arquivos para download" }));
  expect(
    screen.getByRole("button", { name: "Baixar relatório de conferência (.csv)" }),
  ).toBeTruthy();
  expect(screen.getByText(/Nenhum XML nesta competência/)).toBeTruthy();
});

it("lote de NFS-e de competência sem notas diz isso no próprio cartão", () => {
  state.results = [
    job({
      state: "succeeded",
      parts: 1,
      selection: { kind: "nfse-competence", companyId: "empresa", competence: "2025-01" },
      description: { companyName: "Prestadora Sintética", cnpj: "11222333000181" },
      conference: {
        notes: 0,
        authorized: 0,
        cancelled: 0,
        processing: 0,
        rejected: 0,
        cancellationPending: 0,
        unavailable: 0,
        complete: true,
        totals: [],
      },
    }),
  ];
  render(<Exports org={org(true)} />);
  expect(
    screen.getByText("Nenhuma NFS-e com competência em janeiro de 2025 nesta empresa e ambiente."),
  ).toBeTruthy();
});
