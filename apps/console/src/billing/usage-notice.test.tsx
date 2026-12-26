// @vitest-environment jsdom
// The quota and plan notice in the real screens: owners and admins get the path and the link to
// Uso e plano; the other roles, the text asking a manager, without a link. The refusals carry the
// server's codes (`QUOTA_EXCEEDED`, `PLAN_INACTIVE`, platform/convex/lib/usageCore.ts).
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { ImportFlow } from "../imports/imports";
import type { Organization } from "../organizations/organizations";
import { UsageGuidance, usageMessages } from "./usage-errors";

const state = vi.hoisted(() => ({
  // The sandbox deployment, confirmed: the fiscal screens wait for it before any query.
  queries: { "deployment:current": { environment: "sandbox" } } as Record<string, unknown>,
  pages: {} as Record<string, unknown[]>,
  search: {} as Record<string, unknown>,
  mutate: vi.fn(),
  query: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: state.query }),
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args?: unknown) =>
    args === "skip" ? undefined : state.queries[getFunctionName(fn)],
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
    state.mutate(getFunctionName(fn), args),
  usePaginatedQuery: (fn: Parameters<typeof getFunctionName>[0]) => ({
    results: state.pages[getFunctionName(fn)] ?? [],
    status: "Exhausted",
    loadMore: vi.fn(),
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  useParams: () => ({ organizationSlug: "equipe" }),
  useSearch: () => state.search,
  useNavigate: () => vi.fn(async () => {}),
  Link: ({
    children,
    to,
    params,
  }: {
    children: ReactNode;
    to: string;
    params?: Record<string, string>;
  }) => (
    <a href={Object.entries(params ?? {}).reduce((path, [k, v]) => path.replace(`$${k}`, v), to)}>
      {children}
    </a>
  ),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  state.queries = { "deployment:current": { environment: "sandbox" } };
  state.pages = {};
  state.search = {};
});

const orgAs = (manager: boolean) =>
  ({
    id: "org",
    slug: "equipe",
    name: "Equipe Sintética",
    role: manager ? "owner" : "operator",
    capabilities: { manageOrganization: manager, operateDocuments: true },
  }) as unknown as Organization;
const roles = [
  ["gestor", true],
  ["operador", false],
] as const;
function expectNotice(notice: Element, manager: boolean) {
  const link = notice.querySelector("a");
  if (manager) {
    expect(notice.textContent).toMatch(/Organização › Uso e plano/);
    expect(link?.textContent).toBe("Abrir Uso e plano");
    expect(link?.getAttribute("href")).toBe("/app/equipe/usage");
  } else {
    expect(notice.textContent).toMatch(/Fale com um gestor da organização/);
    expect(notice.textContent).not.toMatch(/Organização › Uso e plano/);
    expect(link).toBeNull();
  }
}

// #1290: a manager changes or renews the plan in Uso e plano, without asking Freecorps.
describe("quem resolve a cota e a vigência", () => {
  it.each([
    [
      "QUOTA_EXCEEDED",
      /Confira o consumo e, se preciso, mude o plano/,
      /para mudar o plano/,
      /atingiu o limite do plano/,
    ],
    [
      "PLAN_INACTIVE",
      /Renove ou contrate/,
      /para renovar ou contratar o plano/,
      /fora da vigência/,
    ],
  ])("%s orienta cada papel", (code, asManager, asMember, neutral) => {
    for (const [manager, action] of [
      [true, asManager],
      [false, asMember],
    ] as const) {
      const { container, unmount } = render(<UsageGuidance code={code} org={orgAs(manager)} />);
      expectNotice(container, manager);
      expect(container.textContent).toMatch(action);
      expect(container.textContent).not.toMatch(/Freecorps/);
      // The checkout refuses the Personalizado, whose way out is the support (billing.ts).
      expect(/No Personalizado, fale com o suporte\./.test(container.textContent)).toBe(manager);
      unmount();
    }
    expect(usageMessages[code]).toMatch(neutral);
    expect(usageMessages[code]).toMatch(/administradores cuidam do plano em Uso e plano/);
    expect(usageMessages[code]).toMatch(/se você não é gestor, fale com um deles/);
  });
  // #1416: the code stops both environments, and only Production needs a paid plan.
  it.each(roles)("PLAN_REQUIRED diz que o plano Sandbox serve no Sandbox (%s)", (_, manager) => {
    const { container } = render(<UsageGuidance code="PLAN_REQUIRED" org={orgAs(manager)} />);
    expectNotice(container, manager);
    for (const text of [container.textContent, usageMessages.PLAN_REQUIRED]) {
      expect(text).toMatch(/No Sandbox, o plano Sandbox, sem custo, serve/);
      expect(text).toMatch(/a Produção exige um plano pago/);
      expect(text).toMatch(/proprietário (ativa|para ativar) o Sandbox/);
    }
  });
});
describe("importação", () => {
  const scope = {
    organizationId: "org",
    companyId: "company",
    environment: "sandbox",
  } as unknown as Parameters<typeof ImportFlow>[0]["scope"];
  async function importOne() {
    const file = new File(["<xml/>"], "nota.xml", { type: "application/xml" });
    Object.defineProperty(file, "arrayBuffer", { value: async () => new ArrayBuffer(6) });
    vi.stubGlobal("crypto", {
      randomUUID: () => "intent",
      subtle: { digest: async () => new Uint8Array(32).buffer },
    });
    await act(async () =>
      fireEvent.change(screen.getByLabelText("Arraste os XMLs aqui ou escolha os arquivos"), {
        target: { files: [file] },
      }),
    );
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Importar arquivos" })),
    );
  }

  it.each(roles)("cota esgotada ao reservar: aviso pelo papel (%s)", async (_, manager) => {
    state.queries["imports:recent"] = [];
    state.mutate.mockRejectedValue(new ConvexError({ code: "QUOTA_EXCEEDED", metric: "imports" }));
    render(<ImportFlow scope={scope} writable organizationSlug="equipe" org={orgAs(manager)} />);
    await importOne();
    expect(state.mutate).toHaveBeenCalledWith("imports:reserve", expect.anything());
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/Esta operação atingiu o limite do plano/);
    expectNotice(alert, manager);
  });

  // ADR 0010: the free tier's Production refuses a new import by its notes, not its files.
  it.each([
    [100, "A organização chegou ao limite de 100 notas novas do mês em Produção."],
    [undefined, "A organização chegou ao limite de notas novas do mês em Produção."],
  ])(
    "recusa pela cota de notas (limite %s) diz que é o limite de notas novas",
    async (limit, text) => {
      state.queries["imports:recent"] = [];
      state.mutate.mockRejectedValue(
        new ConvexError({
          code: "QUOTA_EXCEEDED",
          metric: "documents",
          environment: "production",
          period: "2026-10",
          ...(limit === undefined ? {} : { limit }),
        }),
      );
      render(<ImportFlow scope={scope} writable organizationSlug="equipe" org={orgAs(true)} />);
      await importOne();
      const alert = screen.getByRole("alert");
      expect(alert.textContent).toContain(`${text} Esta operação atingiu o limite do plano.`);
      expectNotice(alert, true);
    },
  );
});
