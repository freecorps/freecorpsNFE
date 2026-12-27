import { StrictMode } from "react";
import { ConvexError } from "convex/values";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render } from "../../test/render";
import { Operations } from "../operations/operations";
import type { Organization } from "../organizations/organizations";
import { Keys } from "../projects/project-keys";
import { StripeConnections } from "../stripe/stripe";
import { Webhooks } from "../webhooks/webhooks";

// O foco dos formulários que um botão abre junto de uma lista (#1363), só com o teclado: abrir leva
// ao primeiro campo e fechar devolve ao botão. Em StrictMode, como o console.

const org = {
  id: "org",
  name: "Equipe Ipê",
  slug: "equipe",
  role: "owner",
  membershipId: "m1",
  capabilities: { manageOrganization: true, manageIntegrations: true },
} as unknown as Organization;
const list = (rows: unknown[]) => ({ page: rows, isDone: true, continueCursor: "" });
const grant = {
  companyId: "c1",
  name: "Empresa Fictícia",
  scopes: ["documents:read", "documents:issue", "webhooks:manage"],
  environments: ["sandbox"],
  offeredEnvironments: ["sandbox"],
  webhookProduction: "never_released",
  version: 1,
};
const key = {
  id: "k1",
  name: "ERP",
  prefix: "fnfe_k1",
  environment: "sandbox",
  scopes: ["documents:read"],
  companyIds: ["c1"],
  currentCompanyIds: ["c1"],
  expiresAt: Date.UTC(2099, 0, 1),
  revokedAt: null,
  rotatedAt: null as number | null,
  projectInvalidated: false,
  concessionsChanged: false,
  rotationAvailable: true,
};
const endpoint = {
  id: "e1",
  name: "Receptor",
  url: "https://receptor.example.com/webhook",
  events: ["document.received"],
  active: true,
  state: "active",
  refusedEvents: [],
  version: 1,
  secretVersion: 1,
  previousUntil: null,
};
const connection = {
  id: "conn1",
  projectId: "p1",
  companyId: "c1",
  environment: "sandbox",
  name: "Loja Exemplo",
  active: true,
  state: "active",
  config: {
    market: "domestic",
    domesticActivityCode: "licenca",
    description: "{itens}",
    invoices: true,
    checkouts: true,
    foreignWithoutNif: "hold",
    refundPolicy: "notify",
  },
  secretSet: false,
  version: 1,
};
const event = {
  id: "ev1",
  type: "invoice.paid",
  state: "pending_data",
  livemode: false,
  receivedAt: Date.UTC(2026, 0, 1),
  missing: [],
  charge: {
    id: "ch_1",
    amount: "10.00",
    currency: "BRL",
    customer: { name: "Loja Exemplo", taxIds: [] },
  },
  taker: null,
};
const monitor = {
  _id: "mon1",
  companyId: "c1",
  projectId: "p1",
  ownerMembershipId: "m1",
  environment: "sandbox",
  enabled: true,
  notify: true,
  generation: 1,
  metrics: [],
  thresholds: { queue: 6e5, lease: 1, cursor: 6e5, source: 1, webhook: 6e5, certificate: 2592e6 },
};

