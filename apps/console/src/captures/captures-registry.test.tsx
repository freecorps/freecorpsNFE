// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { Captures } from "./captures";
import { Registry } from "../companies/registry";
import { formatDateTimeSeconds } from "../lib/format";

const state = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  mutate: vi.fn(),
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: (props: {
    to: string;
    params: { organizationSlug: string };
    children: React.ReactNode;
  }) => (
    <a href={props.to.replace("$organizationSlug", props.params.organizationSlug)}>
      {props.children}
    </a>
  ),
}));
vi.mock("convex/react", () => ({
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args?: unknown) =>
    args === "skip" ? undefined : state.queries[getFunctionName(fn)],
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
    state.mutate(getFunctionName(fn), args),
}));
const NOW = Date.UTC(2026, 9, 9, 15);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(NOW);
  // A deployment without the fiscal capture: the Sandbox alone, open.
  state.queries["captureRelease:status"] = {
    available: false,
    state: "none",
    blocked: false,
    minIntervalHours: 1,
    updatedAt: null,
    canManage: false,
    requirements: { declared: true, certificate: true },
    terms: "captura-fiscal-2026-10-22",
    acceptedTerms: null,
  };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  state.queries = {};
  state.mutate.mockReset();
});
const org = {
  id: "org",
  slug: "equipe",
  name: "Equipe",
  role: "operator",
  capabilities: { operateDocuments: true, manageOrganization: false },
} as unknown as Parameters<typeof Captures>[0]["org"];
// Owner/admin, who reach Uso e plano, and an operator, who does not.
const manager = {
  ...org,
  role: "admin",
  capabilities: { operateDocuments: true, manageOrganization: true },
} as typeof org;
/** The usage notice as each role reads it: the link for the manager, a manager for the others. */
function expectUsageNotice(notice: HTMLElement, asManager: boolean) {
  const link = notice.querySelector("a");
  if (asManager) {
    expect(notice.textContent).toMatch(/Organização › Uso e plano/);
    expect(link?.textContent).toBe("Abrir Uso e plano");
    expect(link?.getAttribute("href")).toBe("/app/equipe/usage");
  } else {
    expect(notice.textContent).toMatch(/Fale com um gestor da organização/);
    expect(link).toBeNull();
  }
}
const stream = (overrides: Record<string, unknown> = {}) => ({
  id: "stream",
  organizationId: "org",
  companyId: "company",
  projectId: "console",
  environment: "sandbox",
  state: "active",
  version: 3,
  checkpoint: "000000000000002",
  sourceCursor: null,
  nextAllowedAt: NOW + 3600_000,
  lastAttemptAt: NOW - 60_000,
  lastSuccessAt: NOW - 60_000,
  code: null,
  received: 2,
  operationId: "op",
  operationState: "succeeded",
  certificateState: "active",
  certificateExpiresAt: NOW + 30 * 86_400_000,
  origin: { kind: "console", integration: null },
  sourceMaxNsu: null,
  ...overrides,
});

describe("captura", () => {
  it("só libera Sincronizar na próxima consulta permitida e diz o horário", async () => {
    state.queries["captures:get"] = stream();
    render(<Captures org={org} companyId={"company" as never} />);
    const sync = screen.getByRole("button", { name: "Sincronizar" }) as HTMLButtonElement;
    expect(sync.disabled).toBe(true);
    const reason = document.getElementById(sync.getAttribute("aria-describedby")!)!;
    expect(reason.textContent).toContain(formatDateTimeSeconds(NOW + 3600_000));
    // O prazo sai com os segundos: o botão libera no instante exato, não no começo do minuto.
    expect(formatDateTimeSeconds(NOW + 3600_000)).toMatch(/^\d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}:00$/);
    // Pausing stays available while the source window is closed.
    expect(
      (screen.getByRole("button", { name: "Pausar captura" }) as HTMLButtonElement).disabled,
    ).toBe(false);
    await act(async () => {
      vi.advanceTimersByTime(3600_000 + 100);
    });
    expect(
      (screen.getByRole("button", { name: "Sincronizar" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("consulta enviada e sem resposta: não mostra a reserva de 1 h como próxima consulta", () => {
    state.queries["captures:get"] = stream({
      operationState: "running",
      lastAttemptAt: NOW - 2_000,
      lastSuccessAt: NOW - 20_000,
      nextAllowedAt: NOW - 2_000 + 3600_000,
    });
    render(<Captures org={org} companyId={"company" as never} />);
    expect(screen.getByText("Consulta em andamento")).toBeTruthy();
    const sync = screen.getByRole("button", { name: "Sincronizar" });
    expect(document.getElementById(sync.getAttribute("aria-describedby")!)!.textContent).toMatch(
      /consulta à fonte está em andamento/,
    );
    expect(screen.queryByText(formatDateTimeSeconds(NOW - 2_000 + 3600_000))).toBeNull();
  });
});

describe("consulta CNPJ", () => {
  const lookup = (refreshAfter: number | null) => ({
    cnpj: "11222333000181",
    provider: "opencnpj",
    sourceUrl: "https://opencnpj.org/",
    status: "found",
    freshness: "fresh",
    data: null,
    sourceUpdatedAt: null,
    consultedAt: NOW - 60_000,
    lastAttemptAt: NOW - 60_000,
    expiresAt: refreshAfter,
    refreshAfter,
    version: 1,
  });
  const company = {
    id: "company",
    kind: "declared",
    cnpj: "11222333000181",
    capabilities: { manage: false },
  } as unknown as Parameters<typeof Registry>[0]["company"];

  it("espera a próxima consulta permitida para atualizar e diz o horário", async () => {
    state.queries["registry:get"] = lookup(NOW + 86_400_000);
    render(<Registry org={org} company={company} contextKey="test" />);
    const button = screen.getByRole("button", { name: "Atualizar consulta" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(
      document.getElementById(button.getAttribute("aria-describedby")!)!.textContent,
    ).toContain(formatDateTimeSeconds(NOW + 86_400_000));
    await act(async () => {
      vi.advanceTimersByTime(86_400_000 + 100);
    });
    expect(
      (screen.getByRole("button", { name: "Atualizar consulta" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it.each([
    ["gestor", true],
    ["operador", false],
  ])("plano fora da vigência ao atualizar: aviso pelo papel (%s)", async (_, asManager) => {
    state.queries["registry:get"] = lookup(null);
    state.mutate.mockRejectedValue(new ConvexError({ code: "PLAN_INACTIVE" }));
    render(<Registry org={asManager ? manager : org} company={company} contextKey="test" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Atualizar consulta" }));
    });
    expect(state.mutate).toHaveBeenCalledWith("registry:refresh", expect.anything());
    expectUsageNotice(screen.getByRole("alert"), asManager);
  });

  it.each([
    ["gestor", true],
    ["operador", false],
  ])("consulta pausada pela cota: motivo pelo papel (%s)", async (_, asManager) => {
    state.queries["registry:get"] = lookup(null);
    state.queries["operations:get"] = { id: "op", state: "paused", code: "QUOTA_EXCEEDED" };
    state.mutate.mockResolvedValue({ operationId: "op" });
    const view = render(
      <Registry org={asManager ? manager : org} company={company} contextKey="test" />,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Atualizar consulta" }));
    });
    expect(screen.getByText(/A consulta não foi concluída/)).toBeTruthy();
    expectUsageNotice(view.getByText(/Esta operação atingiu o limite do plano/), asManager);
  });
});
