// @vitest-environment jsdom
import { Suspense } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { pageSection, retrySections } from "./route-component";
import { ErrorBoundary } from "./route-errors";

afterEach(cleanup);

it("a seção que não baixou é pedida de novo na nova tentativa (#1022)", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const load = vi
    .fn(async () => ({ Secao: () => <p>Conteúdo da seção</p> }))
    .mockRejectedValueOnce(new Error("rede"));
  const Secao = pageSection(load, "Secao");
  await act(async () =>
    render(
      <ErrorBoundary
        fallback={(_, reset) => (
          <button
            onClick={() => {
              retrySections();
              reset();
            }}
          >
            Tentar novamente
          </button>
        )}
      >
        <Suspense fallback={<p>Carregando</p>}>
          <Secao />
        </Suspense>
      </ErrorBoundary>,
    ),
  );
  const retry = screen.getByRole("button", { name: "Tentar novamente" });
  await act(async () => fireEvent.click(retry));
  expect(screen.getByText("Conteúdo da seção")).toBeDefined();
  expect(load).toHaveBeenCalledTimes(2);
});
