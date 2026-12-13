// @vitest-environment jsdom
import { createElement, type ComponentProps } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { ConvexError } from "convex/values";
import { Reprocess } from "./document-reprocess";
import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../../platform/convex/_generated/api";

type OperationState = NonNullable<FunctionReturnType<typeof api.operations.get>>["state"];

const mock = vi.hoisted(() => ({
  run: vi.fn(),
  operation: undefined as { state: OperationState } | undefined,
}));
vi.mock("convex/react", () => ({
  useMutation: () => mock.run,
  useQuery: (_reference: unknown, args: unknown) => (args === "skip" ? undefined : mock.operation),
  usePaginatedQuery: vi.fn(),
}));
const props = {
  org: { slug: "equipe", capabilities: { manageOrganization: false } },
  scope: {
    organizationId: "org",
    companyId: "company",
    environment: "sandbox",
  },
  documentId: "document",
} as ComponentProps<typeof Reprocess>;
/** The idempotency key of the `call`-th request, failing the test when it was not made. */
const keyOf = (call: number) => {
  const key = mock.run.mock.calls[call]?.[0].key;
  if (!key) throw new Error(`No request ${call}`);
  return key;
};
const button = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "Reprocessar XML atual" });
beforeEach(() => {
  mock.run.mockReset().mockResolvedValue({ operationId: "operation" });
  mock.operation = undefined;
});
afterEach(cleanup);

it.each(["succeeded", "failed"] as const)(
  "permite nova solicitação após %s e preserva a nova chave se a resposta se perde",
  async (state) => {
    const user = userEvent.setup();
    const view = render(createElement(Reprocess, props));
    await user.click(button());
    await waitFor(() => expect(button().disabled).toBe(true));
    const firstKey = keyOf(0);
    mock.operation = { state };
    view.rerender(createElement(Reprocess, props));
    expect(button().disabled).toBe(false);
    mock.run.mockRejectedValueOnce(new Error("response lost"));
    await user.click(button());
    await screen.findByRole("alert");
    const secondKey = keyOf(1);
    expect(secondKey).not.toBe(firstKey);
    expect(button().disabled).toBe(false);
    await user.click(button());
    expect(mock.run).toHaveBeenCalledTimes(3);
    expect(keyOf(2)).toBe(secondKey);
  },
);

it.each(["queued", "running", "retry_wait", "reconciling", "paused"] as const)(
  "não abre operação concorrente enquanto a anterior está %s",
  async (state) => {
    const user = userEvent.setup();
    const view = render(createElement(Reprocess, props));
    await user.click(button());
    mock.operation = { state };
    view.rerender(createElement(Reprocess, props));
    expect(button().disabled).toBe(true);
    await user.click(button());
    expect(mock.run).toHaveBeenCalledTimes(1);
  },
);

it.each([
  [
    "NOT_FOUND",
    "Empresa, documento ou arquivo indisponível, ou seu acesso mudou. Recarregue a página.",
  ],
  [
    "SCOPE_DENIED",
    "Seu papel não permite reprocessar. Peça a um proprietário, administrador ou operador.",
  ],
  ["UNAUTHENTICATED", "Sua sessão terminou. Entre novamente para continuar."],
  [
    "NOVO_CODIGO",
    "O servidor recusou a ação. Recarregue a página para ver a situação atual e tente novamente.",
  ],
])("a request refused with %s says the cause the server gave", async (code, says) => {
  const user = userEvent.setup();
  mock.run.mockRejectedValueOnce(new ConvexError({ code }));
  render(createElement(Reprocess, props));
  await user.click(button());
  expect((await screen.findByRole("alert")).textContent).toBe(says);
});
