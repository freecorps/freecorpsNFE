// Roteiro da revisão da #658 no worktree local (`bun run dev`): cadastro sintético pela UI,
// página atual, nomes acessíveis, títulos, envio de "Criar organização", cores forçadas
// (emulação do Chromium) e espaçamento de texto da landing. Uso, da raiz do worktree:
//   node docs/v1.0/evidence/658/capture.mjs <pasta de saída>
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { worktreePaths } from "../../../../scripts/lib/worktree/paths.mjs";
import { readLocalConfig, localUrls } from "../../../../scripts/lib/worktree/deployment.mjs";
import { currentLocalSiteUrl } from "../../../../scripts/lib/worktree/env-file.mjs";
import { managementSession } from "../../../../apps/console/e2e/management-session.mjs";

const root = fileURLToPath(new URL("../../../..", import.meta.url));
const consoleRequire = createRequire(join(root, "apps/console/package.json"));
const { chromium } = consoleRequire("playwright");
const { default: AxeBuilder } = consoleRequire("@axe-core/playwright");
// Os critérios WCAG A e AA, como nos recibos anteriores (#657).
const wcag = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const paths = worktreePaths(root);
const config = readLocalConfig(paths),
  urls = localUrls(config),
  site = currentLocalSiteUrl(paths);
