import { ConvexError } from "convex/values";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render } from "../../test/render";
import { FocusKeeper } from "../lib/focus-keeper";
import { pageHeading } from "../lib/screen";
import { captureInvitationLink } from "../session/session-handoff";
import { AcceptInvitation } from "./accept-invitation";

// O foco nas etapas do convite (#1138), que mudam sem mudar a rota: é ele que anuncia a
// organização encontrada e o desfecho.

const code = "a".repeat(64);
const invitation = {
  organizationName: "Equipe Exemplo",
  role: "viewer",
  expiresAt: Date.UTC(2026, 11, 31),
  companyAccess: "none",
  companies: [],
};
let accounts = 0;
/** One account per server: what the screen keeps over a reconnection belongs to the account. */
function server() {
  const email = `convidada-${++accounts}@example.test`;
  const convex = new FakeConvex();
  convex.answer(api.access.session, { name: "Pessoa Convidada", email, role: null });
  convex.handle(api.invitations.preview, () => invitation);
  convex.handle(api.invitations.accept, () => ({
    slug: "equipe",
    companyAccess: "none",
    granted: [],
    dropped: [],
  }));
  return convex;
}
const page = (
  <>
    <AcceptInvitation />
    <FocusKeeper />
  </>
);

describe("etapas do convite", () => {
  it("conferir, cancelar e aceitar levam o foco à etapa nova", async () => {
    await using screen = await render(page, { convex: server() });
    const field = screen.getByLabelText("Código do convite");
    // The page just opened: the first Tab still belongs to it.
    expect(document.activeElement).toBe(document.body);
    const found = screen.getByRole("heading", { name: "Equipe Exemplo", exact: true });
    await field.fill(code);
    await userEvent.keyboard("{Enter}");
    await expect.element(found).toHaveFocus();
    await userEvent.tab();
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard(`${code}{Enter}`);
    await expect.element(found).toHaveFocus();
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("heading", { name: "Você entrou em Equipe Exemplo" }))
      .toHaveFocus();
  });

  it("convite aberto pelo link: a organização encontrada recebe o foco que a navegação deixou no h1", async () => {
    captureInvitationLink(
      { pathname: "/accept-invitation", hash: `#code=${code}`, search: "" } as Location,
      { state: null, replaceState: () => undefined } as unknown as History,
    );
    const convex = server();
    let found: (value: unknown) => void = () => undefined;
    convex.handle(api.invitations.preview, () => new Promise((resolve) => (found = resolve)));
    await using screen = await render(page, { convex });
    await expect.element(screen.getByText("Conferindo o convite…")).toBeInTheDocument();
    // Coming from the login, `ScreenAnnouncer` puts the focus on the page's title.
    await userEvent.keyboard("{Shift}");
    pageHeading()?.focus();
    found(invitation);
    await expect
      .element(screen.getByRole("heading", { name: "Equipe Exemplo", exact: true }))
      .toHaveFocus();
  });

  it("aceite recusado volta ao campo do código, com o motivo no aviso", async () => {
    const convex = server();
    convex.handle(api.invitations.accept, () => {
      throw new ConvexError({ code: "INVITATION_UNAVAILABLE" });
    });
    await using screen = await render(page, { convex });
    await screen.getByLabelText("Código do convite").fill(code);
    await userEvent.keyboard("{Enter}");
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByRole("alert")).toBeVisible();
    await expect.element(screen.getByLabelText("Código do convite")).toHaveFocus();
  });
});

