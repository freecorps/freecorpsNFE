// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import { InvitationCompaniesSummary, InvitationCompanyPicker } from "./invitation-companies";

const state = vi.hoisted(() => ({
  companies: [] as Array<{ id: string; name: string; cnpj: string }>,
  /** The answer of `companies.search`; undefined while it loads. */
  found: undefined as Array<{ id: string; name: string; cnpj: string }> | undefined,
  /** The arguments of each `companies.search` render, `"skip"` without text. */
  searches: [] as unknown[],
  status: "Exhausted",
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
    status: state.status,
    loadMore: vi.fn(),
  }),
  useQuery: (_fn: unknown, args: unknown) => {
    state.searches.push(args);
    return args === "skip" ? undefined : state.found;
  },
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
  state.found = undefined;
  state.searches = [];
  state.status = "Exhausted";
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

  it("desmarcada, a empresa do convite que a lista não traz continua ali para ser remarcada (#1362)", () => {
    state.companies = Array.from({ length: 11 }, (_, i) => ({
      id: `c${i}`,
      name: `Empresa ${i}`,
      cnpj: "00000000000191",
    }));
    render(
      <InvitationCompanyPicker
        organizationId={org}
        contextKey="k"
        role="operator"
        selected={[]}
        onChange={vi.fn()}
        disabled={false}
        again={[{ companyId: id("velha"), name: "Padaria Arquivada" }]}
      />,
    );
    expect(screen.getByLabelText<HTMLInputElement>("Padaria Arquivada").checked).toBe(false);
  });

  it("com muitas empresas, busca no servidor e mantém as marcadas no topo (#649)", () => {
    state.companies = Array.from({ length: 11 }, (_, i) => ({
      id: `c${i}`,
      name: `Empresa ${i}`,
      cnpj: "00000000000191",
    }));
    state.status = "CanLoadMore";
    const onChange = vi.fn();
    const props = {
      organizationId: org,
      contextKey: "k",
      role: "operator" as const,
      onChange,
      disabled: false,
    };
    const { rerender } = render(<InvitationCompanyPicker {...props} selected={[]} />);
    expect(state.searches.at(-1)).toBe("skip");
    expect(document.querySelector(".gestao-choices--scroll")).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Empresa 3/));
    expect(onChange).toHaveBeenLastCalledWith([id("c3")]);
    state.found = [{ id: "z", name: "Zeta Filial", cnpj: "11222333000181" }];
    rerender(<InvitationCompanyPicker {...props} selected={[id("c3")]} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Buscar empresa" }), {
      target: { value: "  zeta " },
    });
    expect(state.searches.at(-1)).toEqual({ organizationId: org, contextKey: "k", text: "zeta" });
    const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map((box) => box.closest("label")?.textContent)).toEqual([
      "Empresa 300.000.000/0001-91",
      "Zeta Filial11.222.333/0001-81",
    ]);
    expect(boxes[0]!.checked).toBe(true);
    expect(screen.getByText("1 empresa encontrada.")).toBeTruthy();
    // Marked from the search only, it stays on top after the search is cleared.
    fireEvent.click(screen.getByLabelText(/Zeta Filial/));
    expect(onChange).toHaveBeenLastCalledWith([id("c3"), id("z")]);
    rerender(<InvitationCompanyPicker {...props} selected={[id("c3"), id("z")]} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Buscar empresa" }), {
      target: { value: "" },
    });
    const top = (screen.getAllByRole("checkbox") as HTMLInputElement[]).slice(0, 2);
    expect(top.map((box) => [box.closest("label")?.textContent, box.checked])).toEqual([
      ["Empresa 300.000.000/0001-91", true],
      ["Zeta Filial11.222.333/0001-81", true],
    ]);
    // A search that finds only marked companies points to them, on top.
    fireEvent.change(screen.getByRole("searchbox", { name: "Buscar empresa" }), {
      target: { value: "zeta" },
    });
    expect(screen.getByText("As empresas desta lista já estão marcadas, no topo.")).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox", { name: "Buscar empresa" }), {
      target: { value: "nada" },
    });
    state.found = [];
    rerender(<InvitationCompanyPicker {...props} selected={[id("c3"), id("z")]} />);
    expect(screen.getByText("Nenhuma empresa encontrada com esse nome ou CNPJ.")).toBeTruthy();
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
