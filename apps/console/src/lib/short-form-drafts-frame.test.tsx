// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { OrganizationFrame } from "../organizations/organization-layout";
import {
  OrganizationEntryProvider,
  useOpenOrganizationEntry,
} from "../organizations/organization-entry";
import { useOrganizationScope } from "../organizations/organization-scope";
import { OrganizationSettingsRoute } from "../organizations/organization-settings";
import { Projects } from "../projects/projects";
import { discardDrafts } from "./form-drafts";

/**
 * The organization's short forms inside the organization layout (#673): a drop unmounts them to
 * revalidate access, and what the person typed, or sent without an answer yet, comes back after
 * the reconnect without a second send and without a success before the server answers.
 */

type Context = Record<string, unknown> | null | undefined;
const server = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let value = {
    connection: { isWebSocketConnected: true, connectionCount: 1 },
    params: { organizationSlug: "equipe" } as Record<string, string>,
    contexts: {} as Record<string, Context>,
    project: null as Record<string, unknown> | null,
  };
  return {
    get: () => value,
    set: (next: Partial<typeof value>) => {
      value = { ...value, ...next };
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    mutate: vi.fn(),
    navigate: vi.fn(),
  };
});
vi.mock("@tanstack/react-router", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useNavigate: () => server.navigate,
    useSearch: () => ({}),
    useParams: () => useSyncExternalStore(server.subscribe, () => server.get().params),
    Link: ({ children }: { children: React.ReactNode }) => <a href="#">{children}</a>,
  };
});
vi.mock("convex/react", async () => {
  const { useSyncExternalStore } = await import("react");
  const useServer = () => useSyncExternalStore(server.subscribe, server.get);
  return {
    useConvexConnectionState: () => useServer().connection,
    useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
      const now = useServer();
      if (args === "skip") return undefined;
      if (getFunctionName(fn) === "organizations:context")
        return now.contexts[(args as { slug: string }).slug];
      return undefined;
    },
    usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
    useMutation: () => server.mutate,
    useAction: () => vi.fn(),
  };
});
vi.mock("./convex-query", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    OrganizationQueryCache: ({ children }: { children: React.ReactNode }) => children,
    useQuery: (fn: Parameters<typeof getFunctionName>[0]) => {
      const now = useSyncExternalStore(server.subscribe, server.get);
      return getFunctionName(fn) === "projects:get" ? now.project : undefined;
    },
    usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
  };
});

const context = (name = "Equipe Sintética", membershipVersion = 1) => ({
  id: "org-equipe",
  slug: "equipe",
  name,
  role: "owner",
  membershipId: "m1",
  membershipVersion,
  closure: null,
  termsOfUse: null,
  custody: null,
  idleClosure: null,
  capabilities: {
    manageMembers: true,
    manageOrganization: true,
    manageIntegrations: true,
    operateDocuments: true,
  },
});
function OpenedEntry({ children }: { children: React.ReactNode }) {
  return (
    <OrganizationEntryProvider value={useOpenOrganizationEntry(true)}>
      {children}
    </OrganizationEntryProvider>
  );
}
function ProjectsPage() {
  const { org, contextKey } = useOrganizationScope();
  return <Projects org={org} contextKey={contextKey} />;
}
const update = (next: Parameters<typeof server.set>[0]) => act(() => server.set(next));
const connected = (connectionCount: number) => ({
  connection: { isWebSocketConnected: true, connectionCount },
});
const disconnected = { connection: { isWebSocketConnected: false, connectionCount: 1 } };
/** The drop and the reconnect: the organization is asked again with a new key, then answers. */
function dropAndReconnect(count: number, answer = context()) {
  update(disconnected);
  update({ ...connected(count), contexts: { equipe: undefined } });
  update({ contexts: { equipe: answer } });
}
const field = (label: string) => screen.queryByLabelText<HTMLInputElement>(label);
const button = (name: string) => screen.queryByRole<HTMLButtonElement>("button", { name });

beforeEach(() => {
  window.scrollTo = vi.fn() as typeof window.scrollTo;
  server.set({
    ...connected(1),
    params: { organizationSlug: "equipe", section: "organization" },
    contexts: { equipe: context() },
  });
});
afterEach(() => {
  cleanup();
  discardDrafts();
  server.mutate.mockReset();
  server.navigate.mockReset();
  server.set({ project: null });
});

function openProjects() {
  render(
    <OpenedEntry>
      <OrganizationFrame view="developer">
        <ProjectsPage />
      </OrganizationFrame>
    </OpenedEntry>,
  );
  fireEvent.change(field("Nome do projeto")!, { target: { value: "ERP da loja" } });
  fireEvent.change(field("Referência do sistema")!, { target: { value: "erp-loja" } });
}

