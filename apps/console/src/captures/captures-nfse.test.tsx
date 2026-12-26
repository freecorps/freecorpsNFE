// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { NFSE_CAPTURE_TERMS_VERSION } from "../../../../platform/convex/lib/nfseCaptureTerms";
import { NfseCaptures } from "./captures";

// Relógio fixo (freecorps/no-wall-clock-in-tests).
vi.setSystemTime(new Date("2026-06-15T15:00:00Z"));
afterAll(() => vi.useRealTimers());

// The NFS-e capture card (ADR 0018): its own release in Produção, the test capture in the Sandbox.

const state = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  asked: [] as { name: string; args: unknown }[],
  mutate: vi.fn(),
  environment: "production" as "sandbox" | "production",
}));
vi.mock("../lib/product-environment", () => ({
  useProductEnvironment: () => ({
    environment: state.environment,
    offered: ["sandbox", "production"],
    choose: () => undefined,
  }),
}));
vi.mock("../session/recent-login", () => ({
  useRecentLogin: () => ({ guard: (run: () => unknown) => run(), dialog: null }),
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useLocation: () => "/app/equipe/companies/company",
  Link: (props: { children: React.ReactNode }) => <a href="#">{props.children}</a>,
}));
vi.mock("convex/react", () => ({
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args?: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(fn);
    // What the shell already reads is not the card's.
    if (name !== "deployment:current") state.asked.push({ name, args });
    return state.queries[name];
  },
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
    state.mutate(getFunctionName(fn), args),
}));
afterEach(() => {
  cleanup();
  state.queries = {};
  state.asked = [];
  state.mutate.mockReset();
  state.environment = "production";
});

type Org = Parameters<typeof NfseCaptures>[0]["org"];
const as = (role: string, operate = true, manage = false) =>
  ({
    id: "org",
    slug: "equipe",
    name: "Equipe",
    role,
    capabilities: { operateDocuments: operate, manageOrganization: manage },
  }) as unknown as Org;
const owner = as("owner", true, true);
const release = (fields: Record<string, unknown> = {}) => ({
  available: true,
  state: "none",
  blocked: false,
  releaseRecorded: fields.state === "released",
  minIntervalHours: 6,
  updatedAt: null,
  canManage: true,
  requirements: { declared: true, certificate: true },
  terms: NFSE_CAPTURE_TERMS_VERSION,
  acceptedTerms: null,
  ...fields,
});
const NOW = Date.now();
const stream = (fields: Record<string, unknown> = {}) => ({
  id: "stream",
  organizationId: "org",
  companyId: "company",
  projectId: "console",
  environment: "production",
  service: "nfse-distribution",
  state: "active",
  version: 5,
  checkpoint: "000000000000002",
  sourceCursor: null,
  sourceMaxNsu: null,
  nextAllowedAt: NOW + 3600_000,
  lastAttemptAt: NOW - 60_000,
  lastSuccessAt: NOW - 60_000,
  code: "NO_DOCUMENTS",
  received: 2,
  operationId: "op",
  operationState: "retry_wait",
  certificateState: "active",
  certificateExpiresAt: NOW + 30 * 86_400_000,
  origin: { kind: "console", integration: null },
  gap: { lost: null, recovering: null, accepted: [] },
  termsDeadline: null,
  ...fields,
});
const card = (org = owner, archived = false) => (
  <NfseCaptures org={org} companyId={"company" as never} archived={archived} />
);
const show = (org = owner, archived = false) => render(card(org, archived));
const button = (name: string) => screen.queryByRole("button", { name });

