// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import {
  AcceptedCompanies,
  InvitationCompaniesSummary,
  InvitationCompanyPicker,
  sentMessage,
} from "./invitation-companies";
import { AcceptInvitation } from "./accept-invitation";

const state = vi.hoisted(() => ({
  companies: [] as Array<{ id: string; name: string; cnpj: string }>,
  pending: "",
  preview: vi.fn(),
  accept: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => state.navigate,
  useParams: () => ({}),
  useSearch: () => ({}),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock("../lib/convex-query", async (original) => ({
  ...(await original<typeof import("../lib/convex-query")>()),
  usePaginatedQuery: (_fn: unknown, args: unknown) => ({
    results: args === "skip" ? [] : state.companies,
    status: "Exhausted",
    loadMore: vi.fn(),
  }),
}));
vi.mock("convex/react", () => ({
  useConvexConnectionState: () => ({ isWebSocketConnected: true, connectionCount: 1 }),
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
  useMutation: () => vi.fn(),
  useQuery: () => undefined,
  useAction: (fn: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(fn) === "invitations:preview" ? state.preview : state.accept,
}));
vi.mock("../session/session-handoff", async (original) => ({
  ...(await original<typeof import("../session/session-handoff")>()),
  takePendingInvitation: () => state.pending,
}));
afterEach(() => {
  cleanup();
  state.companies = [];
  state.pending = "";
  state.preview.mockReset();
  state.accept.mockReset();
  state.navigate.mockReset();
});

const id = (value: string) => value as Id<"companies">;
const org = "org" as Id<"organizations">;

describe("escolha das empresas no convite", () => {
  it("oferece as empresas da organização para um papel que precisa de concessão", () => {
    state.companies = [
      { id: "a", name: "Empresa Alfa", cnpj: "00000000000191" },
      { id: "b", name: "Empresa Beta", cnpj: "11222333000181" },
    ];
    const onChange = vi.fn();
    render(
      <InvitationCompanyPicker
        organizationId={org}
        contextKey="k"
        role="operator"
        selected={[id("a")]}
        onChange={onChange}
        disabled={false}
      />,
    );
    expect(
      screen.getByRole("group", { name: "Empresas que a pessoa poderá acessar" }),
    ).toBeTruthy();
    expect((screen.getByLabelText(/Empresa Alfa/) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByLabelText(/Empresa Beta/));
    expect(onChange).toHaveBeenCalledWith(["a", "b"]);
    fireEvent.click(screen.getByLabelText(/Empresa Alfa/));
    expect(onChange).toHaveBeenLastCalledWith([]);
    expect(screen.getByText(/1 empresa marcada/)).toBeTruthy();
  });

  it.each(["owner", "admin"] as const)(
    "não oferece a escolha para %s, que acessa todas as empresas",
    (role) => {
      state.companies = [{ id: "a", name: "Empresa Alfa", cnpj: "00000000000191" }];
      render(
        <InvitationCompanyPicker
          organizationId={org}
          contextKey="k"
          role={role}
          selected={[]}
          onChange={vi.fn()}
          disabled={false}
        />,
      );
      expect(screen.queryByRole("checkbox")).toBeNull();
      expect(
        screen.getByText("Proprietários e administradores acessam todas as empresas."),
      ).toBeTruthy();
    },
  );

  it("no limite, só deixa desmarcar", () => {
    state.companies = Array.from({ length: 21 }, (_, i) => ({
      id: `c${i}`,
      name: `Empresa ${i}`,
      cnpj: "00000000000191",
    }));
    render(
      <InvitationCompanyPicker
        organizationId={org}
        contextKey="k"
        role="viewer"
        selected={state.companies.slice(0, 20).map((c) => id(c.id))}
        onChange={vi.fn()}
        disabled={false}
      />,
    );
    expect((screen.getAllByRole("checkbox")[20] as HTMLInputElement).disabled).toBe(true);
    expect((screen.getAllByRole("checkbox")[0] as HTMLInputElement).disabled).toBe(false);
    expect(screen.getByText(/Limite de 20 empresas por convite/)).toBeTruthy();
  });

  it("avisa no envio o que o aceite vai conceder", () => {
    expect(sentMessage("admin", 0)).toMatch(/acesso a todas as empresas/);
    expect(sentMessage("viewer", 2)).toMatch(/acesso a 2 empresas que ainda existirem/);
    expect(sentMessage("viewer", 0)).toMatch(/não inclui empresas/);
  });
});

describe("resumo das empresas de um convite", () => {
  it("diferencia papel com acesso a todas, convite sem empresas e empresa removida", () => {
    const { container, rerender } = render(
      <InvitationCompaniesSummary companyAccess="all" companies={[]} />,
    );
    expect(container.textContent).toBe("Todas, pelo papel");
    rerender(<InvitationCompaniesSummary companyAccess="granted" companies={[]} />);
    expect(container.textContent).toBe("Nenhuma");
    rerender(
      <InvitationCompaniesSummary
        companyAccess="granted"
        companies={[
          { companyId: id("a"), name: "Empresa Alfa" },
          { companyId: id("b"), name: null },
        ]}
      />,
    );
    expect(container.textContent).toBe("Empresa Alfa1 empresa removida não será concedida");
  });
});

describe("resultado do aceite", () => {
  const result = { organizationId: org, slug: "equipe" };
  it("lista o que foi concedido e o que ficou de fora", () => {
    render(
      <AcceptedCompanies
        result={{
          ...result,
          companyAccess: "granted",
          granted: [{ companyId: id("a"), name: "Empresa Alfa" }],
          dropped: [{ companyId: id("b"), reason: "company-unavailable" }],
        }}
      />,
    );
    expect(screen.getByText("Empresa Alfa")).toBeTruthy();
    expect(screen.getByText(/1 empresa do convite foi removida/)).toBeTruthy();
  });

  it("sem empresas, diz que o acesso ainda depende de uma concessão", () => {
    render(
      <AcceptedCompanies
        result={{ ...result, companyAccess: "granted", granted: [], dropped: [] }}
      />,
    );
    expect(screen.getByText("Você ainda não tem acesso a nenhuma empresa.")).toBeTruthy();
  });

  it("mostra papel e empresas antes de aceitar e o resultado depois", async () => {
    state.pending = "a".repeat(64);
    state.preview.mockResolvedValue({
      organizationName: "Equipe",
      role: "operator",
      expiresAt: Date.UTC(2026, 10, 1),
      companyAccess: "granted",
      companies: [
        { companyId: "a", name: "Empresa Alfa" },
        { companyId: "b", name: null },
      ],
    });
    state.accept.mockResolvedValue({
      ...result,
      companyAccess: "granted",
      granted: [{ companyId: "a", name: "Empresa Alfa" }],
      dropped: [{ companyId: "b", reason: "company-unavailable" }],
    });
    render(<AcceptInvitation />);
    expect(await screen.findByText("Operador")).toBeTruthy();
    expect(screen.getByText("Empresa Alfa")).toBeTruthy();
    expect(screen.getByText(/1 empresa do convite não existe mais/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirmar participação" }));
    });
    expect(screen.getByRole("heading", { name: "Você entrou em Equipe" })).toBeTruthy();
    expect(screen.getByText(/1 empresa do convite foi removida/)).toBeTruthy();
    expect(state.navigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Ir para a organização" }));
    expect(state.navigate).toHaveBeenCalledWith({
      to: "/app/$organizationSlug",
      params: { organizationSlug: "equipe" },
    });
  });
});
