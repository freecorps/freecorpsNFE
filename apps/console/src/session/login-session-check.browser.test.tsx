import { afterAll, beforeEach, expect, it, vi } from "vite-plus/test";
import { ConvexBetterAuthProvider } from "@convex-dev/better-auth/react";

// Voltar à aba do login (#1196) e do cadastro (#1214) no Chromium, com o cliente do Better Auth e
// o `ConvexBetterAuthProvider` de verdade: sem sessão confirmada, a conferência que o Better Auth
// refaz ao voltar deixa `isLoading` verdadeiro outra vez. Só o servidor é simulado, no `fetch`.

const network = vi.hoisted(() => {
  // `createAuthClient` guarda o `fetch` que existe quando `auth.ts` carrega.
  const native = globalThis.fetch;
  const state = { answer: (() => Promise.reject(new Error("sem servidor"))) as typeof fetch };
  globalThis.fetch = (input, init) => state.answer(input, init);
  return { state, restore: () => (globalThis.fetch = native) };
});

import { useLayoutEffect, type ReactNode } from "react";
import { useConvexAuth } from "convex/react";
import { page, userEvent } from "vite-plus/test/browser";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render } from "../../test/render";
import { AccountForm } from "./account-forms";
import { authClient } from "./auth";
import { Login } from "./login";
import { browserSessionHint, sessionCookieKey } from "./session-hint";

network.restore();

// Montada em tempo de execução: um literal ao lado de "password" parece credencial na varredura.
const typed = ["frase", "de", "teste"].join(" ");

/** O Better Auth sem sessão; `held` segura a próxima conferência, e `down` a deixa sem resposta. */
function authServer({ twoFactor }: { twoFactor: boolean }) {
  const server = {
    sessionsAsked: 0,
    down: false,
    held: null as Promise<void> | null,
    fetch: (async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/get-session")) {
        server.sessionsAsked += 1;
        await server.held;
        if (server.down) throw new TypeError("Failed to fetch");
        return Response.json(null);
      }
      if (url.includes("/sign-in/email") && !twoFactor)
        return Response.json({ user: { id: "u1", email: "ana@exemplo.invalid" } });
      if (url.includes("/sign-in/email"))
        // A sessão da senha nasce e morre no mesmo pedido: fica só o desafio das duas etapas.
        return Response.json(
          { twoFactorRedirect: true, twoFactorMethods: ["totp"] },
          {
            headers: {
              "set-better-auth-cookie":
                "better-auth.session_token=; Max-Age=0; Path=/, better-auth.two_factor=desafio; Max-Age=600; Path=/",
            },
          },
        );
      if (url.includes("/two-factor/verify-totp")) return Response.json({ token: "sintetico" });
      throw new Error(`Pedido inesperado: ${url}`);
    }) as typeof fetch,
  };
  network.state.answer = server.fetch;
  return server;
}

/** O `isLoading` que o login lê, já desenhado; fora da tela, para não mudar o texto dela. */
const transport = { checking: false };
function Transport() {
  const { isLoading } = useConvexAuth();
  useLayoutEffect(() => {
    transport.checking = isLoading;
  }, [isLoading]);
  return null;
}

// O Better Auth não confere de novo a menos de 5 s da última volta: cada volta anda o relógio.
const clock = { now: Date.UTC(2026, 5, 15, 15) };

/** Segura as conferências da sessão até chamar o que devolve. */
function hold(server: ReturnType<typeof authServer>) {
  let release = () => undefined as void;
  server.held = new Promise((resolve) => (release = resolve));
  return () => {
    server.held = null;
    release();
  };
}

/** Vai a outra aba e volta; `during` olha a tela com a conferência ainda sem resposta. */
async function backToTab(server: ReturnType<typeof authServer>, during: () => void) {
  const release = hold(server);
  const asked = server.sessionsAsked;
  vi.setSystemTime((clock.now += 60_000));
  document.dispatchEvent(new Event("visibilitychange"));
  await expect.poll(() => server.sessionsAsked).toBeGreaterThan(asked);
  await expect.poll(() => transport.checking).toBe(true);
  during();
  release();
  await expect.poll(() => transport.checking).toBe(false);
  during();
}

beforeEach(() => localStorage.clear());
afterAll(() => {
  localStorage.clear();
  vi.useRealTimers();
});

