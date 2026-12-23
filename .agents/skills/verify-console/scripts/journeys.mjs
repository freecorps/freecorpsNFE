import assert from "node:assert/strict";
import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { localBrowserFetch as fetch } from "../../../../scripts/lib/local-browser.mjs";
import { syntheticCertificate } from "../../../../tests/helpers/certificates.ts";
import { normalizeCnpj } from "../../../../packages/fiscal-core/src/cnpj.ts";

export function localRpc(page, cloud, adminKey) {
  let token;
  return async function rpc(kind, path, args, admin = false) {
    const authorization = admin
      ? `Convex ${adminKey}`
      : `Bearer ${(token ??= await page.evaluate(async () => {
          const { authClient } = await import("/src/session/auth.ts");
          return (await authClient.convex.token()).data?.token;
        }))}`;
    const response = await fetch(`${cloud}/api/${kind}`, {
      method: "POST",
      headers: { Authorization: authorization, "Content-Type": "application/json" },
      body: JSON.stringify({ path, args, format: "json" }),
    });
    const body = await response.json();
    assert.equal(body.status, "success", `${path}: ${body.errorData?.code ?? "falhou"}`);
    return body.value;
  };
}

// O catálogo é global no worktree. A restauração preserva a assinatura e recusa
// sobrescrever uma configuração concorrente, como na jornada e2e/plans.mjs.
async function subscribe(rpc, organizationId) {
  const settings = await rpc(
    "query",
    "_system/cli/tableData",
    {
      table: "platformPlanSettings",
      order: "asc",
      paginationOpts: { cursor: null, numItems: 2 },
    },
    true,
  );
  assert.ok(settings.isDone && settings.page.length <= 1);
  const prior = settings.page[0];
  const evidence = `Verificação local do console ${randomUUID()}`;
  try {
    if (!prior?.enabled)
      await rpc(
        "mutation",
        "plans:configure",
        {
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
            (prior?.allocatedFreeMonthlyCents ?? 0) + 10000,
          ),
          admissionsUntil: Date.now() + 86400000,
          evidence,
        },
        true,
      );
    await rpc("mutation", "plans:claimFree", { organizationId });
  } finally {
    if (!prior?.enabled) {
      const { _id, _creationTime, ...row } = prior ?? {};
      await rpc(
        "mutation",
        "testing/planCatalogProof:restore",
        {
          prior: prior ? row : null,
          evidence,
          organizationId,
        },
        true,
      );
    }
  }
}

async function sendInvoice(rpc, site, connectionId) {
  const secret = "whsec_" + randomBytes(32).toString("base64url");
  await rpc("mutation", "stripe:setSigningSecret", {
    connectionId,
    expectedRevision: null,
    secret,
  });
  const now = Math.floor(Date.now() / 1000);
  // Sem NIF de propósito: o evento aguarda dados e não gera uma segunda nota.
  const body = JSON.stringify({
    id: "evt_verificacao",
    type: "invoice.paid",
    livemode: false,
    created: now,
    data: {
      object: {
        id: "in_verificacao",
        object: "invoice",
        amount_paid: 30000,
        currency: "cad",
        customer_name: "Loja Exemplo",
        customer_email: "loja@example.invalid",
        customer_address: {
          country: "CA",
          line1: "100 Example St",
          city: "Toronto",
          state: "ON",
          postal_code: "M5V 2T6",
        },
        customer_tax_ids: [],
        status_transitions: { paid_at: now },
        payment_intent: "pi_verificacao",
        lines: { data: [{ description: "Licença de software" }] },
      },
    },
  });
  const signature = createHmac("sha256", secret).update(`${now}.${body}`).digest("hex");
  const response = await fetch(`${site}/v1/stripe/connections/${connectionId}/events`, {
    method: "POST",
    body,
    headers: { "Content-Type": "application/json", "Stripe-Signature": `t=${now},v1=${signature}` },
  });
  assert.ok(response.ok, `Evento Stripe: HTTP ${response.status}`);
}

// Uma captura é exclusiva por CNPJ e ambiente, inclusive entre contas locais.
function providerCnpj() {
  const base = "99" + String(randomInt(10 ** 10)).padStart(10, "0");
  const cnpj = Array.from({ length: 100 }, (_, digit) =>
    normalizeCnpj(base + String(digit).padStart(2, "0")),
  ).find(Boolean);
  assert.ok(cnpj);
  return cnpj;
}

