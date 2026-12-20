// Mede o CLS das telas da #645 no console local (`bun run dev` do worktree e a conta de
// `verify-console`): 1440x900 e 375x812 com toque e CPU 4x, cache desligado e cada resposta do
// Convex atrasada no WebSocket (WS_DELAY, 1125 ms, o RTT do Slow 4G). THROTTLE=1 liga também o
// Slow 4G da CDP, que no Vite dev mede o carregamento módulo a módulo do servidor de dev.
//   node docs/v1.0/evidence/645/measure.mjs <rótulo> [--seed-companies] [--runs N] [--only <tela>]
// Grava .ci-results/cls/<rótulo>/: report.json, cls.json, um vídeo por tela e perfil e, da
// primeira rodada, os quadros da tela com o instante de cada um (para filmstrip.mjs).
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { localAuthPacer } from "../../../../apps/console/e2e/local-auth-pacing.mjs";
import { withLocalBrowser } from "../../../../scripts/lib/local-browser.mjs";
import { currentLocalSiteUrl } from "../../../../scripts/lib/worktree/env-file.mjs";
import { readLocalConfig, localUrls } from "../../../../scripts/lib/worktree/deployment.mjs";
import { worktreePaths } from "../../../../scripts/lib/worktree/paths.mjs";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const label = process.argv[2] ?? "antes";
const seedCompanies = process.argv.includes("--seed-companies");
const runsIndex = process.argv.indexOf("--runs");
const runs = runsIndex > 0 ? Number(process.argv[runsIndex + 1]) : 3;
const wsDelay = Number(process.env.WS_DELAY ?? 1125);
const only = process.argv.includes("--only")
  ? process.argv[process.argv.indexOf("--only") + 1]
  : null;
const account = JSON.parse(
  readFileSync(join(root, ".ci-results/verify-console/account.json"), "utf8"),
);
const require = createRequire(join(root, "apps/console/package.json"));
const { chromium } = require("playwright");
const out = join(root, ".ci-results/cls", label);
mkdirSync(out, { recursive: true });

const slow4g = {
  offline: false,
  latency: 562.5,
  downloadThroughput: (1.6 * 1024 * 1024 * 0.9) / 8,
  uploadThroughput: (750 * 1024 * 0.9) / 8,
};
const profiles = {
  desktop: { viewport: { width: 1440, height: 900 } },
  celular: {
    viewport: { width: 375, height: 812 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  },
};

function observe() {
  window.__shifts = [];
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.hadRecentInput) continue;
      window.__shifts.push({
        t: Math.round(entry.startTime),
        value: entry.value,
        sources: (entry.sources || []).map((s) => {
          try {
            const n = s.node;
            const name = !n
              ? "?"
              : n.nodeType === 1
                ? `${n.tagName.toLowerCase()}${n.id ? `#${n.id}` : ""}${n.className && typeof n.className === "string" ? `.${n.className.trim().split(/\s+/).slice(0, 2).join(".")}` : ""}`
                : `#text(${(n.textContent || "").trim().slice(0, 30)})`;
            return `${name} ${Math.round(s.previousRect.y)}→${Math.round(s.currentRect.y)}`;
          } catch (error) {
            return `erro ${String(error)}`;
          }
        }),
      });
    }
  }).observe({ type: "layout-shift", buffered: true });
}
// CLS do web-vitals: a maior janela de sessão (intervalo < 1 s, janela < 5 s).
function cls(shifts) {
  let best = 0,
    current = 0,
    first = 0,
    last = 0;
  for (const s of shifts) {
    if (current && s.t - last < 1000 && s.t - first < 5000) current += s.value;
    else {
      current = s.value;
      first = s.t;
    }
    last = s.t;
    best = Math.max(best, current);
  }
  return best;
}

