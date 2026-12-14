// Captura o aviso de carregamento do painel (#778) no HTML publicado, antes e depois.
// Uso, depois de `bun run build`: node docs/v1.0/evidence/778/capture.mjs
// O navegador recebe o `console.html` e o CSS de apps/console/dist, com os scripts do painel
// bloqueados (exceto theme.js): o aviso fica na tela como numa rede lenta, antes do código chegar.
// "Antes" é o mesmo HTML com o #root de origin/main: o texto cru, sem a folha do aviso.
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const dist = new URL("../../../../apps/console/dist/", import.meta.url);
const after = readFileSync(new URL("console.html", dist), "utf8");
const before = after
  .replace(/<link rel="stylesheet"[^>]*>/, "")
  .replace(/<div id="root">[\s\S]*?<\/div>\s*<\/div>/, '<div id="root">Carregando o painel…</div>');

const desktop = { name: "desktop", viewport: { width: 1280, height: 720 } };
const phone = { name: "celular", viewport: { width: 390, height: 844 } };
const shots = [
  { moment: "antes", html: before, devices: [desktop] },
  { moment: "depois", html: after, devices: [desktop, phone] },
];
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };

const browser = await chromium.launch();
try {
  for (const { moment, html, devices } of shots)
    for (const theme of ["light", "dark"])
      for (const device of devices) {
        const page = await browser.newPage({ viewport: device.viewport, colorScheme: theme });
        await page.route("http://painel.test/**", (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path === "/console")
            return route.fulfill({ contentType: types[".html"], body: html });
          // Só theme.js: o código do painel "ainda baixa".
          if (path.endsWith(".js") && path !== "/theme.js") return route.abort();
          return route.fulfill({
            contentType: types[extname(path)] ?? "application/octet-stream",
            body: readFileSync(new URL(path.slice(1), dist)),
          });
        });
        await page.goto("http://painel.test/console");
        // O indicador sem animação, num ângulo fixo, para a captura sair igual a cada execução
        // (pausar depois da carga congelaria um ângulo que depende do tempo de carga).
        await page.addStyleTag({
          content: ".boot-loading__spinner{animation:none!important;transform:rotate(45deg)}",
        });
        // A captura mostra só o que cabe na tela: a rolagem horizontal se mede.
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        const shot = `${moment}-${theme}-${device.name}`;
        if (overflow > 0) throw new Error(`${shot}: rolagem horizontal de ${overflow}px`);
        console.log(`${shot}: sem rolagem horizontal`);
        const file = new URL(`${moment}-${theme}-${device.name}.png`, import.meta.url);
        await page.screenshot({ path: fileURLToPath(file) });
        await page.close();
      }
} finally {
  await browser.close();
}
