// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import {
  ISSUANCE_TERMS_ARCHIVE,
  ISSUANCE_TERMS_VERSION,
} from "../../../../platform/convex/lib/issuanceTerms";
import { IssuanceRelease, issuanceTerms, type IssuanceReleaseStatus } from "./issuance-release";

/**
 * The release of the real NFS-e issuance in the console (ADR 0013): the owner or admin reads the
 * terms and the fiscal-validity warning, accepts and turns it on; the other roles only read the
 * state. Mutations are replaced; nothing reaches a tax authority.
 */
const state = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock("convex/react", () => ({
  useQuery: () => undefined,
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
    state.mutate(getFunctionName(fn), args),
}));
function repository(dir = process.cwd()): string {
  if (existsSync(join(dir, "docs/termos/arquivo"))) return dir;
  if (dirname(dir) === dir) throw new Error("docs/termos/arquivo não encontrado");
  return repository(dirname(dir));
}
const archive = join(repository(), "docs/termos/arquivo");
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, params }: { children: React.ReactNode; params: Record<string, string> }) => (
    <a href={`/${params.organizationSlug}/${params.developerSection}/${params.projectId}`}>
      {children}
    </a>
  ),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const ids = {
  organizationId: "org" as Id<"organizations">,
  companyId: "company" as Id<"companies">,
};
const base: IssuanceReleaseStatus = {
  available: true,
  state: "none",
  blocked: false,
  releaseRecorded: false,
  updatedAt: null,
  canManage: true,
  requirements: { declared: true, certificate: true, profile: true },
  terms: ISSUANCE_TERMS_VERSION,
  acceptedTerms: null,
  stripe: { on: 0, awaiting: 0, projects: [] },
};
const show = (status: Partial<IssuanceReleaseStatus> = {}) =>
  render(<IssuanceRelease {...ids} organizationSlug="equipe" status={{ ...base, ...status }} />)
    .container;

describe("termos da emissão fiscal arquivados", () => {
  it("cada arquivo tem a versão e o SHA-256 que o servidor registra, e o console mostra os bytes", () => {
    const files = readdirSync(archive)
      .filter((name) => name.startsWith("emissao-fiscal-") && name.endsWith(".md"))
      .map((name) => name.slice(0, -3));
    expect(files.sort()).toEqual(Object.keys(ISSUANCE_TERMS_ARCHIVE).sort());
    for (const version of files) {
      const data = readFileSync(join(archive, `${version}.md`));
      expect(createHash("sha256").update(data).digest("hex"), version).toBe(
        ISSUANCE_TERMS_ARCHIVE[version]?.sha256,
      );
      expect(issuanceTerms[version]).toBe(data.toString("utf8"));
    }
  });
});

