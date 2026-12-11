// Rede e servidor fora no console (#664): carga inicial com o backend fora, rede cortada no meio
// do uso, servidor que deixa de responder e navegação para uma página ainda não baixada sem rede.
// Cada estado termina com uma mensagem e uma ação na tela, e o console volta sozinho quando a
// conexão volta. O "servidor fora" bloqueia, no navegador, o HTTP e o WebSocket do Convex local
// (nuvem e site); o backend continua no ar para os outros roteiros.
import { createBrowserFinalization } from "../../../scripts/lib/browser-finalization.mjs";
import { withLocalBrowser } from "../../../scripts/lib/local-browser.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { referenceLocal } from "../../../scripts/lib/reference-local.mjs";
import { currentOrganization } from "./shell.mjs";

const root = fileURLToPath(new URL("../../..", import.meta.url));
await withLocalBrowser(root, "connection", async () => {
  const { site, urls, rpc } = referenceLocal(root);
  const output = join(root, ".browser-results/connection");
  mkdirSync(output, { recursive: true });
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const report = {
    codeSha: sha,
    environment: "anonymous-local",
    site,
    dataset: "one synthetic verified user and organization",
    scenarios: [],
    accessibility: [],
    result: "running",
  };
  const finalization = createBrowserFinalization(report);
  let browser, context, page;
  // Origins of the local backend: Convex (HTTP and WebSocket) and its site (Better Auth).
  const backend = [new URL(urls.cloud), new URL(urls.site)].map((url) => url.port);
  const isBackend = (url) => backend.includes(new URL(url).port);
  const server = { down: false, sockets: new Set() };
  async function capture(name) {
    await page.evaluate(() => document.activeElement?.blur());
    await page.screenshot({ path: join(output, `${name}.png`) });
    const axe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    report.accessibility.push({
      name,
      violations: axe.violations.map((v) => ({ id: v.id, impact: v.impact })),
    });
    assert.equal(axe.violations.length, 0, name);
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `Overflow ${name}`,
    );
  }
  /** The server stops answering: open sockets close, new ones and HTTP calls fail. */
  function serverDown() {
    server.down = true;
    for (const socket of server.sockets) socket.close();
    server.sockets.clear();
  }
  const banner = () => page.locator(".connection-banner");
  try {
    browser = await chromium.launch({ headless: true });
    context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    await context.route(isBackend, (route) =>
      server.down ? route.abort("connectionrefused") : route.fallback(),
    );
    await context.routeWebSocket(isBackend, (socket) => {
      if (server.down) return void socket.close();
      socket.connectToServer();
      server.sockets.add(socket);
    });
    page = await context.newPage();
    page.setDefaultTimeout(30_000);

    report.step = "signup";
    const email = `connection-${crypto.randomUUID()}@development.invalid`,
      password = `local-test-${crypto.randomUUID()}`;
    await page.goto(`${site}/signup`);
    await page.getByLabel("Seu nome").fill("Pessoa da conexão");
    await page.getByLabel("E-mail", { exact: true }).fill(email);
    await page.getByLabel("Senha", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Criar conta", exact: true }).click();
    await page
      .getByText("Se ainda não houver uma conta com este e-mail", { exact: false })
      .waitFor();
    const mails = await rpc("query", "mail:inbox", { email });
    await page.goto(`${site}/verify-email`);
    await page.getByLabel("E-mail", { exact: true }).fill(email);
    await page
      .getByLabel("Código de oito dígitos")
      .fill(mails.find((m) => m.type === "email-verification").otp);
    await page.getByRole("button", { name: "Verificar e-mail", exact: true }).click();
    await page
      .getByText("E-mail verificado. Entre com sua senha para continuar.", { exact: true })
      .waitFor();
    await page.goto(`${site}/login`);
    await page.getByLabel("E-mail", { exact: true }).fill(email);
    await page.getByLabel("Senha", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Entrar no painel" }).click();
    await page.getByRole("heading", { name: "Organizações", exact: true }).waitFor();
    report.step = "organization";
    const name = "Equipe da conexão",
      slug = `conexao-${crypto.randomUUID().slice(0, 8)}`;
    await page.getByLabel("Nome da organização", { exact: true }).fill(name);
    await page.getByLabel("Endereço da organização").fill(slug);
    await page.getByRole("checkbox", { name: /Li e aceito os termos de uso/ }).check();
    await page.getByRole("button", { name: "Criar organização", exact: true }).click();
    await currentOrganization(page, name).waitFor();
    const home = `${site}/app/${slug}`;

    // 1. First load with the server out: the session check says so, then opens by itself.
    report.step = "initial load, server unreachable";
    serverDown();
    await page.goto(home);
    await page
      .getByRole("heading", { name: "Não conseguimos falar com o servidor.", exact: true })
      .waitFor();
    await page.getByRole("button", { name: "Recarregar a página" }).waitFor();
    assert.equal(await page.getByText("Verificando sua sessão…").count(), 0);
    await capture("1-initial-load-unreachable");
    server.down = false;
    await currentOrganization(page, name).waitFor({ timeout: 60_000 });
    await page
      .getByRole("heading", { name: "Não conseguimos falar com o servidor." })
      .waitFor({ state: "detached" });
    await capture("2-initial-load-recovered");
    report.scenarios.push("initial-load-unreachable-then-resumes");

    // 2. The network drops in the middle of use: the banner comes at once, the page stays.
    report.step = "network drops while in use";
    await context.setOffline(true);
    await banner().getByText("Sem conexão com a internet.", { exact: true }).waitFor();
    assert.equal(await banner().getByRole("button").count(), 0, "No reload offline");
    await capture("3-in-use-offline");
    await page.setViewportSize({ width: 390, height: 844 });
    // The drawer of the narrow layout closes with a transition after the resize.
    await page.waitForTimeout(600);
    await capture("3b-in-use-offline-mobile");
    await page.setViewportSize({ width: 1280, height: 860 });
    await context.setOffline(false);
    await banner().getByText("Sem conexão com a internet.").waitFor({ state: "detached" });
    await currentOrganization(page, name).waitFor();
    report.scenarios.push("in-use-offline-banner-then-resumes");

    // 3. The server stops answering while in use: after the grace, the banner offers a reload.
    report.step = "server stops answering while in use";
    serverDown();
    await banner()
      .getByText("Não conseguimos falar com o servidor.", { exact: true })
      .waitFor({ timeout: 20_000 });
    await banner().getByRole("button", { name: "Recarregar a página" }).waitFor();
    await capture("4-in-use-unreachable");
    server.down = false;
    await banner()
      .getByText("Não conseguimos falar com o servidor.")
      .waitFor({ state: "detached", timeout: 60_000 });
    await currentOrganization(page, name).waitFor();
    report.scenarios.push("in-use-unreachable-banner-then-resumes");

    // 4. A page whose code was never downloaded, opened offline: a notice in the console (not
    // the browser's error page), and the page opens by itself when the network comes back.
    report.step = "navigation offline";
    await context.setOffline(true);
    await page.evaluate(
      (path) => window.history.pushState({}, "", path),
      `/app/${slug}/settings/members`,
    );
    await page.evaluate(() => window.dispatchEvent(new PopStateEvent("popstate")));
    await page
      .getByRole("heading", {
        name: "Esta página não carregou: sem conexão com a internet.",
        exact: true,
      })
      .waitFor();
    await page.getByRole("button", { name: "Tentar de novo" }).waitFor();
    assert.equal(new URL(page.url()).pathname, `/app/${slug}/settings/members`);
    await capture("5-navigation-offline");
    await context.setOffline(false);
    await page
      .getByRole("heading", { name: "Esta página não carregou: sem conexão com a internet." })
      .waitFor({ state: "detached" });
    await page.getByLabel("E-mail da pessoa").waitFor();
    await capture("6-navigation-recovered");
    report.scenarios.push("navigation-offline-notice-then-loads");

    // 5. A write sent offline waits in the client: the banner counts it as not confirmed, and the
    // screen shows success only after the server answers, once the network is back.
    report.step = "write sent offline";
    await page
      .getByLabel("E-mail da pessoa")
      .fill(`convidada-${crypto.randomUUID()}@development.invalid`);
    await context.setOffline(true);
    await banner().getByText("Sem conexão com a internet.", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Enviar convite", exact: true }).click();
    await banner()
      .getByText("1 alteração aguarda a conexão para ser enviada e ainda não foi confirmada.", {
        exact: true,
      })
      .waitFor();
    assert.equal(await page.getByText("Convite enviado.", { exact: false }).count(), 0);
    await capture("7-write-pending-offline");
    await context.setOffline(false);
    await page.getByText("Convite enviado.", { exact: false }).waitFor({ timeout: 60_000 });
    assert.equal(
      await banner()
        .getByText(/aguarda a conexão/)
        .count(),
      0,
    );
    await capture("8-write-confirmed-online");
    report.scenarios.push("write-offline-pending-then-confirmed");
    report.result = "passed";
  } catch (error) {
    finalization.fail(error);
    await finalization.attempt(async () => {
      report.error = String(error);
      await finalization.attempt(() =>
        page?.screenshot({ path: join(output, "failure.png"), fullPage: true }),
      );
    });
  } finally {
    await finalization.attempt(() => context?.close());
    await finalization.attempt(() => browser?.close());
    await finalization.attempt(() =>
      console.log(`connection: ${report.result}; ${report.scenarios.length} scenarios`),
    );
    await finalization.attempt(() =>
      writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n"),
    );
  }
  finalization.throwIfFailed();
  return report.result;
});
