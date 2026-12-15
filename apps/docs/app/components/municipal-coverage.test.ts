// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { MunicipalCoverage } from "./municipal-coverage.tsx";

afterEach(cleanup);

it("anuncia o total e mostra só os cinco primeiros municípios até refinar a busca", async () => {
  const page = render(createElement(MunicipalCoverage));
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  const input = page.getByRole("searchbox");
  fireEvent.change(input, { target: { value: "São João" } });
  expect(page.getByRole("status").textContent).toBe(
    "52 municípios encontrados. Veja os cinco primeiros ou refine a busca.",
  );
  expect(page.getAllByText(/IBGE \d{7}/)).toHaveLength(5);
  fireEvent.change(input, { target: { value: "São João/SP" } });
  expect(page.getByRole("status").textContent).toBe("4 municípios encontrados.");
  expect(page.getAllByText(/IBGE \d{7}/)).toHaveLength(4);
});