await withLocalBrowser(root, "cls-645", async () => {
  const paths = worktreePaths(root);
  const site = currentLocalSiteUrl(paths);
  const browser = await chromium.launch({ headless: true });
  const report = { result: "running" };
  const pace = localAuthPacer(report);
  try {
    const login = await browser.newContext(profiles.desktop);
    await pace(login);
    const page = await login.newPage();
    await page.goto(`${site}/login`);
    await page.getByLabel("E-mail", { exact: true }).fill(account.email);
    await page.getByLabel("Senha", { exact: true }).fill(account.password);
    await page.getByRole("button", { name: "Entrar no painel" }).click();
    await page.waitForURL(/\/app(\/|$)/);
    if (seedCompanies) {
      const config = readLocalConfig(paths);
      const urls = localUrls(config);
      for (let i = 0; i < 10; i++) {
        let cnpj = "98" + String(Date.now() + i).slice(-10);
        for (const weights of [
          [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
          [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
        ]) {
          const r = cnpj.split("").reduce((sum, d, j) => sum + Number(d) * weights[j], 0) % 11;
          cnpj += r < 2 ? "0" : String(11 - r);
        }
        const token = await page.evaluate(async () => {
          const { authClient } = await import("/src/session/auth.ts");
          return (await authClient.convex.token()).data?.token;
        });
        const response = await fetch(`${urls.cloud}/api/mutation`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            path: "companies:create",
            format: "json",
            args: {
              organizationId: account.data.organizationId,
              cnpj,
              name: `Empresa sintética ${String(i + 1).padStart(2, "0")}`,
              address: {
                street: "Rua sintética",
                number: String(i + 1),
                complement: "",
                district: "Centro",
                city: "São Paulo",
                state: "SP",
                postalCode: "01000000",
              },
            },
          }),
        });
        const body = await response.json();
        console.log(
          `empresa ${i + 1}: ${body.status}${body.status === "success" ? "" : ` ${body.errorMessage}`}`,
        );
      }
    }
    const session = await login.storageState();
    await login.close();

    const targets = [
      { id: "membros", path: `/app/${account.data.slug}/settings/members`, auth: true },
      {
        id: "membros-sem-empresas",
        path: `/app/${account.empty.slug}/settings/members`,
        auth: true,
      },
      {
        id: "empresa",
        path: `/app/${account.data.slug}/companies/${account.data.companyId}`,
        auth: true,
      },
      { id: "signup", path: "/signup", auth: false },
      { id: "forgot-password", path: "/forgot-password", auth: false },
    ].filter((t) => !only || t.id === only);
    const results = [];
    for (const target of targets)
      for (const [profileName, profile] of Object.entries(profiles))
        for (let run = 1; run <= runs; run++) {
          const context = await browser.newContext({
            ...profile,
            ...(target.auth ? { storageState: session } : {}),
            ...(run === 1
              ? { recordVideo: { dir: join(out, "video"), size: profile.viewport } }
              : {}),
          });
          await pace(context);
          await context.addInitScript(observe);
          // O Slow 4G da CDP não atrasa mensagens de WebSocket: cada resposta do Convex
          // chega com a latência de ida e volta do perfil, na ordem em que saiu.
          await context.routeWebSocket(/\/api\/[^/]+\/sync/, (ws) => {
            const server = ws.connectToServer();
            ws.onMessage((message) => server.send(message));
            server.onMessage((message) => setTimeout(() => ws.send(message), wsDelay));
          });
          const tab = await context.newPage();
          const cdp = await context.newCDPSession(tab);
          await cdp.send("Network.enable");
          await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
          // No Vite dev os módulos chegam um a um: o Slow 4G mede o servidor de desenvolvimento,
          // não o console publicado. A latência que importa aqui é a dos dados (WebSocket).
          if (process.env.THROTTLE) await cdp.send("Network.emulateNetworkConditions", slow4g);
          if (profileName === "celular")
            await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
          // Na primeira rodada, os quadros da tela com o instante de cada um (filmstrip.mjs).
          const frames = [];
          if (run === 1) {
            cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
              frames.push({ at: metadata.timestamp * 1000, data });
              void cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
            });
            await cdp.send("Page.startScreencast", { format: "jpeg", quality: 70 });
          }
          await tab.goto(`${site}${target.path}`, { waitUntil: "load", timeout: 120_000 });
          // Assentou: 6 s sem esqueleto visível, até 60 s.
          const started = Date.now();
          let quietSince = 0;
          while (Date.now() - started < 60_000) {
            const busy = await tab
              .locator(".ui-skeleton:visible")
              .count()
              .catch(() => 1);
            const ready = await tab
              .locator("h1:visible")
              .count()
              .catch(() => 0);
            if (busy || !ready) quietSince = 0;
            else if (!quietSince) quietSince = Date.now();
            else if (Date.now() - quietSince > 6000) break;
            await delay(250);
          }
          const shifts = await tab.evaluate(() => window.__shifts);
          if (run === 1) {
            await cdp.send("Page.stopScreencast").catch(() => {});
            const origin = await tab.evaluate(() => performance.timeOrigin);
            const dir = join(out, "frames", `${target.id}-${profileName}`);
            mkdirSync(dir, { recursive: true });
            for (const frame of frames) {
              const at = Math.round(frame.at - origin);
              writeFileSync(join(dir, `${at}.jpg`), Buffer.from(frame.data, "base64"));
            }
          }
          const heading = await tab
            .locator("h1")
            .first()
            .textContent()
            .catch(() => "");
          const video = tab.video();
          await context.close();
          const videoPath = video ? await video.path() : null;
          const value = cls(shifts);
          results.push({
            target: target.id,
            profile: profileName,
            run,
            cls: value,
            heading,
            shifts,
            videoPath,
          });
          console.log(
            `${target.id} ${profileName} #${run}: CLS ${value.toFixed(3)} (${shifts.length} deslocamentos) — ${heading}`,
          );
        }
    writeFileSync(
      join(out, only ? `report-${only}.json` : "report.json"),
      JSON.stringify(results, null, 2),
    );
    // O maior CLS de cada tela e perfil entre as rodadas, somado aos de rodadas anteriores.
    const clsFile = join(out, "cls.json");
    const worst = existsSync(clsFile) ? JSON.parse(readFileSync(clsFile, "utf8")) : {};
    for (const result of results) {
      const key = `${result.target}-${result.profile}`;
      const runs = results.filter((r) => `${r.target}-${r.profile}` === key).map((r) => r.cls);
      worst[key] = Math.max(...runs)
        .toFixed(3)
        .replace(".", ",");
    }
    writeFileSync(clsFile, JSON.stringify(worst, null, 2));
    report.result = "passed";
  } finally {
    await browser.close();
  }
  // withLocalBrowser só aprova a rodada com um "passed" explícito.
  return "passed";
});
