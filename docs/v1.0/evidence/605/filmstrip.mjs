// Tira de quadros antes e depois, a partir dos resultados de measure.mjs.
//   node filmstrip.mjs <desktop|celular> <frio|toque> <rótulo antes> <rótulo depois>
// frio: a passagem do aviso "Carregando o painel…" para a moldura, alinhada na primeira pintura
// da moldura de cada rodada. toque: o primeiro toque em Empresas, alinhado no toque.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [viewport, moment, before, after] = process.argv.slice(2);
const root = fileURLToPath(new URL("../../../../", import.meta.url));
const here = join(root, ".ci-results/menu-preload");
const require = createRequire(join(root, "apps/console/package.json"));
const { chromium } = require("playwright");
// No frio, o recorte do canto superior esquerdo de cada quadro, onde fica o aviso, em 50 ms.
const [offset, step, count] = moment === "frio" ? [-250, 50, 8] : [0, 150, 8];

function row(label, title) {
  const result = JSON.parse(readFileSync(join(here, label, viewport, "result.json"), "utf8"));
  const origin =
    moment === "frio"
      ? result.cold.states.find((state) => state.shell).at
      : result.taps[0].startedAt;
  const caption =
    moment === "frio"
      ? `quadros vazios: ${result.cold.blankFrames}`
      : `Empresas pronta em ${result.taps[0].readyMs} ms`;
  const cells = [];
  for (let i = 0; i < count; i++) {
    const t = origin + offset + i * step;
    const frame = [...result.frames].reverse().find((f) => f.at <= t) ?? result.frames[0];
    const data = readFileSync(join(here, label, viewport, frame.file)).toString("base64");
    const relative = offset + i * step;
    cells.push(
      `<figure><div class="${moment}"><img src="data:image/jpeg;base64,${data}"></div><figcaption>${relative >= 0 ? "+" : ""}${relative} ms</figcaption></figure>`,
    );
  }
  return `<h2>${title} · ${caption}</h2><div class="row">${cells.join("")}</div>`;
}
const heading =
  moment === "frio"
    ? "Carga a frio: do aviso à moldura (0 ms = primeira pintura da moldura)"
    : "Primeiro toque em Empresas pelo menu (0 ms = toque)";
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:12px;font:13px system-ui;background:#fff;color:#111}
h1{font-size:15px;margin:0 0 6px}h2{font-size:13px;margin:10px 0 4px}
.row{display:flex;gap:6px}figure{margin:0;flex:1;min-width:0}
img{width:100%;display:block}.toque{border:1px solid #ccc}
.frio{border:1px solid #ccc;height:140px;overflow:hidden}.frio img{width:auto}figcaption{text-align:center;color:#555}
</style><h1>${heading}, ${viewport}, Slow 4G + CPU 4x</h1>${row(before, "antes")}${row(after, "depois")}`;
const browser = await chromium.launch();
const tab = await browser.newPage({
  viewport: { width: viewport === "celular" ? 1500 : 2400, height: 400 },
});
await tab.setContent(html);
const file = join(here, `filmstrip-${moment}-${viewport}.png`);
await tab.screenshot({ path: file, fullPage: true });
await browser.close();
console.log(file);
