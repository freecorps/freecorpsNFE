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
  org: { slug: "equipe", capabilities: { manageOrganization: false } },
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
  [
    run({ state: "retry_wait", code: "SWEEP_CONTINUES", done: false, live: true, requested: 1 }),
    /1 enviado para reprocessamento/,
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

it("shows unfinished children in danger and offers a new run for them", () => {
  mock.status = run({ requested: 2, reprocessed: 1, failed: 1 });
  render(createElement(RefusalReprocess, props));
  expect(screen.getByRole("status").textContent).toMatch(
    /^Concluído: 1 entrou no histórico da nota, 0 continuam recusados, 1 não concluiu\. Um novo pedido abre outra execução, que pega só o que sobrou\./,
  );
  expect(screen.getByRole("link", { name: "Abrir em Operação e suporte" })).toBeTruthy();
  expect(action()).toBeTruthy();
});

it("keeps one live region when the tone changes", () => {
  mock.status = run({ state: "running", done: false, live: true, requested: 1 });
  const view = render(createElement(RefusalReprocess, props));
  const region = screen.getByRole("status");
  mock.status = run({ state: "paused", code: "ACCESS_REVOKED", done: false });
  view.rerender(createElement(RefusalReprocess, props));
  expect(screen.getByRole("status")).toBe(region);
  expect(region.textContent).toMatch(/parou e não pode ser retomada/);
});
