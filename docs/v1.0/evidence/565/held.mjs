// A espera retida do painel: o Convex conecta e nenhuma resposta chega à página. Uma captura
// em desktop no tema escuro e outra a 390 px no tema claro.
//   node held.mjs <pasta> <site>   (com serve.mjs rodando no site e o dev do worktree em 5176)
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const label = process.argv[2] ?? "espera";
const site = process.argv[3] ?? "http://localhost:5198";
const root = fileURLToPath(new URL("../../../../", import.meta.url));
// Saídas fora do Git, em .ci-results/carga-fria/.
const here = join(root, ".ci-results/carga-fria");
const { localAuthPacer } = await import(
  pathToFileURL(join(root, "apps/console/e2e/local-auth-pacing.mjs")).href
);
const require = createRequire(join(root, "apps/console/package.json"));
const { chromium } = require("playwright");
const account = JSON.parse(
  readFileSync(join(root, ".ci-results/verify-console/account.json"), "utf8"),
);
const dev = "http://localhost:5176";
const out = join(here, label);
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ headless: true });
try {
  // Sessão: entra pelo dev (origem confiável do auth local) e leva o localStorage para o build.
  const pace = localAuthPacer({});
  const login = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await pace(login);
  const page = await login.newPage();
  await page.goto(`${dev}/login`);
  await page.getByLabel("E-mail", { exact: true }).fill(account.email);
  await page.getByLabel("Senha", { exact: true }).fill(account.password);
  await page.getByRole("button", { name: "Entrar no painel" }).click();
  await page.waitForURL(/\/app(\/|$)/);
  const state = await login.storageState();
  await login.close();
  const storageState = {
    cookies: state.cookies,
    origins: state.origins.filter((o) => o.origin === dev).map((o) => ({ ...o, origin: site })),
  };
  const captures = [
    { name: "espera-escuro", viewport: { width: 1440, height: 900 }, colorScheme: "dark" },
    { name: "espera-celular", viewport: { width: 390, height: 844 }, colorScheme: "light" },
  ];
  for (const { name, viewport, colorScheme } of captures) {
    const context = await browser.newContext({ viewport, colorScheme, storageState });
    await context.routeWebSocket(/\/api\/[^/]+\/sync/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => server.send(message));
      server.onMessage(() => {});
    });
    const tab = await context.newPage();
    await tab.goto(`${site}/app/${account.data.slug}`);
    await tab.waitForSelector("main .ui-skeleton");
    // Um pulso inteiro, para a captura não depender da fase.
    await delay(1600);
    await tab.screenshot({ path: join(out, `${name}.png`) });
    await context.close();
  }
} finally {
  await browser.close();
}
