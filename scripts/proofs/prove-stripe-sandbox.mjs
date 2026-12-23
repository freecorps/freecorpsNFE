// Ensaio ponta a ponta da conexão Stripe (#747): cobranças reais no modo de teste do Stripe,
// eventos assinados entregues pelo `stripe listen` ao Convex local do worktree e a emissão NFS-e
// pelo transporte simulado, sem fisco. Roteiro e limites em docs/plataforma/STRIPE.md
// ("Ensaio com o Stripe Sandbox").
//
// Credenciais: o script não lê chave do Stripe nem arquivo de credencial. As chamadas ao Stripe
// passam pelo Stripe CLI, que usa o login da própria máquina (`stripe login`) e fica no modo de
// teste; a saída do CLI (o stderr dele cita o id da conta) é capturada e nunca impressa. O segredo
// do `stripe listen` vai direto para `stripe.setSigningSecret`. O relatório guarda só estados,
// códigos, valores dos clientes fictícios e versões: nenhum id do Stripe, número de fatura ou
// segredo. Cada cenário afirma o resultado esperado; um desvio encerra o ensaio como `failed`.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createRequire } from "node:module";
import { worktreePaths } from "../lib/worktree/paths.mjs";
import { readLocalConfig, localUrls } from "../lib/worktree/deployment.mjs";
import { currentLocalSiteUrl } from "../lib/worktree/env-file.mjs";
import { assertLinkedWorktree } from "../lib/worktree/state.mjs";
import { localAuthPacer } from "../../apps/console/e2e/local-auth-pacing.mjs";
import { repoRoot, repoUrl } from "../lib/repo-root.mjs";
import { termsAcceptance } from "../lib/organization-terms.mjs";

if (process.argv.includes("--help")) {
  console.log(`Uso: bun scripts/proofs/prove-stripe-sandbox.mjs

Pré-requisitos: bun run dev aberto neste worktree e Stripe CLI logado numa conta ou sandbox
de teste (stripe login). Cria clientes fictícios em CAD no modo de teste do Stripe, entrega os
eventos ao Convex local e grava o relatório sanitizado em .ci-results/747/report.json.
Sai com 1 se algum cenário não der o resultado esperado.`);
  process.exit(0);
}

const { chromium } = createRequire(new URL("apps/console/package.json", repoUrl))("playwright");
const root = repoRoot,
  paths = worktreePaths(root);
assertLinkedWorktree(paths);
const config = readLocalConfig(paths),
  urls = localUrls(config),
  site = currentLocalSiteUrl(paths);
assert.equal(new URL(urls.cloud).hostname, "127.0.0.1", "Só o Convex local do worktree");
const output = join(root, ".ci-results/747");
mkdirSync(output, { recursive: true });

const EVENTS = [
  "invoice.paid",
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "charge.refunded",
  "charge.dispute.closed",
  "invoice_payment.paid",
];
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const report = {
  issue: 747,
  codeSha: git("rev-parse", "HEAD"),
  dirty: !!git("status", "--porcelain"),
  backend: "convex-local-anonimo/sandbox",
  transport: null,
  stripe: { mode: "test", cliVersion: null, listenApiVersion: null, eventApiVersions: [] },
  scenarios: [],
  result: "running",
};
// Valores que nunca podem aparecer no relatório nem na saída: ids do Stripe e da plataforma,
// números de fatura e o segredo. Antes de gravar, cada um vira um rótulo `[id:…]`; um padrão
// genérico de id do Stripe cobre o que escapar desta lista.
const forbidden = new Set();
const remember = (value) => {
  if (typeof value === "string" && value.length >= 4) forbidden.add(value);
  return value;
};
const short = (value) => createHash("sha256").update(String(value)).digest("hex").slice(0, 8);
// Id do Stripe: prefixo minúsculo e sufixo com dígito ou maiúscula (`not_required` não é id).
const STRIPE_ID = /\b[a-z]{2,6}_(?:[a-z]{2,5}_)?(?=[a-z]*[A-Z0-9])[A-Za-z0-9]{8,}\b/g;
const scrub = (text) => String(text).replace(STRIPE_ID, "{id}");

// ---------------------------------------------------------------------------------------------
// Stripe CLI: modo de teste, saída capturada e nunca impressa.

const CLI = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true };
/** Chaves cujo valor é id ou referência no Stripe, em qualquer formato (o id de produto pode ser
 * escolhido pela conta, #776). */
const ID_KEYS = new Set([
  "id",
  "number",
  "account",
  "charge",
  "customer",
  "default_payment_method",
  "invoice",
  "latest_charge",
  "payment_intent",
  "payment_method",
  "price",
  "product",
  "refund",
  "subscription",
  "subscription_item",
  "test_clock",
]);
/**
 * Guarda todo id e número de fatura da resposta, em qualquer nível (o `payment_intent` de um
 * pagamento, o `data.object` de um evento): pela chave, qualquer que seja o formato, e pelo
 * formato de id do Stripe nas demais. O relatório não depende só do padrão genérico.
 */
