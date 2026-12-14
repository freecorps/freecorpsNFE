import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const [repo, state, axePath, out] = process.argv.slice(2);
const { chromium } = createRequire(repo + "/package.json")("playwright");
const axe = readFileSync(axePath, "utf8");
const base = "http://localhost:5178";
const slug = "equipe-ipe-sintetica";
const browser = await chromium.launch();
const results = [];
async function audit(page) {
  await page.addScriptTag({ content: axe });
  const r = await page.evaluate(async () => {
    const res = await window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa"] });
    return res.violations.map((v) => `${v.id}(${v.nodes.length})`);
  });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  return { axe: r, horizontalOverflow: overflow };
}
const focusInfo = (page) =>
  page.evaluate(() => {
    const a = document.activeElement;
    return {
      title: document.title,
      active: a
        ? `${a.tagName.toLowerCase()}${a.id ? "#" + a.id : ""} "${(a.textContent ?? "").trim().slice(0, 40)}"`
        : null,
    };
  });
for (const theme of ["light", "dark", "system-dark"]) {
  for (const width of [1440, 375]) {
    const tag = `${theme}-${width}`;
    const options = {
      viewport: { width, height: width === 375 ? 812 : 900 },
      colorScheme: theme === "light" ? "light" : "dark",
    };
    const stored = theme === "system-dark" ? "system" : theme;
    // Navegação pela lateral, só com o teclado.
    const ctx = await browser.newContext({ ...options, storageState: state });
    await ctx.addInitScript((t) => localStorage.setItem("fnfe:console-theme", t), stored);
    const page = await ctx.newPage();
    await page.goto(`${base}/app/${slug}/documents`);
    await page.getByRole("heading", { level: 1 }).first().waitFor();
    const cold = await focusInfo(page);
    if (width === 375) {
      await page.getByRole("button", { name: "Abrir menu" }).click();
    }
    const link = page
      .getByRole("navigation", { name: "Navegação da organização" })
      .getByRole("link", { name: "Membros" });
    await link.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { level: 1, name: "Membros" }).waitFor();
    await page
      .waitForFunction(() => document.activeElement?.tagName === "H1", null, { timeout: 10000 })
      .catch(() => {});
    await page.waitForTimeout(500);
    const nav = await focusInfo(page);
    await page.screenshot({ path: `${out}/navegacao-membros-${tag}.png` });
    const navAudit = await audit(page);
    await ctx.close();
    // Login com senha errada.
    const anon = await browser.newContext(options);
    await anon.addInitScript((t) => localStorage.setItem("fnfe:console-theme", t), stored);
    const login = await anon.newPage();
    await login.goto(`${base}/login`);
    await login.getByLabel("E-mail").fill("revisao657@development.invalid");
    await login.getByLabel("Senha", { exact: true }).fill("senha-errada-de-teste-0000");
    await login.keyboard.press("Enter");
    await login.getByRole("alert").waitFor();
    await login.waitForTimeout(300);
    const wrong = await focusInfo(login);
    await login.screenshot({ path: `${out}/login-senha-errada-${tag}.png` });
    const loginAudit = await audit(login);
    await anon.close();
    results.push({ tag, cold, nav, navAudit, wrong, loginAudit });
    console.log(JSON.stringify(results.at(-1)));
  }
}
await browser.close();
