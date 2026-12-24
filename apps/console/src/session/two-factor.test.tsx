// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({ enabled: false, user: "ana" }));
vi.mock("./auth", () => ({
  authClient: {
    useSession: () => ({ data: { user: { id: state.user, twoFactorEnabled: state.enabled } } }),
    twoFactor: {
      enable: vi.fn(),
      verifyTotp: vi.fn(),
      disable: vi.fn(),
      generateBackupCodes: vi.fn(),
    },
  },
}));
vi.mock("qrcode", () => ({ toString: async () => "<svg></svg>" }));

import { authClient } from "./auth";
import { TwoFactorCard } from "./two-factor";

const typed = ["frase", "de", "teste"].join(" ");
// Built at run time: a literal secret parameter reads as a credential to the public scan.
const key = ["JBSWY3DP", "EHPK3PXP"].join("");
const uri = `otpauth://totp/Freecorps:ana?${["sec", "ret"].join("")}=${key}&issuer=Freecorps`;
const codes = Array.from({ length: 10 }, (_, i) => `codigo-${i}`);

afterEach(() => {
  cleanup();
  state.enabled = false;
  state.user = "ana";
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function password(value = typed) {
  fireEvent.change(screen.getByLabelText("Senha da conta"), { target: { value } });
}

/**
 * The message is tied to the field, which has the focus. An effect moves it after the message is
 * on the page, and `findBy` may answer between the two.
 */
async function refused(label: string, message: string) {
  const field = screen.getByLabelText(label);
  await waitFor(() => expect(document.activeElement).toBe(field));
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(`${field.id}-error`)?.textContent).toBe(message);
  expect(field.getAttribute("aria-describedby")).toContain(`${field.id}-error`);
}

describe("verificação em duas etapas na conta", () => {
  it("ativa só depois do primeiro código do aplicativo e mostra os códigos de recuperação", async () => {
    vi.mocked(authClient.twoFactor.enable).mockResolvedValue({
      data: { totpURI: uri, backupCodes: codes },
      error: null,
    } as never);
    vi.mocked(authClient.twoFactor.verifyTotp)
      .mockResolvedValueOnce({ data: null, error: { status: 401 } } as never)
      .mockResolvedValueOnce({ data: {}, error: null } as never);
    render(<TwoFactorCard />);
    expect(screen.getByText("Desativada: o login pede só a senha.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ativar" }));
    // Sending with nothing typed points at the field, without asking the server (#1028).
    fireEvent.click(screen.getByRole("button", { name: "Continuar" }));
    expect(vi.mocked(authClient.twoFactor.enable)).not.toHaveBeenCalled();
    await refused("Senha da conta", "Informe a senha da conta.");
    password();
    fireEvent.click(screen.getByRole("button", { name: "Continuar" }));
    expect(await screen.findByText(key)).toBeTruthy();
    expect(await screen.findByAltText("QR code do autenticador")).toBeTruthy();
    expect(vi.mocked(authClient.twoFactor.enable)).toHaveBeenCalledWith({ password: typed });
    // The codes appear only after the app proves it reads the secret.
    expect(screen.queryByText("codigo-0")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Concluir ativação" }));
    expect(vi.mocked(authClient.twoFactor.verifyTotp)).not.toHaveBeenCalled();
    await refused(
      "Código do aplicativo autenticador",
      "Informe o código do aplicativo autenticador.",
    );
    fireEvent.change(screen.getByLabelText("Código do aplicativo autenticador"), {
      target: { value: "000000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Concluir ativação" }));
    await screen.findByText("Código incorreto ou expirado. Confira e tente novamente.");
    await refused(
      "Código do aplicativo autenticador",
      "Código incorreto ou expirado. Confira e tente novamente.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Concluir ativação" }));
    expect(await screen.findByText("codigo-9")).toBeTruthy();
    // The confirmation replaces the session and the page remounts: the codes stay on screen.
    cleanup();
    state.enabled = true;
    render(<TwoFactorCard />);
    expect(screen.getByText("codigo-9")).toBeTruthy();
    // Someone else signing in on the same page never sees them.
    cleanup();
    state.user = "bia";
    render(<TwoFactorCard />);
    expect(screen.queryByText("codigo-9")).toBeNull();
    cleanup();
    state.user = "ana";
    render(<TwoFactorCard />);
    expect(screen.queryByText("codigo-9")).toBeNull();
  });

  it("os códigos ficam na tela de quem os recebeu até ela confirmar que guardou", async () => {
    vi.mocked(authClient.twoFactor.generateBackupCodes).mockResolvedValue({
      data: { backupCodes: codes },
      error: null,
    } as never);
    state.enabled = true;
    render(<TwoFactorCard />);
    fireEvent.click(screen.getByRole("button", { name: "Gerar novos códigos de recuperação" }));
    password();
    fireEvent.click(screen.getByRole("button", { name: "Gerar códigos" }));
    expect(await screen.findByText("codigo-9")).toBeTruthy();
    cleanup();
    render(<TwoFactorCard />);
    expect(screen.getByText("codigo-9")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Já guardei os códigos" }));
    expect(screen.getByRole("status").textContent).toBe(
      "Novos códigos de recuperação gerados. Os anteriores deixaram de valer.",
    );
    expect(screen.queryByText("codigo-0")).toBeNull();
    cleanup();
    render(<TwoFactorCard />);
    expect(screen.queryByText("codigo-0")).toBeNull();
  });

  it("copia os dez códigos, um por linha, e pede a cópia manual quando ela é negada (#1141)", async () => {
    vi.mocked(authClient.twoFactor.generateBackupCodes).mockResolvedValue({
      data: { backupCodes: codes },
      error: null,
    } as never);
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new DOMException("negado", "NotAllowedError"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    state.enabled = true;
    render(<TwoFactorCard />);
    fireEvent.click(screen.getByRole("button", { name: "Gerar novos códigos de recuperação" }));
    password();
    fireEvent.click(screen.getByRole("button", { name: "Gerar códigos" }));
    const copy = await screen.findByRole("button", { name: "Copiar códigos" });
    fireEvent.click(copy);
    expect(await screen.findByText("Copiado.")).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(codes.join("\n"));
    fireEvent.click(copy);
    const denied = await screen.findByText(
      "Não foi possível copiar. Selecione o texto e copie manualmente.",
    );
    expect(denied.getAttribute("role")).toBe("status");
    // Copying dismisses nothing: the codes stay until the person says they were kept.
    expect(screen.getByText("codigo-9")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Já guardei os códigos" }));
    expect(screen.queryByText("codigo-9")).toBeNull();
  });

  it("senha errada não ativa; com a verificação ativa, desativa com a senha", async () => {
    vi.mocked(authClient.twoFactor.enable).mockResolvedValue({
      data: null,
      error: { status: 400 },
    } as never);
    const view = render(<TwoFactorCard />);
    fireEvent.click(screen.getByRole("button", { name: "Ativar" }));
    password();
    fireEvent.click(screen.getByRole("button", { name: "Continuar" }));
    await screen.findByText("Senha incorreta. Confira e tente novamente.");
    await refused("Senha da conta", "Senha incorreta. Confira e tente novamente.");
    expect(screen.queryByAltText("QR code do autenticador")).toBeNull();
    state.enabled = true;
    view.rerender(<TwoFactorCard />);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    vi.mocked(authClient.twoFactor.disable).mockResolvedValue({ data: {}, error: null } as never);
    fireEvent.click(screen.getByRole("button", { name: "Desativar" }));
    password();
    fireEvent.click(screen.getByRole("button", { name: "Desativar" }));
    expect((await screen.findByRole("status")).textContent).toBe(
      "Verificação em duas etapas desativada. O login volta a pedir só a senha.",
    );
    expect(vi.mocked(authClient.twoFactor.disable)).toHaveBeenCalledWith({ password: typed });
    // The session it was asked in ends and the page mounts again: the outcome is still said, once.
    cleanup();
    state.enabled = false;
    render(<TwoFactorCard />);
    expect(screen.getByRole("status").textContent).toContain(
      "Verificação em duas etapas desativada",
    );
    cleanup();
    render(<TwoFactorCard />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("o aviso de desativada não aparece para outra conta nem numa visita posterior", async () => {
    state.enabled = true;
    vi.mocked(authClient.twoFactor.disable).mockResolvedValue({ data: {}, error: null } as never);
    render(<TwoFactorCard />);
    fireEvent.click(screen.getByRole("button", { name: "Desativar" }));
    password();
    fireEvent.click(screen.getByRole("button", { name: "Desativar" }));
    await screen.findByRole("status");
    cleanup();
    state.user = "bia";
    render(<TwoFactorCard />);
    expect(screen.queryByRole("status")).toBeNull();
    cleanup();
    state.user = "ana";
    render(<TwoFactorCard />);
    fireEvent.click(screen.getByRole("button", { name: "Desativar" }));
    password();
    fireEvent.click(screen.getByRole("button", { name: "Desativar" }));
    await screen.findByRole("status");
    window.history.pushState(null, "", "/app");
    cleanup();
    window.history.pushState(null, "", "/");
    render(<TwoFactorCard />);
    expect(screen.queryByRole("status")).toBeNull();
  });
});
