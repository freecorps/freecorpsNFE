// Capturas da #647: node capture.mjs <raiz do worktree> <antes|depois>
// ONLY=<id>,<id> refaz só essas telas: mantém as demais capturas da pasta e troca no
// report.json só as entradas refeitas, para pasta e relatório continuarem da mesma rodada.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const [root, label] = process.argv.slice(2);
const imp = (p) => import(pathToFileURL(join(root, p)).href);
const { localAuthPacer } = await imp("apps/console/e2e/local-auth-pacing.mjs");
const { withLocalBrowser } = await imp("scripts/lib/local-browser.mjs");
const { currentLocalSiteUrl } = await imp("scripts/lib/worktree/env-file.mjs");
const { worktreePaths } = await imp("scripts/lib/worktree/paths.mjs");
const require = createRequire(join(root, "apps/console/package.json"));
const { chromium } = require("playwright");
const AxeBuilder = require("@axe-core/playwright").default;
const account = JSON.parse(
  readFileSync(join(root, ".ci-results/verify-console/account.json"), "utf8"),
);
const out = join(root, ".ci-results/647", label);
const keep = Boolean(process.env.ONLY);

await withLocalBrowser(root, "capture-647", async () => {
  const site = currentLocalSiteUrl(worktreePaths(root));
  if (!keep) rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  // A partial rerun needs the full run's report: without it the other captures would stay in the
  // folder but leave the report, so the run stops instead of writing a partial report.
  const previous = keep
    ? (() => {
        try {
          return JSON.parse(readFileSync(join(out, "report.json"), "utf8")).captures;
        } catch {
          throw new Error(`ONLY pede ${join(out, "report.json")} de uma rodada completa.`);
        }
      })()
    : [];
  const report = { label, captures: previous };
  const browser = await chromium.launch({ headless: true });
  try {
    const pace = localAuthPacer(report);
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

    const { slug, companyId, projectId } = account.data;
    const org = `/app/${slug}`;
    const screens = [
      { id: "inicio", path: org, wait: "Tudo em dia", focus: ".home-clear" },
      {
        id: "documento",
        path: `${org}/documents?company=${companyId}`,
        open: async (p) => {
          await p.getByText("NF-e 69", { exact: true }).first().click();
          await p.getByRole("button", { name: "Baixar DANFE (PDF)" }).waitFor({ timeout: 30_000 });
        },
        focus: ".fiscal-record-actions",
        focusParent: true,
      },
      {
        id: "importar",
        path: `${org}/imports?company=${companyId}`,
        wait: "Arraste os XMLs aqui",
        focus: ".fiscal-dropzone",
      },
      {
        id: "referencias",
        path: `${org}/references?company=${companyId}`,
        wait: "Tipo de pesquisa",
        settle: 2500,
        focus: ".reference-search",
      },
      {
        id: "webhooks",
        path: `${org}/developer/webhooks/${projectId}?company=${companyId}`,
        wait: "Destinos",
        focus: ".ui-table",
      },
      {
        id: "termos",
        path: "/app",
        open: async (p) => {
          const start = p.getByRole("button", { name: /Criar (uma )?organização/ }).first();
          if (await start.count()) await start.click();
          await p.locator(".terms-of-use__text").waitFor();
          await p.locator(".terms-of-use__text").scrollIntoViewIfNeeded();
        },
        focus: ".terms-of-use__text",
        widths: [320, 375, 1440],
      },
    ];
    for (const theme of ["light", "dark"])
      for (const width of [1440, 375, 320]) {
        const context = await browser.newContext({
          viewport: { width, height: width > 400 ? 1000 : 800 },
          storageState: session,
          colorScheme: theme,
        });
        await context.addInitScript((t) => localStorage.setItem("fnfe:console-theme", t), theme);
        await pace(context);
        const p = await context.newPage();
        for (const s of screens) {
          if (!(s.widths ?? [1440, 375]).includes(width)) continue;
          if (process.env.ONLY && !process.env.ONLY.split(",").includes(s.id)) continue;
          const errors = [];
          const onConsole = (m) => m.type() === "error" && errors.push(m.text().slice(0, 300));
          const onError = (e) => errors.push(`pageerror: ${String(e.message).slice(0, 300)}`);
          p.on("console", onConsole);
          p.on("pageerror", onError);
          const name = `${s.id}-${theme}-${width}`;
          try {
            await p.goto(`${site}${s.path}`);
            if (s.wait) await p.getByText(s.wait).first().waitFor({ timeout: 45_000 });
            if (s.open) await s.open(p);
            await delay(s.settle ?? 800);
            const focus = p.locator(s.focus).first();
            const target = s.focusParent ? focus.locator("xpath=..") : focus;
            await target.scrollIntoViewIfNeeded();
            await target.screenshot({ path: join(out, `${name}.png`), animations: "disabled" });
            await p.screenshot({ path: join(out, `${name}-tela.png`), animations: "disabled" });
            const box = await target.evaluate((el) => {
              const r = el.getBoundingClientRect();
              return {
                left: r.left,
                right: r.right,
                scroll: el.scrollWidth,
                client: el.clientWidth,
              };
            });
            console.log(name, JSON.stringify(box));
            const overflow = await p.evaluate(
              () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
            );
            const axe = await new AxeBuilder({ page: p })
              .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
              .analyze();
            report.captures = report.captures.filter((c) => c.name !== name);
            report.captures.push({
              name,
              overflow,
              axe: axe.violations.map((v) => `${v.id}:${v.nodes.length}`),
              errors,
            });
            console.log(
              name,
              "overflow",
              overflow,
              "axe",
              axe.violations.length,
              "erros",
              errors.length,
            );
          } catch (error) {
            report.captures = report.captures.filter((c) => c.name !== name);
            report.captures.push({ name, failed: String(error.message).slice(0, 300) });
            console.log(name, "FALHOU", String(error.message).slice(0, 200));
            await p.screenshot({ path: join(out, `${name}-falha.png`) }).catch(() => {});
          } finally {
            p.off("console", onConsole);
            p.off("pageerror", onError);
          }
        }
        await context.close();
      }
  } finally {
    writeFileSync(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    await browser.close();
  }
  return report.captures.every((c) => !c.failed) ? "passed" : "failed";
});