it("Criar projeto: o que foi digitado volta depois da queda e da reconexão", () => {
  openProjects();
  update(disconnected);
  expect(screen.getByText(/Suas alterações não salvas ficam guardadas nesta aba/)).toBeTruthy();
  expect(field("Nome do projeto")).toBeNull();
  update({ ...connected(2), contexts: { equipe: undefined } });
  expect(field("Nome do projeto")).toBeNull();
  update({ contexts: { equipe: context() } });
  expect(field("Nome do projeto")!.value).toBe("ERP da loja");
  expect(field("Referência do sistema")!.value).toBe("erp-loja");
  expect(screen.getByText("Recuperamos as alterações que você ainda não salvou")).toBeTruthy();
  // Discarding is the person's choice: the form goes back to empty and nothing waits any more.
  fireEvent.click(button("Descartar estas alterações")!);
  expect(field("Nome do projeto")!.value).toBe("");
  dropAndReconnect(3);
  expect(field("Nome do projeto")!.value).toBe("");
});

it("Criar projeto: queda durante o envio espera a resposta, sem reenviar nem dizer sucesso antes", async () => {
  openProjects();
  let answer!: (value: { projectId: string; reused: boolean }) => void;
  server.mutate.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await act(async () => {
    fireEvent.click(button("Criar projeto")!);
  });
  expect(server.mutate).toHaveBeenCalledTimes(1);
  expect(server.mutate).toHaveBeenCalledWith({
    organizationId: "org-equipe",
    name: "ERP da loja",
    externalReference: "erp-loja",
  });

  // The server drops before answering: the form unmounts, and the send keeps waiting.
  dropAndReconnect(2);
  expect(field("Nome do projeto")!.value).toBe("ERP da loja");
  expect(field("Nome do projeto")!.disabled).toBe(true);
  expect(screen.getByText("Aguardando o servidor confirmar a criação do projeto.")).toBeTruthy();
  expect(screen.queryByText("Recuperamos as alterações que você ainda não salvou")).toBeNull();
  // Sending again is not possible while the first send has no answer.
  expect(button("Criar projeto")!.disabled).toBe(true);
  await act(async () => {
    fireEvent.submit(field("Nome do projeto")!.closest("form")!);
  });
  expect(server.mutate).toHaveBeenCalledTimes(1);
  expect(server.navigate).not.toHaveBeenCalled();

  // The answer arrives after the reconnect: the draft ends and the project opens.
  await act(async () => answer({ projectId: "p1", reused: false }));
  expect(field("Nome do projeto")!.value).toBe("");
  expect(field("Nome do projeto")!.disabled).toBe(false);
  expect(screen.queryByText("Aguardando o servidor confirmar a criação do projeto.")).toBeNull();
  expect(server.navigate).toHaveBeenCalledWith(
    expect.objectContaining({ params: expect.objectContaining({ projectId: "p1" }) }),
  );
  dropAndReconnect(3);
  expect(field("Nome do projeto")!.value).toBe("");
});

it("Criar projeto: recusa depois da reconexão devolve o rascunho para corrigir e enviar de novo", async () => {
  openProjects();
  let refuse!: (error: Error) => void;
  server.mutate.mockReturnValue(new Promise((_, reject) => (refuse = reject)));
  await act(async () => {
    fireEvent.click(button("Criar projeto")!);
  });
  dropAndReconnect(2);
  await act(async () => refuse(new Error("PROJECT_CONFLICT")));
  expect(field("Referência do sistema")!.value).toBe("erp-loja");
  expect(field("Referência do sistema")!.disabled).toBe(false);
  expect(button("Criar projeto")!.disabled).toBe(false);
  expect(screen.getByText("Recuperamos as alterações que você ainda não salvou")).toBeTruthy();
  // The reason reaches the remounted form, and editing the draft clears it.
  expect(screen.getByRole("alert").textContent).toContain(
    "O envio feito antes da queda foi recusado",
  );
  fireEvent.change(field("Referência do sistema")!, { target: { value: "erp-loja-2" } });
  expect(screen.queryByText("O envio feito antes da queda foi recusado")).toBeNull();
  // A refusal of a send from this form is the form's own error, not one from before the drop.
  server.mutate.mockRejectedValueOnce(new Error("PROJECT_CONFLICT"));
  await act(async () => {
    fireEvent.click(button("Criar projeto")!);
  });
  expect(screen.queryByText("O envio feito antes da queda foi recusado")).toBeNull();
  expect(field("Referência do sistema")!.disabled).toBe(false);
  expect(server.navigate).not.toHaveBeenCalled();
});

function openSettings() {
  render(
    <OpenedEntry>
      <OrganizationFrame view="settings">
        <OrganizationSettingsRoute />
      </OrganizationFrame>
    </OpenedEntry>,
  );
  fireEvent.change(field("Nome da organização")!, { target: { value: "Equipe Renovada" } });
}

