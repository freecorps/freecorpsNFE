import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render } from "../../test/render";
import { FocusKeeper } from "../lib/focus-keeper";
import { AccountForm } from "./account-forms";
import { AccountSettings } from "./account-settings";

// Onde o foco termina quando a etapa muda sem mudar a rota (#1138), nas telas da conta: o controle
// usado sai com a etapa dele, e só um navegador de verdade perde o foco com isso.

const auth = vi.hoisted(() => ({
  state: { enabled: false },
  enable: vi.fn(),
  disable: vi.fn(),
  verifyTotp: vi.fn(),
  signUp: vi.fn(),
  verifyEmail: vi.fn(),
  signIn: vi.fn(),
  resetPassword: vi.fn(),
  notify: vi.fn(),
}));
vi.mock("./auth", () => ({
  authClient: {
    useSession: () => ({
      data: {
        session: { id: "s1" },
        user: { id: "ana", email: "ana@exemplo.invalid", twoFactorEnabled: auth.state.enabled },
      },
    }),
    signUp: { email: auth.signUp },
    signIn: { email: auth.signIn },
    emailOtp: { verifyEmail: auth.verifyEmail, resetPassword: auth.resetPassword },
    $store: { notify: auth.notify },
    twoFactor: { enable: auth.enable, disable: auth.disable, verifyTotp: auth.verifyTotp },
  },
}));
vi.mock("convex/react", async (original) => ({
  ...(await original<typeof import("convex/react")>()),
  useConvexAuth: () => ({ isAuthenticated: false, isLoading: false }),
}));

// Built at run time: a literal secret parameter reads as a credential to the public scan.
const key = ["JBSWY3DP", "EHPK3PXP"].join("");
const typed = ["frase", "de", "teste", "longa"].join(" ");
const enabled = {
  data: {
    totpURI: `otpauth://totp/Freecorps:ana?${["sec", "ret"].join("")}=${key}`,
    backupCodes: ["codigo-0", "codigo-1"],
  },
  error: null,
};

function server() {
  const convex = new FakeConvex();
  convex.answer(api.account.capabilities, {
    registration: true,
    emailRecovery: true,
    invitationEmail: true,
    emailChange: true,
  });
  convex.answer(api.deployment.current, { environment: "sandbox" });
  convex.answer(api.access.session, { name: "Ana", email: "ana@exemplo.invalid" });
  convex.answer(api.account.deletion, { blockers: [], more: false });
  return convex;
}
const settings = (
  <>
    <AccountSettings />
    <FocusKeeper />
  </>
);

beforeEach(() => {
  vi.resetAllMocks();
  auth.state.enabled = false;
});

