// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";

const state = vi.hoisted(() => ({ name: "Ana Sintética", capabilities: undefined as unknown }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock("./auth", () => ({
  authClient: {
    signOut: vi.fn(),
    useSession: () => ({ data: { session: { id: "s1" }, user: { twoFactorEnabled: false } } }),
  },
}));
vi.mock("convex/react", () => ({
  useConvex: () => ({ clearAuth: vi.fn() }),
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
  useQuery: (fn: Parameters<typeof getFunctionName>[0]) =>
    ({
      "access:session": { name: state.name, email: "ana@exemplo.invalid", role: null },
      "account:capabilities": state.capabilities,
    })[getFunctionName(fn)],
}));

import { AccountSettings } from "./account-settings";

afterEach(() => {
  cleanup();
  state.name = "Ana Sintética";
  state.capabilities = undefined;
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
