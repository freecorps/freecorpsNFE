// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { Projects } from "./projects";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  lazyRouteComponent: (await importOriginal<typeof import("@tanstack/react-router")>())
    .lazyRouteComponent,
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
  useNavigate: () => vi.fn(),
}));
afterEach(cleanup);

type Props = Parameters<typeof Projects>[0];
const org = (manageIntegrations: boolean) =>
  ({ id: "org", slug: "equipe", capabilities: { manageIntegrations } }) as unknown as Props["org"];

it.each([
  "inexistente",
  // Herdada por todo objeto: não pode passar por seção conhecida (#1022).
  "toString",
])(
  "uma seção inexistente de Integrações é página não encontrada, também para quem gerencia (%s)",
  (section) => {
    render(<Projects org={org(true)} contextKey="ctx" section={section} />);
    expect(screen.getByRole("heading", { name: "Página não encontrada" })).toBeTruthy();
    expect(screen.queryByText("Página indisponível para seu papel")).toBeNull();
    expect(screen.getByRole("link", { name: "Voltar à organização" })).toBeTruthy();
  },
);

it("uma seção que existe continua indisponível para o papel sem integrações", () => {
  render(<Projects org={org(false)} contextKey="ctx" section="projects" />);
  expect(screen.getByRole("heading", { name: "Página indisponível para seu papel" })).toBeTruthy();
});
