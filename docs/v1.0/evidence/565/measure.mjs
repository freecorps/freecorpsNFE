// Carga fria do painel com rede 4G lenta simulada e CPU 4x: CLS, sequência de placeholders,
// quadros do screencast, vídeo e uma tira de quadros por página.
//   node measure.mjs <label>   (com serve.mjs rodando em 5199 e o dev do worktree em 5176)
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const label = process.argv[2] ?? "antes";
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
const site = process.argv[3] ?? "http://localhost:5199";
const slug = account.data.slug;
const pages = [
  { id: "inicio", path: `/app/${slug}`, viewport: { width: 1440, height: 900 } },
  { id: "documentos", path: `/app/${slug}/documents`, viewport: { width: 1440, height: 900 } },
  { id: "empresas", path: `/app/${slug}/companies`, viewport: { width: 1440, height: 900 } },
  {
    id: "inicio-celular",
    path: `/app/${slug}`,
    viewport: { width: 390, height: 844 },
    mobile: true,
  },
];
const out = join(here, label);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// Sinal de cada quadro: o que o usuário vê como placeholder, a altura do conteúdo e o CLS.
const probe = () => {
  window.__shifts = [];
  window.__states = [];
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries())
      if (!entry.hadRecentInput)
        window.__shifts.push({
          at: Math.round(entry.startTime),
          value: entry.value,
          sources: (entry.sources ?? []).map((s) => {
            const n = s.node;
            const el = n && n.nodeType === 1 ? n : n?.parentElement;
            return el ? `${el.tagName.toLowerCase()}.${[...el.classList].join(".")}` : "?";
          }),
        });
  }).observe({ type: "layout-shift", buffered: true });
  let last = "";
  const tick = () => {
    const rootEl = document.getElementById("root");
    if (rootEl) {
      const visible = (el) => {
        const b = el.getBoundingClientRect();
        return b.width > 0 && b.height > 0;
      };
      const skeletons = [...document.querySelectorAll(".ui-skeleton")].filter(visible).length;
      const labels = [...document.querySelectorAll('[role="status"]')]
        .map((el) => el.textContent.trim())
        .filter(Boolean)
        .slice(0, 3)
        .join(" | ");
      const shell = Boolean(document.querySelector(".app-shell, [class*='app-shell']"));
      const h1 = document.querySelector("main h1, h1")?.textContent?.trim() ?? "";
      const text = rootEl.children.length === 0 ? rootEl.textContent.trim() : "";
      const state = JSON.stringify({ text, shell, h1, skeletons, labels });
      if (state !== last) {
        last = state;
        window.__states.push({ at: Math.round(performance.now()), ...JSON.parse(state) });
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

const browser = await chromium.launch({ headless: true });
const report = { label, pages: [] };
try {
  // Sessão: entra pelo dev (origem confiável do auth local) e leva o localStorage para o build.
  const pace = localAuthPacer(report);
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

  for (const target of pages) {
    const dir = join(out, target.id);
    mkdirSync(dir, { recursive: true });
    const context = await browser.newContext({
      viewport: target.viewport,
      deviceScaleFactor: 1,
      isMobile: Boolean(target.mobile),
      hasTouch: Boolean(target.mobile),
      storageState,
      recordVideo: { dir, size: target.viewport },
    });
    await context.addInitScript(probe);
    const tab = await context.newPage();
    const cdp = await context.newCDPSession(tab);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    // Lighthouse "Slow 4G": 150 ms de RTT, 1,6 Mbps de descida, 750 Kbps de subida.
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 150,
      downloadThroughput: (1.6 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
    });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    const frames = [];
    let started = 0;
    cdp.on("Page.screencastFrame", async ({ data, sessionId, metadata }) => {
      frames.push({ at: Math.round(metadata.timestamp * 1000 - started), data });
      await cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
    });
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 70, everyNthFrame: 1 });
    started = Date.now();
    await tab.goto(`${site}${target.path}`, { waitUntil: "commit" });
    // Estável: sem skeleton visível e com título por 2 s seguidos, até 60 s.
    const deadline = Date.now() + 60_000;
    let quietSince = 0;
    while (Date.now() < deadline) {
      const busy = await tab
        .evaluate(
          () =>
            !document.querySelector("main h1") ||
            [...document.querySelectorAll(".ui-skeleton")].some(
              (el) => el.getBoundingClientRect().height > 0,
            ),
        )
        .catch(() => true);
      if (busy) quietSince = 0;
      else if (!quietSince) quietSince = Date.now();
      else if (Date.now() - quietSince > 2000) break;
      await delay(100);
    }
    await cdp.send("Page.stopScreencast");
    const result = await tab.evaluate(() => ({
      shifts: window.__shifts,
      states: window.__states,
      nav: performance.getEntriesByType("navigation")[0]?.toJSON(),
      fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime,
    }));
    await tab.screenshot({ path: join(dir, "final.png") });
    await context.close();
    // CLS: a maior janela de sessão (1 s entre mudanças, 5 s no máximo).
    let cls = 0;
    let windowValue = 0;
    let first = 0;
    let previous = 0;
    for (const shift of result.shifts) {
      if (shift.at - previous > 1000 || shift.at - first > 5000) {
        first = shift.at;
        windowValue = 0;
      }
      windowValue += shift.value;
      previous = shift.at;
      cls = Math.max(cls, windowValue);
    }
    // Quadros distintos (o screencast só emite quando a tela muda).
    const kept = frames.map((frame, index) => {
      const file = `frame-${String(index).padStart(3, "0")}-${frame.at}ms.jpg`;
      writeFileSync(join(dir, file), Buffer.from(frame.data, "base64"));
      return { at: frame.at, file };
    });
    const entry = {
      id: target.id,
      path: target.path.replace(slug, "<org>"),
      cls: Number(cls.toFixed(4)),
      fcp: result.fcp && Math.round(result.fcp),
      shifts: result.shifts,
      states: result.states,
      placeholderChanges: result.states.length,
      frames: kept,
    };
    writeFileSync(join(dir, "result.json"), JSON.stringify(entry, null, 2));
    report.pages.push({ ...entry, frames: kept.length });
    console.log(
      `${target.id}: CLS ${entry.cls}, estados ${entry.placeholderChanges}, FCP ${entry.fcp} ms, quadros ${kept.length}`,
    );
    for (const s of result.states)
      console.log(`   ${String(s.at).padStart(6)} ms ${JSON.stringify({ ...s, at: undefined })}`);
  }
} finally {
  await browser.close();
  delete report.authTraffic;
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
}
