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

it("diz com quantos itens a lista ficou, também quando o botão some na última página (#1027)", () => {
  const page = (status: string, items: number) => (
    <More list="convites" status={status} results={Array(items).fill(0)} loadMore={vi.fn()} />
  );
  const view = render(page("CanLoadMore", 20));
  // The region exists, empty, before anything is said: a reader may ignore one that comes later.
  const status = screen.getByRole("status");
  const ask = (loaded: number) => {
    fireEvent.click(screen.getByRole("button", { name: "Carregar mais convites" }));
    view.rerender(page("LoadingMore", loaded));
    // Emptied by the request, so the same text said twice in a row is a change both times.
    expect(status.textContent).toBe("");
  };
  // An item that arrives by itself is not a page the person asked for.
  view.rerender(page("CanLoadMore", 21));
  expect(status.textContent).toBe("");
  ask(21);
  // Two other items came in during the wait: the total holds, a count of the page would not.
  view.rerender(page("LoadingMore", 23));
  view.rerender(page("CanLoadMore", 43));
  expect(status.textContent).toBe("Lista de convites agora com 43 itens.");
  view.rerender(page("CanLoadMore", 44));
  expect(status.textContent).toBe("Lista de convites agora com 43 itens.");
  ask(44);
  // The page came empty and an item left meanwhile.
  view.rerender(page("CanLoadMore", 43));
  expect(status.textContent).toBe("Lista de convites agora com 43 itens.");
  ask(43);
  view.rerender(page("Exhausted", 1));
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByRole("status")).toBe(status);
  expect(status.textContent).toBe("Lista de convites agora com 1 item. Não há mais itens.");
  // Another filter starts the list over, and the words were about the previous one.
  view.rerender(page("LoadingFirstPage", 0));
  expect(status.textContent).toBe("");
});

it("uma consulta que volta do cache não herda o pedido nem o aviso da anterior (#1027)", () => {
  // The cache answers at once, so the list never goes through "LoadingFirstPage": the key says it.
  const page = (filter: string, status: string, items: number) => (
    <More
      key={filter}
      list="eventos"
      status={status}
      results={Array(items).fill(0)}
      loadMore={vi.fn()}
    />
  );
  const ask = () => fireEvent.click(screen.getByRole("button", { name: "Carregar mais eventos" }));
  const view = render(page("falhas", "CanLoadMore", 20));
  ask();
  view.rerender(page("falhas", "LoadingMore", 20));
  view.rerender(page("todos", "CanLoadMore", 20));
  expect(screen.getByRole("status").textContent).toBe("");
  ask();
  view.rerender(page("todos", "Exhausted", 23));
  expect(screen.getByRole("status").textContent).toContain("agora com 23 itens");
  view.rerender(page("falhas", "CanLoadMore", 40));
  expect(screen.getByRole("status").textContent).toBe("");
});
