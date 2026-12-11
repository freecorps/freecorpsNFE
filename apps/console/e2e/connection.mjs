// Rede e servidor fora no console (#664): carga inicial com o backend fora, rede cortada no meio
// do uso, servidor que deixa de responder e navegação para uma página ainda não baixada sem rede.
// O servidor também cai no meio do envio de "Criar projeto" (#673): o que foi digitado volta,
// o envio espera a resposta sem sugerir sucesso e o projeto não se duplica.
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
  /**
   * `dropAfter`: the next mutation of this function reaches the server, and the server falls
   * right after, before its answer. `hold`: mutations of this function wait in the browser until
   * `release`, to see the screen while a send has no answer.
   */
  const server = { down: false, sockets: new Set(), dropAfter: null, hold: null, held: [] };
  const mutationOf = (message) => {
    if (typeof message !== "string" || !message.includes('"Mutation"')) return null;
    try {
      const parsed = JSON.parse(message);
      return parsed.type === "Mutation" ? parsed.udfPath : null;
    } catch {
      return null;
    }
  };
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
      const upstream = socket.connectToServer();
      socket.onMessage((message) => {
        const mutation = mutationOf(message);
        if (mutation && mutation === server.hold) return void server.held.push([upstream, message]);
        upstream.send(message);
        if (mutation && mutation === server.dropAfter) {
          server.dropAfter = null;
          serverDown();
        }
      });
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

    // 5. An invitation (a Convex action) sent offline: the banner counts it as without an answer
    // and not confirmed, and the screen shows success only after the server answers.
    report.step = "write sent offline";
    await page
      .getByLabel("E-mail da pessoa")
      .fill(`convidada-${crypto.randomUUID()}@development.invalid`);
    await context.setOffline(true);
    await banner().getByText("Sem conexão com a internet.", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Enviar convite", exact: true }).click();
    await banner()
      .getByText("1 pedido ainda não teve resposta do servidor e não foi confirmado.", {
        exact: true,
      })
      .waitFor();
    assert.equal(await page.getByText("Convite enviado.", { exact: false }).count(), 0);
    await capture("7-write-pending-offline");
    await context.setOffline(false);
    await page.getByText("Convite enviado.", { exact: false }).waitFor({ timeout: 60_000 });
    assert.equal(
      await banner()
        .getByText(/não foi confirmad/)
        .count(),
      0,
    );
    await capture("8-write-confirmed-online");
    report.scenarios.push("write-offline-pending-then-confirmed");

    // 6. The server falls while "Criar projeto" is sent (#673): the form unmounts to revalidate
    // the access, keeps what was typed and the send, and shows success only with the answer.
    // The Convex client sends the mutation again after the reconnect; one project results.
    report.step = "create project, server falls during the send";
    await page.goto(`${home}/developer/projects`);
    const projectName = page.getByLabel("Nome do projeto", { exact: true }),
      projectReference = page.getByLabel("Referência do aplicativo", { exact: true });
    await projectName.fill("ERP da loja");
    await projectReference.fill("erp-loja");
    server.dropAfter = "projects:create";
    await page.getByRole("button", { name: "Criar projeto", exact: true }).click();
    await page.getByText("Reconectando ao servidor…", { exact: true }).waitFor();
    await page
      .getByText("Suas alterações não salvas ficam guardadas nesta aba", { exact: false })
      .waitFor();
    assert.equal(await projectName.count(), 0, "No form while the access is not confirmed");
    await capture("9-create-project-server-down");
    // The server comes back; the send made again by the client waits until the capture.
    server.hold = "projects:create";
    server.down = false;
    await page
      .getByText("Aguardando o servidor confirmar a criação do projeto.", { exact: true })
      .waitFor({ timeout: 60_000 });
    assert.equal(await projectName.inputValue(), "ERP da loja");
    assert.equal(await projectReference.inputValue(), "erp-loja");
    assert.ok(await projectName.isDisabled(), "Nothing to edit while the send waits");
    assert.ok(
      await page.getByRole("button", { name: "Criar projeto", exact: true }).isDisabled(),
      "No second send while the first has no answer",
    );
    await capture("10-create-project-waiting-answer");
    server.hold = null;
    for (const [upstream, message] of server.held.splice(0)) upstream.send(message);
    await page.waitForURL(/\/developer\/projects\/[^/]+$/, { timeout: 60_000 });
    await page.getByRole("heading", { name: "ERP da loja" }).first().waitFor();
    await capture("11-create-project-confirmed");
    await page.goto(`${home}/developer/projects`);
    const rows = page.getByRole("link", { name: "ERP da loja", exact: true });
    await rows.first().waitFor();
    assert.equal(await rows.count(), 1, "One project after the interrupted send and its resend");
    report.scenarios.push("create-project-drop-during-send-kept-once");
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
