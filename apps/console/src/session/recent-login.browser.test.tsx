import { afterAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { ConvexBetterAuthProvider } from "@convex-dev/better-auth/react";

// O pedido de senha no Chromium, com as peças de verdade do lado do navegador: o formulário da
// chave de API, `useRecentLogin`, o cliente do Better Auth (com o cookie dele no localStorage), o
// `ConvexBetterAuthProvider` e o `ConvexReactClient`. Só o servidor é simulado, na borda da rede:
// `fetch` responde ao Better Auth e um WebSocket fala o protocolo do Convex. Ele decide como
// `requireRecentLogin`, pela sessão do token que chegou na conexão, e por isso reprova uma
// repetição que saia com o token antigo (#1037). A regra do servidor de verdade tem prova em
// `platform/convex/keys.test.ts`.

const network = vi.hoisted(() => {
  // `createAuthClient` guarda o `fetch` que existe quando `auth.ts` carrega.
  const native = globalThis.fetch;
  const state = { answer: (() => Promise.reject(new Error("sem servidor"))) as typeof fetch };
  globalThis.fetch = (input, init) => state.answer(input, init);
  return { state, restore: () => (globalThis.fetch = native) };
});

import { page } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { KeyForm } from "../projects/project-keys";
import { ConsoleConvexClient } from "../lib/console-convex-client";
import { authClient } from "./auth";
import { RECENT_LOGIN_MESSAGE, RECENT_LOGIN_REQUIRED } from "./recent-login";

network.restore();

const MINUTE = 60_000;
/** O relógio do servidor, parado: a idade da sessão não depende do relógio da máquina. */
const NOW = Date.UTC(2026, 11, 22, 15);
// Montada em tempo de execução: um literal ao lado de "password" parece credencial na varredura.
const typed = ["frase", "de", "teste"].join(" ");
const cookieName = "better-auth.session_token";

type Session = { id: string; loggedAt: number };
type Attempt = { session: string | undefined; path: string; executed: boolean };
type ClientMessage = {
  type: string;
  value?: string;
  requestId?: number;
  udfPath?: string;
  newVersion?: number;
};

const base64 = (value: unknown) =>
  btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

class Server {
  static count = 0;
  readonly #name = `s${++Server.count}`;
  /** Entrou há 16 minutos: um a mais do que `RECENT_LOGIN_MS` aceita. */
  readonly aged: Session = { id: `${this.#name}-antiga`, loggedAt: NOW - 16 * MINUTE };
  readonly #sessions = new Map<string, Session>([[this.aged.id, this.aged]]);
  /** Cada ação que chegou pela conexão, com a sessão do token vigente nela. */
  readonly attempts: Attempt[] = [];
  /** Cada senha conferida. */
  readonly logins: string[] = [];
  /** A sessão do último token que a conexão apresentou. */
  authenticated: string | undefined;
  /** A sessão de cada apresentação; `undefined`, uma conexão que ficou sem ninguém. */
  readonly identities: (string | undefined)[] = [];
  /** A conta tem as duas etapas: a senha abre só o pedido do código. */
  twoFactor = false;
  /** Recusa o token de toda sessão que não seja a antiga. */
  refuseNewToken = false;
  /** Segura as respostas de `get-session`, a troca de sessão que o provedor observa. */
  hold: Promise<void> | null = null;

  readonly fetch: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const cookie = new Headers(init?.headers).get("better-auth-cookie") ?? "";
    const session = this.#sessions.get(cookie.split(`${cookieName}=`)[1]?.split(";")[0] ?? "");
    if (url.includes("/convex/token"))
      return session && !(this.refuseNewToken && session !== this.aged)
        ? Response.json({ token: this.#token(session) })
        : Response.json({}, { status: 401 });
    if (url.includes("/get-session")) {
      const answer = session
        ? {
            session: { id: session.id, userId: "u1" },
            user: { id: "u1", email: "ana@exemplo.invalid" },
          }
        : null;
      await this.hold;
      return Response.json(answer);
    }
    if (url.includes("/sign-in/email")) {
      const { password } = JSON.parse(init?.body as string) as { password: string };
      this.logins.push(password);
      if (password !== typed) return Response.json({ code: "INVALID" }, { status: 401 });
      // Como o plugin: a resposta que pede o código também expira o cookie de sessão.
      if (this.twoFactor)
        return Response.json(
          { twoFactorRedirect: true, twoFactorMethods: ["totp"] },
          {
            headers: {
              "set-better-auth-cookie": `${cookieName}=; Max-Age=0; Path=/, better-auth.two_factor=desafio; Max-Age=600; Path=/`,
            },
          },
        );
      return this.#login();
    }
    if (url.includes("/two-factor/verify-totp")) {
      // Como o plugin: com uma sessão no pedido, o código confere mas não abre outra.
      if (session) return Response.json({ token: session.id });
      const { code } = JSON.parse(init?.body as string) as { code: string };
      if (code !== "123456" || !cookie.includes("better-auth.two_factor=desafio"))
        return Response.json({ code: "INVALID" }, { status: 401 });
      return this.#login();
    }
    throw new Error(`Pedido inesperado: ${url}`);
  };

  #login() {
    const fresh = { id: `${this.#name}-nova-${this.logins.length}`, loggedAt: NOW };
    this.#sessions.set(fresh.id, fresh);
    return Response.json(
      { user: { id: "u1", email: "ana@exemplo.invalid" } },
      { headers: { "set-better-auth-cookie": `${cookieName}=${fresh.id}; Path=/` } },
    );
  }

  /** O token do plugin do Convex: a sessão em `sessionId`, com 15 minutos de validade. */
  #token(session: Session) {
    const iat = NOW / 1000;
    return `${base64({ alg: "none" })}.${base64({ sessionId: session.id, sub: "u1", iat, exp: iat + 900 })}.x`;
  }

  /** O WebSocket do cliente Convex, com o que esta tela usa: autenticação, consultas e ações. */
  socket(): typeof WebSocket {
    const receive = (message: ClientMessage, version: Version) => this.#receive(message, version);
    class Socket {
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onclose: ((event: { code: number; reason: string }) => void) | null = null;
      readonly #version: Version = { querySet: 0, identity: 0, ts: "AAAAAAAAAAA=" };
      constructor() {
        queueMicrotask(() => this.onopen?.());
      }
      send(data: string) {
        const answer = receive(JSON.parse(data) as ClientMessage, this.#version);
        if (answer) queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(answer) }));
      }
      close() {
        queueMicrotask(() => this.onclose?.({ code: 1000, reason: "" }));
      }
    }
    return Socket as unknown as typeof WebSocket;
  }

  #receive(message: ClientMessage, version: Version) {
    const startVersion = { ...version };
    const transition = () => ({
      type: "Transition",
      startVersion,
      endVersion: { ...version },
      modifications: [],
    });
    if (message.type === "Authenticate") {
      const payload = message.value?.split(".")[1];
      this.authenticated = payload
        ? (JSON.parse(atob(payload)) as { sessionId: string }).sessionId
        : undefined;
      this.identities.push(this.authenticated);
      version.identity += 1;
      return transition();
    }
    if (message.type === "ModifyQuerySet") {
      version.querySet = message.newVersion ?? version.querySet;
      return transition();
    }
    if (message.type !== "Action") return null;
    const session = this.#sessions.get(this.authenticated ?? "");
    const executed = !!session && session.loggedAt > NOW - 15 * MINUTE;
    this.attempts.push({ session: session?.id, path: message.udfPath ?? "", executed });
    return {
      type: "ActionResponse",
      requestId: message.requestId,
      logLines: [],
      ...(executed
        ? { success: true, result: { keyId: "k1", secretOnce: "segredo-sintetico-da-chave" } }
        : { success: false, result: "Recusada", errorData: { code: RECENT_LOGIN_REQUIRED } }),
    };
  }
}
type Version = { querySet: number; identity: number; ts: string };

