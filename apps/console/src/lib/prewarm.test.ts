// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { makeFunctionReference } from "convex/server";
import { expect, it, vi } from "vite-plus/test";
import { usePrewarm } from "./prewarm";

vi.unmock("./prewarm");
const client = vi.hoisted(() => ({ prewarmQuery: vi.fn() }));
vi.mock("convex/react", () => ({ useConvex: () => client }));

it("repete a pré-carga só quando muda a consulta, mudam os argumentos ou sai de skip", () => {
  const { rerender, unmount } = renderHook(
    ({ name, id }) =>
      usePrewarm(makeFunctionReference<"query", { id: string }>(name), id ? { id } : "skip"),
    { initialProps: { name: "documents:list", id: "a" } },
  );
  rerender({ name: "documents:list", id: "a" });
  expect(client.prewarmQuery).toHaveBeenCalledTimes(1);
  rerender({ name: "documents:list", id: "b" });
  expect(client.prewarmQuery).toHaveBeenLastCalledWith(
    expect.objectContaining({ args: { id: "b" } }),
  );
  rerender({ name: "documents:get", id: "b" });
  rerender({ name: "documents:get", id: "" });
  expect(client.prewarmQuery).toHaveBeenCalledTimes(3);
  rerender({ name: "documents:get", id: "b" });
  expect(client.prewarmQuery).toHaveBeenCalledTimes(4);
  unmount();
});
