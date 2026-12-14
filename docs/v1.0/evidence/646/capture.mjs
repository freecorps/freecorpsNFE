// Captura /account em 1440 e 375 px, temas claro e escuro, e mede o espaço entre os cartões dela e
// o de Configurações da organização. Requer o dev do worktree e a conta de `verify-console`.
// Uso: node docs/v1.0/evidence/646/capture.mjs <raiz do worktree> <antes|depois>
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [root, label] = process.argv.slice(2);
const imp = (p) => import(pathToFileURL(join(root, p)).href);
const { localAuthPacer } = await imp("apps/console/e2e/local-auth-pacing.mjs");
const { withLocalBrowser } = await imp("scripts/lib/local-browser.mjs");
const { currentLocalSiteUrl } = await imp("scripts/lib/worktree/env-file.mjs");
const { worktreePaths } = await imp("scripts/lib/worktree/paths.mjs");
const account = JSON.parse(
  readFileSync(join(root, ".ci-results/verify-console/account.json"), "utf8"),
);
const { chromium } = createRequire(join(root, "apps/console/package.json"))("playwright");
const out = join(root, ".ci-results/verify-console/conta", label);
mkdirSync(out, { recursive: true });

await withLocalBrowser(root, "capture-account", async () => {
  const site = currentLocalSiteUrl(worktreePaths(root));
  const browser = await chromium.launch({ headless: true });
  try {
    const pace = localAuthPacer({});
    const login = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await pace(login);
    const page = await login.newPage();
    await page.goto(`${site}/login`);
    await page.getByLabel("E-mail", { exact: true }).fill(account.email);
    await page.getByLabel("Senha", { exact: true }).fill(account.password);
    await page.getByRole("button", { name: "Entrar no painel" }).click();
    await page.waitForURL(/\/app(\/|$)/);
    const session = await login.storageState();
    await login.close();
    for (const width of [1440, 375])
      for (const theme of ["light", "dark"]) {
        const ctx = await browser.newContext({
          viewport: { width, height: 900 },
          storageState: session,
          colorScheme: theme,
        });
        await pace(ctx);
        await ctx.addInitScript((t) => localStorage.setItem("fnfe:console-theme", t), theme);
        const p = await ctx.newPage();
        await p.goto(`${site}/account`);
        await p.getByRole("heading", { name: "Excluir conta" }).waitFor();
        const gaps = await p.evaluate(() => {
          const cards = [...document.querySelectorAll(".gestao-narrow-page > .ui-card")];
          return cards
            .slice(1)
            .map((c, i) =>
              Math.round(c.getBoundingClientRect().top - cards[i].getBoundingClientRect().bottom),
            );
        });
        await p.screenshot({ path: join(out, `account-${width}-${theme}.png`), fullPage: true });
        // Referência: o espaço entre os filhos de `Page` em Configurações da organização.
        await p.goto(`${site}/app/${account.data.slug}/settings/organization`);
        await p.waitForFunction(() => document.querySelectorAll(".ui-page > .ui-card").length >= 3);
        const settings = await p.evaluate(() => {
          const page = document.querySelector(".ui-page");
          const cards = [...page.querySelectorAll(":scope > .ui-card")];
          return {
            pageGap: getComputedStyle(page).rowGap,
            cards: cards
              .slice(1)
              .map((c, i) =>
                Math.round(c.getBoundingClientRect().top - cards[i].getBoundingClientRect().bottom),
              ),
          };
        });
        console.log(
          `${label} ${width} ${theme} conta=${JSON.stringify(gaps)} configuracoes=${JSON.stringify(settings)}`,
        );
        await ctx.close();
      }
  } finally {
    await browser.close();
  }
});