// A sala cheia no aceite e a queda de conexão (#1402). A reconexão remonta a tela de propósito,
// para conferir o acesso de novo; o que a pessoa já tinha em mãos volta com ela.
describe("sem vaga e sem conexão", () => {
  const confirmButton = { name: "Confirmar participação" };
  const accepted = {
    slug: "equipe",
    companyAccess: "granted",
    granted: [{ companyId: "c1", name: "Empresa Alfa" }],
    dropped: [],
  };
  const unavailable = () => {
    throw new ConvexError({ code: "INVITATION_UNAVAILABLE" });
  };
  async function open(screen: Awaited<ReturnType<typeof render>>) {
    await screen.getByLabelText("Código do convite").fill(code);
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("heading", { name: "Equipe Exemplo", exact: true }))
      .toBeVisible();
  }

  it("sem vaga no aceite, a organização continua na tela e o texto fala com a convidada", async () => {
    const convex = server();
    convex.handle(api.invitations.accept, () => {
      throw new ConvexError({ code: "QUOTA_EXCEEDED" });
    });
    await using screen = await render(page, { convex });
    await open(screen);
    await screen.getByRole("button", confirmButton).click();
    const alert = screen.getByRole("alert");
    await expect.element(alert.getByText(/chegou ao limite de membros/)).toBeVisible();
    await expect.element(alert.getByText(/Fale com quem convidou você/)).toBeVisible();
    expect(alert.element().textContent).not.toMatch(/documentos|Uso e plano/);
    await expect
      .element(screen.getByRole("heading", { name: "Equipe Exemplo", exact: true }))
      .toBeVisible();
    // The slot may open later: the same button tries again.
    convex.handle(api.invitations.accept, () => accepted);
    await screen.getByRole("button", confirmButton).click();
    await expect
      .element(screen.getByRole("heading", { name: "Você entrou em Equipe Exemplo" }))
      .toBeVisible();
  });

  it.each(["PLAN_INACTIVE", "ORGANIZATION_ARCHIVED"])(
    "%s no aceite: a convidada não lê sobre o plano nem o arquivo da organização",
    async (refused) => {
      const convex = server();
      convex.handle(api.invitations.accept, () => {
        throw new ConvexError({ code: refused });
      });
      await using screen = await render(page, { convex });
      await open(screen);
      await screen.getByRole("button", confirmButton).click();
      const alert = screen.getByRole("alert");
      await expect.element(alert.getByText(/não pode receber novos membros agora/)).toBeVisible();
      expect(alert.element().textContent).not.toMatch(/plano|vigência|arquivo/);
      await expect
        .element(screen.getByRole("heading", { name: "Equipe Exemplo", exact: true }))
        .toBeVisible();
    },
  );

  it("reconectar antes do aceite confere o mesmo convite de novo, sem pedir o código", async () => {
    const convex = server();
    await using screen = await render(page, { convex });
    await open(screen);
    convex.connection({ isWebSocketConnected: false, connectionCount: 1 });
    await expect
      .element(screen.getByRole("heading", { name: "Equipe Exemplo", exact: true }))
      .not.toBeInTheDocument();
    convex.connection({ isWebSocketConnected: true, connectionCount: 2 });
    await expect
      .element(screen.getByRole("heading", { name: "Equipe Exemplo", exact: true }))
      .toBeVisible();
    // Asked to the server again, not drawn from memory.
    expect(convex.calls.filter((call) => call.name === "invitations:preview")).toHaveLength(2);
    // What the server refuses meanwhile is no longer offered.
    convex.handle(api.invitations.preview, unavailable);
    convex.connection({ isWebSocketConnected: true, connectionCount: 3 });
    await expect.element(screen.getByRole("alert").getByText(/Convite indisponível/)).toBeVisible();
    await expect.element(screen.getByRole("button", confirmButton)).not.toBeInTheDocument();
  });

  it("reconectar depois do aceite mantém as empresas e a entrada, só para a mesma conta", async () => {
    const convex = server();
    convex.handle(api.invitations.accept, () => accepted);
    const joined = { name: "Você entrou em Equipe Exemplo" };
    {
      await using screen = await render(page, { convex });
      await open(screen);
      await screen.getByRole("button", confirmButton).click();
      await expect.element(screen.getByRole("heading", joined)).toHaveFocus();
      convex.connection({ isWebSocketConnected: false, connectionCount: 1 });
      await expect.element(screen.getByRole("heading", joined)).not.toBeInTheDocument();
      convex.connection({ isWebSocketConnected: true, connectionCount: 2 });
      await expect.element(screen.getByRole("heading", joined)).toHaveFocus();
      await expect.element(screen.getByText("Empresa Alfa")).toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Ir para a organização" }))
        .toBeVisible();
    }
    // Another account on the same page never sees it.
    await using other = await render(page, { convex: server() });
    await expect.element(other.getByLabelText("Código do convite")).toHaveValue("");
    expect(other.container.textContent).not.toContain("Equipe Exemplo");
  });

  it("queda durante o aceite: a recusa seguinte diz que a entrada pode ter valido", async () => {
    const convex = server();
    let drop: (error: Error) => void = () => undefined;
    convex.handle(
      api.invitations.accept,
      () =>
        new Promise((_, reject) => {
          drop = reject;
        }),
    );
    await using screen = await render(page, { convex });
    await open(screen);
    await screen.getByRole("button", confirmButton).click();
    convex.connection({ isWebSocketConnected: false, connectionCount: 1 });
    convex.handle(api.invitations.preview, unavailable);
    drop(new Error("Connection lost while action was in flight"));
    convex.connection({ isWebSocketConnected: true, connectionCount: 2 });
    await expect.element(screen.getByRole("alert").getByText(/pode ter valido/)).toBeVisible();
  });

  it("queda durante o aceite que valeu depois da prévia: confirmar de novo diz o mesmo", async () => {
    const convex = server();
    convex.handle(api.invitations.accept, () => {
      throw new Error("Connection lost while action was in flight");
    });
    await using screen = await render(page, { convex });
    await open(screen);
    await screen.getByRole("button", confirmButton).click();
    await screen.getByRole("button", { name: "Conferir convite" }).click();
    convex.handle(api.invitations.accept, unavailable);
    await screen.getByRole("button", confirmButton).click();
    await expect.element(screen.getByRole("alert").getByText(/pode ter valido/)).toBeVisible();
    // Checking the same code once more says it again.
    convex.handle(api.invitations.preview, unavailable);
    await screen.getByRole("button", { name: "Conferir convite" }).click();
    await expect.poll(() => convex.calls.at(-1)?.name).toBe("invitations:preview");
    await expect.element(screen.getByRole("alert").getByText(/pode ter valido/)).toBeVisible();
  });

  it("recusa por vaga depois de um aceite sem resposta prova que ele não valeu", async () => {
    const convex = server();
    convex.handle(api.invitations.accept, () => {
      throw new Error("Connection lost while action was in flight");
    });
    await using screen = await render(page, { convex });
    await open(screen);
    await screen.getByRole("button", confirmButton).click();
    await screen.getByRole("button", { name: "Conferir convite" }).click();
    convex.handle(api.invitations.accept, () => {
      throw new ConvexError({ code: "QUOTA_EXCEEDED" });
    });
    await screen.getByRole("button", confirmButton).click();
    await expect.element(screen.getByRole("alert").getByText(/limite de membros/)).toBeVisible();
    convex.handle(api.invitations.accept, unavailable);
    await screen.getByRole("button", confirmButton).click();
    await expect
      .element(screen.getByRole("alert").getByText(/^Convite indisponível/))
      .toBeVisible();
  });

  it("aceite respondido depois da remontagem aparece na tela nova", async () => {
    const convex = server();
    let respond: (value: unknown) => void = () => undefined;
    convex.handle(api.invitations.accept, () => new Promise((resolve) => (respond = resolve)));
    await using screen = await render(page, { convex });
    await open(screen);
    await screen.getByRole("button", confirmButton).click();
    convex.connection({ isWebSocketConnected: true, connectionCount: 2 });
    await expect.element(screen.getByRole("button", confirmButton)).toBeEnabled();
    respond(accepted);
    await expect
      .element(screen.getByRole("heading", { name: "Você entrou em Equipe Exemplo" }))
      .toBeVisible();
    await expect.element(screen.getByText("Empresa Alfa")).toBeVisible();
  });

  it("resposta tardia da conta anterior não aparece nem apaga o que a conta nova guardou", async () => {
    const before = server();
    let respond: (value: unknown) => void = () => undefined;
    before.handle(api.invitations.accept, () => new Promise((resolve) => (respond = resolve)));
    {
      await using screen = await render(page, { convex: before });
      await open(screen);
      await screen.getByRole("button", confirmButton).click();
    }
    const convex = server();
    await using screen = await render(page, { convex });
    await open(screen);
    respond(accepted);
    await Promise.resolve();
    convex.connection({ isWebSocketConnected: true, connectionCount: 2 });
    await expect
      .poll(() => convex.calls.filter((call) => call.name === "invitations:preview").length)
      .toBe(2);
    await expect
      .element(screen.getByRole("heading", { name: "Equipe Exemplo", exact: true }))
      .toBeVisible();
    expect(screen.container.textContent).not.toContain("Você entrou");
  });

  it("quem saiu da tela antes da resposta do aceite volta ao campo vazio", async () => {
    const convex = server();
    let respond: (value: unknown) => void = () => undefined;
    convex.handle(api.invitations.accept, () => new Promise((resolve) => (respond = resolve)));
    {
      await using screen = await render(page, {
        convex,
        path: "/accept-invitation",
        browserHistory: true,
      });
      await open(screen);
      await screen.getByRole("button", confirmButton).click();
      window.history.pushState(null, "", "/app");
    }
    respond(accepted);
    await Promise.resolve();
    await using again = await render(page, { convex });
    await expect.element(again.getByLabelText("Código do convite")).toHaveValue("");
  });
});
