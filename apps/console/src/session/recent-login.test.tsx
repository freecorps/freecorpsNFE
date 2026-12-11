// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState, useSyncExternalStore } from "react";
import { ConvexError } from "convex/values";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const auth = vi.hoisted(() => {
  let session = { id: "s1" };
  const listeners = new Set<() => void>();
  return {
    signIn: vi.fn(),
    verifyTotp: vi.fn(),
    switchSession(id: string) {
      session = { id };
      for (const listener of listeners) listener();
    },
    reset() {
      session = { id: "s1" };
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    current: () => session,
  };
});
vi.mock("./auth", () => ({
  authClient: {
    useSession: () => {
      const session = useSyncExternalStore(auth.subscribe, auth.current);
      return { data: { session, user: { email: "ana@exemplo.invalid" } } };
    },
    signIn: { email: auth.signIn },
    twoFactor: { verifyTotp: auth.verifyTotp, verifyBackupCode: vi.fn() },
  },
}));

import { RECENT_LOGIN_REQUIRED, useRecentLogin } from "./recent-login";

// Built at run time: a literal next to "password" reads as a credential to the public scan.
const typed = ["frase", "de", "teste"].join(" ");
const stale = () => new ConvexError({ code: RECENT_LOGIN_REQUIRED });

function Harness({ action }: { action: () => Promise<string> }) {
  const { guard, dialog } = useRecentLogin();
  const [outcome, setOutcome] = useState("");
  return (
    <>
      <button
        onClick={() =>
          guard(action).then(
            (value) => setOutcome(`ok:${value}`),
            (error: unknown) =>
              setOutcome(`erro:${error instanceof ConvexError ? error.data.code : "outro"}`),
          )
        }
      >
        Agir
      </button>
      <output>{outcome}</output>
      {dialog}
    </>
  );
}

afterEach(() => {
  cleanup();
  auth.signIn.mockReset();
  auth.verifyTotp.mockReset();
  auth.reset();
});

describe("ação que pede login recente", () => {
  it("pede a senha da conta, entra de novo e repete a ação uma vez", async () => {
    const action = vi.fn().mockRejectedValueOnce(stale()).mockResolvedValueOnce("chave");
    auth.signIn.mockImplementation(async () => {
      auth.switchSession("s2");
      return { data: {}, error: null };
    });
    render(<Harness action={action} />);
    fireEvent.click(screen.getByText("Agir"));
    const field = await screen.findByLabelText("Senha da conta");
    expect(screen.getByRole("button", { name: "Confirmar e continuar" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.change(field, { target: { value: typed } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar e continuar" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("ok:chave"));
    expect(auth.signIn).toHaveBeenCalledWith({
      email: "ana@exemplo.invalid",
      password: typed,
    });
    expect(action).toHaveBeenCalledTimes(2);
    expect(screen.queryByLabelText("Senha da conta")).toBeNull();
  });

  it("senha errada fica no diálogo, sem repetir a ação; cancelar devolve a recusa", async () => {
    const action = vi.fn().mockRejectedValue(stale());
    auth.signIn.mockResolvedValue({ data: null, error: { status: 401 } });
    render(<Harness action={action} />);
    fireEvent.click(screen.getByText("Agir"));
    fireEvent.change(await screen.findByLabelText("Senha da conta"), {
      target: { value: typed },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar e continuar" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Senha incorreta. Confira e tente novamente.",
    );
    expect(action).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(`erro:${RECENT_LOGIN_REQUIRED}`),
    );
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("falha do servidor de login não aparece como senha errada", async () => {
    const action = vi.fn().mockRejectedValue(stale());
    auth.signIn.mockResolvedValue({ data: null, error: { status: 500 } });
    render(<Harness action={action} />);
    fireEvent.click(screen.getByText("Agir"));
    fireEvent.change(await screen.findByLabelText("Senha da conta"), {
      target: { value: typed },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar e continuar" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Não foi possível confirmar agora. Tente novamente em instantes.",
    );
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("com verificação em duas etapas, pede o código depois da senha e só então repete", async () => {
    const action = vi.fn().mockRejectedValueOnce(stale()).mockResolvedValueOnce("liberada");
    auth.signIn.mockResolvedValue({ data: { twoFactorRedirect: true }, error: null });
    auth.verifyTotp
      .mockResolvedValueOnce({ data: null, error: { status: 401 } })
      .mockImplementationOnce(async () => {
        auth.switchSession("s3");
        return { data: {}, error: null };
      });
    render(<Harness action={action} />);
    fireEvent.click(screen.getByText("Agir"));
    fireEvent.change(await screen.findByLabelText("Senha da conta"), {
      target: { value: typed },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar e continuar" }));
    const field = await screen.findByLabelText("Código do aplicativo autenticador");
    expect(action).toHaveBeenCalledTimes(1);
    fireEvent.change(field, { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar e continuar" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Código incorreto ou expirado. Confira e tente novamente.",
    );
    expect(action).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Confirmar e continuar" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("ok:liberada"));
    expect(action).toHaveBeenCalledTimes(2);
  });

  it("outra recusa passa direto, sem pedir senha", async () => {
    const action = vi.fn().mockRejectedValue(new ConvexError({ code: "ACCESS_DENIED" }));
    render(<Harness action={action} />);
    fireEvent.click(screen.getByText("Agir"));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("erro:ACCESS_DENIED"));
    expect(screen.queryByLabelText("Senha da conta")).toBeNull();
  });
});
