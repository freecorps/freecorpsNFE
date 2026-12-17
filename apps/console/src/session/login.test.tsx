// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";

const state = vi.hoisted(() => ({
  search: {} as Record<string, unknown>,
  queries: {} as Record<string, unknown>,
  authLoading: false,
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
  useNavigate: () => vi.fn(),
  useSearch: () => state.search,
}));
vi.mock("convex/react", async (original) => ({
  ...(await original<typeof import("convex/react")>()),
  ConvexReactClient: class {
    connectionState() {}
    prewarmQuery() {}
  },
  useConvexAuth: () => ({ isAuthenticated: false, isLoading: state.authLoading }),
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) =>
    args === "skip" ? undefined : state.queries[getFunctionName(fn)],
}));
vi.mock("./auth", () => ({
  authClient: {
    signIn: { email: vi.fn() },
    twoFactor: { verifyTotp: vi.fn(), verifyBackupCode: vi.fn() },
    signUp: { email: async () => ({ data: {}, error: null }) },
    emailOtp: {
      verifyEmail: async () => ({ data: {}, error: null }),
      requestPasswordReset: async () => ({ data: {}, error: null }),
      resetPassword: async () => ({ data: {}, error: null }),
      sendVerificationOtp: async () => ({ data: {}, error: null }),
    },
  },
}));

const sandbox = { environment: "sandbox" };

/**
 * O login como cada build o compila: `VITE_APP_ENV` entra no bundle, então cada perfil carrega
 * os módulos de novo com a variável do seu build (`scripts/lib/worktree/env-file.mjs`,
 * `scripts/lib/selfhost.mjs`, `scripts/lib/console.mjs`).
 */
async function renderLogin(appEnv: string) {
  vi.resetModules();
  vi.stubEnv("VITE_APP_ENV", appEnv);
  const { Login } = await import("./login");
  return render(createElement(Login)).container;
}