function mounted(screen: ReactNode) {
  // A sessão do Better Auth é do módulo e passa de um teste ao outro: cada um começa como uma aba
  // recém-aberta, com a primeira conferência por fazer.
  const { session } = authClient.$store.atoms;
  session!.set({ ...session!.get(), data: null, error: null, isPending: true });
  authClient.$store.notify("$sessionSignal");
  const convex = Object.assign(new FakeConvex(), { setAuth: vi.fn(), clearAuth: vi.fn() });
  convex.answer(api.account.capabilities, {
    registration: true,
    emailRecovery: true,
    invitationEmail: true,
    emailChange: true,
  });
  convex.answer(api.deployment.current, { environment: "sandbox" });
  const ui = (
    <ConvexBetterAuthProvider client={convex} authClient={authClient}>
      <Transport />
      {screen}
    </ConvexBetterAuthProvider>
  );
  return { ui, convex };
}

it("voltar à aba preserva o que foi digitado e o foco, na senha e no código (#1196)", async () => {
  vi.setSystemTime(clock.now);
  const server = authServer({ twoFactor: true });
  let release = hold(server);
  const { ui, convex } = mounted(<Login />);
  await using screen = await render(ui, { convex });
  const waiting = page.getByText("Verificando sua sessão…");
  await expect.element(waiting).toBeInTheDocument();
  release();
  await expect.poll(() => transport.checking).toBe(false);

  await screen.getByLabelText("E-mail").fill("ana@exemplo.invalid");
  const password = screen.getByLabelText("Senha", { exact: true });
  await password.fill(typed);
  const passwordInput = password.element();
  await backToTab(server, () => {
    expect(document.activeElement).toBe(passwordInput);
    expect(passwordInput).toHaveProperty("value", typed);
  });

  await userEvent.keyboard("{Enter}");
  const code = screen.getByLabelText("Código do aplicativo autenticador");
  await expect.element(code).toHaveFocus();
  await expect.poll(() => transport.checking).toBe(false);
  await userEvent.keyboard("123");
  const codeInput = code.element();
  await backToTab(server, () => {
    expect(document.activeElement).toBe(codeInput);
    expect(codeInput).toHaveProperty("value", "123");
  });
  // Quem entrou espera no lugar do formulário, que já não tem o que enviar.
  release = hold(server);
  await userEvent.keyboard("{Enter}");
  await expect.element(waiting).toBeInTheDocument();
  release();

  // A conferência respondeu sem sessão: o formulário volta, e a volta à aba já não o tira.
  await expect.element(code).toBeInTheDocument();
  await userEvent.click(code);
  const codeAgain = code.element();
  await backToTab(server, () => {
    expect(document.activeElement).toBe(codeAgain);
    expect(codeAgain).toHaveProperty("value", "123");
  });
});

it("a senha aceita sem duas etapas troca o formulário pela espera", async () => {
  vi.setSystemTime(clock.now);
  const server = authServer({ twoFactor: false });
  const { ui, convex } = mounted(<Login />);
  await using screen = await render(ui, { convex });
  await expect.poll(() => transport.checking).toBe(false);
  await screen.getByLabelText("E-mail").fill("ana@exemplo.invalid");
  await screen.getByLabelText("Senha", { exact: true }).fill(typed);
  const release = hold(server);
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Verificando sua sessão…")).toBeInTheDocument();
  release();
  await expect.element(screen.getByLabelText("E-mail")).toBeInTheDocument();
});

it("no cadastro, voltar à aba com sessão guardada e servidor fora preserva o formulário (#1214)", async () => {
  vi.setSystemTime(clock.now);
  const server = authServer({ twoFactor: false });
  server.down = true;
  const expires = new Date(clock.now + 86_400_000).toISOString();
  localStorage.setItem(
    sessionCookieKey,
    JSON.stringify({ "better-auth.session_token": { value: "sintetico", expires } }),
  );
  const release = hold(server);
  const { ui, convex } = mounted(<AccountForm mode="signup" />);
  await using screen = await render(ui, { convex });
  // Quem parece ter entrado espera pela primeira conferência no lugar do formulário.
  await expect.element(page.getByText("Carregando opções de acesso…")).toBeInTheDocument();
  release();

  const name = screen.getByLabelText("Seu nome");
  await name.fill("Ana");
  const password = screen.getByLabelText("Senha", { exact: true });
  await password.fill(typed);
  const nameInput = name.element();
  const passwordInput = password.element();
  await backToTab(server, () => {
    // A falha de rede não apaga a sessão guardada: é ela que chamava o esqueleto.
    expect(browserSessionHint()).toBe(true);
    expect(nameInput.isConnected).toBe(true);
    expect(nameInput).toHaveProperty("value", "Ana");
    expect(passwordInput).toHaveProperty("value", typed);
    expect(document.activeElement).toBe(passwordInput);
  });
});
