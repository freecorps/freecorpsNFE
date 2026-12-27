// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { organizationCapabilities } from "@freecorps/contracts/organizations";
import type { Organization } from "../organizations/organizations";
import { Onboarding } from "./onboarding";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
  useNavigate: () => vi.fn(),
}));
vi.mock("convex/react", () => ({ useMutation: () => vi.fn() }));
vi.mock("../lib/convex-query", () => ({
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
  useQuery: () => ({
    mode: "manual",
    company: { id: "c1", name: "Padaria Ipê", kind: "declared" },
    guidanceDismissed: false,
    version: 1,
    canManage: false,
    firstDocument: "pending-import",
    certificateRequired: false,
  }),
}));
afterEach(cleanup);

it.each([
  { role: "operator", link: "Importar XML e acompanhar resultados", sends: true },
  { role: "viewer", link: "Acompanhar importações", sends: false },
  // Desenvolvedor reads no documents in the console: the import page would only refuse them.
  { role: "developer", link: null, sends: false },
] as const)("primeiros passos oferecem ao papel $role só o que ele faz (#1385)", (row) => {
  const org = { id: "org", slug: "org", capabilities: organizationCapabilities(row.role) };
  render(<Onboarding org={org as unknown as Organization} contextKey="k" />);
  const links = screen
    .getAllByRole("link")
    .filter((a) => a.getAttribute("href")!.endsWith("/imports"));
  expect(links.map((a) => a.textContent)).toEqual(row.link ? [row.link] : []);
  expect(screen.queryByText(/quem envia é um Operador/) === null).toBe(row.sends);
});
