import type { ReactNode } from "react";
import { ConvexError } from "convex/values";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render } from "../../test/render";
import { Captures } from "../captures/captures";
import { References } from "../documents/references";
import { Operations } from "../operations/operations";
import { OrganizationScopeProvider } from "../organizations/organization-scope";
import { OrganizationSettingsRoute } from "../organizations/organization-settings";
import type { Organization } from "../organizations/organizations";
import { ConnectSystem } from "../projects/connect-system";
import { KeyForm } from "../projects/project-keys";
import { Projects } from "../projects/projects";
import { AccountSettings } from "../session/account-settings";
import { ConfigForm } from "../stripe/stripe-config";
import { SetupGuide } from "../stripe/stripe-setup";
import type { Connection, StripeEvent } from "../stripe/stripe-shared";
import { TakerForm } from "../stripe/stripe-taker";
import { EndpointForm } from "../webhooks/webhooks";

// Enviar um formulário de gestão com um campo inválido (#1028), no Chromium: a validação do
// navegador, que abriria o balão no idioma dele e seguraria o envio, só existe de verdade aqui.

const route = vi.hoisted(() => ({ section: "organization" }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useParams: () => ({ organizationSlug: "equipe", section: route.section }),
}));
afterEach(() => localStorage.clear());

const org = {
  id: "org",
  name: "Equipe Ipê",
  slug: "equipe",
  role: "owner",
  membershipId: "m1",
  membershipVersion: 1,
  memberCount: 1,
  ownerCount: 1,
  closure: null,
  termsOfUse: null,
  custody: null,
  idleClosure: null,
  capabilities: {
    manageOrganization: true,
    manageMembers: true,
    manageIntegrations: true,
    operateDocuments: true,
    readDocuments: true,
  },
} as unknown as Organization;
const list = <T,>(rows: T[]) => ({ page: rows, isDone: true, continueCursor: "" });
const thresholds = {
  queue: 600_000,
  lease: 1,
  cursor: 600_000,
  source: 1,
  webhook: 600_000,
  certificate: 30 * 86_400_000,
};
const connection = {
  id: "conn1",
  companyId: "c1",
  environment: "sandbox",
  name: "Stripe Loja Exemplo",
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
} as unknown as Connection;
const event = { id: "ev1", charge: null, taker: null } as unknown as StripeEvent;
const company = {
  id: "c1",
  name: "Empresa Fictícia",
  cnpj: "11222333000181",
  kind: "declared",
  canRead: true,
  canWrite: true,
  canManage: true,
};

function server() {
  const convex = new FakeConvex();
  convex.answer(api.deployment.current, { environment: "sandbox" });
  convex.answer(api.projects.list, list([]));
  convex.answer(api.projects.companies, list([]));
  convex.answer(api.organizations.members, list([]));
  convex.answer(api.organizations.activity, list([]));
  convex.answer(api.invitations.list, list([]));
  convex.answer(api.companies.list, list([]));
  convex.answer(api.account.capabilities, { invitationEmail: true, emailChange: true });
  convex.answer(api.account.deletion, { blockers: [], more: false });
  convex.answer(api.access.session, { name: "Ana Dona", email: "ana@exemplo.invalid" });
  convex.answer(api.observability.overview, {
    monitors: [],
    alerts: [],
    notifications: [],
    defaults: thresholds,
  });
  convex.answer(api.observability.audit, list([]));
  convex.answer(api.consoleCompany.context, company);
  convex.answer(api.captures.get, null);
  convex.answer(api.captureRelease.status, { available: false, state: "none", blocked: false });
  convex.answer(api.nfseProfiles.get, {
    issuerEmail: "fiscal@exemplo.invalid",
    opSimpNac: 3,
    activities: [{ code: "licenca", label: "Licenciamento" }],
  });
  return convex;
}

const settings = (
  <OrganizationScopeProvider value={{ org, contextKey: "k" }}>
    <OrganizationSettingsRoute />
  </OrganizationScopeProvider>
);
const operations = <Operations org={org} contextKey="k" />;
const taker = <TakerForm org={org} connection={connection} event={event} close={() => {}} />;