function rememberIds(value, key = "") {
  if (typeof value === "string") {
    if (
      ID_KEYS.has(key) ||
      key.endsWith("_id") ||
      /^[a-z]{2,6}_(?:[a-z]{2,5}_)?(?=[a-z]*[A-Z0-9])[A-Za-z0-9]{8,}$/.test(value)
    )
      remember(value);
  } else if (Array.isArray(value)) for (const v of value) rememberIds(v);
  else if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) rememberIds(v, k);
}
function stripe(args) {
  let out;
  try {
    out = execFileSync("stripe", args, { ...CLI, timeout: 90_000 });
  } catch (error) {
    // Só o código: a mensagem do Stripe pode citar ids da conta.
    let code = error.signal ? "timeout" : "unknown";
    try {
      const body = JSON.parse(String(error.stdout ?? ""));
      code = body?.error?.code ?? body?.error?.type ?? code;
    } catch {
      /* corpo não JSON */
    }
    throw new Error(`STRIPE_CLI_FAILED ${args[0]} ${scrub(args[1])} ${code}`);
  }
  const body = JSON.parse(out);
  if (body?.error)
    throw new Error(`STRIPE_API ${scrub(args[1])} ${body.error.code ?? body.error.type}`);
  for (const item of body?.object === "list" ? body.data : [body])
    if (typeof item?.livemode === "boolean") assert.equal(item.livemode, false, "Só modo de teste");
  rememberIds(body);
  return body;
}
const form = (data) => Object.entries(data).flatMap(([k, v]) => ["-d", `${k}=${v}`]);
const post = (path, data = {}) => stripe(["post", path, ...form(data)]);
const get = (path, data = {}) => stripe(["get", path, ...form(data)]);

// ---------------------------------------------------------------------------------------------
// Convex local: o dono da organização chama as mesmas funções públicas do console.