function server() {
  const convex = new FakeConvex();
  convex.answer(api.deployment.current, { environment: "sandbox" });
  convex.answer(api.keys.list, list([key]));
  convex.answer(api.webhooks.list, [endpoint]);
  convex.answer(api.webhooks.deliveries, list([]));
  convex.answer(api.stripe.listConnections, list([connection]));
  convex.answer(api.stripe.listEvents, list([event]));
  convex.answer(api.nfseProfiles.get, {
    issuerEmail: "fiscal@exemplo.invalid",
    opSimpNac: 3,
    activities: [{ code: "licenca", label: "Licenciamento" }],
  });
  convex.answer(api.projects.list, list([]));
  convex.answer(api.projects.companies, list([]));
  convex.answer(api.organizations.members, list([]));
  convex.answer(api.observability.audit, list([]));
  convex.answer(api.observability.overview, {
    monitors: [monitor],
    alerts: [],
    notifications: [],
    archivedCompanies: [],
    defaults: monitor.thresholds,
  });
  return convex;
}
const project = {
  id: "p1",
  name: "ERP",
  state: "active",
  grantableScopes: ["documents:read"],
  deploymentEnvironment: "sandbox",
};
const props = { org, contextKey: "k", projectId: "p1", grants: [grant] } as never as {
  org: Organization;
  contextKey: string;
  projectId: never;
  grants: never;
};
const keys = <Keys {...props} project={project as never} />;
const webhooks = <Webhooks {...props} projectActive />;
const stripe = <StripeConnections {...props} />;
const operations = <Operations org={org} contextKey="k" />;
const strict = (ui: React.ReactNode) => <StrictMode>{ui}</StrictMode>;
const button = (name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" });
/** O teclado de quem abre: foco no botão e Enter. */
async function press(name: string | RegExp) {
  const target = button(name);
  await expect.element(target).toBeEnabled();
  (target.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
}

it.each([
  { form: "chave nova", ui: keys, open: "Criar chave", field: "Nome da chave", close: "Fechar" },
  {
    form: "rotação de chave",
    ui: keys,
    open: "Rotacionar ERP",
    field: "Nome da chave",
    close: "Fechar",
  },
  {
    form: "destino novo",
    ui: webhooks,
    open: "Novo destino",
    field: "Nome do destino",
    close: "Fechar",
  },
  {
    form: "edição do destino",
    ui: webhooks,
    path: "/?endpoint=e1",
    open: "Editar destino",
    field: "Nome do destino",
    close: "Fechar",
  },
  {
    form: "troca do segredo do destino",
    ui: webhooks,
    path: "/?endpoint=e1",
    open: "Rotacionar segredo",
    field: "Coexistência com o segredo anterior",
    close: "Cancelar",
  },
  {
    form: "conexão Stripe nova",
    ui: stripe,
    open: "Nova conexão",
    field: "Empresa que emite",
    close: "Fechar",
  },
  {
    form: "tomador do evento do Stripe",
    ui: stripe,
    open: /^Completar dados/,
    field: "Tomador no exterior",
    close: "Cancelar",
  },
  {
    form: "monitor novo",
    ui: operations,
    open: "Configurar monitoramento",
    field: "Projeto",
    close: "Fechar configuração",
  },
  {
    form: "edição do monitor",
    ui: operations,
    open: /^Editar monitor/,
    field: "Responsável",
    close: "Fechar configuração",
  },
])("$form: abre no primeiro campo e devolve o foco ao fechar", async (item) => {
  await using _screen = await render(strict(item.ui), { convex: server(), path: item.path });
  await press(item.open);
  await expect.element(page.getByLabelText(item.field, { exact: true })).toHaveFocus();
  await press(item.close);
  await expect.element(button(item.open)).toHaveFocus();
  await expect.element(button(item.open)).toBeInViewport();
});

it("o segredo da chave recebe o foco, e guardá-lo devolve ao botão que abriu", async () => {
  const convex = server();
  convex.handle(api.keys.create, () => ({ secretOnce: "fnfe_segredo_sintetico" }));
  await using _screen = await render(strict(keys), { convex });
  await press("Criar chave");
  await userEvent.keyboard("Portal{Enter}");
  const secret = page.getByLabelText("Segredo da chave", { exact: true });
  await expect.element(secret).toHaveFocus();
  await expect.element(secret).toHaveAccessibleDescription(/aparece só agora/);
  await userEvent.tab();
  await expect.element(button("Copiar segredo")).toHaveFocus();
  await userEvent.tab();
  await userEvent.keyboard("{Enter}");
  await expect.element(button("Criar chave")).toHaveFocus();
});

it("rotacionada, a chave perde o botão, e o foco vai para a lista", async () => {
  const convex = server();
  convex.handle(api.keys.rotate, () => {
    convex.answer(api.keys.list, list([{ ...key, rotatedAt: Date.UTC(2026, 0, 1) }]));
    return { secretOnce: "fnfe_segredo_sintetico" };
  });
  await using _screen = await render(strict(keys), { convex });
  await press("Rotacionar ERP");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByLabelText("Segredo da chave", { exact: true })).toHaveFocus();
  await press("Já guardei o segredo");
  await expect.element(button("Rotacionar ERP")).toBeDisabled();
  await expect
    .poll(() => document.activeElement?.contains(button("Rotacionar ERP").element()))
    .toBe(true);
  expect(document.activeElement).not.toBe(document.body);
});

it("o segredo do destino recebe o foco no cadastro e na troca", async () => {
  const convex = server();
  convex.handle(api.webhooks.create, () => ({ secret: "whsec_sintetico" }));
  convex.handle(api.webhooks.rotate, () => ({ secret: "whsec_sintetico_2" }));
  await using _screen = await render(strict(webhooks), { convex, path: "/?endpoint=e1" });
  const secret = page.getByLabelText("Segredo do webhook", { exact: true });
  await press("Rotacionar segredo");
  await press("Confirmar rotação");
  await expect.element(secret).toHaveFocus();
  await press("Já guardei o segredo");
  await expect.element(button("Rotacionar segredo")).toHaveFocus();

  await press("Novo destino");
  await userEvent.keyboard("Receptor{Tab}https://receptor.example.com/novo{Enter}");
  await expect.element(secret).toHaveFocus();
  await press("Já guardei o segredo");
  await expect.element(button("Novo destino")).toHaveFocus();
});

it("abrir outro item com o formulário aberto leva ao formulário novo, e fechar devolve a ele", async () => {
  const convex = server();
  convex.answer(api.keys.list, list([key, { ...key, id: "k2", name: "Portal" }]));
  await using _screen = await render(strict(keys), { convex });
  await press("Rotacionar ERP");
  await press("Rotacionar Portal");
  const name = page.getByLabelText("Nome da chave", { exact: true });
  await expect.element(name).toHaveFocus();
  await expect.element(name).toHaveValue("Portal");
  // O botão do formulário que já está aberto leva de volta a ele, sem apagar o digitado.
  await userEvent.keyboard(" novo");
  await press("Rotacionar Portal");
  await expect.element(name).toHaveFocus();
  await expect.element(name).toHaveValue("Portal novo");
  await press("Fechar");
  await expect.element(button("Rotacionar Portal")).toHaveFocus();
});

it("quem passou a outro controle fica nele quando o formulário fecha", async () => {
  await using _screen = await render(strict(webhooks), { convex: server() });
  await press("Novo destino");
  await press("Receptor");
  await expect.element(page.getByLabelText("Nome do destino")).not.toBeInTheDocument();
  await expect.element(button("Receptor")).toHaveFocus();
});

it("o evento completado que sai do filtro deixa o foco no filtro", async () => {
  const convex = server();
  convex.handle(api.stripe.completeEvent, () => {
    convex.answer(api.stripe.listEvents, list([]));
    return null;
  });
  await using _screen = await render(strict(stripe), { convex });
  await page.getByLabelText("Situação", { exact: true }).selectOptions("pending_data");
  await press(/^Completar dados/);
  for (const [label, value] of Object.entries({
    "CPF ou CNPJ": "11222333000181",
    Nome: "Loja Exemplo",
    "Código IBGE do município": "3550308",
    CEP: "01001000",
    Logradouro: "Rua Exemplo",
    Número: "10",
    Bairro: "Centro",
  }))
    await page.getByLabelText(label, { exact: true }).fill(value);
  await press("Liberar a emissão");
  await expect.element(page.getByLabelText("Situação", { exact: true })).toHaveFocus();
});

it("a recusa do servidor mantém o formulário aberto, com o foco nele", async () => {
  const convex = server();
  convex.handle(api.keys.create, () => {
    throw new ConvexError({ code: "INVALID_EXPIRATION" });
  });
  await using _screen = await render(strict(keys), { convex });
  await press("Criar chave");
  await userEvent.keyboard("Portal{Enter}");
  await expect.element(page.getByLabelText("Expira em", { exact: true })).toHaveFocus();
});

it("trocar o filtro dos eventos fecha o formulário e não tira o foco do filtro", async () => {
  await using _screen = await render(strict(stripe), { convex: server() });
  await press(/^Completar dados/);
  const filter = page.getByLabelText("Situação", { exact: true });
  await filter.selectOptions("pending_data");
  (filter.element() as HTMLElement).focus();
  await expect.element(page.getByLabelText("Tomador no exterior")).not.toBeInTheDocument();
  await filter.selectOptions("");
  await expect.element(button(/^Completar dados/)).toBeVisible();
  await expect.element(filter).toHaveFocus();
});

it("com o segredo na tela, abrir outro formulário leva a ele em vez de descartá-lo", async () => {
  const convex = server();
  convex.handle(api.keys.create, () => ({ secretOnce: "fnfe_segredo_sintetico" }));
  {
    await using _screen = await render(strict(keys), { convex });
    await press("Criar chave");
    await userEvent.keyboard("Portal{Enter}");
    const secret = page.getByLabelText("Segredo da chave", { exact: true });
    await expect.element(secret).toHaveFocus();
    for (const name of ["Criar chave", "Rotacionar ERP"]) {
      await press(name);
      await expect.element(secret).toHaveFocus();
    }
  }
  convex.handle(api.webhooks.rotate, () => ({ secret: "whsec_sintetico" }));
  await using _screen = await render(strict(webhooks), { convex, path: "/?endpoint=e1" });
  await press("Rotacionar segredo");
  await press("Confirmar rotação");
  const secret = page.getByLabelText("Segredo do webhook", { exact: true });
  await expect.element(secret).toHaveFocus();
  for (const name of ["Rotacionar segredo", "Receptor", "Novo destino"]) {
    await press(name);
    await expect.element(secret).toHaveFocus();
  }
});

it("enquanto a chave é criada, abrir outra não descarta o segredo a caminho", async () => {
  const convex = server();
  let grant = () => {};
  convex.handle(
    api.keys.create,
    () => new Promise((resolve) => (grant = () => resolve({ secretOnce: "fnfe_sintetico" }))),
  );
  await using _screen = await render(strict(keys), { convex });
  await press("Criar chave");
  await userEvent.keyboard("Portal{Enter}");
  await expect.poll(() => convex.calls.length).toBe(1);
  await press("Rotacionar ERP");
  grant();
  await expect.element(page.getByLabelText("Segredo da chave", { exact: true })).toBeVisible();
});

it("o evento que sai da lista e volta não reabre o formulário nem tira o foco", async () => {
  const convex = server();
  await using _screen = await render(strict(stripe), { convex });
  await press(/^Completar dados/);
  await expect.element(page.getByLabelText("Tomador no exterior")).toHaveFocus();
  convex.answer(api.stripe.listEvents, list([]));
  const filter = page.getByLabelText("Situação", { exact: true });
  await expect.element(filter).toHaveFocus();
  convex.answer(api.stripe.listEvents, list([event]));
  await expect.element(button(/^Completar dados/)).toBeVisible();
  await expect.element(filter).toHaveFocus();
  await expect.element(page.getByLabelText("Tomador no exterior")).not.toBeInTheDocument();
});

it("a nota rejeitada que é estornada fecha a correção e deixa o foco na linha dela", async () => {
  const convex = server();
  const rejected = {
    ...event,
    state: "issued",
    issuance: { id: "i1", series: "1", number: "7", state: "rejected", code: null },
  };
  convex.answer(api.stripe.listEvents, list([rejected]));
  await using _screen = await render(strict(stripe), { convex });
  await press(/^Corrigir dados/);
  await expect.element(page.getByLabelText("Tomador no exterior")).toHaveFocus();
  convex.answer(api.stripe.listEvents, list([{ ...rejected, reversed: true }]));
  await expect.element(button(/^Corrigir dados/)).not.toBeInTheDocument();
  await expect.poll(() => document.activeElement?.id).toBe("stripe-event-ev1");
});
