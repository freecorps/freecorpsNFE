// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { makeFunctionReference } from "convex/server";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { ErrorBoundary } from "../lib/route-errors";
import { useContent } from "./content";
import { ReadLimit } from "./read-limit";

const run = vi.hoisted(() => vi.fn());
vi.mock("../lib/convex-query", () => ({ useQuery: () => "token" }));
vi.mock("convex/react", () => ({ useAction: () => run }));

const token = makeFunctionReference<"query", { id: string }, string>("contentRead:testToken");
const read = makeFunctionReference<"action", { id: string }, string>("node:testRead");

function Part({ id }: { id: string }) {
  return <p>{useContent(token, read, { id }) ?? "carregando"}</p>;
}
const show = (id: string) =>
  render(
    <ErrorBoundary fallback={() => <p>erro da página</p>}>
      <h1>Documento</h1>
      <ReadLimit>
        <Part id={id} />
      </ReadLimit>
    </ErrorBoundary>,
  );
const refused = (code: string) => new ConvexError({ code });

beforeEach(() => {
  run.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(cleanup);

it("keeps a refused read in its place and reads again only when the person asks (#1268)", async () => {
  run.mockRejectedValueOnce(refused("RATE_LIMITED"));
  show("limite");
  await act(async () => {});
  expect(screen.getByRole("alert").textContent).toContain("Aguarde um minuto");
  expect(screen.getByText("Documento")).toBeTruthy();
  expect(run).toHaveBeenCalledTimes(1);

  run.mockResolvedValueOnce("conteúdo");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
  });
  expect(screen.getByText("conteúdo")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(run).toHaveBeenCalledTimes(2);
});

it("hands any other failure to the page (#1268)", async () => {
  run.mockRejectedValueOnce(refused("ACCESS_DENIED"));
  show("outra");
  await act(async () => {});
  expect(screen.getByText("erro da página")).toBeTruthy();
});
