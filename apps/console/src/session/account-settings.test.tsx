// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";

const state = vi.hoisted(() => ({
  name: "Ana Sintética",
  signedIn: true,
  capabilities: undefined as unknown,
  deletion: undefined as unknown,
  remove: vi.fn(),
  signOut: vi.fn(),
  clearAuth: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => state.navigate,
  Link: (props: { to: string; params?: Record<string, string>; children: React.ReactNode }) => (
    <a href={props.to.replace(/\$(\w+)/g, (_, name: string) => props.params![name]!)}>
      {props.children}
    </a>
  ),
}));
vi.mock("./auth", () => ({
  authClient: {
    signOut: state.signOut,
    useSession: () => ({ data: { session: { id: "s1" }, user: { twoFactorEnabled: false } } }),
  },
}));
vi.mock("convex/react", () => ({
  useConvex: () => ({ clearAuth: state.clearAuth }),
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(fn) === "account:remove" ? state.remove : vi.fn(),
  useAction: () => vi.fn(),
  useQuery: (fn: Parameters<typeof getFunctionName>[0]) =>
    ({
      "access:session": state.signedIn
        ? { name: state.name, email: "ana@exemplo.invalid", role: null }
        : null,
      "account:capabilities": state.capabilities,
      "account:deletion": state.deletion,
    })[getFunctionName(fn)],
}));

import { AccountSettings } from "./account-settings";
import { rememberOrganization, rememberedOrganization } from "./session-handoff";

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  localStorage.clear();
  state.name = "Ana Sintética";
  state.signedIn = true;
  state.capabilities = undefined;
  state.deletion = undefined;
});

it("só permite salvar um nome diferente do nome da conta", () => {
  render(<AccountSettings />);
  const input = screen.getByRole("textbox", { name: "Nome" });
  const save = screen.getByRole<HTMLButtonElement>("button", { name: "Salvar nome" });
  expect(save.disabled).toBe(true);
  fireEvent.change(input, { target: { value: "Ana Maria" } });
  expect(save.disabled).toBe(false);
  fireEvent.change(input, { target: { value: " Ana Sintética " } });
  expect(save.disabled).toBe(true);
});

it("substitui a edição pelo novo nome salvo quando a sessão muda", () => {
  const { rerender } = render(<AccountSettings />);
  const save = () => screen.getByRole<HTMLButtonElement>("button", { name: "Salvar nome" });
  fireEvent.change(screen.getByRole("textbox", { name: "Nome" }), {
    target: { value: "Ana Maria" },
  });
  expect(save().disabled).toBe(false);

  state.name = "Ana Silva";
  rerender(<AccountSettings />);
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Nome" }).value).toBe("Ana Silva");
  expect(save().disabled).toBe(true);
});

it("com organizações, a exclusão dá lugar à lista do que falta resolver em cada uma", () => {
  state.deletion = {
    blockers: [
      { organizationId: "o1", name: "Padaria", slug: "padaria", role: "owner", onlyOwner: true },
      { organizationId: "o2", name: "Oficina", slug: "oficina", role: "owner", onlyOwner: false },
      { organizationId: "o3", name: "Mercado", slug: "mercado", role: "viewer", onlyOwner: false },
    ],
    more: true,
  };
  const { rerender } = render(<AccountSettings />);
  const items = screen.getAllByRole("listitem");
  expect(items.map((item) => item.textContent)).toEqual([
    "PadariaProprietário · único proprietário · endereço padaria",
    "OficinaProprietário · endereço oficina",
    "MercadoLeitura · endereço mercado",
  ]);
  expect(screen.getByRole("link", { name: "Padaria" }).getAttribute("href")).toBe("/app/padaria");
  expect(screen.getByText(/saia de todas as organizações/)).toBeTruthy();
  expect(screen.getByText("Há mais organizações além destas.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Excluir conta" })).toBeNull();

  // The list is complete: nothing says there is more.
  state.deletion = { ...(state.deletion as object), more: false };
  rerender(<AccountSettings />);
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  expect(screen.queryByText("Há mais organizações além destas.")).toBeNull();
});

it("excluir a conta encerra a sessão deste navegador e leva ao login", async () => {
  state.deletion = { blockers: [], more: false };
  rememberOrganization("padaria");
  let removed!: () => void, signedOut!: () => void;
  state.remove.mockReturnValue(new Promise<void>((resolve) => (removed = resolve)));
  state.signOut.mockReturnValue(new Promise<void>((resolve) => (signedOut = resolve)));
  const { rerender } = render(<AccountSettings />);
  fireEvent.change(screen.getByLabelText(/Para confirmar, digite o e-mail da conta/), {
    target: { value: "ana@exemplo.invalid" },
  });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Excluir conta" })));
  expect(state.remove.mock.calls).toEqual([[{ confirmation: "ana@exemplo.invalid" }]]);
  // Nothing ends before the server answers that the account is gone.
  expect(state.signOut).not.toHaveBeenCalled();

  // The session goes with the account, so the form leaves the page before the answer is handled.
  state.signedIn = false;
  rerender(<AccountSettings />);
  expect(screen.queryByRole("button", { name: /Excluir|Excluindo/ })).toBeNull();
  await act(async () => removed());
  expect(state.signOut).toHaveBeenCalledTimes(1);
  // The login would send a session still open back to the console.
  expect(state.navigate).not.toHaveBeenCalled();

  await act(async () => signedOut());
  expect(state.clearAuth).toHaveBeenCalledTimes(1);
  expect(rememberedOrganization()).toBeUndefined();
  expect(state.navigate.mock.calls).toEqual([[{ to: "/login", search: {} }]]);
});
