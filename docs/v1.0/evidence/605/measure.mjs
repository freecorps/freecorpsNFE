// Carga a frio e primeiro toque no menu do painel, com rede 4G lenta simulada e CPU 4x (#605).
//   node measure.mjs <rótulo> <site>
// <site> é o build servido por ./serve.mjs (com gzip); o login passa pelo dev do worktree (5178), com a
// conta sintética do navigation-bench. Saídas fora do Git, em .ci-results/menu-preload/<rótulo>/.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const [label = "antes", site = "http://localhost:5199"] = process.argv.slice(2);
const root = fileURLToPath(new URL("../../../../", import.meta.url));
const out = join(root, ".ci-results/menu-preload", label);
const { localAuthPacer } = await import(
  pathToFileURL(join(root, "apps/console/e2e/local-auth-pacing.mjs")).href
);
const require = createRequire(join(root, "apps/console/package.json"));
const { chromium } = require("playwright");
const account = JSON.parse(
  readFileSync(join(root, ".browser-results/navigation-bench/fixture.json"), "utf8"),
);
const dev = "http://localhost:5178";
const home = `/app/${account.slug}`;
const desktop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };
// Páginas tocadas pelo menu depois da carga a frio, cada uma pela primeira vez.
const tour = [
  ["Empresas", "Empresas"],
  ["Documentos", "Documentos fiscais"],
  ["Emissões NFS-e", "Emissão de NFS-e"],
];
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// Sinal de cada quadro: o que a tela mostra no lugar do conteúdo e os deslocamentos de layout.
const probe = () => {
  window.__shifts = [];
  window.__states = [];
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries())
      if (!entry.hadRecentInput) window.__shifts.push({ at: entry.startTime, value: entry.value });
  }).observe({ type: "layout-shift", buffered: true });
  let last = "";
  const tick = () => {
    const rootEl = document.getElementById("root");
    if (rootEl) {
      const shown = (el) => el.getBoundingClientRect().height > 0;
      const state = JSON.stringify({
        // Texto cru do #root (o aviso do console.html) ou vazio, sem elementos.
        text: rootEl.children.length === 0 ? rootEl.textContent.trim() || "(vazio)" : "",
        shell: Boolean(document.querySelector(".app-shell")),
        h1: document.querySelector("main h1")?.textContent?.trim() ?? "",
        skeletons: [...document.querySelectorAll(".ui-skeleton")].filter(shown).length,
      });
      if (state !== last) {
        last = state;
        window.__states.push({ at: Math.round(performance.now()), ...JSON.parse(state) });
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};
// CLS: a maior janela de sessão (1 s entre mudanças, 5 s no máximo).
function cls(shifts) {
  let best = 0,
    value = 0,
    first = 0,
    previous = -Infinity;
  for (const shift of shifts) {
    if (shift.at - previous > 1000 || shift.at - first > 5000) {
      first = shift.at;
      value = 0;
    }
    value += shift.value;
    previous = shift.at;
    best = Math.max(best, value);
  }
  return Number(best.toFixed(4));
}
const busy = (tab, heading) =>
  tab
    .evaluate(
      (name) =>
        document.querySelector("main h1")?.textContent?.trim() !== name ||
        [...document.querySelectorAll(".ui-skeleton")].some(
          (el) => el.getBoundingClientRect().height > 0,
        ),
      heading,
    )
    .catch(() => true);
async function settle(tab, heading, quietMs) {
  const deadline = Date.now() + 60_000;
  let since = 0;
  while (Date.now() < deadline) {
    if (await busy(tab, heading)) since = 0;
    else if (!since) since = Date.now();
    else if (Date.now() - since >= quietMs) return;
    await delay(50);
  }
  throw new Error(`${heading} não ficou pronta em 60 s`);
}

const browser = await chromium.launch({ headless: true });
const report = { label, site, pages: [] };
try {
  const pace = localAuthPacer(report);
  const login = await browser.newContext({ viewport: desktop });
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

  for (const { id, viewport, mobile } of [
    { id: "desktop", viewport: desktop, mobile: false },
    { id: "celular", viewport: phone, mobile: true },
  ]) {
    const dir = join(out, id);
    mkdirSync(dir, { recursive: true });
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: 1,
      isMobile: mobile,
      hasTouch: mobile,
      storageState,
    });
    await pace(context);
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
    // Bytes de script recebidos, por fase.
    let phase = "carga";
    const scripts = {};
    const types = new Map();
    cdp.on("Network.responseReceived", ({ requestId, type }) => types.set(requestId, type));
    cdp.on("Network.loadingFinished", ({ requestId, encodedDataLength }) => {
      if (types.get(requestId) !== "Script") return;
      scripts[phase] ??= { requests: 0, kb: 0 };
      scripts[phase].requests++;
      scripts[phase].kb += encodedDataLength / 1024;
    });
    const frames = [];
    let started = 0;
    cdp.on("Page.screencastFrame", async ({ data, sessionId, metadata }) => {
      frames.push({ at: Math.round(metadata.timestamp * 1000 - started), data });
      await cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
    });
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 70, everyNthFrame: 1 });
    started = Date.now();
    await tab.goto(`${site}${home}`, { waitUntil: "commit" });
    await settle(tab, "Início", 1000);
    const cold = await tab.evaluate(() => ({
      states: window.__states,
      shifts: window.__shifts,
      fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime,
    }));
    // A pessoa lê o Início antes de tocar no menu: o navegador fica ocioso.
    phase = "ociosa";
    await delay(4000);
    const taps = [];
    for (const [link, heading] of tour) {
      phase = link;
      if (mobile) await tab.getByRole("button", { name: "Abrir menu" }).tap();
      const item = tab
        .getByRole("navigation", { name: "Navegação da organização" })
        .getByRole("link", { name: link, exact: true });
      await item.waitFor();
      const t0 = await tab.evaluate(() => ((window.__states = []), performance.now()));
      const at = Date.now();
      await (mobile ? item.tap() : item.click());
      await settle(tab, heading, 300);
      const states = await tab.evaluate(() => window.__states);
      // O instante pronto: o primeiro estado com o título e sem esqueleto que não mudou mais.
      const ready = states.findLast((s) => s.h1 === heading && s.skeletons === 0);
      taps.push({
        link,
        startedAt: at - started,
        readyMs: ready ? Math.round(ready.at - t0) : null,
        skeleton: states.some((s) => s.skeletons > 0),
        states: states.map((s) => ({ ...s, at: Math.round(s.at - t0) })),
      });
      await delay(1500);
    }
    await cdp.send("Page.stopScreencast");
    const shifts = await tab.evaluate(() => window.__shifts);
    await context.close();
    const kept = frames.map((frame, index) => {
      const file = `frame-${String(index).padStart(3, "0")}-${frame.at}ms.jpg`;
      writeFileSync(join(dir, file), Buffer.from(frame.data, "base64"));
      return { at: frame.at, file };
    });
    const entry = {
      id,
      viewport,
      cold: {
        cls: cls(cold.shifts),
        fcp: cold.fcp && Math.round(cold.fcp),
        blankFrames: cold.states.filter((s) => s.text === "(vazio)").length,
        states: cold.states,
      },
      clsWholeVisit: cls(shifts),
      taps,
      scripts: Object.fromEntries(
        Object.entries(scripts).map(([key, value]) => [
          key,
          { requests: value.requests, kb: Math.round(value.kb * 10) / 10 },
        ]),
      ),
      frames: kept,
    };
    writeFileSync(join(dir, "result.json"), JSON.stringify(entry, null, 2));
    report.pages.push({ ...entry, frames: kept.length });
    console.log(
      `${id}: CLS frio ${entry.cold.cls}, FCP ${entry.cold.fcp} ms, quadros vazios ${entry.cold.blankFrames}, CLS da visita ${entry.clsWholeVisit}`,
    );
    for (const s of entry.cold.states)
      console.log(`   ${String(s.at).padStart(6)} ms ${JSON.stringify({ ...s, at: undefined })}`);
    for (const t of taps)
      console.log(`   toque ${t.link}: pronta em ${t.readyMs} ms, esqueleto: ${t.skeleton}`);
    console.log(`   scripts: ${JSON.stringify(entry.scripts)}`);
  }
} finally {
  await browser.close();
  delete report.authTraffic;
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
}
