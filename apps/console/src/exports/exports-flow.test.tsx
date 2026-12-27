// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { Exports } from "./exports";
import { CompetenceExport, previousCompetence } from "../issuance/competence-export";

const state = vi.hoisted(() => ({
  results: [] as unknown[],
  /** `exports.get` by id, and the arguments it was asked with. */
  byId: undefined as unknown,
  asked: [] as unknown[],
  mutate: vi.fn(),
  environments: undefined as string[] | undefined,
  /** The deployment's own environment. */
  base: "sandbox" as "sandbox" | "production",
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
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args?: unknown) => {
    if (args === "skip") return undefined;
    if (getFunctionName(fn) === "exports:get") {
      state.asked.push(args);
      return state.byId;
    }
    if (getFunctionName(fn) === "deployment:current") return { environment: state.base };
    return getFunctionName(fn) === "exports:environments" ? state.environments : undefined;
  },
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
  state.byId = undefined;
  state.asked = [];
  state.environments = ["sandbox"];
  state.environment = "sandbox";
  state.base = "sandbox";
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

it("o tamanho da exportação sai em bytes, KB ou MB (#1141)", () => {
  state.results = [
    job({ id: "vazia", bytes: 0 }),
    job({ id: "pequena", bytes: 9_805 }),
    job({ id: "grande", bytes: 5_242_880 }),
  ];
  render(<Exports org={org(true)} />);
  expect(
    screen.getAllByText("Tamanho").map((term) => term.nextElementSibling?.textContent),
  ).toEqual(["0 bytes", "9,6 KB", "5 MB"]);
});

it("vencido o prazo, só a exportação pronta ou em andamento aparece como expirada (#1263)", () => {
  const past = { createdAt: NOW - 86_400_000, expiresAt: NOW, parts: 1 };
  state.results = [
    job({ ...past, id: "andamento" }),
    job({ ...past, id: "pronta", state: "succeeded" }),
    job({ ...past, id: "falha", state: "failed", code: "EXPORT_FAILED" }),
    job({ ...past, id: "revogada", state: "revoked" }),
  ];
  render(<Exports org={org(true)} />);
  const rows = screen.getByRole("list", { name: "Exportações solicitadas" });
  expect(
    within(rows)
      .getAllByRole("status")
      .map((badge) => badge.textContent),
  ).toEqual(["Expirada", "Expirada", "Falhou", "Revogada"]);
  expect(within(rows).getByText(/A exportação não foi concluída/)).toBeTruthy();
  expect(within(rows).queryByRole("button", { name: /Ver arquivos|Revogar/ })).toBeNull();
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

it("com duas exportações em preparo, a recusa diz para esperar o fim de uma (#1146)", async () => {
  state.mutate.mockRejectedValue(new ConvexError({ code: "EXPORTS_RUNNING" }));
  render(<Exports org={org(true)} />);
  fireEvent.click(screen.getByRole("button", { name: "Exportar organização" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar exportação" }));
  });
  expect(screen.getByRole("alert").textContent).toContain("o fim de uma exportação em preparo");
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
  fireEvent.click(
    screen.getByRole("button", {
      name: /^Revogar exportação de NF-e e histórico, Padaria Sintética, chave 3526, Sandbox, solicitada em /,
    }),
  );
  expect(state.mutate).not.toHaveBeenCalled();
  expect(screen.getByRole("alertdialog", { name: "Revogar esta exportação?" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
  expect(state.mutate).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", {
      name: /^Revogar exportação de NF-e e histórico, Padaria Sintética, chave 3526, Sandbox, solicitada em /,
    }),
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar revogação" }));
  });
  expect(state.mutate).toHaveBeenCalledWith("exports:revoke", { exportId: "exp1" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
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
      /Ambiente: Produção\. Documentos reais das empresas com uma captura \(NF-e ou NFS-e\) ou a emissão real ativada, inclusive as já desativadas\./,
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

it("em Produção sem empresa liberada, o botão fica indisponível com o motivo (#1517)", () => {
  state.environment = "production";
  render(<Exports org={org(true)} />);
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Exportar organização" });
  expect(button.disabled).toBe(true);
  const reason = document.getElementById(button.getAttribute("aria-describedby")!)!;
  expect(reason.textContent).toMatch(/Nenhuma empresa desta organização.*Produção.*na lateral/);
  // The empty list does not send the person to the button it cannot use.
  expect(screen.queryByText(/Use “Exportar organização”/)).toBeNull();
});

it("enquanto o servidor não diz os ambientes, nada é confirmado nem recusado (#1517)", () => {
  state.environment = "production";
  state.environments = undefined;
  render(<Exports org={org(true)} />);
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Exportar organização" });
  expect(button.disabled).toBe(false);
  expect(screen.queryByText(/Nenhuma empresa desta organização/)).toBeNull();
  fireEvent.click(button);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Confirmar exportação" }).disabled,
  ).toBe(true);
});

it.each([
  ["sandbox", "sandbox", /Ambiente: Sandbox\. Documentos importados no Sandbox/],
  ["production", "production", /Ambiente: Produção\. Os documentos de todas as empresas/],
] as const)("o diálogo diz o ambiente mesmo quando só há um: %s (#1517)", (base, chosen, text) => {
  state.base = base;
  state.environment = chosen;
  state.environments = [base];
  render(<Exports org={org(true)} />);
  fireEvent.click(screen.getByRole("button", { name: "Exportar organização" }));
  expect(screen.getByText(text)).toBeTruthy();
});

it("a recusa do ambiente aponta para o seletor da lateral (#1517)", async () => {
  state.mutate.mockRejectedValue(new ConvexError({ code: "ENVIRONMENT_DENIED" }));
  render(<Exports org={org(true)} />);
  fireEvent.click(screen.getByRole("button", { name: "Exportar organização" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar exportação" }));
  });
  expect(screen.getByRole("alert").textContent).toMatch(/Escolha outro ambiente na lateral\.$/);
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

it("o retorno do pedido lê só a exportação pedida, pelo id", async () => {
  // The list does not answer it: the feedback reads the export asked for, not the list.
  state.results = [job({ id: "exp-new" })];
  state.mutate.mockResolvedValue(job({ id: "exp-old", selection: { kind: "nfse-competence" } }));
  // Each answer of `exports.get` on its own request: the mock is not a live subscription.
  const request = async (answer: unknown) => {
    cleanup();
    state.byId = answer;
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
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirmar exportação" }));
    });
  };
  await request(undefined);
  expect(state.asked.at(-1)).toEqual({ organizationId: "org", exportId: "exp-old" });
  expect(screen.getByRole("status").textContent).toContain("solicitada: na fila");
  await request(job({ id: "exp-old", state: "succeeded", parts: 1 }));
  expect(screen.getByRole("status").textContent).toContain("pronta para baixar");
  expect(screen.getByRole("link", { name: "Baixar em Exportações" })).toBeTruthy();
  // No longer readable (access lost): it says so, rather than "na fila" forever.
  await request(null);
  expect(screen.getByRole("status").textContent).toBe(
    "Exportação de setembro de 2026: não está mais disponível.",
  );
});

it("o resumo do lote separa o que parou na plataforma; o de antes segue como foi gerado (#1514)", () => {
  const conference = {
    notes: 4,
    authorized: 1,
    cancelled: 0,
    processing: 3,
    rejected: 0,
    cancellationPending: 1,
    unavailable: 0,
    complete: false,
    totals: [],
  };
  const lot = (extra: Record<string, number>) =>
    job({
      state: "succeeded",
      parts: 2,
      selection: { kind: "nfse-competence", companyId: "empresa", competence: "2026-10" },
      conference: { ...conference, ...extra },
    });
  state.results = [lot({ paused: 1, failed: 1, cancellationStopped: 1 })];
  const view = render(<Exports org={org(true)} />);
  const value = (term: string) => screen.getByText(term).nextElementSibling?.textContent;
  expect(value("Aguardando o fisco")).toBe("1");
  expect(value("Pausadas")).toBe("1");
  expect(value("Falharam · sem desfecho")).toBe("1");
  expect(value("Cancelamentos parados na plataforma")).toBe("1");
  expect(screen.queryByText("Cancelamentos aguardando o fisco")).toBeNull();
  expect(screen.getByText(/^Lote incompleto:/).textContent).toContain(
    "1 nota aguarda o fisco; 1 nota pausada precisa de uma pessoa para seguir; 1 nota falhou sem desfecho; 1 cancelamento parou na plataforma.",
  );

  state.results = [lot({})];
  view.rerender(<Exports org={org(true)} />);
  expect(value("Aguardando o fisco")).toBe("3");
  expect(value("Cancelamentos aguardando o fisco")).toBe("1");
  expect(screen.queryByText("Pausadas")).toBeNull();
});
