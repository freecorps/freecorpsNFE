import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render } from "../../test/render";
import { FocusKeeper } from "../lib/focus-keeper";
import { Login } from "./login";

// O foco no login com senha errada (#657), no Chromium: os campos ficam desabilitados enquanto o
// pedido vai, e o navegador de verdade tira deles o foco.

const signIn = vi.hoisted(() => ({
  answer: null as null | ((value: unknown) => void),
}));
vi.mock("./auth", () => ({
  authClient: {
    signIn: {
      email: () =>
        new Promise((resolve) => {
          signIn.answer = resolve;
        }),
    },
    twoFactor: { verifyTotp: vi.fn(), verifyBackupCode: vi.fn() },
  },
}));
vi.mock("convex/react", async (original) => ({
  ...(await original<typeof import("convex/react")>()),
  useConvexAuth: () => ({ isAuthenticated: false, isLoading: false }),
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