const out = process.argv[2];
mkdirSync(out, { recursive: true });
const report = { step: "" };
const results = {};
const { localCode, success } = managementSession({
  urls,
  config,
  site,
  report,
  contextKey: "check-658",
  visit: async () => {},
});

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const email = `a11y-${crypto.randomUUID()}@development.invalid`,
    password = `local-test-${crypto.randomUUID()}`;
  await page.goto(`${site}/signup`);
  await page.getByLabel("Seu nome").fill("Ana Sintética");
  await page.getByLabel("E-mail", { exact: true }).fill(email);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Criar conta", exact: true }).click();
  await page.getByText("Se ainda não houver uma conta com este e-mail", { exact: false }).waitFor();
  await page.goto(`${site}/verify-email`);
  await page.getByLabel("E-mail", { exact: true }).fill(email);
  await page
    .getByLabel("Código de oito dígitos")
    .fill(await localCode(email, "email-verification"));
  await page.getByRole("button", { name: "Verificar e-mail", exact: true }).click();
  await page.getByText("E-mail verificado.", { exact: false }).waitFor();
  await page.goto(`${site}/login`);
  await page.getByLabel("E-mail", { exact: true }).fill(email);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Entrar no painel" }).click();
  await page.getByRole("heading", { name: "Organizações", exact: true }).waitFor();
  const jwt = await page.evaluate(async () => {
    const { authClient } = await import("/src/session/auth.ts");
    return (await authClient.convex.token()).data?.token;
  });
  const user = { page, jwt };
  const orgName = `Equipe ${crypto.randomUUID().slice(0, 6)}`;

  // Item 3 e 5: títulos de /app e o envio sem aceite.
  await page.getByRole("checkbox", { name: /Li e aceito os termos de uso/ }).waitFor();
  results.appHeadings = await page.$$eval("h1, h2", (hs) =>
    hs.map((h) => `${h.tagName}:${h.textContent.trim()}`),
  );
  const send = page.getByRole("button", { name: "Criar organização", exact: true });
  results.createEnabled = await send.isEnabled();
  await send.click();
  results.focusAfterEmpty = await page.evaluate(() => document.activeElement?.id);
  await page.getByLabel("Nome da organização", { exact: true }).fill(orgName);
  await send.click();
  results.focusAfterName = await page.evaluate(() => document.activeElement?.id);
  results.termsError = await page.locator("#organization-terms-error").textContent();
  await page.screenshot({ path: join(out, "criar-organizacao-sem-aceite.png"), fullPage: true });
  results.axeApp = (await new AxeBuilder({ page }).withTags(wcag).analyze()).violations.map(
    (v) =>
      `${v.id}: ${v.nodes
        .map((n) => n.target.join(" "))
        .slice(0, 4)
        .join(" | ")}`,
  );
  await page.getByRole("checkbox", { name: /Li e aceito os termos de uso/ }).check();
  await send.click();
  await page.locator(".app-switcher").getByText(orgName, { exact: true }).waitFor();
  const slug = new URL(page.url()).pathname.split("/")[2];
  const org = await success(user, "query", "organizations:context", {
    slug,
    contextKey: "check-658",
  });
  const company = await success(user, "mutation", "companies:create", {
    organizationId: org.id,
    cnpj: "00000000000191",
    name: "Oficina Sintética",
    address: {
      street: "Rua sintética",
      number: "1",
      complement: "",
      district: "Centro",
      city: "Cidade sintética",
      state: "SP",
      postalCode: "00000000",
    },
  });

  // Projeto e chave.
  await page
    .getByRole("navigation", { name: "Navegação da organização" })
    .getByRole("link", { name: "Projetos" })
    .click();
  await page.getByRole("heading", { name: "Projetos", exact: true }).waitFor();
  await page.getByLabel("Nome do projeto", { exact: true }).fill("Integração Exemplo");
  await page.getByLabel("Referência do sistema").fill("exemplo");
  await page.getByRole("button", { name: "Criar projeto", exact: true }).click();
  await page.getByRole("heading", { name: "Integração Exemplo", exact: true }).waitFor();
  const projectId = new URL(page.url()).pathname.split("/").at(-1);
  await page.getByLabel("Empresa", { exact: true }).selectOption(company.companyId);
  await page.getByRole("button", { name: "Salvar concessão", exact: true }).click();
  await page.getByRole("button", { name: "Revogar acesso a Oficina Sintética" }).waitFor();
  await page
    .getByRole("navigation", { name: "Seções do projeto" })
    .getByRole("link", { name: "Chaves de API", exact: true })
    .click();
  await page.getByRole("button", { name: "Criar chave", exact: true }).click();
  await page.getByLabel("Nome da chave", { exact: true }).fill("Exemplo sandbox");
  await page.getByRole("button", { name: "Gerar chave", exact: true }).click();
  await page.getByLabel("Segredo da chave", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await page.goto(`${site}/app/${slug}/developer/keys/${projectId}`);
  await page.getByRole("button", { name: "Revogar Exemplo sandbox", exact: true }).waitFor();

  // Item 6: cores forçadas, Chromium com emulação.
  for (const scheme of ["light", "dark"]) {
    await page.emulateMedia({ forcedColors: "active", colorScheme: scheme });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(out, `chaves-cores-forcadas-${scheme}.png`) });
  }
  results.forced = await page.evaluate(() => {
    const style = (el) => {
      const s = getComputedStyle(el);
      return {
        border: `${s.borderTopWidth} ${s.borderTopStyle} ${s.borderTopColor}`,
        bg: s.backgroundColor,
        color: s.color,
      };
    };
    const byText = (sel, text) =>
      [...document.querySelectorAll(sel)].find((e) => e.textContent.trim().startsWith(text));
    return {
      forcedMatches: matchMedia("(forced-colors: active)").matches,
      navCurrent: style(document.querySelector('.app-nav__item[aria-current="page"]')),
      navOther: style(document.querySelector(".app-nav__item:not([aria-current])")),
      tabCurrent: style(document.querySelector('.ui-tabs__tab[aria-current="page"]')),
      tabOther: style(document.querySelector(".ui-tabs__tab:not([aria-current])")),
      rotate: style(byText("button", "Rotacionar")),
      revoke: style(byText("button", "Revogar")),
      create: style(byText("button", "Criar chave")),
    };
  });
  await page.emulateMedia({ forcedColors: "none", colorScheme: "light" });
  await page.screenshot({ path: join(out, "chaves-normal.png") });
  results.axeKeys = (await new AxeBuilder({ page }).withTags(wcag).analyze()).violations.map(
    (v) =>
      `${v.id}: ${v.nodes
        .map((n) => n.target.join(" "))
        .slice(0, 4)
        .join(" | ")}`,
  );

  // Item 1: uma só página atual no detalhe da empresa e no DANFE.
  for (const path of [
    `/app/${slug}/companies/${company.companyId}`,
    `/app/${slug}/imports/danfe`,
  ]) {
    await page.goto(`${site}${path}`);
    await page.locator("h1").first().waitFor();
    await page.waitForTimeout(800);
    results[`current ${path.split("/").slice(3).join("/")}`] = await page.$$eval(
      '[aria-current="page"]',
      (els) => els.map((e) => e.textContent.trim().slice(0, 40)),
    );
    results[`axe ${path.split("/").slice(3).join("/")}`] = (
      await new AxeBuilder({ page }).withTags(wcag).analyze()
    ).violations.map(
      (v) =>
        `${v.id}: ${v.nodes
          .map((n) => n.target.join(" "))
          .slice(0, 4)
          .join(" | ")}`,
    );
  }
  // Item 4: Início.
  await page.goto(`${site}/app/${slug}`);
  await page.getByRole("heading", { name: "Recentes" }).waitFor();
  results.homeHeadings = await page.$$eval("h1, h2, h3", (hs) =>
    hs.map((h) => `${h.tagName}:${h.textContent.trim().slice(0, 30)}`),
  );
  // Item 2: Uso e plano.
  await page.goto(`${site}/app/${slug}/usage`);
  await page
    .getByRole("button", { name: /^Como conta/ })
    .first()
    .waitFor();
  results.usageNames = await page.$$eval("button", (bs) =>
    bs.map((b) => b.getAttribute("aria-label")).filter((n) => n?.startsWith("Como conta")),
  );
  results.axeUsage = (await new AxeBuilder({ page }).withTags(wcag).analyze()).violations.map(
    (v) =>
      `${v.id}: ${v.nodes
        .map((n) => n.target.join(" "))
        .slice(0, 4)
        .join(" | ")}`,
  );
  // Operação e suporte (registros da auditoria criados acima).
  await page.goto(`${site}/app/${slug}/operations`);
  await page.waitForTimeout(2500);
  results.operationsNames = await page.$$eval("a, button", (bs) =>
    bs
      .map((b) => b.getAttribute("aria-label"))
      .filter((n) => n?.startsWith("Investigar") || n?.startsWith("Detalhes técnicos")),
  );
  results.axeOperations = (await new AxeBuilder({ page }).withTags(wcag).analyze()).violations.map(
    (v) =>
      `${v.id}: ${v.nodes
        .map((n) => n.target.join(" "))
        .slice(0, 4)
        .join(" | ")}`,
  );

  // Item 7: landing com espaçamento de texto WCAG 1.4.12.
  for (const width of [320, 360, 375, 600, 640, 700, 820, 821, 900, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${site}/`);
    const reform = page.locator(".reform").first();
    await reform.waitFor();
    await page.addStyleTag({
      content:
        "* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }",
    });
    await reform.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    if (width === 375 || width === 1440)
      await reform.screenshot({ path: join(out, `reforma-espacamento-${width}.png`) });
    results[`reformClipped ${width}`] = await page.$$eval(
      ".reform-tick, .reform-range, .reform-value, .reform-now-label, .reform-caption, .reform-phase strong, .reform-text",
      (els) =>
        els
          .filter((e) => e.getClientRects().length && getComputedStyle(e).clipPath === "none")
          .filter(
            (e) =>
              e.scrollWidth > e.clientWidth + 1 ||
              e.scrollHeight > e.clientHeight + 1 ||
              e.getBoundingClientRect().right > innerWidth + 1,
          )
          .map((e) => `${e.className}:${e.textContent.trim()}`),
    );
  }
} finally {
  await browser.close();
  writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
}
