import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render, type Rendered } from "../../test/render";
import { FocusKeeper } from "../lib/focus-keeper";
import { Login } from "./login";

// O foco no login com senha errada (#657), no Chromium: os campos ficam desabilitados enquanto o
// pedido vai, e o navegador de verdade tira deles o foco.

const signIn = vi.hoisted(() => ({
  answer: null as null | ((value: unknown) => void),
}));
/** The transport checking the session again, which puts a wait in the place of the form. */
const session = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    loading: false,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    check(loading: boolean) {
      this.loading = loading;
      for (const listener of listeners) listener();
    },
  };
});
const secondFactor = vi.hoisted(() => ({ totp: vi.fn(), backup: vi.fn() }));
vi.mock("./auth", () => ({
  authClient: {
    signIn: {
      email: () =>
        new Promise((resolve) => {
          signIn.answer = resolve;
        }),
    },
    twoFactor: { verifyTotp: secondFactor.totp, verifyBackupCode: secondFactor.backup },
  },
}));
vi.mock("convex/react", async (original) => ({
  ...(await original<typeof import("convex/react")>()),
  useConvexAuth: () => ({
    isAuthenticated: false,
    isLoading: useSyncExternalStore(session.subscribe, () => session.loading),
  }),
}));

function server() {
  const convex = new FakeConvex();
  convex.answer(api.account.capabilities, {
    registration: true,
    emailRecovery: true,
    invitationEmail: true,
    emailChange: true,
  });
  convex.answer(api.deployment.current, { environment: "sandbox" });
  return convex;
}

describe("login com senha errada (#657)", () => {
  it("devolve o foco ao campo da senha quando a recusa chega", async () => {
    await using screen = await render(
      <>
        <Login />
        <FocusKeeper />
      </>,
      { convex: server() },
    );
    await screen.getByLabelText("E-mail").fill("ana@exemplo.invalid");
    const password = screen.getByLabelText("Senha", { exact: true });
    await password.fill("senha-errada-123");
    await userEvent.keyboard("{Enter}");
    // While the request is out, the field is disabled and the browser takes the focus from it.
    await expect.element(password).toBeDisabled();
    await expect.poll(() => document.activeElement).toBe(document.body);
    signIn.answer?.({ data: null, error: { status: 401, code: "INVALID_EMAIL_OR_PASSWORD" } });
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Não foi possível entrar. Confira seu e-mail e senha.");
    await expect.poll(() => document.activeElement).toBe(password.element());
  });

  it("não puxa o foco de volta quando a pessoa clicou em outro lugar enquanto esperava", async () => {
    await using screen = await render(
      <>
        <Login />
        <FocusKeeper />
      </>,
      { convex: server() },
    );
    await screen.getByLabelText("E-mail").fill("ana@exemplo.invalid");
    await screen.getByLabelText("Senha", { exact: true }).fill("senha-errada-123");
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByLabelText("Senha", { exact: true })).toBeDisabled();
    await screen.getByRole("heading", { level: 1 }).click();
    signIn.answer?.({ data: null, error: { status: 401, code: "INVALID_EMAIL_OR_PASSWORD" } });
    await expect.element(screen.getByRole("alert")).toBeVisible();
    expect(document.activeElement).toBe(document.body);
  });
});

describe("segunda etapa do login (#1138)", () => {
  const login = (
    <>
      <Login />
      <FocusKeeper />
    </>
  );
  /** Da senha à etapa do código, só com o teclado. */
  async function codeStep(screen: Rendered) {
    await screen.getByLabelText("E-mail").fill("ana@exemplo.invalid");
    await screen.getByLabelText("Senha", { exact: true }).fill("senha-certa-123");
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByLabelText("Senha", { exact: true })).toBeDisabled();
    session.check(true);
    await expect.poll(() => document.getElementById("password")).toBeNull();
    signIn.answer?.({ data: { twoFactorRedirect: true }, error: null });
    // The step changes while the wait is drawn, and the field comes only after it.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    session.check(false);
    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toHaveTextContent("Confirme que é você");
  }

  it("leva o foco ao código e mostra nele o que falta e o que foi recusado", async () => {
    await using screen = await render(login, { convex: server() });
    await codeStep(screen);
    const code = screen.getByLabelText("Código do aplicativo autenticador");
    await expect.element(code).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(code).toHaveAttribute("aria-invalid", "true");
    await expect
      .element(code)
      .toHaveAccessibleDescription(/Informe o código do aplicativo autenticador\./);
    expect(secondFactor.totp).not.toHaveBeenCalled();

    secondFactor.totp.mockResolvedValueOnce({ data: null, error: { status: 401 } });
    await userEvent.keyboard("000000{Enter}");
    await expect
      .element(code)
      .toHaveAccessibleDescription(/Código incorreto ou expirado\. Confira e tente novamente\./);
    await expect.element(code).toHaveFocus();
    // Typing again forgets the refusal.
    await userEvent.keyboard("1");
    await expect.element(code).not.toHaveAttribute("aria-invalid");

    // The limit is not about the code: it stays in the general notice.
    secondFactor.totp.mockResolvedValueOnce({ data: null, error: { status: 429 } });
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent(
        "Muitas tentativas. A verificação fica bloqueada por alguns minutos; aguarde e tente novamente.",
      );
    await expect.element(code).not.toHaveAttribute("aria-invalid");
  });

  it("o código de recuperação recebe o foco, sem herdar a recusa do outro", async () => {
    await using screen = await render(login, { convex: server() });
    await codeStep(screen);
    await userEvent.keyboard("{Enter}");
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
    const backup = screen.getByLabelText("Código de recuperação");
    await expect.element(backup).toHaveFocus();
    await expect.element(backup).not.toHaveAttribute("aria-invalid");
    await userEvent.keyboard("{Enter}");
    await expect.element(backup).toHaveAccessibleDescription(/Informe um código de recuperação\./);
    secondFactor.backup.mockResolvedValueOnce({ data: null, error: { status: 401 } });
    await userEvent.keyboard("errado{Enter}");
    await expect.element(backup).toHaveAccessibleDescription(/Código incorreto ou expirado\./);
    await expect.element(backup).toHaveFocus();
  });

  it("não puxa o foco de quem passou ao tema enquanto esperava", async () => {
    await using screen = await render(login, { convex: server() });
    await screen.getByLabelText("E-mail").fill("ana@exemplo.invalid");
    await screen.getByLabelText("Senha", { exact: true }).fill("senha-certa-123");
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByLabelText("Senha", { exact: true })).toBeDisabled();
    const theme = screen.getByRole("button", { name: /Tema/ });
    (theme.element() as HTMLElement).focus();
    signIn.answer?.({ data: { twoFactorRedirect: true }, error: null });
    await expect.element(screen.getByLabelText("Código do aplicativo autenticador")).toBeVisible();
    await expect.element(theme).toHaveFocus();
  });

  it("Voltar abre o formulário de senha sem enviá-lo", async () => {
    await using screen = await render(login, { convex: server() });
    await codeStep(screen);
    await userEvent.tab();
    await userEvent.tab();
    await userEvent.tab();
    await expect.element(screen.getByRole("button", { name: "Voltar" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByLabelText("E-mail")).toHaveFocus();
    // The click on "Voltar" used to land on the submit button that took its place.
    await expect
      .element(screen.getByLabelText("Senha", { exact: true }))
      .not.toHaveAttribute("aria-invalid");
  });
});
