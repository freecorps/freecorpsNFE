// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { BootNotice, readBootNotice } from "./boot-notice";
import { bootFailure, showBootFailure } from "./boot-failure";

afterEach(cleanup);

// The notice of console.html (session/boot-loading.css).
const boot =
  '<div class="boot-loading" role="status"><span class="boot-loading__spinner" aria-hidden="true"></span><p class="boot-loading__label">Carregando o painel…</p></div>';

it("o aviso do console.html fica até o router mostrar a primeira rota, sem quadro vazio (#605)", async () => {
  // The page's code arrives when the test says so, and the router would wait for it.
  let arrive!: () => void;
  const code = new Promise<{ default: () => React.ReactNode }>((resolve) => {
    arrive = () => resolve({ default: () => <h1>Painel</h1> });
  });
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: lazyRouteComponent(() => code),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    defaultPendingComponent: () => <p>Carregando a página…</p>,
    defaultPendingMs: 150,
  });
  // What `#root` holds after each commit while the router loads: the notice or a route.
  const root = document.body.appendChild(document.createElement("div"));
  // As console.html: the notice is the first paint, before React.
  root.textContent = "Carregando o painel…";
  const shown: string[] = [];
  const observer = new MutationObserver(() => shown.push(root.textContent ?? ""));
  observer.observe(root, { childList: true, subtree: true, characterData: true });
  const { container } = render(
    <>
      <BootNotice router={router} notice="Carregando o painel…" />
      <RouterProvider router={router} />
    </>,
    { container: root },
  );
  expect(container.textContent).toBe("Carregando o painel…");
  await act(async () => {
    arrive();
    await router.load();
  });
  await screen.findByRole("heading", { name: "Painel" });
  expect(container.textContent).toBe("Painel");
  observer.disconnect();
  expect(shown.at(-1)).toBe("Painel");
  expect(shown.filter((text) => text === "")).toEqual([]);
});

it("o aviso do console.html volta pelo React no meio da tela, com o indicador; um texto estático segue como texto", () => {
  const root = document.body.appendChild(document.createElement("div"));
  root.innerHTML = boot;
  render(<>{readBootNotice(root)}</>, { container: root });
  expect(screen.getByRole("status").textContent).toBe("Carregando o painel…");
  expect(root.querySelector(".boot-loading .boot-loading__spinner")).not.toBeNull();
  cleanup();
  root.textContent = "Termos de uso";
  expect(readBootNotice(root)).toBe("Termos de uso");
  root.remove();
});

it("o indicador do React continua no ângulo em que o do HTML estava, sem salto", () => {
  const root = document.body.appendChild(document.createElement("div"));
  root.innerHTML = boot;
  // The HTML spinner has turned for 1234 ms when main reads it, and React commits 66 ms later.
  const now = vi.spyOn(performance, "now").mockReturnValue(5000);
  const spinner = root.querySelector(".boot-loading__spinner")!;
  Object.assign(spinner, { getAnimations: () => [{ currentTime: 1234 }] });
  const notice = readBootNotice(root);
  now.mockReturnValue(5066);
  render(<>{notice}</>, { container: root });
  const drawn = root.querySelector<HTMLElement>(".boot-loading__spinner")!;
  expect(drawn).not.toBe(spinner);
  expect(drawn.style.animationDelay).toBe("-1300ms");
  now.mockRestore();
  cleanup();
  root.remove();
});

it("a falha de carga troca o texto do aviso, no mesmo lugar, e tira o indicador", () => {
  const root = document.body.appendChild(document.createElement("div"));
  root.innerHTML = boot;
  showBootFailure(root);
  expect(root.querySelector(".boot-loading__spinner")).toBeNull();
  expect(root.querySelector(".boot-loading__label")?.textContent).toBe(bootFailure);
  // Without the notice (a static legal page), the failure takes the root, as before.
  root.innerHTML = "<p>Termos de uso</p>";
  showBootFailure(root);
  expect(root.textContent).toBe(bootFailure);
  root.remove();
});
