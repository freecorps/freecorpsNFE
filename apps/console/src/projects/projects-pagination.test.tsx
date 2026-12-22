// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { More } from "../lib/load-more";

afterEach(cleanup);

it("loads another page inside a grant form without saving the selected grant", () => {
  const save = vi.fn(),
    loadMore = vi.fn();
  render(
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <More list="empresas" status="CanLoadMore" results={[]} loadMore={loadMore} />
      <button type="submit">Salvar concessão</button>
    </form>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Carregar mais empresas" }));
  expect(loadMore).toHaveBeenCalledExactlyOnceWith(20);
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Salvar concessão" }));
  expect(save).toHaveBeenCalledOnce();
});

it("diz quantos itens chegaram, também quando o botão some na última página (#1027)", () => {
  const page = (status: string, items: number) => (
    <More list="convites" status={status} results={Array(items).fill(0)} loadMore={vi.fn()} />
  );
  const view = render(page("CanLoadMore", 20));
  // An item that arrives by itself is not a page the person asked for.
  view.rerender(page("CanLoadMore", 21));
  expect(screen.queryByRole("status")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Carregar mais convites" }));
  view.rerender(page("LoadingMore", 21));
  const status = screen.getByRole("status");
  expect(status.textContent).toBe("");
  view.rerender(page("CanLoadMore", 41));
  expect(status.textContent).toBe("20 itens novos na lista de convites.");
  fireEvent.click(screen.getByRole("button", { name: "Carregar mais convites" }));
  view.rerender(page("LoadingMore", 41));
  view.rerender(page("Exhausted", 42));
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByRole("status")).toBe(status);
  expect(status.textContent).toBe("1 item novo na lista de convites. Não há mais itens.");
});