let page, jwt;
async function rpc(kind, path, args, admin = false) {
  if (!admin)
    jwt = await page.evaluate(async () => {
      const { authClient } = await import("/src/session/auth.ts");
      return (await authClient.convex.token()).data?.token;
    });
  const response = await fetch(`${urls.cloud}/api/${kind}`, {
    method: "POST",
    headers: {
      Authorization: admin ? `Convex ${config.adminKey}` : `Bearer ${jwt}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ path, args, format: "json" }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await response.json();
  if (body.status !== "success") {
    const error = new Error(`${path}: ${body.errorData?.code ?? "failed"}`);
    error.code = body.errorData?.code;
    throw error;
  }
  return body.value;
}
const outcome = (promise) =>
  promise.then(
    () => "OK",
    (error) => error.code ?? "ERROR",
  );

let scope, connectionId, connectionVersion;
async function events() {
  const result = await rpc("query", "stripe:listEvents", {
    connectionId,
    paginationOpts: { numItems: 100, cursor: null },
  });
  return result.page;
}
/** Espera a linha escolhida por `match` sair de `queued` e a emissão dela assentar. */
async function settled(label, match, { timeoutMs = 90_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const rows = (await events()).filter(match);
    const done = rows.filter((r) => r.state !== "queued");
    const issuing = done.filter(
      (r) => r.issuance && ["accepted", "processing"].includes(r.issuance.state),
    );
    if (done.length && !issuing.length) return done;
    if (Date.now() > deadline)
      throw new Error(
        `TIMEOUT ${label}: ${rows.map((r) => `${r.type}/${r.state}/${r.code}`).join(",")}`,
      );
    await delay(1000);
  }
}
async function detail(issuanceId) {
  return rpc("query", "issuanceConsole:detail", {
    organizationId: scope.organizationId,
    companyId: scope.companyId,
    environment: "sandbox",
    issuanceId,
  });
}
/** Só o que a #747 pede para conferir, sem ids. */
async function summarize(row) {
  const out = {
    type: row.type,
    state: row.state,
    code: row.code,
    ...(row.charge && {
      charge: {
        kind: row.charge.kind,
        amount: `${row.charge.currency} ${row.charge.amount}`,
        reference: row.charge.reference ? "número da fatura" : "id do Stripe",
        paymentLinked: Boolean(row.charge.paymentIntentId),
      },
    }),
    ...(row.reversal && { reversal: { kind: row.reversal.kind, total: row.reversal.total } }),
    ...(row.missing.length && { missing: row.missing }),
    ...(row.refundAction && { refundAction: row.refundAction }),
  };
  if (row.issuance) {
    const d = await detail(row.issuance.id);
    const taker = d.snapshot.taker;
    out.issuance = {
      state: d.issuance.state,
      transport: d.issuance.transport,
      market: d.issuance.market,
      amount: `${d.issuance.amount.currency} ${d.issuance.amount.value}`,
      serviceBrl: d.issuance.serviceBrl,
      competence: d.issuance.competence,
      dCompet: d.snapshot.dCompet,
      issueDate: d.issuance.issueDate,
      invoiceDate: d.issuance.invoiceDate,
      exchange: d.issuance.exchange && {
        rule: d.issuance.exchangeRule,
        quoteDate: d.issuance.exchange.quoteDate,
        source: d.issuance.exchange.source,
      },
      description: d.snapshot.description,
      taker: {
        kind: taker.kind,
        name: taker.name,
        email: taker.email,
        nif: taker.nif,
        nifAbsence: taker.nifAbsence,
        address: taker.address,
      },
      cancellation: d.issuance.cancellation?.state ?? null,
    };
    report.transport = d.issuance.transport;
  }
  return out;
}
async function issuanceCount() {
  const list = await rpc("query", "issuanceConsole:list", {
    organizationId: scope.organizationId,
    companyId: scope.companyId,
    environment: "sandbox",
    paginationOpts: { numItems: 100, cursor: null },
  });
  return list.page.length;
}
/**
 * Registra o cenário e confere o esperado: cada chave de `expected` é um caminho com pontos no
 * resultado (`platform.issuance.state`). Um desvio encerra o ensaio.
 */
function record(name, result, expected) {
  const at = (path) => path.split(".").reduce((value, key) => value?.[key], result);
  const failures = Object.entries(expected)
    .filter(([path, value]) => !Object.is(at(path), value))
    .map(
      ([path, value]) => `${path}=${JSON.stringify(at(path))} (esperado ${JSON.stringify(value)})`,
    );
  report.scenarios.push({ name, ...result, expected, ok: failures.length === 0 });
  if (failures.length) throw new Error(`CENÁRIO ${name}: ${failures.join("; ")}`);
  console.log(`✓ ${name}`);
}
/** Valor de unidades mínimas em texto decimal, como a plataforma grava CAD. */
const cad = (minor) => `CAD ${(minor / 100).toFixed(2)}`;
/** `AAAA-MM` do mês seguinte. */
const nextMonth = (competence) => {
  const [year, month] = competence.split("-").map(Number);
  return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, "0")}`;
};

// ---------------------------------------------------------------------------------------------

const fictitious = {
  name: "Maple Ledger Ltd.",
  email: "billing@maple-ledger.example",
  address: {
    line1: "100 Example Street",
    line2: "Suite 200",
    city: "Toronto",
    state: "ON",
    postal_code: "M5V 0A1",
    country: "CA",
  },
};
const addressForm = (a) =>
  Object.fromEntries(Object.entries(a).map(([k, v]) => [`address[${k}]`, v]));

let listen, browser, clock;
try {
  const health = await (
    await fetch(`${urls.site}/health`, { signal: AbortSignal.timeout(10_000) })
  ).json();
  assert.equal(health.appEnv, "development");
  assert.equal(health.fiscalEnv, "disabled");
  assert.equal(health.productEnv, "sandbox");
  report.stripe.cliVersion =
    execFileSync("stripe", ["version"], { ...CLI, timeout: 30_000 }).match(/\d+\.\d+\.\d+/)?.[0] ??
    null;

  // 1. Conta, organização, empresa declarada, perfil NFS-e, projeto e concessão.
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  await localAuthPacer(report)(context);
  page = await context.newPage();
  const email = `stripe-${randomUUID()}@development.invalid`,
    password = `synthetic-${randomUUID()}`;
  await page.goto(`${site}/signup`);
  await page.getByLabel("Seu nome").fill("Pessoa do ensaio Stripe");
  await page.getByLabel("E-mail", { exact: true }).fill(email);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Criar conta", exact: true }).click();
  await page
    .getByText("Procure o código de verificação de oito dígitos", { exact: false })
    .waitFor();
  const mail = await rpc("query", "mail:inbox", { email }, true);
  await page.goto(`${site}/verify-email`);
  await page.getByLabel("E-mail", { exact: true }).fill(email);
  await page
    .getByLabel("Código de oito dígitos")
    .fill(mail.find((m) => m.type === "email-verification").otp);
  await page.getByRole("button", { name: "Verificar e-mail", exact: true }).click();
  await page.getByText("E-mail verificado.", { exact: false }).waitFor();
  await page.goto(`${site}/login`);
  await page.getByLabel("E-mail", { exact: true }).fill(email);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Entrar no painel" }).click();
  await page.getByRole("heading", { name: "Organizações", exact: true }).waitFor();

  const org = await rpc("mutation", "organizations:create", {
    name: "Ensaio Stripe sintético",
    slug: `stripe-${randomUUID()}`,
    ...(await termsAcceptance((path, args) => rpc("query", path, args))),
  });
  const { companyId } = await rpc("mutation", "companies:create", {
    organizationId: org.organizationId,
    cnpj: "11222333000181", // fictício, dígitos válidos
    name: "Software Exemplo Ltda",
    address: {
      street: "Rua Exemplo",
      number: "100",
      complement: "",
      district: "Centro",
      city: "São Paulo",
      state: "SP",
      postalCode: "01001000",
    },
  });
  await rpc("mutation", "nfseProfiles:save", {
    organizationId: org.organizationId,
    companyId,
    expectedVersion: 0,
    municipalityCode: "3550308",
    issuerEmail: "fiscal@software-exemplo.example",
    // Simples (ME/EPP): a exportação de não optante do subitem 1.05 exige o grupo IBSCBS desde
    // 01/12/2026 e é recusada (ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED); o Simples, só em 2027.
    opSimpNac: 3,
    regApTribSN: 1,
    regEspTrib: 0,
    dpsSeries: "1",
    // A data da fatura é a referência da cotação: o ensaio confere qual data o Stripe manda.
    exchangeRule: { quote: "sale", rounding: "half-up", reference: "invoice" },
    activities: [
      {
        code: "licenca",
        label: "Licenciamento de software",
        cnae: "6203100",
        lc116Item: "01.05",
        cTribNac: "010501",
        nbs: "111032200",
        ibsCbs: { cIndOp: "100501", cst: "000", cClassTrib: "000001" },
      },
    ],
  });
  const { projectId } = await rpc("mutation", "projects:create", {
    organizationId: org.organizationId,
    name: "Loja de assinaturas",
    externalReference: randomUUID(),
  });
  await rpc("mutation", "projects:grantCompany", {
    organizationId: org.organizationId,
    projectId,
    companyId,
    scopes: ["documents:issue", "documents:cancel", "documents:read"],
    environments: ["sandbox"],
    expectedVersion: 0,
  });
  scope = { organizationId: org.organizationId, projectId, companyId };
  for (const id of [org.organizationId, companyId, projectId]) remember(id);

  let scopeProducts; // ids dos produtos desta aplicação (#745), definidos depois de criá-los
  const connectionConfig = (overrides = {}) => ({
    ...(scopeProducts && { products: scopeProducts }),
    market: "export",
    exportActivityCode: "licenca",
    description: "{itens} — cobrança {cobranca}, competência {periodo}",
    invoices: true,
    checkouts: false, // compra avulsa fica fora da emissão
    foreignWithoutNif: "hold",
    refundPolicy: "notify",
    ...overrides,
  });
  async function saveConnection(overrides) {
    connectionVersion = (
      await rpc("mutation", "stripe:updateConnection", {
        connectionId,
        expectedVersion: connectionVersion,
        name: "Stripe Sandbox (ensaio)",
        config: connectionConfig(overrides),
        active: true,
      })
    ).version;
  }
  const connection = await rpc("mutation", "stripe:createConnection", {
    ...scope,
    environment: "sandbox",
    name: "Stripe Sandbox (ensaio)",
    config: connectionConfig(),
  });
  connectionId = remember(connection.id);
  connectionVersion = connection.version;

  // 2. Escuta do Stripe CLI: segredo direto para a conexão, versão da API registrada. A saída é
  // lida por linha inteira, para não cortar o segredo nem uma resposta encaminhada.
  listen = spawn(
    "stripe",
    [
      "listen",
      "--events",
      EVENTS.join(","),
      "--forward-to",
      `${urls.site}/v1/stripe/connections/${connectionId}/events`,
    ],
    { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  const forwarded = [];
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("STRIPE_LISTEN_TIMEOUT")), 60_000);
    let version, secret;
    const reader = () => {
      let pending = "";
      return (chunk) => {
        pending += String(chunk);
        const lines = pending.split(/\r?\n/);
        pending = lines.pop();
        for (const line of lines) {
          // "<-- [200] POST http://… [evt_…]": só o status entra no relatório.
          const status = line.match(/<--\s+\[(\d{3})\]/);
          if (status)
            forwarded.push({
              status: Number(status[1]),
              event: line.match(/\[(evt_[A-Za-z0-9]+)\]/)?.[1],
            });
          version ??= line.match(/API Version \[([^\]]+)\]/)?.[1];
          secret ??= line.match(/(whsec_[A-Za-z0-9]+)/)?.[1];
          if (version && secret) {
            clearTimeout(timer);
            resolve({ version, secret: remember(secret) });
          }
        }
      };
    };
    listen.stdout.on("data", reader());
    listen.stderr.on("data", reader());
    listen.on("exit", (status) => reject(new Error(`STRIPE_LISTEN_EXIT ${status}`)));
    listen.on("error", () => reject(new Error("STRIPE_LISTEN_SPAWN_FAILED")));
  });
  const { version, secret } = await ready;
  report.stripe.listenApiVersion = version;
  await rpc("mutation", "stripe:setSigningSecret", {
    connectionId,
    expectedRevision: null,
    secret,
  });

  // 3. Produtos, preços em CAD, cupons e relógio de teste. O relógio começa 45 dias atrás: a
  // renovação cai no passado e a data da fatura nunca fica no futuro (#381).
  const start = Math.floor(Date.now() / 1000) - 45 * 86400;
  clock = post("/v1/test_helpers/test_clocks", { frozen_time: start, name: "Ensaio 747" });
  const product = post("/v1/products", { name: "Plano Ensaio" });
  const price = (productId, amount, nickname, recurring) =>
    post("/v1/prices", {
      product: productId,
      currency: "cad",
      unit_amount: amount,
      nickname,
      ...(recurring && { "recurring[interval]": "month" }),
    });
  const monthly = price(product.id, 30000, "Business", true);
  const premium = price(product.id, 50000, "Premium", true);
  // Taxa de implantação (avulsa) e um produto de outra aplicação da mesma conta Stripe.
  const setupProduct = post("/v1/products", { name: "Implantação Ensaio" });
  const setupPrice = price(setupProduct.id, 12000, "Implantação");
  const otherProduct = post("/v1/products", { name: "Outra aplicação" });
  const otherPrice = price(otherProduct.id, 5000, "Outra");
  scopeProducts = [product.id, setupProduct.id];
  await saveConnection();
  const recurring = post("/v1/coupons", {
    percent_off: 10,
    duration: "forever",
    name: "10% recorrente",
  });
  const full = post("/v1/coupons", { percent_off: 100, duration: "once", name: "100% uma vez" });
  const customer = (extra = {}, withClock = true) => {
    const c = post("/v1/customers", {
      name: fictitious.name,
      email: fictitious.email,
      ...addressForm(fictitious.address),
      ...(withClock && { test_clock: clock.id }),
      ...extra,
    });
    const pm = post("/v1/payment_methods/pm_card_visa/attach", { customer: c.id });
    post(`/v1/customers/${c.id}`, { "invoice_settings[default_payment_method]": pm.id });
    return c;
  };
  async function waitClock() {
    for (let n = 0; n < 120; n++) {
      if (get(`/v1/test_helpers/test_clocks/${clock.id}`).status === "ready") return;
      await delay(2000);
    }
    throw new Error("TEST_CLOCK_TIMEOUT");
  }
  const byInvoice = (id) => (r) => r.charge?.id === id;
  const latestInvoice = (subscription) => get("/v1/invoices", { subscription, limit: 1 }).data[0];
  const paymentIntentOf = (invoiceId) =>
    remember(
      get("/v1/invoice_payments", { invoice: invoiceId }).data.find((p) => p.status === "paid")
        ?.payment?.payment_intent,
    );
  const versions = new Set();
  /** O evento do Stripe de um objeto; a listagem pode levar alguns segundos para trazê-lo. */
  const stripeEvent = async (type, objectId, waitMs = 30_000) => {
    for (const deadline = Date.now() + waitMs; ;) {
      const event = get("/v1/events", { type, limit: 50 }).data.find(
        (e) => e.data.object.id === objectId || e.data.object.invoice === objectId,
      );
      if (event) {
        versions.add(event.api_version);
        return event;
      }
      if (Date.now() > deadline) return undefined;
      await delay(2000);
    }
  };
  /** Onde a fatura entregue traz o produto de cada linha (#776), sem o id. */
  const productPaths = async (invoiceId) => {
    const lines = (await stripeEvent("invoice.paid", invoiceId))?.data.object.lines.data ?? [];
    const paths = lines.map((l) =>
      typeof l.pricing?.price_details?.product === "string"
        ? "pricing.price_details.product"
        : typeof l.price?.product === "string"
          ? "price.product"
          : typeof l.plan?.product === "string"
            ? "plan.product"
            : "nenhum",
    );
    return [...new Set(paths)].join(",");
  };

  // A. Assinatura com desconto recorrente: primeira fatura.
  const subscriber = customer({
    "tax_id_data[0][type]": "ca_bn",
    "tax_id_data[0][value]": "123456789",
  });
  const subscription = post("/v1/subscriptions", {
    customer: subscriber.id,
    "items[0][price]": monthly.id,
    "discounts[0][coupon]": recurring.id,
  });
  const first = latestInvoice(subscription.id);
  assert.equal(first.status, "paid");
  const [firstRow] = await settled("assinatura", byInvoice(first.id));
  const firstSummary = await summarize(firstRow);
  record(
    "assinatura: primeira fatura com 10% recorrente",
    {
      stripe: {
        amountPaid: first.amount_paid,
        currency: first.currency,
        productPath: await productPaths(first.id),
      },
      platform: firstSummary,
    },
    {
      "stripe.amountPaid": 27000,
      "stripe.productPath": "pricing.price_details.product",
      "platform.state": "issued",
      "platform.issuance.state": "authorized",
      "platform.issuance.transport": "simulated",
      "platform.issuance.amount": cad(first.amount_paid),
      // A linha 2 do endereço vai ao complemento; o exterior não tem bairro (#775).
      "platform.issuance.taker.address.complement": "Suite 200",
      "platform.issuance.taker.address.district": "N/A",
    },
  );
  const firstPaid = await stripeEvent("invoice.paid", first.id);
  const firstLink = await stripeEvent("invoice_payment.paid", first.id);
  const firstLinkRow = (await events()).find((r) => r.stripeEventId === firstLink?.id);
  record(
    "ligação invoice.paid ↔ invoice_payment.paid na assinatura",
    {
      stripe: { linkAfterPaidSeconds: firstLink.created - firstPaid.created },
      platform: {
        link: { state: firstLinkRow?.state, code: firstLinkRow?.code },
        chargeLinked: Boolean((await events()).find(byInvoice(first.id))?.charge?.paymentIntentId),
      },
    },
    {
      "platform.link.code": "PAYMENT_LINKED",
      "platform.chargeLinked": true,
    },
  );

  // B. Renovação: o relógio avança um mês e o desconto continua.
  const renewalAt = Number(
    subscription.current_period_end ?? subscription.items.data[0].current_period_end,
  );
  post(`/v1/test_helpers/test_clocks/${clock.id}/advance`, { frozen_time: renewalAt + 7200 });
  await waitClock();
  const renewal = latestInvoice(subscription.id);
  assert.notEqual(renewal.id, first.id);
  assert.equal(renewal.status, "paid");
  const [renewalRow] = await settled("renovação", byInvoice(renewal.id));
  const renewalSummary = await summarize(renewalRow);
  record(
    "renovação com desconto recorrente",
    {
      stripe: {
        billingReason: renewal.billing_reason,
        amountPaid: renewal.amount_paid,
        productPath: await productPaths(renewal.id),
      },
      platform: renewalSummary,
    },
    {
      "stripe.billingReason": "subscription_cycle",
      "stripe.amountPaid": 27000,
      "stripe.productPath": "pricing.price_details.product",
      "platform.state": "issued",
      "platform.issuance.state": "authorized",
      "platform.issuance.amount": cad(renewal.amount_paid),
      "platform.issuance.competence": nextMonth(firstSummary.issuance.competence),
    },
  );

  // C. Alteração proporcional: troca para o Premium com fatura imediata.
  post(`/v1/subscriptions/${subscription.id}`, {
    "items[0][id]": subscription.items.data[0].id,
    "items[0][price]": premium.id,
    proration_behavior: "always_invoice",
  });
  const proration = latestInvoice(subscription.id);
  const [prorationRow] = await settled("proporcional", byInvoice(proration.id), {
    timeoutMs: 120_000,
  });
  record(
    "alteração proporcional (Business → Premium)",
    {
      stripe: {
        billingReason: proration.billing_reason,
        amountPaid: proration.amount_paid,
        lines: proration.lines.data.length,
        productPath: await productPaths(proration.id),
      },
      platform: await summarize(prorationRow),
    },
    {
      "stripe.billingReason": "subscription_update",
      "stripe.lines": 2,
      "stripe.productPath": "pricing.price_details.product",
      "platform.state": "issued",
      "platform.issuance.state": "authorized",
      "platform.issuance.amount": cad(proration.amount_paid),
    },
  );

  // D. Reentrega do invoice.paid da renovação: pelo Stripe (`stripe events resend`, que passa
  // pela escuta) e pelo mesmo evento relido da API e assinado de novo.
  const issuedBefore = await issuanceCount();
  const renewalEvent = await stripeEvent("invoice.paid", renewal.id);
  assert.ok(renewalEvent, "evento da renovação");
  const forwardedBefore = forwarded.length;
  stripe(["events", "resend", renewalEvent.id]);
  const resent = () => forwarded.slice(forwardedBefore).filter((f) => f.event === renewalEvent.id);
  for (let n = 0; n < 30 && !resent().length; n++) await delay(1000);
  const body = JSON.stringify(renewalEvent);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  const repost = await fetch(`${urls.site}/v1/stripe/connections/${connectionId}/events`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "stripe-signature": `t=${timestamp},v1=${signature}`,
    },
    body,
  });
  record(
    "reentrega do invoice.paid da renovação",
    {
      stripe: { resendForwarded: resent().map((f) => f.status) },
      platform: {
        repostStatus: repost.status,
        rowsForInvoice: (await events()).filter(byInvoice(renewal.id)).length,
        issuancesBefore: issuedBefore,
        issuancesAfter: await issuanceCount(),
      },
    },
    {
      "stripe.resendForwarded.0": 200,
      "platform.repostStatus": 200,
      "platform.rowsForInvoice": 1,
      "platform.issuancesAfter": issuedBefore,
    },
  );

  // E. Estorno parcial e depois total da renovação, com refundPolicy=notify.
  const renewalPi = paymentIntentOf(renewal.id);
  assert.ok(renewalPi, "pagamento da renovação");
  post("/v1/refunds", { payment_intent: renewalPi, amount: 5000 });
  const partial = await settled(
    "estorno parcial",
    (r) => r.type === "charge.refunded" && r.reversal?.paymentIntentId === renewalPi,
  );
  record(
    "estorno parcial (CAD 50,00)",
    { platform: await summarize(partial[0]) },
    { "platform.state": "refund", "platform.code": "PARTIAL_REFUND" },
  );
  post("/v1/refunds", { payment_intent: renewalPi });
  const refunds = await settled(
    "estorno total",
    (r) =>
      r.type === "charge.refunded" && r.reversal?.paymentIntentId === renewalPi && r.reversal.total,
  );
  record(
    "estorno do restante (total)",
    {
      platform: {
        refund: await summarize(refunds[0]),
        charge: await summarize((await events()).find(byInvoice(renewal.id))),
      },
    },
    {
      "platform.refund.code": "CANCEL_SUGGESTED",
      "platform.charge.refundAction": "suggested",
      "platform.charge.issuance.state": "authorized",
    },
  );

  // F. Fatura de valor zero: cupom de 100% na primeira fatura.
  const zeroCustomer = customer({
    "tax_id_data[0][type]": "ca_bn",
    "tax_id_data[0][value]": "987654321",
  });
  const zeroSub = post("/v1/subscriptions", {
    customer: zeroCustomer.id,
    "items[0][price]": monthly.id,
    "discounts[0][coupon]": full.id,
  });
  const zero = latestInvoice(zeroSub.id);
  // Uma linha ignorada antes de ler a cobrança não guarda `charge`: casa pelo evento.
  const zeroEvent = await stripeEvent("invoice.paid", zero.id);
  assert.ok(zeroEvent, "invoice.paid da fatura zero");
  const [zeroRow] = await settled("fatura zero", (r) => r.stripeEventId === zeroEvent.id);
  record(
    "fatura de valor zero",
    {
      stripe: { amountPaid: zero.amount_paid, status: zero.status },
      platform: await summarize(zeroRow),
    },
    {
      "stripe.amountPaid": 0,
      "stripe.status": "paid",
      "platform.state": "ignored",
      "platform.code": "ZERO_AMOUNT",
    },
  );

  // G. Sem NIF, política hold: a cobrança fica pendente; a liberação emite uma vez.
  const noNif = customer({}, false);
  const oneOff = (item = setupPrice) => {
    // A API 2025-03-31 em diante cria o item por `pricing[price]`; antes, por `price`.
    try {
      post("/v1/invoiceitems", { customer: noNif.id, "pricing[price]": item.id });
    } catch {
      post("/v1/invoiceitems", { customer: noNif.id, price: item.id });
    }
    const draft = post("/v1/invoices", {
      customer: noNif.id,
      collection_method: "charge_automatically",
      pending_invoice_items_behavior: "include",
      auto_advance: "false",
    });
    post(`/v1/invoices/${draft.id}/finalize`);
    return post(`/v1/invoices/${draft.id}/pay`);
  };
  const held = oneOff();
  const [heldRow] = await settled("sem NIF hold", byInvoice(held.id));
  const heldSummary = await summarize(heldRow);
  const beforeRelease = await issuanceCount();
  const release = await outcome(
    rpc("mutation", "stripe:completeEvent", {
      eventId: heldRow.id,
      taker: {
        kind: "foreign",
        nif: "123456789",
        name: fictitious.name,
        email: fictitious.email,
        address: {
          country: "CA",
          city: "Toronto",
          postalCode: "M5V 0A1",
          state: "ON",
          street: "Example Street",
          number: "100",
          complement: "Suite 200",
          district: "Downtown",
        },
      },
    }),
  );
  const [releasedRow] = await settled("liberação", byInvoice(held.id));
  const again = await outcome(
    rpc("mutation", "stripe:completeEvent", { eventId: heldRow.id, taker: releasedRow.taker }),
  );
  const retry = await outcome(rpc("mutation", "stripe:retryEvent", { eventId: heldRow.id }));
  record(
    "sem NIF com hold, pendência corrigida e liberada",
    {
      stripe: { productPath: await productPaths(held.id) },
      platform: {
        held: heldSummary,
        release,
        released: await summarize(releasedRow),
        secondRelease: again,
        retryAfterIssued: retry,
        newIssuances: (await issuanceCount()) - beforeRelease,
      },
    },
    {
      "stripe.productPath": "pricing.price_details.product",
      "platform.held.state": "pending_data",
      "platform.held.missing.0": "nif",
      "platform.release": "OK",
      "platform.released.state": "issued",
      "platform.released.issuance.state": "authorized",
      "platform.released.issuance.taker.address.complement": "Suite 200",
      "platform.secondRelease": "STRIPE_EVENT_NOT_RELEASABLE",
      "platform.retryAfterIssued": "STRIPE_EVENT_NOT_RELEASABLE",
      "platform.newIssuances": 1,
    },
  );

  // H. Sem NIF, política not_required: emite com nifAbsence 2. O estorno total sai logo depois
  // do /pay: na fatura avulsa o invoice_payment.paid chega dezenas de segundos depois do
  // invoice.paid, então o estorno costuma chegar antes da ligação. A ordem vem do `receivedAt`
  // das linhas e é afirmada: quando a ligação chega antes, o caso não ocorreu e o ensaio falha com
  // `refundBeforeLink` falso; rode de novo. Um `passed` sempre prova o estorno antes da ligação.
  await saveConnection({ foreignWithoutNif: "not_required" });
  const notRequired = oneOff();
  const oneOffPi = paymentIntentOf(notRequired.id);
  assert.ok(oneOffPi, "pagamento da avulsa");
  post("/v1/refunds", { payment_intent: oneOffPi });
  const [notRequiredRow] = await settled("sem NIF not_required", byInvoice(notRequired.id));
  record(
    "sem NIF com not_required",
    { platform: await summarize(notRequiredRow) },
    {
      "platform.state": "issued",
      "platform.issuance.state": "authorized",
      "platform.issuance.taker.nifAbsence": 2,
      "platform.issuance.taker.address.complement": "Suite 200",
    },
  );
  const isRefund = (r) => r.type === "charge.refunded" && r.reversal?.paymentIntentId === oneOffPi;
  await settled("estorno da avulsa", isRefund);
  // Até 5 minutos para o invoice_payment.paid da avulsa chegar e assentar o estorno.
  let linkEvent, linkRow;
  for (const deadline = Date.now() + 300_000; !linkRow && Date.now() < deadline;) {
    linkEvent ??= await stripeEvent("invoice_payment.paid", notRequired.id, 0);
    linkRow = linkEvent && (await events()).find((r) => r.stripeEventId === linkEvent.id);
    if (!linkRow) await delay(2000);
  }
  assert.ok(linkRow, "invoice_payment.paid da avulsa entregue");
  const refundRow = (await events()).find(isRefund);
  const paidEvent = await stripeEvent("invoice.paid", notRequired.id);
  const afterLink = (await events()).find(byInvoice(notRequired.id));
  const refundBeforeLink = refundRow.receivedAt < linkRow.receivedAt;
  record(
    "estorno total antes da ligação (fatura avulsa)",
    {
      stripe: { linkAfterPaidSeconds: linkEvent.created - paidEvent.created },
      platform: {
        refundBeforeLink,
        refundCode: refundRow.code,
        refundAction: afterLink?.refundAction ?? null,
        issuanceState: afterLink?.issuance?.state ?? null,
      },
    },
    {
      // Sem a ordem, o caso não ocorreu: rode de novo (a ligação chega dezenas de segundos depois).
      "platform.refundBeforeLink": true,
      "platform.refundCode": "CANCEL_SUGGESTED",
      "platform.refundAction": "suggested",
      "platform.issuanceState": "authorized",
    },
  );

  // I. Fatura de um produto fora da lista da conexão (#776): não emite.
  const foreign = oneOff(otherPrice);
  const foreignEvent = await stripeEvent("invoice.paid", foreign.id);
  assert.ok(foreignEvent, "invoice.paid fora do escopo");
  const [foreignRow] = await settled("fora do escopo", (r) => r.stripeEventId === foreignEvent.id);
  record(
    "fatura de produto fora do escopo da conexão",
    {
      stripe: { productPath: await productPaths(foreign.id) },
      platform: await summarize(foreignRow),
    },
    {
      "stripe.productPath": "pricing.price_details.product",
      "platform.state": "ignored",
      "platform.code": "OUT_OF_SCOPE",
    },
  );

  // J. Compra avulsa (Checkout em modo payment) com só faturas habilitadas.
  const beforeCheckout = await issuanceCount();
  try {
    execFileSync("stripe", ["trigger", "checkout.session.completed"], {
      ...CLI,
      timeout: 120_000,
    });
  } catch {
    throw new Error("STRIPE_TRIGGER_FAILED checkout.session.completed");
  }
  const [checkoutRow] = await settled(
    "checkout avulso",
    (r) => r.type === "checkout.session.completed",
  );
  record(
    "compra avulsa com só faturas habilitadas",
    {
      platform: await summarize(checkoutRow),
      newIssuances: (await issuanceCount()) - beforeCheckout,
    },
    { "platform.state": "ignored", "platform.code": "TRIGGER_DISABLED", newIssuances: 0 },
  );

  // Versões de API dos eventos conferidos e o que a escuta respondeu.
  report.stripe.eventApiVersions = [...versions];
  const statuses = forwarded.map((f) => f.status);
  report.stripe.forwardedStatuses = Object.fromEntries(
    [...new Set(statuses)].map((s) => [s, statuses.filter((x) => x === s).length]),
  );
  assert.deepEqual(Object.keys(report.stripe.forwardedStatuses), ["200"]);
  report.result = "passed";
} catch (error) {
  report.result = "failed";
  report.error = String(error?.message ?? error);
  process.exitCode = 1;
} finally {
  listen?.kill();
  await browser?.close();
  // O relógio de teste leva junto os clientes dele; o Stripe limita relógios por conta.
  if (clock) {
    try {
      stripe(["delete", `/v1/test_helpers/test_clocks/${clock.id}`, "--confirm"]);
    } catch {
      report.clockCleanup = "falhou; apague o relógio “Ensaio 747” no painel de teste";
    }
  }
  delete report.authTraffic;
  let text = JSON.stringify(report, null, 2);
  for (const value of [...forbidden].sort((a, b) => b.length - a.length))
    text = text.replaceAll(value, `[id:${short(value)}]`);
  text = text.replace(/whsec_[A-Za-z0-9]+/g, "[segredo]").replace(STRIPE_ID, "[id]");
  writeFileSync(join(output, "report.json"), text);
  console.log(`Relatório: .ci-results/747/report.json (${report.result})`);
  if (report.error) {
    let message = report.error;
    for (const value of forbidden) message = message.replaceAll(value, "[id]");
    console.error(scrub(message));
  }
}
