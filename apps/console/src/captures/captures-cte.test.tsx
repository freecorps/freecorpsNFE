// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { CteCaptures } from "./captures";

// Relógio fixo (freecorps/no-wall-clock-in-tests).
vi.setSystemTime(new Date("2026-06-15T15:00:00Z"));
afterAll(() => vi.useRealTimers());

// The CT-e capture card (#542): its own stream, in the Sandbox only.

const state = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  calls: [] as { name: string; args: unknown }[],
  mutate: vi.fn(),
  environment: "sandbox" as "sandbox" | "production",
}));
vi.mock("../lib/product-environment", () => ({
  useProductEnvironment: () => ({
    environment: state.environment,
    offered: ["sandbox", "production"],
    choose: () => undefined,
  }),
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: (props: { children: React.ReactNode }) => <a href="#">{props.children}</a>,
}));
vi.mock("convex/react", () => ({
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args?: unknown) => {
    const name = getFunctionName(fn);
    state.calls.push({ name, args });
    if (args === "skip") return undefined;
    const service = (args as { service?: string } | undefined)?.service;
    return state.queries[service ? `${name}:${service}` : name];
  },
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
    state.mutate(getFunctionName(fn), args),
}));
afterEach(() => {
  cleanup();
  state.queries = {};
  state.calls = [];
  state.mutate.mockReset();
  state.environment = "sandbox";
});

const operator = {
  id: "org",
  slug: "equipe",
  name: "Equipe",
  role: "operator",
  capabilities: { operateDocuments: true, manageOrganization: true },
} as unknown as Parameters<typeof CteCaptures>[0]["org"];
const viewer = {
  ...operator,
  role: "viewer",
  capabilities: { operateDocuments: false, manageOrganization: false },
} as typeof operator;
const NEXT = Date.now() + 3600_000;
const stream = {
  id: "stream",
  organizationId: "org",
  companyId: "company",
  projectId: "console",
  environment: "sandbox",
  state: "active",
  version: 5,
  checkpoint: "000000000000002",
  sourceCursor: null,
  nextAllowedAt: NEXT,
  lastAttemptAt: NEXT - 3600_000,
  lastSuccessAt: NEXT - 3600_000,
  code: null,
  received: 2,
  operationId: "op-123",
  operationState: "succeeded",
  certificateState: "active",
  certificateExpiresAt: NEXT + 30 * 86_400_000,
  origin: { kind: "console", integration: null },
  sourceMaxNsu: null,
  gap: { lost: null, recovering: null, accepted: [] },
};
const show = (org = operator) => render(<CteCaptures org={org} companyId={"company" as never} />);

describe("captura de CT-e", () => {
  it("sem stream, ativa no sandbox pelo serviço de CT-e", async () => {
    state.queries["captures:get:cte-distribution"] = null;
    state.mutate.mockResolvedValue({});
    show();
    expect(screen.getByText("Captura de CT-e de teste (Sandbox)")).toBeTruthy();
    expect(
      screen.getByText("A captura de CT-e ainda não foi ativada para esta empresa"),
    ).toBeTruthy();
    // The transfer between organizations stays with the NF-e capture.
    expect(screen.queryByText(/transferência/i)).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Ativar captura de CT-e no sandbox" }));
    });
    expect(state.mutate).toHaveBeenCalledWith(
      "captures:activate",
      expect.objectContaining({
        organizationId: "org",
        companyId: "company",
        environment: "sandbox",
        service: "cte-distribution",
      }),
    );
  });

  it("a recusa por CNPJ ou UF aparece junto do botão", async () => {
    state.queries["captures:get:cte-distribution"] = null;
    state.mutate.mockRejectedValue(new ConvexError({ code: "CAPTURE_COMPANY_UNSUPPORTED" }));
    show();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Ativar captura de CT-e no sandbox" }));
    });
    expect(document.body.textContent).toContain("CNPJ alfanumérico ainda não é aceito");
    expect(document.body.textContent).toContain("Confira a UF no cadastro da empresa");
  });

  it("com stream, pausa o stream de CT-e e não oferece recuperação pela chave", async () => {
    state.queries["captures:get:cte-distribution"] = stream;
    state.mutate.mockResolvedValue({});
    show();
    expect(screen.queryByText(/pela chave/i, { selector: "summary" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Pausar captura" }));
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
    const dialog = screen.getByRole("alertdialog", { name: "Pausar a captura?" });
    await act(async () => {
      fireEvent.click(
        [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Pausar captura")!,
      );
    });
    expect(state.mutate).toHaveBeenCalledWith(
      "captures:control",
      expect.objectContaining({ action: "pause", expectedVersion: 5, service: "cte-distribution" }),
    );
    vi.restoreAllMocks();
  });

  it("enquanto carrega, mostra o esqueleto", () => {
    show();
    expect(screen.getByText("Carregando captura de CT-e…")).toBeTruthy();
  });

  it("quem só lê vê o estado sem botões", () => {
    state.queries["captures:get:cte-distribution"] = null;
    show(viewer);
    expect(screen.queryByRole("button", { name: "Ativar captura de CT-e no sandbox" })).toBeNull();
  });

  it("em Produção diz que não está disponível e não consulta", () => {
    state.environment = "production";
    show();
    expect(screen.getByText("Captura de CT-e (Produção)")).toBeTruthy();
    expect(document.body.textContent).toContain("ainda não está disponível em Produção");
    expect(
      state.calls.filter((c) => c.name === "captures:get").every((c) => c.args === "skip"),
    ).toBe(true);
  });
});