describe("captura de NFS-e em Produção", () => {
  it("carregando, mostra o esqueleto e não pede o stream antes da liberação", () => {
    show();
    expect(screen.getByText("Carregando captura de NFS-e…")).toBeTruthy();
    expect(state.asked.map((query) => query.name)).toEqual(["nfseCaptureRelease:status"]);
  });

  it("sem oferta no ambiente, diz que não está disponível e não oferece ativar", () => {
    state.queries["nfseCaptureRelease:status"] = release({ available: false });
    show();
    expect(screen.getByText(/ainda não está disponível em Produção/)).toBeTruthy();
    expect(button("Ativar captura de NFS-e")).toBeNull();
  });

  it("o proprietário lê os termos, aceita e ativa; sem o aceite nada é enviado", async () => {
    state.queries["nfseCaptureRelease:status"] = release();
    state.mutate.mockResolvedValue({ version: 1 });
    show();
    expect(
      screen.getByText(/o município pode ainda não ter compartilhado a nota com o ADN/),
    ).toBeTruthy();
    // Unlike the NF-e capture, no key is revoked, and nothing says so.
    expect(document.body.textContent).not.toContain("revogadas");
    fireEvent.click(button("Ativar captura de NFS-e")!);
    expect(state.mutate).not.toHaveBeenCalled();
    expect(
      screen.getByText("Marque o aceite dos termos para ativar a captura de NFS-e."),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Intervalo mínimo entre consultas"), {
      target: { value: "12" },
    });
    fireEvent.click(screen.getByLabelText("Li e aceito os termos da captura de NFS-e"));
    await act(async () => {
      fireEvent.click(button("Ativar captura de NFS-e")!);
    });
    expect(state.mutate).toHaveBeenCalledWith("nfseCaptureRelease:enable", {
      organizationId: "org",
      companyId: "company",
      minIntervalHours: 12,
      terms: NFSE_CAPTURE_TERMS_VERSION,
    });
  });

  it("a recusa do servidor aparece junto do botão", async () => {
    state.queries["nfseCaptureRelease:status"] = release();
    state.mutate.mockRejectedValue(new ConvexError({ code: "NFSE_CAPTURE_RELEASE_BLOCKED" }));
    show();
    fireEvent.click(screen.getByLabelText("Li e aceito os termos da captura de NFS-e"));
    await act(async () => {
      fireEvent.click(button("Ativar captura de NFS-e")!);
    });
    expect(screen.getByText(/A Freecorps suspendeu a captura de NFS-e desta empresa/)).toBeTruthy();
    // The role changed with the page open: the code both releases share names this capture (#1133).
    state.mutate.mockRejectedValue(new ConvexError({ code: "SCOPE_DENIED" }));
    await act(async () => {
      fireEvent.click(button("Ativar captura de NFS-e")!);
    });
    expect(
      screen.getByText(
        "Somente Proprietário ou Administrador ativa ou desativa a captura de NFS-e.",
      ),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("muda a captura de NF-e");
  });

  it("uma página sem o texto da versão pedida não deixa aceitar", () => {
    state.queries["nfseCaptureRelease:status"] = release({ terms: "captura-nfse-2099-01-01" });
    show();
    expect(screen.getByText(/não tem o texto da versão captura-nfse-2099-01-01/)).toBeTruthy();
    expect((button("Ativar captura de NFS-e") as HTMLButtonElement).disabled).toBe(true);
  });

  it.each(["operator", "viewer"])("%s vê a situação sem ativar", (role) => {
    state.queries["nfseCaptureRelease:status"] = release({ canManage: false });
    show(as(role));
    expect(
      screen.getByText(
        "Somente Proprietário ou Administrador ativa ou desativa a captura de NFS-e.",
      ),
    ).toBeTruthy();
    expect(button("Ativar captura de NFS-e")).toBeNull();
  });

  it("o desenvolvedor não vê o cartão nem consulta nada", () => {
    const { container } = show(as("developer", false));
    expect(container.textContent).toBe("");
    expect(state.asked).toEqual([]);
  });

  it("ativada, o operador inicia o stream de NFS-e e não desativa", async () => {
    state.queries["nfseCaptureRelease:status"] = release({ state: "released", canManage: false });
    state.queries["captures:get"] = null;
    state.mutate.mockResolvedValue({});
    show(as("operator"));
    expect(button("Desativar captura de NFS-e")).toBeNull();
    expect(document.body.textContent).not.toContain("Receita");
    await act(async () => {
      fireEvent.click(button("Iniciar captura de NFS-e")!);
    });
    expect(state.mutate).toHaveBeenCalledWith("captures:activate", {
      organizationId: "org",
      companyId: "company",
      environment: "production",
      service: "nfse-distribution",
    });
  });

  it("com dados, mostra a fila em dia e os termos aceitos, e desativa com confirmação", async () => {
    state.queries["nfseCaptureRelease:status"] = release({
      state: "released",
      acceptedTerms: {
        version: NFSE_CAPTURE_TERMS_VERSION,
        acceptedAt: NOW,
        acceptedBy: "Ana",
      },
    });
    state.queries["captures:get"] = stream();
    state.queries["captures:history"] = [];
    state.mutate.mockResolvedValue({ version: 2 });
    show();
    const text = document.body.textContent!;
    expect(text).toContain("Em dia");
    expect(text).toContain("aceitos por Ana");
    expect(text).toContain("Cada consulta enviada ao Ambiente Nacional da NFS-e conta");
    // The NF-e's alone: recovery by key, transfer, the Receita.
    expect(text).not.toMatch(/Receita|pela chave|Transferir/);
    fireEvent.click(button("Desativar captura de NFS-e")!);
    const dialog = screen.getByRole("alertdialog", { name: "Desativar a captura de NFS-e?" });
    vi.spyOn(Date, "now").mockReturnValue(NOW + 1000);
    await act(async () => {
      fireEvent.click(
        [...dialog.querySelectorAll("button")].find(
          (b) => b.textContent === "Desativar captura de NFS-e",
        )!,
      );
    });
    vi.restoreAllMocks();
    expect(state.mutate).toHaveBeenCalledWith("nfseCaptureRelease:disable", {
      organizationId: "org",
      companyId: "company",
    });
  });

  it("a confirmação não reabre sozinha quando a empresa ativa de novo", async () => {
    state.queries["nfseCaptureRelease:status"] = release({ state: "released" });
    state.queries["captures:get"] = null;
    const view = show();
    // Convex applies the new status before the mutation resolves: the dialog leaves first.
    let answer: (result: { version: number }) => void = () => {};
    state.mutate.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    fireEvent.click(button("Desativar captura de NFS-e")!);
    const dialog = screen.getByRole("alertdialog");
    vi.spyOn(Date, "now").mockReturnValue(NOW + 1000);
    await act(async () => {
      fireEvent.click(
        [...dialog.querySelectorAll("button")].find(
          (b) => b.textContent === "Desativar captura de NFS-e",
        )!,
      );
    });
    vi.restoreAllMocks();
    state.queries["nfseCaptureRelease:status"] = release({ state: "withdrawn" });
    view.rerender(card());
    await act(async () => answer({ version: 2 }));
    state.queries["nfseCaptureRelease:status"] = release({ state: "released" });
    view.rerender(card());
    expect(button("Desativar captura de NFS-e")).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("no corte geral, o gestor desativa a liberação gravada; os demais só veem (#1132)", async () => {
    const cut = { available: false, state: "withdrawn", releaseRecorded: true };
    state.queries["nfseCaptureRelease:status"] = release(cut);
    state.queries["captures:get"] = null;
    state.mutate.mockResolvedValue({ version: 2 });
    const view = show();
    expect(screen.getByText("Captura de NFS-e interrompida neste site")).toBeTruthy();
    expect(screen.getByText(/volta a valer quando a interrupção terminar/)).toBeTruthy();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    fireEvent.click(button("Desativar captura de NFS-e")!);
    const dialog = screen.getByRole("alertdialog");
    vi.spyOn(Date, "now").mockReturnValue(NOW + 1000);
    await act(async () => {
      fireEvent.click(
        [...dialog.querySelectorAll("button")].find(
          (b) => b.textContent === "Desativar captura de NFS-e",
        )!,
      );
    });
    vi.restoreAllMocks();
    expect(state.mutate.mock.calls).toEqual([
      ["nfseCaptureRelease:disable", { organizationId: "org", companyId: "company" }],
    ]);
    state.queries["nfseCaptureRelease:status"] = release({ ...cut, releaseRecorded: false });
    view.rerender(card());
    expect(screen.getByText(/está desativada e não volta sozinha/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    state.queries["nfseCaptureRelease:status"] = release({ ...cut, canManage: false });
    show(as("operator"));
    expect(
      screen.getByText("Somente Proprietário ou Administrador desativa a captura de NFS-e."),
    ).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    // The block of this company alone is another notice, without the withdrawal.
    state.queries["nfseCaptureRelease:status"] = release({
      ...cut,
      releaseRecorded: false,
      blocked: true,
    });
    show();
    expect(screen.getByText("Captura de NFS-e suspensa pela Freecorps")).toBeTruthy();
    expect(screen.queryByText(/interrompida/)).toBeNull();
  });

  it("em atenção por salto na fila, explica e não promete recuperar sozinha", () => {
    state.queries["nfseCaptureRelease:status"] = release({ state: "released" });
    state.queries["captures:get"] = stream({ state: "attention", code: "NSU_GAP" });
    state.queries["captures:history"] = [];
    show();
    expect(screen.getByText(/A captura parou antes da falta, sem pulá-la/)).toBeTruthy();
    expect(screen.getByText("A fonte ainda não disse que a fila acabou.")).toBeTruthy();
  });

  it("desativada, conserva a leitura sem comandos e recolhe a reativação", () => {
    state.queries["nfseCaptureRelease:status"] = release({ state: "withdrawn" });
    state.queries["captures:get"] = stream({ state: "paused", code: "CAPTURE_RELEASE_WITHDRAWN" });
    state.queries["captures:history"] = [];
    show();
    expect(screen.getByText("Captura de NFS-e desativada")).toBeTruthy();
    expect(screen.getByText("Ativar de novo a captura de NFS-e")).toBeTruthy();
    expect(button("Retomar captura")).toBeNull();
    expect(button("Sincronizar")).toBeNull();
  });

  it("empresa arquivada desativa, mas não ativa", () => {
    state.queries["nfseCaptureRelease:status"] = release();
    show(owner, true);
    expect(screen.getByText("Uma empresa arquivada não ativa a captura de NFS-e.")).toBeTruthy();
    expect(button("Ativar captura de NFS-e")).toBeNull();
    cleanup();
    state.queries["nfseCaptureRelease:status"] = release({ state: "released" });
    state.queries["captures:get"] = null;
    show(owner, true);
    expect(button("Desativar captura de NFS-e")).toBeTruthy();
  });
});

describe("captura de NFS-e no Sandbox", () => {
  it("ativa a captura de teste sem pedir a liberação de Produção", async () => {
    state.environment = "sandbox";
    state.queries["captures:get"] = null;
    state.mutate.mockResolvedValue({});
    show();
    expect(state.asked.map((query) => query.name)).toEqual(["captures:get"]);
    await act(async () => {
      fireEvent.click(button("Ativar captura de NFS-e no sandbox")!);
    });
    expect(state.mutate).toHaveBeenCalledWith(
      "captures:activate",
      expect.objectContaining({ environment: "sandbox", service: "nfse-distribution" }),
    );
  });
});
