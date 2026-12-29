import { ConvexError } from "convex/values";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render } from "../../test/render";
import { OrganizationStart } from "./organization-home";
import type { Organization } from "./organizations";
import { AlertsBell } from "./sidebar-tools";

const owner = {
  id: "org",
  slug: "equipe",
  name: "Equipe",
  role: "owner",
  membershipId: "m1",
  membershipVersion: 1,
  capabilities: { operateDocuments: true, readDocuments: true },
} as unknown as Organization;
type Item = ReturnType<typeof rejected>;
const rejected = (
  recordId: string,
  environment: "production" | "sandbox",
  companyName: string,
) => ({
  kind: "issuance-rejected",
  companyId: "c1",
  companyName,
  recordId,
  environment,
  at: Date.UTC(2026, 11, 18, 18),
  version: 7,
});
const real = rejected("i1", "production", "IPÊ TECNOLOGIA DA INFORMAÇÃO E SERVIÇOS LTDA");
const tests = rejected("i2", "sandbox", "Ipê Serviços");
const REAL = "Emissão de NFS-e (Produção) rejeitada";
const TEST = "Emissão de NFS-e (Sandbox) rejeitada";

/** The bell's server: each mark moves the item between the two lists, as `setAlertsSeen` does. */
function server(items: Item[], before?: (marked: Item[]) => Promise<void> | void) {
  const convex = new FakeConvex();
  const seen = new Set<string>();
  const answer = () => {
    const pending = items.filter((item) => !seen.has(item.recordId));
    const marked = items.filter((item) => seen.has(item.recordId));
    convex.answer(api.consoleHome.alerts, {
      pending: pending.slice(0, 10),
      total: pending.length,
      rest: pending.slice(10),
      seen: marked.slice(0, 50),
      seenRest: marked.slice(50),
      seenTotal: marked.length,
      failedImports: 0,
      partial: false,
    });
  };
  answer();
  convex.answer(api.deployment.current, { environment: "sandbox" });
  convex.answer(api.consoleHome.summary, {
    environment: "sandbox",
    companies: { count: 1, truncated: false },
    month: {
      environment: "sandbox",
      issuances: { authorized: 0, processing: 0, rejected: 2, cancelled: 0 },
      received: 0,
      partial: false,
    },
    tasks: { import: null, issue: null, capture: null, integrate: null },
  });
  convex.handle(api.consoleHome.setAlertsSeen, async (args) => {
    await before?.(args.items as Item[]);
    for (const { recordId } of args.items as Item[])
      if (args.seen) seen.add(recordId);
      else seen.delete(recordId);
    answer();
    return null;
  });
  return convex;
}
/** The bell where the shell puts it: near the left edge, at the end of a narrow sidebar. */
const shell = (
  <>
    <div style={{ width: 230, display: "flex", justifyContent: "flex-end" }}>
      <AlertsBell org={owner} contextKey="k" />
    </div>
    <OrganizationStart org={owner} contextKey="k" />
  </>
);
const bell = (name: string) => page.getByRole("button", { name, exact: true });
const seenLabel = (title: string, item: Item) => `Marcar como vista: ${title}, ${item.companyName}`;
const focused = () => document.activeElement?.getAttribute("aria-label");

it("no sino, o X marca uma, o foco segue na lista e Limpar todas esvazia sem fechar", async () => {
  await using _screen = await render(shell, { convex: server([real, tests]), path: "/app/equipe" });
  await bell("Alertas: 2 pendências").click();
  const menu = page.getByRole("menu");
  await expect.element(menu.getByText(REAL)).toBeVisible();
  // Wide enough to read at a glance, and inside the window.
  const panel = document.querySelector(".ui-menu")!.getBoundingClientRect();
  expect(panel.width).toBe(Math.min(380, window.innerWidth - 16));
  expect(panel.left).toBeGreaterThanOrEqual(8);
  expect(panel.right).toBeLessThanOrEqual(window.innerWidth - 8);
  await userEvent.keyboard("{Home}{ArrowDown}");
  expect(focused()).toBe(seenLabel(REAL, real));
  await userEvent.keyboard("{Enter}");
  await expect.element(menu.getByText(REAL)).not.toBeInTheDocument();
  await expect.poll(focused).toBe(seenLabel(TEST, tests));
  await menu.getByRole("menuitem", { name: "Limpar todas" }).click();
  await expect
    .element(page.getByText("Nada novo. 2 marcadas como vistas, no Início."))
    .toBeVisible();
  await expect.element(menu.getByRole("menuitem", { name: "Abrir o Início" })).toHaveFocus();
});

it("no Início, a pendência vista sai, fica recolhida e volta com Mostrar de novo", async () => {
  await using _screen = await render(shell, { convex: server([real, tests]), path: "/app/equipe" });
  const card = page.getByRole("region", { name: "Pendências" });
  await card.getByRole("button", { name: seenLabel(REAL, real) }).click();
  await expect.element(card.getByText("1 item precisa de atenção.")).toBeVisible();
  await expect.poll(focused).toBe(seenLabel(TEST, tests));
  await card.getByRole("button", { name: seenLabel(TEST, tests) }).click();
  await expect.element(page.getByRole("heading", { name: "Nada novo" })).toBeVisible();
  expect(page.getByText("Tudo em dia").query()).toBeNull();
  await page.getByText("2 pendências marcadas como vistas").click();
  await page.getByRole("button", { name: `Mostrar de novo: ${REAL}, ${real.companyName}` }).click();
  await expect.element(card.getByText(REAL)).toBeVisible();
  await expect.poll(focused).toBe(seenLabel(REAL, real));
  await expect.element(bell("Alertas: 1 pendência")).toBeVisible();
});

it("dois X seguidos valem os dois, sem esperar a resposta do primeiro", async () => {
  const convex = server([real, tests]);
  const sent: string[] = [];
  convex.handle(api.consoleHome.setAlertsSeen, (args) => {
    sent.push((args.items as Item[])[0]!.recordId);
    return new Promise(() => {});
  });
  await using _screen = await render(shell, { convex, path: "/app/equipe" });
  await page.getByRole("button", { name: seenLabel(REAL, real) }).click();
  await page.getByRole("button", { name: seenLabel(TEST, tests) }).click();
  expect(sent).toEqual(["i1", "i2"]);
});

it("marcar todas em mais de uma chamada só move o foco quando a última chega", async () => {
  // One call takes 200: the first leaves two items, and the button with the focus.
  const many = Array.from({ length: 202 }, (_, n) => rejected(`i${n}`, "sandbox", "Ipê Serviços"));
  let arrive = () => {};
  const second = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  const convex = server(many, (marked) => (marked.length < 200 ? second : undefined));
  await using _screen = await render(shell, { convex, path: "/app/equipe" });
  await page.getByRole("button", { name: "Marcar todas como vistas" }).click();
  await expect.element(page.getByText("2 itens precisam de atenção.")).toBeVisible();
  arrive();
  await expect.element(page.getByRole("heading", { name: "Nada novo" })).toBeVisible();
  await expect.poll(() => document.activeElement?.className).toBe("home-pendings");
});

it("quando o servidor recusa, a pendência fica e a tela diz por quê", async () => {
  const convex = server([real]);
  convex.handle(api.consoleHome.setAlertsSeen, () => {
    throw new ConvexError({ code: "ACCESS_DENIED" });
  });
  await using _screen = await render(shell, { convex, path: "/app/equipe" });
  await page.getByRole("button", { name: seenLabel(REAL, real) }).click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Seu acesso mudou ou esta ação não está disponível para seu papel.");
  await expect.element(bell("Alertas: 1 pendência")).toBeVisible();
});
