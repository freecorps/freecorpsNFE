// Tira de quadros: para cada página, um quadro por intervalo fixo da carga, antes e depois
// lado a lado.   node filmstrip.mjs <página> <início ms> <passo ms> <quantos>
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [pageId, startArg, stepArg, countArg] = process.argv.slice(2);
const root = fileURLToPath(new URL("../../../../", import.meta.url));
// Entradas e saídas fora do Git, em .ci-results/carga-fria/.
const here = join(root, ".ci-results/carga-fria");
const require = createRequire(join(root, "apps/console/package.json"));
const { chromium } = require("playwright");
const start = Number(startArg);
const step = Number(stepArg);
const count = Number(countArg);

function row(label) {
  const result = JSON.parse(readFileSync(join(here, label, pageId, "result.json"), "utf8"));
  const cells = [];
  for (let i = 0; i < count; i++) {
    const t = start + i * step;
    const frame = [...result.frames].reverse().find((f) => f.at <= t) ?? result.frames[0];
    const data = readFileSync(join(here, label, pageId, frame.file)).toString("base64");
    cells.push(
      `<figure><img src="data:image/jpeg;base64,${data}"><figcaption>${(t / 1000).toFixed(1)} s</figcaption></figure>`,
    );
  }
  return `<h2>${label} · CLS ${result.cls}</h2><div class="row">${cells.join("")}</div>`;
}
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:12px;font:13px system-ui;background:#fff;color:#111}
h1{font-size:15px;margin:0 0 6px}h2{font-size:13px;margin:10px 0 4px}
.row{display:flex;gap:6px}figure{margin:0;flex:1;min-width:0}
img{width:100%;border:1px solid #ccc;display:block}figcaption{text-align:center;color:#555}
</style><h1>${pageId}: carga fria, Slow 4G + CPU 4x</h1>${row("antes")}${row("depois")}`;
const browser = await chromium.launch();
const tab = await browser.newPage({
  viewport: { width: pageId.includes("celular") ? 1500 : 2400, height: 400 },
});
await tab.setContent(html);
await tab.screenshot({ path: join(here, `filmstrip-${pageId}.png`), fullPage: true });
await browser.close();
console.log(join(here, `filmstrip-${pageId}.png`));