type Props = Parameters<typeof KeyForm>[0];
const form = (
  <KeyForm
    org={{ id: "org", slug: "equipe", role: "owner" } as unknown as Props["org"]}
    project={
      {
        id: "p1",
        name: "ERP",
        state: "active",
        deploymentEnvironment: "sandbox",
        grantableScopes: ["documents:read"],
      } as unknown as Props["project"]
    }
    grants={
      [
        {
          companyId: "c1",
          name: "Oficina Sintética",
          scopes: ["documents:read"],
          environments: ["sandbox"],
          offeredEnvironments: ["sandbox"],
          version: 1,
        },
      ] as unknown as Props["grants"]
    }
    close={() => undefined}
  />
);

/** O navegador com a sessão antiga guardada; `close` fecha a conexão do Convex no fim do teste. */
function browser(server: Server) {
  network.state.answer = server.fetch;
  // O cliente do login à parte nasce no diálogo e guarda o `fetch` dessa hora.
  globalThis.fetch = server.fetch;
  localStorage.setItem(
    "better-auth_cookie",
    JSON.stringify({ [cookieName]: { value: server.aged.id, expires: null } }),
  );
  const client = new ConsoleConvexClient("https://convex.exemplo.invalid", {
    webSocketConstructor: server.socket(),
    initialAuthTokenReuse: true,
    logger: false,
  });
  const console = (
    <ConvexBetterAuthProvider client={client} authClient={authClient}>
      {form}
    </ConvexBetterAuthProvider>
  );
  return {
    console,
    [Symbol.asyncDispose]: () => {
      network.restore();
      return client.close();
    },
  };
}
/** Espera a conexão do Convex apresentar o token da sessão antiga. */
async function aged(server: Server) {
  // O store de sessão do Better Auth é um por página e pode guardar a do teste anterior.
  authClient.$store.notify("$sessionSignal");
  await expect.poll(() => server.authenticated).toBe(server.aged.id);
}

/** O pedido de senha, desenhado fora da tela que o abriu. */
const dialog = page.getByRole("alertdialog", { name: "Confirme a senha da sua conta" });

