// @vitest-environment jsdom
import { createElement, type ComponentProps, type ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { RefusalReprocess } from "./refusal-reprocess";
import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../../platform/convex/_generated/api";

type Status = FunctionReturnType<typeof api.refusalReprocess.status>;
const mock = vi.hoisted(() => ({
  request: vi.fn(),
  status: undefined as unknown,
}));
vi.mock("convex/react", () => ({
  useMutation: () => mock.request,
  useQuery: () => mock.status,
  usePaginatedQuery: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, search }: { children: ReactNode; search: { ref?: string } }) =>
    createElement(
      "a",
      { href: search.ref ? `/operations?ref=${search.ref}` : "/operations" },
      children,
    ),
}));
const props = {
  org: { slug: "equipe", capabilities: { manageOrganization: true } },
  scope: { organizationId: "org", companyId: "company", environment: "production" },
  canRequest: true,
} as ComponentProps<typeof RefusalReprocess>;
const run = (status: Partial<NonNullable<Status>>): Status => ({
  operationId: "op" as never,
  state: "succeeded",
  code: null,
  done: true,
  live: false,
  requested: 3,
  busy: 0,
  reprocessed: 0,
  stillRefused: 0,
  failed: 0,
  pending: 0,
  partial: false,
  ...status,
});
const action = () => screen.queryByRole("button", { name: "Reprocessar recusas técnicas" });
beforeEach(() => {
  mock.request.mockReset().mockResolvedValue({ operationId: "op", reused: false });
  mock.status = null;
});
afterEach(cleanup);

it("asks once for the company and environment, and offers again after a refused request", async () => {
  const user = userEvent.setup();
  mock.request.mockRejectedValueOnce(new Error("response lost"));
  render(createElement(RefusalReprocess, props));
  await user.click(action()!);
  expect(mock.request).toHaveBeenCalledWith(props.scope);
  expect((await screen.findByRole("alert")).textContent).toMatch(/o pedido não se repete/);
  await user.click(action()!);
  expect(mock.request).toHaveBeenCalledTimes(2);
});

it.each([
  [
    run({ state: "queued", done: false, live: true, requested: 0 }),
    /^Pedido registrado. Procurando originais recusados .*: 0 enviados/,
  ],
])("follows a live run without offering a second one (%#)", (status, text) => {
  mock.status = status;
  render(createElement(RefusalReprocess, props));
  expect(action()).toBeNull();
  expect(screen.getByRole("status").textContent).toMatch(text);
  expect(screen.getByText(/pedir de novo devolve a mesma execução/)).toBeTruthy();
});

it("never reads as concluded while a reprocessing is pending or the count is partial", () => {
  for (const status of [
    run({ requested: 3, reprocessed: 2, pending: 1 }),
    run({ requested: 450, reprocessed: 200, partial: true }),
    run({ state: "running", done: false, live: true, requested: 3, reprocessed: 3 }),
  ]) {
    mock.status = status;
    const view = render(createElement(RefusalReprocess, props));
    expect(screen.getByRole("status").textContent).not.toMatch(/Concluído/);
    view.unmount();
  }
  mock.status = run({ requested: 450, reprocessed: 199, stillRefused: 1, partial: true });
  render(createElement(RefusalReprocess, props));
  expect(screen.getByRole("status").textContent).toMatch(
    /^450 originais enviados .* Contagem parcial, dos 200 primeiros: 199 entraram no histórico da nota, 1 continua recusado, 0 em andamento\.$/,
  );
});

it("only leads to Operação e suporte who opens the page (#1356)", () => {
  mock.status = run({ failed: 1 });
  const link = () => screen.queryByRole("link", { name: "Abrir em Operação e suporte" });
  const { rerender } = render(createElement(RefusalReprocess, props));
  expect(link()?.getAttribute("href")).toBe("/operations?ref=op");
  const org = { slug: "equipe", capabilities: { manageOrganization: false } };
  rerender(createElement(RefusalReprocess, { ...props, org }));
  expect(link()).toBeNull();
});
