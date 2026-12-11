// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { Keys } from "./project-keys";

const state = vi.hoisted(() => ({ keys: [] as unknown[] }));
vi.mock("../lib/convex-query", () => ({
  usePaginatedQuery: () => ({ results: state.keys, status: "Exhausted", loadMore: vi.fn() }),
}));
vi.mock("convex/react", () => ({ useAction: () => vi.fn(), useMutation: () => vi.fn() }));
vi.mock("../session/recent-login", async (original) => ({
  ...(await original<typeof import("../session/recent-login")>()),
  useRecentLogin: () => ({ ready: true, required: false, confirm: vi.fn() }),
}));
vi.mock("../lib/product-environment", () => ({
  useProductEnvironment: () => ({ environment: "sandbox", offered: ["sandbox"], choose: vi.fn() }),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a href="/rota">{children}</a>,
}));
afterEach(cleanup);

type Props = Parameters<typeof Keys>[0];
const key = (id: string, companyIds: string[]) => ({
  id,
  name: `Chave ${id}`,
  prefix: `fnfe_${id}`,
  environment: "sandbox",
  scopes: ["documents:read"],
  companyIds,
  expiresAt: Date.UTC(2099, 0, 1),
  revokedAt: null,
  createdAt: Date.UTC(2026, 0, 1),
  lastUsedAt: null,
});

it("conta as empresas de cada chave no singular e no plural (#732)", () => {
  state.keys = [key("k1", ["c1"]), key("k2", ["c1", "c2"])];
  render(
    <Keys
      org={{ id: "org", slug: "org", role: "owner" } as unknown as Props["org"]}
      contextKey="ctx"
      project={{ id: "p1", name: "ERP", state: "active" } as unknown as Props["project"]}
      grants={[] as Props["grants"]}
    />,
  );
  expect(screen.getByText(/· 1 empresa$/)).toBeTruthy();
  expect(screen.getByText(/· 2 empresas$/)).toBeTruthy();
  expect(document.body.textContent).not.toContain("empresa(s)");
});
