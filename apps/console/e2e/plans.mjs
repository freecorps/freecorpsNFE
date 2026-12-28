import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { createBrowserFinalization } from "../../../scripts/lib/browser-finalization.mjs";
import {
  withLocalBrowser,
  localBrowserFetch as fetch,
} from "../../../scripts/lib/local-browser.mjs";
import { worktreePaths } from "../../../scripts/lib/worktree/paths.mjs";
import { readLocalConfig, localUrls } from "../../../scripts/lib/worktree/deployment.mjs";
import { currentLocalSiteUrl } from "../../../scripts/lib/worktree/env-file.mjs";
import { localAuthPacer } from "./local-auth-pacing.mjs";

const root = fileURLToPath(new URL("../../..", import.meta.url));
await withLocalBrowser(root, "plans", async () => {
  const paths = worktreePaths(root);
  const config = readLocalConfig(paths);
  const urls = localUrls(config);
  const site = currentLocalSiteUrl(paths);
  const runId = randomUUID();
  const output = join(root, "docs/v1.0/evidence/429/redesign", runId);
  const privateOutput = join(root, ".browser-results/plans", runId);
  mkdirSync(output, { recursive: true });
  mkdirSync(privateOutput, { recursive: true });
  const hash = (file) =>
    createHash("sha256")
      .update(readFileSync(join(root, file)))
      .digest("hex");
  const fingerprint = () =>
    Object.fromEntries(
      [
        "apps/console/e2e/plans.mjs",
        "apps/console/src/billing/plans.tsx",
        "apps/console/src/billing/usage.tsx",
        "platform/convex/plans.ts",
        "platform/convex/lib/planCatalog.ts",
        "platform/convex/lib/planCore.ts",
        "platform/convex/lib/capacityCore.ts",
        "platform/convex/schema.ts",
      ].map((file) => [file, hash(file)]),
    );
  const report = {
    runId,
    startedAt: new Date().toISOString(),
    codeSha: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
    dirty: Boolean(
      execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim(),
    ),
    environment: "anonymous-local",
    site,
    convexUrl: urls.cloud,
    deploymentName: config.deploymentName,
    dataset: "one synthetic account and organization per run; no payment; no fiscal calls",
    result: "running",
    step: "preparation",
    scenarios: [],
    accessibility: [],
    screenshots: [],
    rateLimits: [],
    errors: [],
  };
  const finalization = createBrowserFinalization(report);
  const email = `plans-${runId}@development.invalid`;
  const password = `plans-local-${randomUUID()}`;
  const slug = `plans-${runId.slice(0, 12)}`;
  let browser, context, page, jwt, organizationId, catalog;
  function step(value) {
    report.step = value;
    console.log(`Planos: ${value}`);
  }
  async function rpc(kind, path, args, admin = true) {
    const response = await fetch(`${urls.cloud}/api/${kind}`, {
      method: "POST",
      headers: {
        Authorization: admin ? `Convex ${config.adminKey}` : `Bearer ${jwt}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ path, args, format: "json" }),
    });
    const body = await response.json();
    if (!response.ok || body.status !== "success") {
      // Never print the response, arguments, authorization, or raw backend logs.
      const code = body.errorData?.code;
      report.errors.push({
        path,
        status: response.status,
        code: typeof code === "string" && /^[A-Z_]+$/.test(code) ? code : null,
      });
      throw new Error(`Local operation failed: ${path}`);
    }
    return body.value;
  }
  const overview = () =>
    rpc(
      "query",
      "plans:overview",
      // The query never reads the clock (#45): the caller passes it, as the page does.
      { organizationId, contextKey: "plans-browser", asOf: Date.now() },
      false,
    );
  const usage = () =>
    rpc(
      "query",
      "usage:overview",
      {
        organizationId,
        contextKey: "plans-browser",
        period: new Date().toISOString().slice(0, 7),
      },
      false,
    );
  async function capture(name) {
    // Only capture authenticated plan screens; never signup, OTP, cookies, HAR or storageState.
    const file = `${name}.png`;
    const published = [
      "01-disabled-desktop",
      "02-catalog-desktop",
      "04-paid-tiers-by-card-desktop",
      "05-reloaded-mobile",
    ].includes(name);
    const imagePath = join(published ? output : privateOutput, file);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await page.screenshot({
      path: imagePath,
      fullPage: true,
      animations: "disabled",
      mask: [page.getByText(email, { exact: true })],
    });
    report.screenshots.push({
      file,
      published,
      sha256: createHash("sha256").update(readFileSync(imagePath)).digest("hex"),
    });
    const result = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    const dimensions = await page.evaluate(() => ({
      width: innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    report.accessibility.push({
      page: name,
      ...dimensions,
      violations: result.violations.map(({ id, impact }) => ({ id, impact })),
    });
    assert.equal(result.violations.length, 0, `Accessibility: ${name}`);
    assert.ok(dimensions.scrollWidth <= dimensions.width, `Horizontal overflow: ${name}`);
  }
  async function waitForQuery(read, predicate) {
    // Bounded read-only observation. Mutations and signup are never retried.
    for (let attempt = 0; attempt < 30; attempt++) {
      const result = await read();
      if (predicate(result)) return result;
      await delay(500);
    }
    throw new Error("Persisted state did not reach the expected result");
  }
  try {
    browser = await chromium.launch({ headless: true });
    report.browser = browser.version();
    context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      locale: "pt-BR",
    });
    await localAuthPacer(report)(context);
    context.on("response", (response) => {
      if (response.status() === 429)
        report.rateLimits.push({ path: new URL(response.url()).pathname, step: report.step });
    });
    page = await context.newPage();
    step("signup-ui");
    await page.goto(`${site}/signup`);
    await page.getByLabel("Seu nome").fill("Pessoa de teste dos planos");
    await page.getByLabel("E-mail", { exact: true }).fill(email);
    await page.getByLabel("Senha", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Criar conta", exact: true }).click();
    await page
      .getByText("Procure o código de verificação de oito dígitos", { exact: false })
      .waitFor();
    step("verify-and-login-ui");
    const messages = await rpc("query", "mail:inbox", { email });
    const message = messages.find((entry) => entry.type === "email-verification");
    assert.ok(message, "Local verification message required");
    await page.goto(`${site}/verify-email`);
    await page.getByLabel("E-mail", { exact: true }).fill(email);
    await page.getByLabel("Código de oito dígitos").fill(message.otp);
    await page.getByRole("button", { name: "Verificar e-mail", exact: true }).click();
    await page
      .getByText("E-mail verificado. Entre com sua senha para continuar.", { exact: true })
      .waitFor();
    await page.goto(`${site}/login`);
    await page.getByLabel("E-mail", { exact: true }).fill(email);
    await page.getByLabel("Senha", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Entrar no painel" }).click();
    await page.getByRole("heading", { name: "Organizações", exact: true }).waitFor();
    step("create-organization-ui");
    await page
      .getByLabel("Nome da organização", { exact: true })
      .fill("Equipe de teste dos planos");
    await page.getByLabel("Endereço da organização", { exact: true }).fill(slug);
    await page.getByRole("checkbox", { name: /Li e aceito os termos de uso/ }).check();
    await page.getByRole("button", { name: "Criar organização", exact: true }).click();
    await page.waitForURL(`${site}/app/${slug}`);
    jwt = await page.evaluate(async () => {
      const { authClient } = await import("/src/session/auth.ts");
      return (await authClient.convex.token()).data?.token;
    });
    assert.ok(jwt, "Authenticated local session required");
    const org = await rpc(
      "query",
      "organizations:context",
      { slug, contextKey: "plans-browser" },
      false,
    );
    organizationId = org.id;
    report.scenarios.push("signup-verify-login-and-organization-created-through-ui");
    report.sourceHashesBefore = fingerprint();
    await page.locator(`a[href="/app/${slug}/usage"]:visible`).first().click();
    await page.getByRole("heading", { name: "Uso e plano", exact: true }).waitFor();

    step("disabled-gate");
    const initial = await overview();
    report.disabledGate = initial.enabled ? "not-exercised-already-enabled" : "passed";
    if (!initial.enabled) {
      await page.getByText("Contratação de planos indisponível", { exact: true }).waitFor();
      assert.equal(
        await page.getByRole("button", { name: "Ativar Sandbox", exact: true }).count(),
        0,
      );
      assert.equal(initial.subscription, null);
      await capture("01-disabled-desktop");
      report.scenarios.push("disabled-gate-no-enrollment-controls");
    } else if (process.argv.includes("--require-disabled")) {
      throw new Error("The disabled gate requires a local deployment with plans not enabled yet");
    }

    step("configure-local-only");
    const settings = await rpc("query", "_system/cli/tableData", {
      table: "platformPlanSettings",
      order: "asc",
      paginationOpts: { cursor: null, numItems: 2 },
    });
    assert.ok(
      settings.isDone && settings.page.length <= 1,
      "Expected one local settings row at most",
    );
    const prior = settings.page[0];
    // Recorded before the write, whose effect is uncertain if the call fails: the restore in
    // `finally` puts back the catalog this journey found (#273) and is a no-op when nothing changed.
    // The run id in the evidence tells the journey's own write from anyone else's.
    const evidence = `Synthetic local browser journey ${runId}; no real company funds or payment`;
    if (prior?.enabled) report.catalogRestore = "skipped-already-enabled";
    else {
      const { _id, _creationTime, ...row } = prior ?? {};
      catalog = { prior: prior ? row : null, evidence, organizationId };
    }
    await rpc("mutation", "plans:configure", {
      enabled: true,
      expectedVersion: prior?.version ?? 0,
      filesBytes: Math.max(
        prior?.filesBytes ?? 0,
        (prior?.allocatedFilesBytes ?? 0) + 100 * 2 ** 30,
      ),
      databaseBytes: Math.max(
        prior?.databaseBytes ?? 0,
        (prior?.allocatedDatabaseBytes ?? 0) + 10 * 2 ** 30,
      ),
      freeMonthlyCents: Math.max(
        prior?.freeMonthlyCents ?? 0,
        (prior?.allocatedFreeMonthlyCents ?? 0) + 10_000,
      ),
      admissionsUntil: Date.now() + 24 * 60 * 60 * 1000,
      evidence,
    });
    // Created in the Sandbox when the catalog had room for it: then there is nothing to activate.
    report.sandbox = initial.subscription ? "granted-at-creation" : "activated-by-owner";
    if (!initial.subscription) {
      await page.getByRole("button", { name: "Ativar Sandbox", exact: true }).waitFor();
      await capture("02-catalog-desktop");
      step("activate-free-ui");
      await page.getByRole("button", { name: "Ativar Sandbox", exact: true }).click();
      const activation = page.getByRole("alertdialog");
      await activation.getByRole("button", { name: "Confirmar ativação", exact: true }).click();
      await activation.waitFor({ state: "hidden" });
    }
    await page.getByRole("heading", { name: "Sandbox", exact: true }).waitFor();
    assert.equal(await page.getByText("Plano vigente", { exact: true }).isVisible(), true);
    const free = await waitForQuery(overview, (data) => data.subscription?.tier === "free");
    const freeUsage = await usage();
    assert.equal(freeUsage.plan.limits.imports, 100);
    assert.equal(freeUsage.plan.endsAt, null);
    await capture("03-free-active-desktop");
    report.scenarios.push("free-activated-ui-and-persisted-with-100-imports-no-expiry");

    step("paid-tiers-by-card-ui");
    // The paid tiers are sold only by card, in Cobrança (#125): nothing to ask for here. Without
    // Stripe configured, Cobrança says once that the card is unavailable, and the paid rows have
    // no action that would fail (#759, #761).
    assert.equal(
      await page.getByText("Pagamento por cartão indisponível", { exact: true }).count(),
      1,
    );
    assert.equal(await page.getByRole("row").filter({ hasText: "indisponível" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: /no cartão$/ }).count(), 0);
    assert.equal(await page.getByRole("button", { name: /^Solicitar/ }).count(), 0);
    assert.equal(await page.getByText(/Pix/).count(), 0);
    assert.deepEqual((await overview()).subscription, free.subscription);
    assert.deepEqual((await usage()).plan, freeUsage.plan);
    await capture("04-paid-tiers-by-card-desktop");
    report.scenarios.push("paid-tiers-point-to-card-billing-and-keep-exact-free-plan-and-quotas");

    step("direct-route-reload-mobile");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.getByRole("heading", { name: "Sandbox", exact: true }).waitFor();
    await capture("05-reloaded-mobile");
    report.scenarios.push("direct-usage-route-reload-mobile-390-no-horizontal-overflow-and-axe");
    assert.equal(report.rateLimits.length, 0, "No rate-limited responses expected");
    report.sourceHashesAfter = fingerprint();
    assert.deepEqual(
      report.sourceHashesAfter,
      report.sourceHashesBefore,
      "Candidate changed during the plan journey",
    );
    report.result = "passed";
    step("complete");
  } catch (error) {
    // The phase and completed assertions are sufficient in the public receipt.
    // Playwright exceptions may include credentials in locator/fill call logs.
    if (
      error?.code === "ERR_ASSERTION" &&
      typeof error.actual === "number" &&
      typeof error.expected === "number"
    )
      report.failedAssertion = { actual: error.actual, expected: error.expected };
    finalization.fail(
      new Error(
        `Plans browser journey failed at ${report.step}; inspect the sanitized receipt and private screenshot`,
      ),
    );
    await finalization.attempt(() =>
      page?.screenshot({ path: join(privateOutput, "failure-private.png"), fullPage: true }),
    );
  } finally {
    await finalization.attempt(() => context?.close());
    await finalization.attempt(() => browser?.close());
    // Later journeys create organizations without a plan, which an enabled catalog refuses.
    await finalization.attempt(async () => {
      if (catalog)
        report.catalogRestore = await rpc("mutation", "testing/planCatalogProof:restore", catalog);
    });
    report.finishedAt = new Date().toISOString();
    await finalization.attempt(() =>
      writeFileSync(join(output, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8"),
    );
    await finalization.attempt(() =>
      console.log(
        JSON.stringify({
          result: report.result,
          step: report.step,
          scenarios: report.scenarios.length,
          receipt: join(output, "report.json"),
        }),
      ),
    );
  }
  finalization.throwIfFailed();
  return report.result;
});
