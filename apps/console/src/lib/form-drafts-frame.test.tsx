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
import { Companies } from "../companies/companies";
import { discardDrafts } from "./form-drafts";

/** The shell opens the organization's entry (`organization-entry.tsx`); without it, the test does. */
function OpenedEntry({ children }: { children: React.ReactNode }) {
  return (
    <OrganizationEntryProvider value={useOpenOrganizationEntry(true)}>
      {children}
    </OrganizationEntryProvider>
  );
}

/**
 * The company form inside the organization layout (#31): a disconnect unmounts it, the reconnect
 * revalidates the organization with a new key, and only then the unsaved edits come back.
 */

type Context = Record<string, unknown> | null | undefined;
/** What the server answers and the connection, as the subscriptions would hand them over. */
const server = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let value = {
    connection: { isWebSocketConnected: true, connectionCount: 1 },
    params: { organizationSlug: "equipe" } as Record<string, string>,
    contexts: {} as Record<string, Context>,
    company: null as Record<string, unknown> | null,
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
  };
});
vi.mock("@tanstack/react-router", async (importOriginal) => {
  const { useSyncExternalStore } = await import("react");
  return {
    lazyRouteComponent: (await importOriginal<typeof import("@tanstack/react-router")>())
      .lazyRouteComponent,
    useNavigate: () => vi.fn(),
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
      const name = getFunctionName(fn);
      if (name === "organizations:context") return now.contexts[(args as { slug: string }).slug];
      if (name === "companies:get") return now.company;
      return undefined;
    },
    usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
    useMutation: () => server.mutate,
    useAction: () => vi.fn(),
  };
});
vi.mock("../companies/registry", () => ({
  registryLabels: { "not-consulted": "Ainda não consultada" },
  Registry: () => null,
}));

const context = (slug: string, membershipId: string, membershipVersion = 1) => ({
  id: `org-${slug}`,
  slug,
  name: slug,
  role: "owner",
  membershipId,
  membershipVersion,
  closure: null,
  termsOfUse: null,
  custody: null,
  idleClosure: null,
  delinquency: null,
  capabilities: { manageMembers: true, manageOrganization: true, operateDocuments: true },
});
const company = {
  id: "c1",
  name: "Oficina Sintética",
  cnpj: "00000000000191",
  kind: "declared",
  version: 3,
  accessVersion: "a1",
  registryStatus: "not-consulted",
  fiscalAccess: "not-configured",
  fieldSources: { name: "manual", address: "manual" },
  address: {
    street: "Rua A",
    number: "1",
    complement: "",
    district: "Centro",
    city: "Campinas",
    state: "SP",
    postalCode: "13010000",
  },
  capabilities: { read: true, manage: true, operateDocuments: true },
};
function CompanyPage() {
  const { org, contextKey } = useOrganizationScope();
  return <Companies org={org} contextKey={contextKey} companyId="c1" />;
}
const nameField = () => screen.queryByLabelText<HTMLInputElement>("Nome da empresa");
const saveButton = () => screen.queryByRole("button", { name: "Salvar alterações" });
const update = (next: Parameters<typeof server.set>[0]) => act(() => server.set(next));
const connected = (connectionCount: number) => ({
  connection: { isWebSocketConnected: true, connectionCount },
});
const disconnected = { connection: { isWebSocketConnected: false, connectionCount: 1 } };

beforeEach(() => {
  window.scrollTo = vi.fn() as typeof window.scrollTo;
  server.set({
    ...connected(1),
    params: { organizationSlug: "equipe" },
    contexts: { equipe: context("equipe", "m1") },
    company,
  });
  render(
    <OpenedEntry>
      <OrganizationFrame view="companies">
        <CompanyPage />
      </OrganizationFrame>
    </OpenedEntry>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Editar cadastro" }));
  fireEvent.change(nameField()!, { target: { value: "Oficina Renovada" } });
});
afterEach(() => {
  cleanup();
  discardDrafts();
  server.mutate.mockReset();
});

it("a queda guarda o rascunho, nada se salva enquanto o acesso não é confirmado e só então ele volta", async () => {
  update(disconnected);
  expect(screen.getByText("Reconectando ao servidor…")).toBeTruthy();
  expect(screen.getByText(/Suas alterações não salvas ficam guardadas nesta aba/)).toBeTruthy();
  expect(nameField()).toBeNull();
  expect(saveButton()).toBeNull();

  // Reconnected: the organization is asked again with a new key, still unanswered.
  update({ ...connected(2), contexts: { equipe: undefined } });
  expect(screen.getByText("Confirmando o acesso à organização…")).toBeTruthy();
  expect(nameField()).toBeNull();
  expect(saveButton()).toBeNull();

  update({ contexts: { equipe: context("equipe", "m1") } });
  expect(nameField()!.value).toBe("Oficina Renovada");
  expect(screen.getByText("Recuperamos as alterações que você ainda não salvou")).toBeTruthy();
  server.mutate.mockResolvedValue(null);
  await act(async () => {
    fireEvent.submit(saveButton()!.closest("form")!);
  });
  expect(server.mutate).toHaveBeenCalledWith(
    expect.objectContaining({ expectedVersion: 3, name: "Oficina Renovada" }),
  );
});

it("sem acesso na reconexão, o rascunho vai embora e uma resposta autorizada depois não o devolve", () => {
  update(disconnected);
  update({ ...connected(2), contexts: { equipe: null } });
  expect(screen.getByText("Organização indisponível")).toBeTruthy();
  update({ contexts: { equipe: context("equipe", "m1") } });
  expect(screen.getByRole("button", { name: "Editar cadastro" })).toBeTruthy();
  expect(nameField()).toBeNull();
});

it("trocar de organização descarta o rascunho da anterior", () => {
  update({
    params: { organizationSlug: "outra" },
    contexts: { equipe: context("equipe", "m1"), outra: context("outra", "m2") },
  });
  expect(screen.getByRole("button", { name: "Editar cadastro" })).toBeTruthy();
  update({ params: { organizationSlug: "equipe" } });
  expect(screen.getByRole("button", { name: "Editar cadastro" })).toBeTruthy();
  expect(nameField()).toBeNull();
});

it("um papel alterado durante a queda descarta o rascunho", () => {
  update(disconnected);
  update({ ...connected(2), contexts: { equipe: context("equipe", "m1", 2) } });
  expect(screen.getByRole("button", { name: "Editar cadastro" })).toBeTruthy();
  expect(nameField()).toBeNull();
  // Proof the same path restores when nothing changed: another drop, same membership version.
  fireEvent.click(screen.getByRole("button", { name: "Editar cadastro" }));
  fireEvent.change(nameField()!, { target: { value: "De novo" } });
  update(disconnected);
  update(connected(3));
  expect(nameField()!.value).toBe("De novo");
});
