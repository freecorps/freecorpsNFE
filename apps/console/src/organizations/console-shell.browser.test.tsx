import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { cdp, page } from "vite-plus/test/browser";
import type {} from "vite-plus/test/browser-playwright";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render, type Rendered } from "../../test/render";
import { brasiliaDayStart } from "../lib/format";
import { AppShell } from "./app-shell";
import { OrganizationStart } from "./organization-home";
import type { Organization } from "./organizations";

const owner: Organization = {
  id: "org" as Organization["id"],
  name: "Equipe Ipê",
  slug: "equipe",
  role: "owner",
  membershipId: "m" as Organization["membershipId"],
  membershipVersion: 1,
  memberCount: 3,
  ownerCount: 1,
  closure: null,
  termsOfUse: null,
  custody: null,
  idleClosure: null,
  delinquency: null,
  capabilities: {
    manageOrganization: true,
    manageMembers: true,
    manageIntegrations: true,
    operateDocuments: true,
    readDocuments: true,
  },
};
type StepRow = [key: string, state: string, companyId?: string | null, reason?: string];
const homeTask = (complete: boolean, ...rows: StepRow[]) => ({
  complete,
  steps: rows.map(([key, state, companyId = null, reason]) => ({
    key,
    state,
    companyId,
    ...(reason ? { reason } : {}),
  })),
});
/** `consoleHome.summary` of an owner who has a demonstration company and a declared one. */
const summary = {
  environment: "sandbox",
  companies: { count: 2, truncated: false },
  month: {
    environment: "sandbox",
    issuances: { authorized: 0, processing: 0, rejected: 0, cancelled: 0 },
    received: 0,
    partial: false,
  },
  tasks: {
    import: {
      ...homeTask(
        false,
        ["company", "done", "demo"],
        ["permission", "done"],
        ["document", "todo", "demo"],
      ),
      demonstrationCompanyId: "demo",
    },
    issue: homeTask(
      false,
      ["company", "done", "c1"],
      ["permission", "done"],
      ["certificate", "todo", "c1"],
      ["profile", "todo", "c1"],
    ),
    capture: homeTask(
      false,
      ["company", "done", "c1"],
      ["certificate", "todo", "c1"],
      ["authorize", "blocked", "c1", "previous"],
      ["start", "blocked", "c1", "previous"],
    ),
    integrate: homeTask(false, ["project", "todo"], ["key", "blocked", null, "previous"]),
  },
};
/** `consoleHome.alerts`, which the Início shares with the bell (#569): nothing pending. */
const alerts = {
  pending: [],
  total: 0,
  rest: [],
  seen: [],
  seenRest: [],
  seenTotal: 0,
  failedImports: 0,
  partial: false,
};
const shownTask = (screen: Rendered) =>
  screen.container.querySelector(".home-task__head h3")?.textContent;
const storedTask = () => localStorage.getItem("fnfe:console-task:equipe");

it.each(["America/Sao_Paulo", "America/Manaus", "Pacific/Auckland", "Pacific/Honolulu"])(
  "o mês do cartão e o da lista começam juntos no fuso %s (#1356, #1511)",
  async (timezoneId) => {
    await cdp().send("Emulation.setTimezoneOverride", { timezoneId });
    try {
      vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 9, 1, 3, 30) });
      const convex = new FakeConvex();
      convex.answer(api.consoleHome.summary, summary);
      convex.answer(api.consoleHome.alerts, alerts);
      await using screen = await render(<OrganizationStart org={owner} contextKey="k" />, {
        convex,
      });
      await expect
        .element(screen.getByRole("link", { name: /Ver emissões/ }))
        .toHaveAttribute("href", "/app/equipe/issuances?env=sandbox&from=2026-10-01");
      await expect.element(screen.getByText(/^outubro de 2026/)).toBeVisible();
      const asked = convex.subscriptions.find(({ name }) => name === "consoleHome:summary");
      expect(asked?.args).toMatchObject({ monthStart: brasiliaDayStart("2026-10-01") });
    } finally {
      vi.useRealTimers();
      await cdp().send("Emulation.setTimezoneOverride", { timezoneId: "" });
    }
  },
);

