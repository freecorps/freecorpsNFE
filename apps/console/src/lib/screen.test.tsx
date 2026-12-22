// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { afterEach, expect, it } from "vite-plus/test";
import { ScreenAnnouncer, useRecordTitle } from "./screen";

afterEach(cleanup);

/** A detail whose record arrives later, as a subscription's answer would. */
function Detail() {
  const [name, setName] = useState<string | null>(null);
  useRecordTitle(name);
  return (
    <>
      <h1>{name ?? "Carregando"}</h1>
      <button onClick={() => setName("NFS-e 42")}>Responder</button>
    </>
  );
}

it("a aba nomeia o registro aberto e volta ao nome da tela ao sair dele", async () => {
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <ScreenAnnouncer />
        <Outlet />
      </>
    ),
  });
  const issuances = createRoute({
    getParentRoute: () => rootRoute,
    path: "/issuances",
    staticData: { title: "Emissões NFS-e" },
    component: Detail,
  });
  const members = createRoute({
    getParentRoute: () => rootRoute,
    path: "/members",
    staticData: { title: "Membros" },
    component: () => <h1>Membros</h1>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([issuances, members]),
    history: createMemoryHistory({ initialEntries: ["/issuances"] }),
  });
  await router.load();
  render(<RouterProvider router={router} />);
  await screen.findByRole("heading", { name: "Carregando" });
  // While the record loads, the tab names only the screen.
  expect(document.title).toBe("Emissões NFS-e · Freecorps Fiscal");

  fireEvent.click(screen.getByRole("button", { name: "Responder" }));
  await screen.findByRole("heading", { name: "NFS-e 42" });
  expect(document.title).toBe("NFS-e 42 · Emissões NFS-e · Freecorps Fiscal");

  await act(async () => router.history.push("/members"));
  await screen.findByRole("heading", { name: "Membros" });
  expect(document.title).toBe("Membros · Freecorps Fiscal");
});