describe("liberação da emissão real", () => {
  it("o gestor lê o aviso e os termos, e só ativa depois de aceitar", async () => {
    state.mutate.mockResolvedValue({ version: 1, revokedKeys: 0 });
    const view = show();
    expect(view.textContent).toContain("Notas com validade fiscal");
    expect(view.textContent).toContain("assine com o certificado A1 da empresa");
    const button = screen.getByRole("button", { name: "Ativar emissão real" });
    const accept = screen.getByRole("checkbox", {
      name: "Li e aceito os termos da emissão fiscal",
      description: "",
    });
    // Without the acceptance, the submit points at the box and asks nothing of the server (#1028).
    fireEvent.click(button);
    expect(state.mutate).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(accept);
    expect(
      screen.getByRole("checkbox", {
        description: "Marque o aceite dos termos para ativar a emissão real.",
      }),
    ).toBe(accept);
    fireEvent.click(accept);
    expect(accept.getAttribute("aria-invalid")).toBeNull();
    await act(async () => {
      fireEvent.submit(button.closest("form")!);
    });
    expect(state.mutate).toHaveBeenCalledWith("issuanceFiscal:enable", {
      ...ids,
      terms: ISSUANCE_TERMS_VERSION,
    });
  });

  it("uma recusa do servidor aparece em palavras, sem código", async () => {
    state.mutate.mockRejectedValue(
      new ConvexError({ code: "ISSUANCE_RELEASE_CERTIFICATE_REQUIRED" }),
    );
    show();
    fireEvent.click(screen.getByLabelText("Li e aceito os termos da emissão fiscal"));
    await act(async () => {
      fireEvent.submit(
        screen.getByRole("button", { name: "Ativar emissão real" }).closest("form")!,
      );
    });
    expect(document.body.textContent).toContain("Envie e ative o certificado A1");
    expect(document.body.textContent).not.toContain("ISSUANCE_RELEASE");
  });

  it("termos que o servidor não aceita mais: a recusa aparece na caixa do aceite", async () => {
    state.mutate.mockRejectedValue(new ConvexError({ code: "ISSUANCE_RELEASE_TERMS_REQUIRED" }));
    show();
    const box = screen.getByLabelText("Li e aceito os termos da emissão fiscal");
    fireEvent.click(box);
    await act(async () => {
      fireEvent.submit(box.closest("form")!);
    });
    expect(document.getElementById(`${box.id}-error`)?.textContent).toMatch(/mudaram/);
    expect(screen.getAllByText(/Os termos da emissão fiscal mudaram/)).toHaveLength(1);
    expect(document.activeElement).toBe(box);
  });

  it("sem o texto da versão pedida, não deixa aceitar", () => {
    show({ terms: "emissao-fiscal-2099-01-01" });
    expect(document.body.textContent).toContain("Esta página não tem o texto da versão");
    expect(
      (screen.getByLabelText("Li e aceito os termos da emissão fiscal") as HTMLInputElement)
        .disabled,
    ).toBe(true);
    const button = screen.getByRole("button", {
      name: "Ativar emissão real",
      description: /Recarregue a página para ler os termos/,
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.submit(button.closest("form")!);
    expect(state.mutate).not.toHaveBeenCalled();
  });

  it("bloqueio da Freecorps, corte geral e site sem a emissão real dizem o que continua", () => {
    expect(show({ state: "cut", blocked: true }).textContent).toContain(
      "Emissão real suspensa pela Freecorps",
    );
    cleanup();
    expect(show({ state: "cut" }).textContent).toContain("Emissão real interrompida");
    cleanup();
    expect(show({ available: false }).textContent).toContain("Emissão real indisponível");
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("corte geral (#1132)", () => {
  it("com a liberação gravada, o gestor desativa, e só isso", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let answer: (result: { version: number }) => void = () => {};
    state.mutate.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const cut = { ...base, available: false, state: "cut" } as const;
    const { rerender } = render(
      <IssuanceRelease
        {...ids}
        organizationSlug="equipe"
        status={{ ...cut, releaseRecorded: true }}
      />,
    );
    expect(screen.getByText("Emissão real interrompida neste site")).toBeTruthy();
    expect(screen.getByText(/volta a valer quando a interrupção terminar/)).toBeTruthy();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Desativar emissão real" }));
    // The general cut stops the cancellation too: the confirmation must not promise it now.
    expect(screen.getByRole("alertdialog").textContent).toContain(
      "a emissão real não volta; o cancelamento de notas, sim",
    );
    vi.setSystemTime(Date.now() + 1000);
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole("alertdialog")).getByRole("button", {
          name: "Desativar emissão real",
        }),
      );
    });
    vi.useRealTimers();
    expect(state.mutate.mock.calls).toEqual([["issuanceFiscal:disable", ids]]);
    // Convex applies the new status before the mutation resolves: the dialog leaves first.
    rerender(<IssuanceRelease {...ids} organizationSlug="equipe" status={cut} />);
    await act(async () => answer({ version: 2 }));
    expect(screen.getByText(/está desativada e não volta sozinha/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    // Turned on again after the cut: the confirmation of the withdrawal does not come back.
    rerender(
      <IssuanceRelease
        {...ids}
        organizationSlug="equipe"
        status={{ ...base, state: "released", releaseRecorded: true }}
      />,
    );
    expect(screen.getByRole("button", { name: "Desativar" })).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("os demais papéis só veem; a empresa bloqueada não oferece a retirada", () => {
    show({ available: false, state: "cut", releaseRecorded: true, canManage: false });
    expect(
      screen.getByText("Somente Proprietário ou Administrador desativa a emissão real."),
    ).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    show({ available: false, state: "cut", blocked: true });
    expect(screen.queryByText(/interrompida/)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("empresa arquivada (#1040)", () => {
  const archived = (status: Partial<IssuanceReleaseStatus>) =>
    render(
      <IssuanceRelease
        {...ids}
        organizationSlug="equipe"
        status={{ ...base, ...status }}
        archived
      />,
    ).container;

  it("não oferece ativar a emissão real, nem depois de retirada", () => {
    for (const status of [{ state: "none" }, { state: "withdrawn" }] as const) {
      archived(status);
      expect(screen.queryByRole("button", { name: /Ativar/ })).toBeNull();
      expect(screen.queryByRole("checkbox")).toBeNull();
      cleanup();
    }
  });

  it("a que ficou liberada continua com a retirada", () => {
    archived({
      state: "released",
      updatedAt: 1,
      acceptedTerms: { version: ISSUANCE_TERMS_VERSION, acceptedAt: 1, acceptedBy: null },
    });
    expect(screen.getByRole("button", { name: /Retirar|Desativar/ })).toBeTruthy();
  });
});

describe("conexões Stripe na ativação da emissão real (#1355)", () => {
  const projects = [{ id: "p1", name: "Loja" }] as IssuanceReleaseStatus["stripe"]["projects"];
  const link = () => screen.queryByRole("link", { name: "Stripe em Loja" })?.getAttribute("href");

  it("antes de ativar, avisa que as ligadas não voltam a emitir sozinhas", () => {
    show({ state: "withdrawn", stripe: { on: 2, awaiting: 0, projects } });
    expect(document.body.textContent).toMatch(/2 conexões Stripe de Produção estão ligadas/);
    expect(link()).toBe("/equipe/stripe/p1");
    cleanup();
    show({ state: "withdrawn" });
    expect(document.body.textContent).not.toContain("Stripe");
  });

  it("ativa, diz quantas esperam; quem não confirma lê a quem cabe, sem atalho", () => {
    show({ state: "released", stripe: { on: 2, awaiting: 1, projects } });
    expect(document.body.textContent).toMatch(/1 conexão não emite até um\s+Proprietário/);
    expect(link()).toBe("/equipe/stripe/p1");
    cleanup();
    show({
      state: "released",
      canManage: false,
      stripe: { on: 2, awaiting: 1, projects: [] },
    });
    expect(document.body.textContent).toMatch(/até um\s+Proprietário ou Administrador confirmar/);
    expect(document.body.textContent).not.toContain("Confira e salve");
    cleanup();
    show({ state: "released", stripe: { on: 2, awaiting: 0, projects } });
    expect(document.body.textContent).not.toContain("Stripe");
  });
});