type Case = {
  form: string;
  ui: ReactNode;
  /** The settings section the route shows. */
  section?: string;
  /** Where a card has the same name as its field. */
  role?: "textbox";
  /** What the person opens before the form appears: a button's or a summary's text. */
  open?: string;
  /** What is typed, by label; an empty text clears the field. */
  type?: Record<string, string>;
  send: string;
  /** The first refused field and its message. */
  field: string;
  message: string;
  /** Other fields refused by the same submit. */
  also?: string[];
};
const cases: Case[] = [
  {
    form: "criar projeto",
    ui: <Projects org={org} contextKey="k" section="projects" />,
    send: "Criar projeto",
    field: "Nome do projeto",
    message: "Informe o nome do projeto.",
    also: ["Referência do sistema"],
  },
  {
    form: "conectar meu sistema",
    ui: <ConnectSystem org={org} contextKey="k" />,
    send: "Criar projeto e continuar",
    field: "Nome do projeto",
    message: "Informe o nome do projeto.",
  },
  {
    form: "criar chave",
    ui: (
      <KeyForm
        org={org}
        project={
          {
            id: "p1",
            name: "ERP",
            state: "active",
            grantableScopes: ["companies:read"],
            deploymentEnvironment: "sandbox",
          } as never
        }
        grants={
          [
            {
              companyId: "c1",
              name: "Empresa Fictícia",
              scopes: ["companies:read"],
              environments: ["sandbox"],
              offeredEnvironments: ["sandbox"],
              version: 1,
            },
          ] as never
        }
        close={() => {}}
      />
    ),
    send: "Gerar chave",
    field: "Nome da chave",
    message: "Informe o nome da chave.",
  },
  {
    form: "destino de webhook",
    ui: (
      <EndpointForm
        scope={{ organizationId: "org", projectId: "p1", companyId: "c1" } as never}
        available={["document.received"]}
        close={() => {}}
      />
    ),
    send: "Criar destino",
    field: "Nome do destino",
    message: "Informe o nome do destino.",
    also: ["URL HTTPS"],
  },
  {
    form: "conexão Stripe",
    ui: (
      <ConfigForm
        org={org}
        contextKey="k"
        companyId={"c1" as never}
        grantScopes={["documents:issue"]}
        editable
        submitLabel="Criar conexão"
        onSubmit={async () => {
          throw new Error("enviado com campo inválido");
        }}
      />
    ),
    type: { "Nome da conexão": "" },
    send: "Criar conexão",
    field: "Nome da conexão",
    message: "Informe o nome da conexão.",
  },
  {
    form: "segredo do Stripe",
    ui: <SetupGuide connection={connection} manager companyName="Empresa Fictícia" />,
    send: "Salvar segredo",
    field: "Signing secret",
    message:
      "Cole o Signing secret do endpoint no Stripe: ele começa com whsec_ e não tem espaços.",
  },
  {
    form: "tomador do evento do Stripe",
    ui: taker,
    send: "Liberar a emissão",
    field: "CPF ou CNPJ",
    message: "Informe o CPF ou CNPJ do tomador.",
    also: ["CEP", "Bairro"],
  },
  {
    form: "convite",
    ui: settings,
    section: "members",
    type: { "E-mail da pessoa": "sem-arroba" },
    send: "Enviar convite",
    field: "E-mail da pessoa",
    message: "Confira o e-mail. Use o formato nome@empresa.com.br.",
  },
  {
    form: "nome da organização",
    ui: settings,
    type: { "Nome da organização": "" },
    send: "Salvar nome",
    field: "Nome da organização",
    message: "Informe um nome entre 2 e 80 caracteres.",
  },
  {
    form: "encerrar a organização",
    ui: settings,
    send: "Encerrar organização",
    field: "Para confirmar, digite o endereço da organização:",
    message: "Digite o endereço da organização para confirmar.",
  },
  {
    form: "nome da conta",
    ui: <AccountSettings />,
    role: "textbox",
    type: { Nome: "" },
    send: "Salvar nome",
    field: "Nome",
    message: "Informe seu nome.",
  },
  {
    form: "e-mail da conta",
    ui: <AccountSettings />,
    send: "Enviar código",
    field: "Novo e-mail",
    message: "Informe o novo e-mail.",
  },
  {
    form: "excluir a conta",
    ui: <AccountSettings />,
    send: "Excluir conta",
    field: "Para confirmar, digite o e-mail da conta:",
    message: "Digite o e-mail da conta para confirmar.",
  },
  {
    form: "investigar uma ocorrência",
    ui: operations,
    send: "Investigar",
    field: "Referência da solicitação, operação ou evento",
    message: "Informe a referência que quer investigar.",
  },
  {
    form: "filtros da auditoria",
    ui: operations,
    type: { "De, no horário de Brasília": "" },
    send: "Filtrar auditoria",
    field: "De, no horário de Brasília",
    message: "Informe a data inicial.",
  },
  {
    form: "ator da auditoria",
    ui: operations,
    type: { Ator: "com espaço" },
    send: "Filtrar auditoria",
    field: "Ator",
    message: "Use o código técnico, sem espaços.",
  },
  {
    form: "monitor",
    ui: operations,
    open: "Configurar monitoramento",
    send: "Salvar monitor",
    field: "Projeto",
    message: "Selecione o projeto.",
  },
  {
    form: "receber transferência da captura",
    ui: <Captures org={org} companyId={"c1" as never} />,
    open: "Recebendo uma captura de outra organização?",
    send: "Receber transferência",
    field: "Código de transferência",
    message: "Cole o código de transferência.",
  },
  {
    form: "tabelas de referência",
    ui: <References org={org} contextKey="k" />,
    type: { "Data de referência": "" },
    send: "Pesquisar",
    field: "Data de referência",
    message: "Informe a data de referência.",
  },
];

