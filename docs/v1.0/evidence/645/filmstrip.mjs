// Tira antes/depois de uma tela, com os quadros gravados por measure.mjs na primeira rodada
// (.ci-results/cls/<rótulo>/frames/): o último quadro antes do maior deslocamento da rodada, o
// primeiro depois dele e o último. O screencast só emite quadro quando a tela muda.
//   node docs/v1.0/evidence/645/filmstrip.mjs <tela> <perfil> [saída.png]
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [target, profile, output] = process.argv.slice(2);
const id = `${target}-${profile}`;
const root = fileURLToPath(new URL("../../../../", import.meta.url));
const here = join(root, ".ci-results/cls");
const require = createRequire(join(root, "apps/console/package.json"));
const { chromium } = require("playwright");

function row(label) {
  const dir = join(here, label, "frames", id);
  const frames = readdirSync(dir)
    .map((file) => ({ file, at: Number.parseInt(file, 10) }))
    .sort((a, b) => a.at - b.at);
  const results = JSON.parse(readFileSync(join(here, label, "report.json"), "utf8"));
  const first = results.find((r) => r.target === target && r.profile === profile && r.run === 1);
  const worst = Math.max(
    ...results.filter((r) => r.target === target && r.profile === profile).map((r) => r.cls),
  );
  const shift = first.shifts.reduce((a, b) => (b.value > a.value ? b : a), { t: 0, value: 0 });
  const before = [...frames].reverse().find((f) => f.at < shift.t) ?? frames[0];
  const after = frames.find((f) => f.at > shift.t) ?? frames.at(-1);
  const cells = [
    [before, `antes do deslocamento de ${shift.value.toFixed(3)} (${shift.t} ms)`],
    [after, "logo depois"],
    [frames.at(-1), "final"],
  ].map(([frame, caption]) => {
    const data = readFileSync(join(dir, frame.file)).toString("base64");
    return `<figure><img src="data:image/jpeg;base64,${data}"><figcaption>${frame.at} ms · ${caption}</figcaption></figure>`;
  });
  return `<h2>${label} · CLS ${worst.toFixed(3).replace(".", ",")}</h2><div class="row">${cells.join("")}</div>`;
}

const width = profile === "celular" ? 1000 : 1600;
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:16px;font:14px system-ui;background:#fff;color:#111}
h1{font-size:16px;margin:0 0 8px}h2{font-size:14px;margin:12px 0 6px}
.row{display:flex;gap:8px;align-items:flex-start}
figure{margin:0;flex:1;min-width:0}img{width:100%;border:1px solid #ccc}
figcaption{text-align:center;color:#555;margin-top:2px;font-size:12px}
</style><h1>${id}</h1>${row("antes")}${row("depois")}`;
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width, height: 600 } });
  await page.setContent(html);
  await page.screenshot({ path: output ?? join(here, `filmstrip-${id}.png`), fullPage: true });
} finally {
  await browser.close();
}
