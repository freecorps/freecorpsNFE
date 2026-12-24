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
function server() {
  const convex = new FakeConvex();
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