describe("Início por tarefa (#510)", () => {
  beforeEach(() => localStorage.clear());

  it("trocar de tarefa lembra a escolha e mostra a tarefa escolhida", async () => {
    const convex = new FakeConvex();
    convex.answer(api.consoleHome.summary, summary);
    convex.answer(api.consoleHome.alerts, alerts);
    {
      await using screen = await render(<OrganizationStart org={owner} contextKey="k" />, {
        convex,
        path: "/app/equipe",
      });
      const integrate = screen.getByRole("radio", { name: /Integrar meu sistema/ });
      await integrate.click();
      await expect.element(integrate).toBeChecked();
      expect(storedTask()).toBe("integrar");
      await expect.poll(() => shownTask(screen)).toBe("Integrar meu sistema");
      // Without `?tarefa=`, the address stays as it is.
      expect(screen.router.state.location.href).toBe("/app/equipe");
    }
    await using screen = await render(<OrganizationStart org={owner} contextKey="k" />, {
      convex,
      path: "/app/equipe?tarefa=importar",
    });
    await screen.getByRole("radio", { name: /Capturar NF-e/ }).click();
    // The address follows the choice in place, without a new history entry.
    await expect.poll(() => screen.router.state.location.search).toEqual({ tarefa: "capturar" });
    expect(screen.router.state.location.pathname).toBe("/app/equipe");
    expect(screen.router.history.length).toBe(1);
    expect(storedTask()).toBe("capturar");
  });
});

describe("lateral recolhida", () => {
  const [width, height] = [innerWidth, innerHeight];
  const touch = (enabled: boolean) => cdp().send("Emulation.setTouchEmulationEnabled", { enabled });
  const shell = (
    <AppShell
      account={{ name: "Gestora sintética", role: "Conta" }}
      tools={{ diagnostics: true, prototype: true, components: true }}
      version="abcdef1234"
      onSignOut={() => undefined}
      signingOut={false}
    >
      <h1>Página</h1>
    </AppShell>
  );
  beforeEach(() => localStorage.setItem("freecorps:sidebar", "collapsed"));
  afterEach(async () => {
    localStorage.clear();
    await touch(false);
    await page.viewport(width, height);
  });

  for (const pointer of ["mouse", "toque"])
    it(`com ${pointer} em 768 px de altura, o último item aparece inteiro, acima do rodapé, com o nome`, async () => {
      await touch(pointer === "toque");
      await page.viewport(1280, 768);
      await using screen = await render(shell);
      const area = screen.container.querySelector<HTMLElement>(".app-sidebar__scroll")!;
      // O menu de uma organização chega a 16 itens; sem organização, são cinco.
      const items = area.querySelectorAll<HTMLElement>(".app-nav__item");
      for (let i = items.length; i < 16; i += 1) items[0]!.after(items[0]!.cloneNode(true));
      const last = items[items.length - 1]!;
      last.focus();
      const box = last.getBoundingClientRect();
      const footer = screen.container.querySelector(".app-sidebar__footer")!;
      expect(box.bottom).toBeLessThanOrEqual(footer.getBoundingClientRect().top);
      expect(box.height).toBeGreaterThanOrEqual(pointer === "toque" ? 44 : 36);
      // O balão do nome sai da lateral sem ser cortado, e a área que o recebe não pega o clique.
      const name = last.querySelector(".app-nav__text")!.getBoundingClientRect();
      expect(name.left).toBeGreaterThan(box.right);
      expect(area.getBoundingClientRect().right).toBeGreaterThanOrEqual(name.right);
      expect(
        document.elementFromPoint(name.right + 4, box.top + 4)?.closest("main"),
      ).not.toBeNull();
    });

  // O nome do botão sai do CSS: `display: none` no texto o apagava para o leitor de tela.
  it("os menus só com a inicial mantêm o nome", async () => {
    await page.viewport(1280, 900);
    await using screen = await render(shell);
    const account = screen.getByRole("button", {
      name: "Gestora sintética Conta (menu da conta)",
      exact: true,
    });
    await expect.element(account).toBeVisible();
    // Some da tela, não do nome.
    const text = account.element().querySelector<HTMLElement>(".app-switcher__text")!;
    expect(text.offsetWidth).toBe(1);
  });
});
