// Mede e captura a lista do menu lateral no Sandbox, antes e depois da coluna `minmax(0, 1fr)`.
// Entrada: o HTML da lateral que o `AppShell` renderiza no jsdom (dono, Sandbox e Produção
// disponíveis; ver README). Monta uma página com o CSS global do console e a fonte Geist e abre no
// Chromium com as barras de rolagem clássicas visíveis. "antes" reinjeta a coluna `auto` antiga.
// Uso: node docs/v1.0/evidence/740/capture.mjs <raiz do worktree> <shell.html> <pasta de saída>
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [root, shellHtml, out] = process.argv.slice(2);
const { chromium } = createRequire(join(root, "apps/console/package.json"))("playwright");
const src = (p) => pathToFileURL(join(root, "apps/console/src", p)).href;
const fontsDir = pathToFileURL(join(root, "apps/console/public/fonts")).href;
const fonts = readFileSync(join(root, "apps/console/src/ui/fonts.css"), "utf8").replaceAll(
  "url(/fonts/",
  `url(${fontsDir}/`,
);
const sheets = [
  "ui/tokens.css",
  "ui/ui.css",
  "organizations/app-shell.css",
  "organizations/organization-home.css",
  "session/auth-layout.css",
  "ui/patterns.css",
  "gestao.css",
  "fiscal.css",
  "companies/companies.css",
];
const page = join(out, "page.html");
writeFileSync(
  page,
  `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><style>${fonts}</style>` +
    sheets.map((s) => `<link rel="stylesheet" href="${src(s)}">`).join("") +
    `</head><body>${readFileSync(shellHtml, "utf8")}</body></html>`,
);

const OLD = ".app-nav,.app-nav__group{grid-template-columns:none!important}";
const browser = await chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] });
const results = [];
try {
  for (const label of ["antes", "depois"])
    for (const scale of [1, 1.1, 1.25, 1.5, 1.75])
      for (const width of [1280, 1366, 1440, 1536, 1920]) {
        const tab = await browser.newPage({
          viewport: { width, height: 700 },
          deviceScaleFactor: scale,
        });
        await tab.goto(pathToFileURL(page).href);
        await tab.evaluate(() => document.fonts.ready);
        const r = await tab.evaluate(
          (css) => {
            if (css)
              document.head.append(
                Object.assign(document.createElement("style"), { textContent: css }),
              );
            const list = document.querySelector(".app-sidebar__scroll");
            const item = document.querySelector(".app-nav__item");
            return {
              scrollWidth: list.scrollWidth,
              clientWidth: list.clientWidth,
              itemWidth: Math.round(item.getBoundingClientRect().width * 10) / 10,
            };
          },
          label === "antes" ? OLD : "",
        );
        results.push({
          label,
          scale,
          width,
          ...r,
          horizontalOverflow: r.scrollWidth > r.clientWidth,
        });
        if (scale === 1 && width === 1280)
          await tab.screenshot({
            path: join(out, `${label}-sandbox-1280x700.png`),
            clip: { x: 0, y: 0, width: 280, height: 700 },
          });
        await tab.close();
      }
} finally {
  await browser.close();
}
writeFileSync(join(out, "result.json"), `${JSON.stringify(results, null, 2)}\n`);
for (const label of ["antes", "depois"]) {
  const rows = results.filter((r) => r.label === label);
  console.log(
    label,
    `${rows.filter((r) => r.horizontalOverflow).length}/${rows.length} com transbordo`,
  );
}