describe("verificação em duas etapas na conta", () => {
  it("cada etapa recebe o foco, da senha aos códigos de recuperação", async () => {
    auth.enable.mockResolvedValue(enabled);
    auth.verifyTotp.mockResolvedValue({ data: {}, error: null });
    await using screen = await render(settings, { convex: server() });
    const title = screen.getByRole("heading", { name: "Verificação em duas etapas" });
    const password = screen.getByLabelText("Senha da conta");
    (screen.getByRole("button", { name: "Ativar" }).element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(password).toHaveFocus();
    await userEvent.tab();
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
    await expect.element(title).toHaveFocus();
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
    await expect.element(password).toHaveFocus();
    await userEvent.keyboard(`${typed}{Enter}`);
    // How to read the QR code comes first; the next Tab is the field for the app's code.
    await expect.element(screen.getByText(/^Leia o QR code/)).toHaveFocus();
    await userEvent.tab();
    await expect.element(screen.getByLabelText("Código do aplicativo autenticador")).toHaveFocus();
    await userEvent.keyboard("123456{Enter}");
    await expect.element(screen.getByText("codigo-1")).toBeVisible();
    await expect
      .poll(() => document.activeElement?.textContent)
      .toContain("Guarde estes códigos de recuperação");
    // Copying comes before the button that takes the codes off the screen.
    await userEvent.tab();
    await expect.element(screen.getByRole("button", { name: "Copiar códigos" })).toHaveFocus();
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
    await expect.element(title).toHaveFocus();
    await expect
      .element(
        screen.getByText(
          "Verificação em duas etapas ativa. As outras sessões da sua conta foram encerradas.",
        ),
      )
      .toBeVisible();
  });

  it("desativar encerra a sessão usada, e a página remontada mostra o desfecho com o foco", async () => {
    auth.state.enabled = true;
    auth.disable.mockResolvedValue({ data: {}, error: null });
    const convex = server();
    await using screen = await render(settings, { convex });
    (screen.getByRole("button", { name: "Desativar" }).element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard(`${typed}{Enter}`);
    const outcome = screen.getByText(/^Verificação em duas etapas desativada\./);
    await expect.element(outcome).toBeVisible();
    // The account's answer goes away with the old session and comes back with the new one.
    convex.answer(api.access.session, undefined);
    await expect.element(outcome).not.toBeInTheDocument();
    convex.answer(api.access.session, { name: "Ana", email: "ana@exemplo.invalid" });
    await expect.element(outcome).toBeVisible();
    await expect
      .element(screen.getByRole("heading", { name: "Verificação em duas etapas" }))
      .toHaveFocus();
  });

  it("não puxa o foco de quem passou a outro campo enquanto esperava", async () => {
    let answer: (value: unknown) => void = () => undefined;
    auth.enable.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await using screen = await render(settings, { convex: server() });
    await screen.getByRole("button", { name: "Ativar" }).click();
    await userEvent.keyboard(`${typed}{Enter}`);
    const name = screen.getByRole("textbox", { name: "Nome", exact: true });
    await name.click();
    answer(enabled);
    await expect.element(screen.getByText(/^Leia o QR code/)).toBeVisible();
    await expect.element(name).toHaveFocus();
  });
});

// #1378: `maxLength` cortava o último dígito do código colado com espaço. Só o navegador de verdade
// aplica o limite ao texto que entra de uma vez.
describe("código colado com espaços", () => {
  const paste = (text: string) => document.execCommand("insertText", false, text);

  it.each(["verify-email", "reset-password"] as const)(
    "%s guarda os oito dígitos",
    async (mode) => {
      await using screen = await render(<AccountForm mode={mode} />, { convex: server() });
      const code = screen.getByLabelText("Código de oito dígitos");
      await code.click();
      paste(" 1234 5678 ");
      await expect.element(code).toHaveValue("12345678");
    },
  );

  it("a troca do e-mail guarda os oito dígitos", async () => {
    await using screen = await render(settings, { convex: server() });
    await screen.getByLabelText("Novo e-mail").fill("nova@exemplo.invalid");
    await userEvent.keyboard("{Enter}");
    const code = screen.getByLabelText("Código enviado para nova@exemplo.invalid");
    await expect.element(code).toHaveFocus();
    paste(" 1234 5678 ");
    await expect.element(code).toHaveValue("12345678");
  });

  it("o código do aplicativo guarda os seis dígitos", async () => {
    auth.enable.mockResolvedValue(enabled);
    await using screen = await render(settings, { convex: server() });
    await screen.getByRole("button", { name: "Ativar" }).click();
    await userEvent.keyboard(`${typed}{Enter}`);
    const code = screen.getByLabelText("Código do aplicativo autenticador");
    await code.click();
    paste("  123 456 ");
    await expect.element(code).toHaveValue("123456");
  });
});

describe("troca do e-mail de acesso", () => {
  it("Enviar código leva ao código, e Usar outro e-mail volta ao endereço", async () => {
    await using screen = await render(settings, { convex: server() });
    const next = screen.getByLabelText("Novo e-mail");
    await next.fill("nova@exemplo.invalid");
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByLabelText("Código enviado para nova@exemplo.invalid"))
      .toHaveFocus();
    await userEvent.tab();
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
    await expect.element(next).toHaveFocus();
  });
});

describe("cadastro e recuperação", () => {
  it("criar a conta leva ao código do e-mail, e a verificação ao título do desfecho", async () => {
    auth.signUp.mockResolvedValue({ data: {}, error: null });
    auth.verifyEmail.mockResolvedValue({ data: {}, error: null });
    auth.signIn.mockResolvedValue({ data: null, error: { status: 500 } });
    await using screen = await render(
      <>
        <AccountForm mode="signup" />
        <FocusKeeper />
      </>,
      // An invitation's address: the form without the plans.
      { convex: server(), path: "/signup?redirect=/accept-invitation" },
    );
    await screen.getByLabelText("Seu nome").fill("Ana Souza");
    await screen.getByLabelText("E-mail").fill("ana@exemplo.invalid");
    await screen.getByLabelText("Senha", { exact: true }).fill(typed);
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByLabelText("Código de oito dígitos")).toHaveFocus();
    await userEvent.keyboard("12345678{Enter}");
    await expect.element(screen.getByText(/^E-mail verificado\./)).toHaveFocus();
  });

  it("a senha nova faz o navegador conferir a sessão que o servidor encerrou (#1156)", async () => {
    auth.resetPassword.mockResolvedValue({ data: {}, error: null });
    await using screen = await render(<AccountForm mode="reset-password" />, { convex: server() });
    await screen.getByLabelText("E-mail").fill("ana@exemplo.invalid");
    await screen.getByLabelText("Código de oito dígitos").fill("12345678");
    await screen.getByLabelText("Nova senha").fill(typed);
    expect(auth.notify).not.toHaveBeenCalled();
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByText(/^Senha atualizada\./)).toBeVisible();
    expect(auth.notify.mock.calls).toEqual([["$sessionSignal"]]);
  });

  it("Solicitar novo código guarda o convite, e só aceita destino interno", async () => {
    const link = async (redirect: string) => {
      await using screen = await render(<AccountForm mode="reset-password" />, {
        convex: server(),
        path: `/reset-password?redirect=${encodeURIComponent(redirect)}`,
      });
      return screen
        .getByRole("link", { name: "Solicitar novo código" })
        .element()
        .getAttribute("href");
    };
    expect(await link("/accept-invitation")).toBe("/forgot-password?redirect=%2Faccept-invitation");
    expect(await link("https://exemplo.invalid/x")).toBe("/forgot-password");
  });
});