it("Nome da organização: voltar ao nome salvo desativa o envio", () => {
  openSettings();
  expect(button("Salvar nome")!.disabled).toBe(false);
  fireEvent.change(field("Nome da organização")!, { target: { value: " Equipe Sintética " } });
  expect(button("Salvar nome")!.disabled).toBe(true);
});

it("Nome da organização: volta depois da queda; a troca feita por outra sessão vira conflito", () => {
  openSettings();
  dropAndReconnect(2);
  expect(field("Nome da organização")!.value).toBe("Equipe Renovada");
  expect(screen.getByText("Recuperamos as alterações que você ainda não salvou")).toBeTruthy();

  // Another session renamed the organization during the next drop: nothing is overwritten.
  dropAndReconnect(3, context("Equipe Outra Sessão"));
  expect(field("Nome da organização")!.value).toBe("Equipe Renovada");
  expect(
    screen.getByText("Outra sessão salvou o nome da organização enquanto você editava"),
  ).toBeTruthy();
  expect(button("Salvar nome")!.disabled).toBe(true);
  fireEvent.click(button("Descartar as minhas e usar a versão salva")!);
  expect(field("Nome da organização")!.value).toBe("Equipe Outra Sessão");
  expect(button("Salvar nome")!.disabled).toBe(true);
});

it("Nome da organização: queda durante o envio não diz que salvou antes da resposta", async () => {
  openSettings();
  let answer!: (value: null) => void;
  server.mutate.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await act(async () => {
    fireEvent.click(button("Salvar nome")!);
  });
  dropAndReconnect(2);
  expect(screen.getByText("Aguardando o servidor salvar o nome da organização.")).toBeTruthy();
  expect(screen.queryByText("Nome da organização atualizado.")).toBeNull();
  expect(button("Salvar nome")!.disabled).toBe(true);
  // The server applied the rename: the subscription brings it, then the answer arrives.
  update({ contexts: { equipe: context("Equipe Renovada") } });
  expect(screen.queryByText(/Outra sessão salvou/)).toBeNull();
  await act(async () => answer(null));
  expect(field("Nome da organização")!.value).toBe("Equipe Renovada");
  expect(field("Nome da organização")!.disabled).toBe(false);
  expect(screen.queryByText("Recuperamos as alterações que você ainda não salvou")).toBeNull();
  expect(server.mutate).toHaveBeenCalledTimes(1);
});

it("um papel alterado durante a queda descarta o rascunho de Criar projeto", () => {
  openProjects();
  dropAndReconnect(2, context("Equipe Sintética", 2));
  expect(field("Nome do projeto")!.value).toBe("");
});

const project = (name: string, version: number, state = "active") => ({
  id: "p1",
  name,
  externalReference: "erp-loja",
  state,
  version,
  accessVersion: `${version}:0`,
  createdAt: 0,
  grantableScopes: [],
  deploymentEnvironment: "sandbox",
});
function openProjectName() {
  update({ project: project("ERP da loja", 3) });
  function ProjectPage() {
    const { org, contextKey } = useOrganizationScope();
    return <Projects org={org} contextKey={contextKey} projectId="p1" />;
  }
  render(
    <OpenedEntry>
      <OrganizationFrame view="developer">
        <ProjectPage />
      </OrganizationFrame>
    </OpenedEntry>,
  );
  fireEvent.change(field("Nome do projeto")!, { target: { value: "ERP renovado" } });
}

it("Nome do projeto: volta depois da queda e salva com a versão atual", async () => {
  openProjectName();
  dropAndReconnect(2);
  expect(field("Nome do projeto")!.value).toBe("ERP renovado");
  expect(screen.getByText("Recuperamos as alterações que você ainda não salvou")).toBeTruthy();
  // Deactivating elsewhere moves the version, not the name: no conflict.
  update({ project: project("ERP da loja", 4, "disabled") });
  expect(field("Nome do projeto")!.value).toBe("ERP renovado");
  expect(screen.queryByText(/Outra sessão salvou/)).toBeNull();
  server.mutate.mockResolvedValue(null);
  await act(async () => {
    fireEvent.click(button("Salvar nome")!);
  });
  expect(server.mutate).toHaveBeenCalledWith(
    expect.objectContaining({ name: "ERP renovado", expectedVersion: 4, state: "disabled" }),
  );
});

it("Nome do projeto: outra sessão que renomeia durante a queda gera conflito", () => {
  openProjectName();
  update(disconnected);
  update({ project: project("ERP de outra sessão", 4) });
  update({ ...connected(2), contexts: { equipe: undefined } });
  update({ contexts: { equipe: context() } });
  expect(field("Nome do projeto")!.value).toBe("ERP renovado");
  expect(
    screen.getByText("Outra sessão salvou o nome do projeto enquanto você editava"),
  ).toBeTruthy();
  expect(button("Salvar nome")!.disabled).toBe(true);
  fireEvent.click(button("Manter minhas alterações")!);
  expect(button("Salvar nome")!.disabled).toBe(false);
});
