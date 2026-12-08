// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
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
  updatedAt: null,
  canManage: true,
  requirements: { declared: true, certificate: true, profile: true },
  terms: ISSUANCE_TERMS_VERSION,
  acceptedTerms: null,
};
const show = (status: Partial<IssuanceReleaseStatus> = {}) =>
  render(<IssuanceRelease {...ids} status={{ ...base, ...status }} />).container;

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
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("Li e aceito os termos da emissão fiscal"));
    expect((button as HTMLButtonElement).disabled).toBe(false);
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

  it("sem o texto da versão pedida, não deixa aceitar", () => {
    show({ terms: "emissao-fiscal-2099-01-01" });
    expect(document.body.textContent).toContain("Esta página não tem o texto da versão");
    expect(
      (screen.getByLabelText("Li e aceito os termos da emissão fiscal") as HTMLInputElement)
        .disabled,
    ).toBe(true);
  });

  it("diz o que falta antes de oferecer a ativação", () => {
    const view = show({ requirements: { declared: true, certificate: false, profile: false } });
    expect(view.textContent).toContain("o certificado A1 da própria empresa");
    expect(view.textContent).toContain("o perfil de emissão NFS-e da empresa");
    expect(screen.queryByRole("button", { name: "Ativar emissão real" })).toBeNull();
  });

  it("quem não é gestor só lê o estado", () => {
    const view = show({ canManage: false });
    expect(view.textContent).toContain("Somente Proprietário ou Administrador");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("ativa: desde quando, quem aceitou os termos e Desativar, com confirmação", () => {
    const view = show({
      state: "released",
      updatedAt: Date.UTC(2026, 11, 6, 15),
      acceptedTerms: {
        version: ISSUANCE_TERMS_VERSION,
        acceptedAt: Date.UTC(2026, 11, 6, 15),
        acceptedBy: "Ana Sintética",
      },
    });
    expect(view.textContent).toMatch(/^Emissão real ativa desde /);
    expect(view.textContent).toContain("Termos de 06/12/2026 aceitos por Ana Sintética");
    fireEvent.click(screen.getByRole("button", { name: "Desativar" }));
    expect(screen.getByRole("alertdialog").textContent).toContain("Desativar a emissão real?");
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