export async function seedJourneys(data, { rpc, site, save, page, consoleSite }) {
  const { organizationId, projectId } = data;
  const company = async (cnpj, name) =>
    (
      await rpc("mutation", "companies:create", {
        organizationId,
        cnpj,
        name,
        address: {
          street: "Rua sintética",
          number: "10",
          complement: "",
          district: "Centro",
          city: "São Paulo",
          state: "SP",
          postalCode: "01001000",
        },
      })
    ).companyId;
  if (!data.providerId) {
    data.providerCnpj = providerCnpj();
    data.providerId = await company(data.providerCnpj, "Prestadora de verificação");
    save();
  }
  if (!data.idleId) {
    data.idleId = await company("11444777000161", "Empresa sem movimentação");
    save();
  }
  if (!data.idleProjectId) {
    data.idleProjectId = (
      await rpc("mutation", "projects:create", {
        organizationId,
        name: "Projeto sem conexão",
        externalReference: `vazio-${data.slug}`,
      })
    ).projectId;
    save();
  }
  const companyScope = { organizationId, companyId: data.providerId };
  const scope = { ...companyScope, environment: "sandbox" };
  const context = await rpc("query", "issuanceConsole:context", {
    organizationId,
    company: data.providerId,
    environment: "sandbox",
  });
  assert.equal(context.transport, "simulated");
  if (!data.profile) {
    await rpc("mutation", "nfseProfiles:save", {
      ...companyScope,
      expectedVersion: 0,
      municipalityCode: "3550308",
      issuerEmail: "fiscal@example.invalid",
      opSimpNac: 3,
      regApTribSN: 1,
      regEspTrib: 0,
      dpsSeries: "1",
      activities: [
        {
          code: "licenca",
          label: "Licenciamento de software",
          cnae: "6203100",
          lc116Item: "01.05",
          cTribNac: "010501",
          description: "Licença de uso de software",
        },
      ],
    });
    data.profile = true;
    save();
  }
  if (!data.issuanceId) {
    const result = await rpc("mutation", "issuanceConsole:request", {
      ...scope,
      idempotencyKey: `verificacao-${data.slug}`,
      input: {
        activityCode: "licenca",
        competence: new Date().toISOString().slice(0, 7),
        market: "domestic",
        taker: {
          kind: "national",
          document: "11444777000161",
          name: "Tomador de verificação",
          address: {
            municipalityCode: "3550308",
            postalCode: "01001000",
            street: "Praça da Sé",
            number: "100",
            district: "Sé",
          },
        },
        description: "Licença sintética",
        amount: { currency: "BRL", value: "700.00" },
        issWithheld: false,
      },
    });
    data.issuanceId = result.issuanceId;
    save();
  }
  if (!(await rpc("query", "captures:get", scope))) {
    await page.goto(`${consoleSite}/app/${data.slug}/companies/${data.providerId}`);
    await page.getByRole("tab", { name: "Certificado", exact: true }).click();
    const material = syntheticCertificate({ cnpj: data.providerCnpj });
    await page.getByLabel("Arquivo A1/PFX").setInputFiles({
      name: "synthetic.pfx",
      mimeType: "application/x-pkcs12",
      buffer: material.pfx,
    });
    await page
      .getByLabel("Senha do certificado", { exact: true })
      .fill(material.password.toString());
    await page.getByRole("button", { name: "Enviar para validação", exact: true }).click();
    await page.getByText("Validado para uso no serviço", { exact: true }).waitFor();
    await rpc("mutation", "captures:activate", scope);
  }
  if (!data.granted) {
    await rpc("mutation", "projects:grantCompany", {
      ...companyScope,
      projectId,
      scopes: ["documents:issue", "documents:read"],
      environments: ["sandbox"],
      expectedVersion: 0,
    });
    data.granted = true;
    save();
  }
  if (!data.connectionId) {
    const connection = await rpc("mutation", "stripe:createConnection", {
      ...scope,
      projectId,
      name: "Loja de verificação",
      config: {
        market: "both",
        domesticActivityCode: "licenca",
        exportActivityCode: "licenca",
        description: "Licença de software",
        invoices: true,
        checkouts: false,
        foreignWithoutNif: "hold",
        refundPolicy: "notify",
      },
    });
    data.connectionId = connection.id;
    save();
  }
  if (!data.eventSent) {
    await sendInvoice(rpc, site, data.connectionId);
    data.eventSent = true;
    save();
  }
  // A organização com as empresas e os projetos excede a cota do plano gratuito.
  if (!data.billing) {
    const terms = await rpc("query", "termsOfUse:current", {});
    data.billing = await rpc("mutation", "organizations:create", {
      name: "Assinatura de verificação",
      slug: `plano-${data.slug}`,
      ...(terms ? { termsOfUse: terms.version } : {}),
    });
    save();
  }
  if (!data.subscribed) {
    await subscribe(rpc, data.billing.organizationId);
    data.subscribed = true;
    save();
  }
  for (const screen of ["emissoes", "stripe"]) {
    for (let attempt = 0; ; attempt++) {
      const state = await persistedState(screen, data, (path, args) => rpc("query", path, args));
      if (state === expectedState[screen]) break;
      if (attempt >= 60) throw new Error(`${screen}: estado persistido ${state}`);
      await delay(500);
    }
  }
  console.log("seed: assinatura, emissão, captura e evento Stripe conferidos");
}

export const expectedState = { emissoes: "authorized", stripe: "pending_data" };

export async function persistedState(screen, data, query) {
  const paginationOpts = { cursor: null, numItems: 20 };
  if (screen === "emissoes") {
    const { page } = await query("issuanceConsole:list", {
      organizationId: data.organizationId,
      companyId: data.providerId,
      environment: "sandbox",
      paginationOpts,
    });
    return page.find((row) => row.id === data.issuanceId)?.state ?? null;
  }
  const { page } = await query("stripe:listEvents", {
    connectionId: data.connectionId,
    paginationOpts,
  });
  return page.find((row) => row.stripeEventId === "evt_verificacao")?.state ?? null;
}