const control = ({ role }: Case, label: string) =>
  role
    ? page.getByRole(role, { name: label, exact: true })
    : page.getByLabelText(label, { exact: !label.endsWith(":") });

it.each(cases)("$form: aponta o campo, com o foco, e não chama o servidor", async (item) => {
  route.section = item.section ?? "organization";
  localStorage.setItem("fnfe:console-company:org", "c1");
  await using screen = await render(item.ui, { convex: server() });
  if (item.open) await page.getByText(item.open).click();
  for (const [label, value] of Object.entries(item.type ?? {}))
    await control(item, label).fill(value);
  await page.getByRole("button", { name: item.send, exact: true }).click();

  // By the page: the locators of `render` name the container by its text, which the errors change.
  const field = control(item, item.field);
  await expect.element(field).toHaveFocus();
  await expect.element(field).toHaveAttribute("aria-invalid", "true");
  await expect.element(field).toHaveAccessibleDescription(expect.stringContaining(item.message));
  for (const label of item.also ?? [])
    await expect.element(control(item, label)).toHaveAttribute("aria-invalid", "true");
  expect(screen.convex.calls).toEqual([]);
});

it("a recusa do servidor sobre um campo marca o campo; corrigir tira a marca", async () => {
  const convex = server();
  convex.handle(api.stripe.completeEvent, () => {
    throw new ConvexError({ code: "ISSUANCE_FIELD_INVALID", field: "taker.address.postalCode" });
  });
  await using screen = await render(taker, { convex });
  for (const [label, value] of Object.entries({
    "CPF ou CNPJ": "11222333000181",
    Nome: "Loja Exemplo",
    "Código IBGE do município": "3550308",
    CEP: "123",
    Logradouro: "Rua Exemplo",
    Número: "10",
    Bairro: "Centro",
  }))
    await page.getByLabelText(label, { exact: true }).fill(value);
  await page.getByRole("button", { name: "Liberar a emissão" }).click();
  const field = page.getByLabelText("CEP", { exact: true });
  await expect.element(field).toHaveAccessibleDescription("Informe o CEP.");
  await expect.element(field).toHaveFocus();
  // The message is on the field only, not again in the general notice.
  expect(screen.container.querySelector('[role="alert"]')).toBeNull();
  await field.fill("01001000");
  await expect.element(field).not.toHaveAttribute("aria-invalid");
});