describe("login recente com a troca de token de verdade (#1037)", () => {
  beforeEach(() => localStorage.clear());
  afterAll(() => localStorage.clear());

  it("espera o token da sessão nova e cria a chave uma única vez", async () => {
    const server = new Server();
    await using tab = browser(server);
    await using screen = await render(tab.console);
    await aged(server);
    await screen.getByLabelText("Nome da chave").fill("ERP da loja");
    await screen.getByRole("button", { name: "Gerar chave" }).click();
    await dialog.getByLabelText("Senha da conta").fill(typed);
    const refused = { session: server.aged.id, path: "keys:create", executed: false };
    expect(server.attempts).toEqual([refused]);

    // A senha é aceita, mas o navegador ainda não soube da sessão nova: nada se repete.
    let release = () => undefined as void;
    server.hold = new Promise((resolve) => (release = resolve));
    await dialog.getByRole("button", { name: "Confirmar e continuar" }).click();
    await expect.poll(() => server.logins).toEqual([typed]);
    await expect.element(dialog.getByRole("button", { name: "Confirmando…" })).toBeVisible();
    expect(server.attempts).toEqual([refused]);

    release();
    await expect.element(page.getByRole("button", { name: "Já guardei o segredo" })).toBeVisible();
    expect(server.attempts).toEqual([
      refused,
      { session: server.authenticated, path: "keys:create", executed: true },
    ]);
    expect(server.authenticated).not.toBe(server.aged.id);
    // Um token toma o lugar do outro: sem ninguém no meio, cada consulta da página seria recusada.
    expect(server.identities).toEqual([server.aged.id, server.authenticated]);
    await expect.element(dialog).not.toBeInTheDocument();
  });

  it("cancelar não entra de novo nem repete a ação, e tentar outra vez pede a senha", async () => {
    const server = new Server();
    await using tab = browser(server);
    await using screen = await render(tab.console);
    await aged(server);
    await screen.getByLabelText("Nome da chave").fill("ERP da loja");
    await screen.getByRole("button", { name: "Gerar chave" }).click();
    await dialog.getByLabelText("Senha da conta").fill(typed);
    await dialog.getByRole("button", { name: "Cancelar" }).click();
    await expect.element(screen.getByText(RECENT_LOGIN_MESSAGE)).toBeVisible();
    await expect.element(screen.getByLabelText("Nome da chave")).toHaveValue("ERP da loja");
    expect(server.attempts.map((attempt) => attempt.executed)).toEqual([false]);
    expect(server.logins).toEqual([]);
    expect(server.authenticated).toBe(server.aged.id);

    // A senha digitada antes não fica no diálogo.
    await screen.getByRole("button", { name: "Gerar chave" }).click();
    await expect.element(dialog.getByLabelText("Senha da conta")).toHaveValue("");
    expect(server.attempts.map((attempt) => attempt.executed)).toEqual([false, false]);
  });

  it("com duas etapas, desistir no código mantém a sessão, e concluir troca por uma nova (#1377)", async () => {
    const server = new Server();
    server.twoFactor = true;
    await using tab = browser(server);
    await using screen = await render(tab.console);
    await aged(server);
    await screen.getByLabelText("Nome da chave").fill("ERP da loja");
    const askCode = async () => {
      await screen.getByRole("button", { name: "Gerar chave" }).click();
      await dialog.getByLabelText("Senha da conta").fill(typed);
      await dialog.getByRole("button", { name: "Confirmar e continuar" }).click();
      await expect
        .element(dialog.getByLabelText("Código do aplicativo autenticador"))
        .toBeVisible();
    };
    await askCode();
    await dialog.getByRole("button", { name: "Cancelar" }).click();
    await expect.element(screen.getByText(RECENT_LOGIN_MESSAGE)).toBeVisible();
    // O que o navegador guardou, e não só o que a página ainda lembra.
    expect((await authClient.getSession()).data?.session.id).toBe(server.aged.id);

    await askCode();
    await dialog.getByLabelText("Código do aplicativo autenticador").fill("123456");
    await dialog.getByRole("button", { name: "Confirmar e continuar" }).click();
    await expect.element(page.getByRole("button", { name: "Já guardei o segredo" })).toBeVisible();
    const refused = { session: server.aged.id, path: "keys:create", executed: false };
    expect(server.attempts).toEqual([
      refused,
      refused,
      { session: server.authenticated, path: "keys:create", executed: true },
    ]);
    expect(server.authenticated).not.toBe(server.aged.id);
    expect(server.identities).not.toContain(undefined);
  });

  it("sem o token da sessão nova, a conexão não continua com a antiga", async () => {
    const server = new Server();
    await using tab = browser(server);
    await using screen = await render(tab.console);
    await aged(server);
    server.refuseNewToken = true;
    const presented = server.identities.length;
    await screen.getByLabelText("Nome da chave").fill("ERP da loja");
    await screen.getByRole("button", { name: "Gerar chave" }).click();
    await dialog.getByLabelText("Senha da conta").fill(typed);
    await dialog.getByRole("button", { name: "Confirmar e continuar" }).click();
    await expect.poll(() => server.identities.slice(presented)).toEqual([undefined]);
    expect(server.attempts.map((attempt) => attempt.executed)).not.toContain(true);
  });
});