beforeEach(() => {
  state.search = {};
  state.authLoading = false;
  state.queries = {
    "account:capabilities": {
      registration: true,
      emailRecovery: true,
      invitationEmail: true,
      emailChange: true,
    },
    "deployment:current": sandbox,
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("cadastro com e sem allowlist (#517)", () => {
  // Os perfis locais aceitam qualquer e-mail; os outros, só os de `ACCOUNT_EMAIL_RECIPIENTS`.
  const cases = [
    { appEnv: "development", authorized: false },
    { appEnv: "selfhost-local", authorized: false },
    { appEnv: "installation", authorized: true },
  ];
  for (const { appEnv, authorized } of cases) {
    it(`${appEnv}: o login ${authorized ? "condiciona" : "não condiciona"} o cadastro ao e-mail autorizado`, async () => {
      const page = await renderLogin(appEnv);
      expect(page.textContent?.includes("autorizado") ?? false).toBe(authorized);
      expect(screen.getByRole("link", { name: "Criar conta" })).toBeTruthy();
      if (!authorized)
        expect(screen.getByText(/Se ainda não tem uma, crie a sua abaixo\./)).toBeTruthy();
    });

    it(`${appEnv}: o cadastro ${authorized ? "condiciona" : "não condiciona"} o envio ao e-mail autorizado`, async () => {
      vi.resetModules();
      vi.stubEnv("VITE_APP_ENV", appEnv);
      const { AccountForm } = await import("./account-forms");
      const page = render(createElement(AccountForm, { mode: "signup" })).container;
      expect(page.textContent?.includes("autorizado") ?? false).toBe(authorized);
      fireEvent.change(screen.getByLabelText("Seu nome"), { target: { value: "Ana" } });
      fireEvent.change(screen.getByLabelText("E-mail"), {
        target: { value: "ana@example.invalid" },
      });
      fireEvent.change(screen.getByLabelText("Senha"), {
        target: { value: "frase longa de teste 123" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Criar conta" }));
      await screen.findByText(/Procure o código de verificação de oito dígitos/);
      // #763: one text for who just signed up and for who already had an account, without
      // telling which, nor claiming that the account was created or the code sent.
      const status = screen.getByRole("status").textContent ?? "";
      expect(status).toContain("ana@example.invalid");
      expect(status.includes("O código só chega a e-mail autorizado neste painel")).toBe(
        authorized,
      );
      expect(status).toContain("Já tem conta com este e-mail?");
      expect(status).not.toMatch(/conta (foi )?criada|enviamos|código enviado|se ainda não/i);
      expect(screen.getByRole("link", { name: "Entre" }).getAttribute("href")).toContain("/login");
      expect(screen.getByRole("link", { name: "recupere a senha" }).getAttribute("href")).toContain(
        "/forgot-password",
      );
    });
  }
});

describe("telas de conta enquanto account.capabilities não responde (#645)", () => {
  const capabilities = {
    registration: true,
    emailRecovery: true,
    invitationEmail: true,
    emailChange: true,
  };
  /** O envio de cada tela e os campos válidos dela. */
  const cases = {
    signup: {
      method: ["signUp", "email"],
      fields: { "Seu nome": "Ana", Senha: "frase longa de teste 123" },
    },
    "verify-email": {
      method: ["emailOtp", "verifyEmail"],
      fields: { "Código de oito dígitos": "12345678" },
    },
    "forgot-password": { method: ["emailOtp", "requestPasswordReset"], fields: {} },
    "reset-password": {
      method: ["emailOtp", "resetPassword"],
      fields: { "Código de oito dígitos": "12345678", "Nova senha": "frase longa de teste 123" },
    },
  } as const;
  async function renderForm(mode: keyof typeof cases) {
    vi.resetModules();
    vi.stubEnv("VITE_APP_ENV", "installation");
    const { AccountForm } = await import("./account-forms");
    const { authClient } = await import("./auth");
    const [group, name] = cases[mode].method;
    const send = vi.spyOn(
      (authClient as unknown as Record<string, Record<string, () => unknown>>)[group]!,
      name,
    );
    const view = render(createElement(AccountForm, { mode }));
    const fill = () => {
      fireEvent.change(screen.getByLabelText("E-mail"), {
        target: { value: "ana@example.invalid" },
      });
      for (const [label, value] of Object.entries(cases[mode].fields))
        fireEvent.change(screen.getByLabelText(label), { target: { value } });
    };
    const form = () => document.querySelector("form")!;
    const submit = () => form().querySelector<HTMLButtonElement>('button[type="submit"]')!;
    return { view, send, fill, form, submit, AccountForm };
  }

  for (const mode of Object.keys(cases) as Array<keyof typeof cases>)
    it(`${mode}: desenha o formulário inteiro, guarda o lugar da promessa e só o envio espera`, async () => {
      delete state.queries["account:capabilities"];
      const { view, send, fill, form, submit, AccountForm } = await renderForm(mode);
      // O cartão já tem o tamanho final: título, campos e botão, sem esqueleto no lugar.
      expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
      expect(screen.queryByText("Carregando opções de acesso…")).toBeNull();
      // O que promete um e-mail guarda o lugar, invisível, até o servidor responder.
      const description = document.querySelector(".auth-card__description > span")!;
      expect(description.className).toBe("ui-reserve");
      expect(description.getAttribute("aria-hidden")).toBe("true");
      fill();
      expect(submit().disabled).toBe(true);
      fireEvent.submit(form());
      await Promise.resolve();
      expect(send).not.toHaveBeenCalled();
      expect(screen.queryByRole("alert")).toBeNull();
      // Com a resposta, o mesmo formulário, preenchido, envia.
      state.queries["account:capabilities"] = capabilities;
      view.rerender(createElement(AccountForm, { mode }));
      expect(description.className).toBe("");
      expect(submit().disabled).toBe(false);
      fireEvent.submit(form());
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    });

  it("verify-email: pedir outro código também espera a resposta", async () => {
    delete state.queries["account:capabilities"];
    const { send } = await renderForm("verify-email");
    const { authClient } = await import("./auth");
    const resend = vi.spyOn(authClient.emailOtp, "sendVerificationOtp");
    const button = screen.getByRole("button", {
      name: "Solicitar outro código",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(resend).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("signup: com a sessão ainda conferida, mostra o formulário sem dica de sessão e o esqueleto com ela", async () => {
    state.authLoading = true;
    const first = await renderForm("signup");
    fireEvent.change(screen.getByLabelText("Seu nome"), { target: { value: "Ana" } });
    expect(first.submit().disabled).toBe(true);
    cleanup();
    // A dica de sessão (`session-hint.ts`): quem provavelmente já entrou vai ao console.
    localStorage.setItem(
      "better-auth_cookie",
      JSON.stringify({ "better-auth.session_token": { value: "x", expires: null } }),
    );
    try {
      await renderForm("signup");
      expect(screen.getByText("Carregando opções de acesso…")).toBeTruthy();
      expect(document.querySelector("form")).toBeNull();
    } finally {
      localStorage.removeItem("better-auth_cookie");
    }
  });
});

describe("clique de anúncio (#425)", () => {
  const gclid = "Synthetic_gclid-0123456789";
  const signIn = async () =>
    vi.mocked((await import("./auth")).authClient.signIn.email).mock.calls.map(([body]) => body);

  it("o login envia o gclid da busca no sign-in, e sem ele envia só e-mail e senha", async () => {
    for (const search of [{ gclid }, {}, { gclid: "não é um clique" }]) {
      cleanup();
      state.search = search;
      await renderLogin("installation");
      vi.mocked((await import("./auth")).authClient.signIn.email).mockClear();
      fireEvent.change(screen.getByLabelText("E-mail"), {
        target: { value: "ana@example.invalid" },
      });
      fireEvent.change(screen.getByLabelText("Senha"), {
        target: { value: "frase longa de teste 123" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Entrar no painel" }));
      await vi.waitFor(async () => expect(await signIn()).toHaveLength(1));
      expect((await signIn())[0]).toEqual({
        email: "ana@example.invalid",
        password: "frase longa de teste 123",
        ...("gclid" in search && search.gclid === gclid
          ? { fetchOptions: { query: { gclid } } }
          : {}),
      });
    }
  });

  it("o cadastro leva o gclid ao login que segue a verificação do código", async () => {
    state.search = { gclid };
    vi.resetModules();
    vi.stubEnv("VITE_APP_ENV", "installation");
    const { AccountForm } = await import("./account-forms");
    render(createElement(AccountForm, { mode: "signup" }));
    vi.mocked((await import("./auth")).authClient.signIn.email).mockClear();
    fireEvent.change(screen.getByLabelText("Seu nome"), { target: { value: "Ana" } });
    fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "ana@example.invalid" } });
    fireEvent.change(screen.getByLabelText("Senha"), {
      target: { value: "frase longa de teste 123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Criar conta" }));
    fireEvent.change(await screen.findByLabelText(/Código/), { target: { value: "12345678" } });
    fireEvent.click(screen.getByRole("button", { name: "Verificar e-mail" }));
    await vi.waitFor(async () => expect(await signIn()).toHaveLength(1));
    expect((await signIn())[0]).toMatchObject({ fetchOptions: { query: { gclid } } });
  });
});

describe("verificação em duas etapas no login", () => {
  it("depois da senha, pede o código do aplicativo ou um código de recuperação", async () => {
    await renderLogin("installation");
    const { authClient: client } = await import("./auth");
    vi.mocked(client.signIn.email).mockResolvedValueOnce({
      data: { twoFactorRedirect: true, twoFactorMethods: ["totp"] },
      error: null,
    } as never);
    vi.mocked(client.twoFactor.verifyTotp).mockResolvedValueOnce({
      data: null,
      error: { status: 401 },
    } as never);
    fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "ana@example.invalid" } });
    fireEvent.change(screen.getByLabelText("Senha"), {
      target: { value: "frase longa de teste 123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Entrar no painel" }));
    const field = await screen.findByLabelText("Código do aplicativo autenticador");
    fireEvent.change(field, { target: { value: "123 456" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar e entrar" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Código incorreto ou expirado. Confira e tente novamente.",
    );
    expect(vi.mocked(client.twoFactor.verifyTotp)).toHaveBeenCalledWith({ code: "123456" });
    fireEvent.click(screen.getByRole("button", { name: "Usar um código de recuperação" }));
    vi.mocked(client.twoFactor.verifyBackupCode).mockResolvedValueOnce({
      data: {},
      error: null,
    } as never);
    fireEvent.change(screen.getByLabelText("Código de recuperação"), {
      target: { value: " abcde-12345 " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar e entrar" }));
    await vi.waitFor(() =>
      expect(vi.mocked(client.twoFactor.verifyBackupCode)).toHaveBeenCalledWith({
        code: "abcde-12345",
      }),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("recusa do login", () => {
  async function refuse(error: { status: number; code?: string }) {
    await renderLogin("installation");
    const { authClient: client } = await import("./auth");
    vi.mocked(client.signIn.email).mockResolvedValueOnce({ data: null, error } as never);
    fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "ana@example.invalid" } });
    fireEvent.change(screen.getByLabelText("Senha"), {
      target: { value: "frase longa de teste 123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Entrar no painel" }));
    return (await screen.findByRole("alert")).textContent;
  }
  it.each([{ status: 401, code: "INVALID_EMAIL_OR_PASSWORD" }, { status: 401 }])(
    "só a credencial recusada ($status $code) pede para conferir e-mail e senha",
    async (error) => {
      expect(await refuse(error)).toBe("Não foi possível entrar. Confira seu e-mail e senha.");
    },
  );
});
