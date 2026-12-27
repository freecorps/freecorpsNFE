import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent, type Locator } from "vite-plus/test/browser";
import { Link, trimPathRight, useRouterState } from "@tanstack/react-router";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render, type Rendered } from "../../test/render";
import { Companies } from "../companies/companies";
import { Issuances } from "../issuance/issuances";
import { AppShell, EnvironmentBadge } from "../organizations/app-shell";
import type { Organization } from "../organizations/organizations";
import { ProductEnvironmentProvider } from "./product-environment";

/**
 * Leaving the two forms whose content is not kept (#1026), with the browser's real history: Back
 * and the notice on closing the tab only exist there. Every company and taker is synthetic.
 */
const owner: Organization = {
  id: "org" as Organization["id"],
  name: "Equipe Ipê",
  slug: "equipe",
  role: "owner",
  membershipId: "m" as Organization["membershipId"],
  membershipVersion: 1,
  memberCount: 3,
  ownerCount: 1,
  closure: null,
  termsOfUse: null,
  custody: null,
  idleClosure: null,
  delinquency: null,
  capabilities: {
    manageOrganization: true,
    manageMembers: true,
    manageIntegrations: true,
    operateDocuments: true,
    readDocuments: true,
  },
};
const company = (id: string, name: string, cnpj: string) => ({
  id,
  name,
  cnpj,
  kind: "declared",
  status: "active",
  canRead: true,
  canWrite: true,
  canManage: true,
});
const ipe = company("c1", "Ipê Serviços Ltda", "11444777000161");
const jatoba = company("c2", "Jatobá Software Ltda", "11222333000181");
const rows = <T,>(list: T[]) => ({ page: list, isDone: true, continueCursor: "" });
const issuanceContext = {
  companyId: ipe.id,
  company: { name: ipe.name, cnpj: ipe.cnpj, demonstration: false },
  canIssue: true,
  transport: "simulated",
  productionGate: null,
};
/** One activity: the form opens with it and its description already filled by the system. */
const profile = {
  version: 1,
  opSimpNac: 3,
  municipalityCode: "3550308",
  issuerEmail: "fiscal@prestador.example",
  activities: [
    {
      code: "licenca",
      label: "Licenciamento sintético",
      description: "Licença de uso",
      cnae: "6202300",
      lc116Item: "01.05",
      cTribNac: "010501",
    },
  ],
};
function server() {
  const convex = new FakeConvex();
  convex.answer(api.deployment.current, { environment: "sandbox" });
  convex.answer(api.deployment.environments, ["sandbox", "production"]);
  convex.answer(api.companies.list, rows([ipe, jatoba]));
  convex.answer(api.consoleCompany.context, ipe);
  convex.answer(api.consoleCompany.context, jatoba, { companyId: jatoba.id });
  convex.answer(api.issuanceConsole.context, issuanceContext);
  convex.answer(api.issuanceConsole.list, rows([]));
  convex.answer(api.issuanceConsole.recentTakers, []);
  convex.answer(api.nfseProfiles.get, profile);
  return convex;
}

const deployment = { environment: "sandbox", confirmed: true } as const;
/** The pages around the forms: each address shows its own, as the router's tree does. */
function Console() {
  const path = useRouterState({ select: (state) => trimPathRight(state.location.pathname) });
  return (
    <ProductEnvironmentProvider organizationId={owner.id} deployment={deployment} enabled>
      <EnvironmentBadge version="abcdef1234" deployment={deployment} />
      <nav>
        <Link to={"/app/equipe/documents" as "/"}>Documentos</Link>
        <Link to={"/app/equipe/companies" as "/"}>Empresas</Link>
      </nav>
      {path.endsWith("/issuances") ? (
        <Issuances org={owner} contextKey="k" />
      ) : path.endsWith("/companies") ? (
        <Companies org={owner} contextKey="k" />
      ) : (
        <h1>Outra página</h1>
      )}
    </ProductEnvironmentProvider>
  );
}
/** The same form inside the real shell, whose palette, menus and drawer open over it. */
function InShell() {
  const path = useRouterState({ select: (state) => state.location.pathname });
  return (
    <AppShell
      account={{ name: "Gestora sintética", role: "Conta" }}
      tools={{ diagnostics: false, prototype: false, components: false }}
      deployment={deployment}
      version="abcdef1234"
      onSignOut={() => undefined}
      signingOut={false}
    >
      {path.endsWith("/issuances") ? (
        <Issuances org={owner} contextKey="k" />
      ) : (
        <h1>Outra página</h1>
      )}
    </AppShell>
  );
}
const question = page.getByRole("alertdialog");
const asks = () => expect.element(question).toBeVisible();
async function answer(name: string) {
  await asks();
  // Past the dialog's settling time: the next click is the person's decision.
  vi.setSystemTime(Date.now() + 400);
  await question.getByRole("button", { name }).click();
  await expect.element(question).not.toBeInTheDocument();
}
const stay = () => answer("Continuar preenchendo");
const discard = () => answer("Descartar e sair");
/** Whether the browser would show its own notice before closing or reloading the tab. */
function closingAsks() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}
const address = (screen: Rendered) => screen.router.state.location;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => vi.useRealTimers());

describe("pedido de emissão NFS-e", () => {
  const taker = page.getByLabelText("Nome ou razão social");
  const list = page.getByRole("button", { name: "Nova emissão" });
  const other = page.getByRole("heading", { name: "Outra página" });

  const at = (convex = server()) => ({
    convex,
    path: `/app/equipe/issuances?company=${ipe.id}`,
    browserHistory: true,
  });
  /** From the list, by "Nova emissão", so Back has where to go. */
  async function openForm() {
    await page.getByRole("button", { name: "Nova emissão" }).click();
    await expect.element(taker).toBeVisible();
  }

  it("intacto, com o que o perfil preencheu, sai sem perguntar", async () => {
    await using _screen = await render(<Console />, at());
    await openForm();
    await expect
      .element(page.getByRole("textbox", { name: "Descrição do serviço" }))
      .toHaveValue("Licença de uso");
    expect(closingAsks()).toBe(false);
    // Back to what the form opened with is intact again.
    await taker.fill("Tomador Sintético Ltda");
    expect(closingAsks()).toBe(true);
    await taker.fill("");
    expect(closingAsks()).toBe(false);
    await page.getByRole("button", { name: "Descartar" }).click();
    await expect.element(list).toBeVisible();
    await list.click();
    await expect.element(taker).toBeVisible();
    await page.getByRole("link", { name: "Documentos" }).click();
    await expect.element(other).toBeVisible();
    await expect.element(question).not.toBeInTheDocument();
  });

  it("alterado, 'Descartar' e a lateral perguntam; ficar mantém o digitado e devolve o foco", async () => {
    await using _screen = await render(<Console />, at());
    await openForm();
    await taker.fill("Tomador Sintético Ltda");
    for (const exit of [
      page.getByRole("button", { name: "Descartar" }),
      page.getByRole("link", { name: "Documentos" }),
    ]) {
      await exit.click();
      await stay();
      await expect.element(taker).toHaveValue("Tomador Sintético Ltda");
      await expect.element(exit).toHaveFocus();
    }
    await page.getByRole("button", { name: "Descartar" }).click();
    await discard();
    // Discarded for good: the next form opens empty.
    await list.click();
    await expect.element(taker).toHaveValue("");
    await taker.fill("Outro tomador");
    await page.getByRole("link", { name: "Documentos" }).click();
    await discard();
    await expect.element(other).toBeVisible();
  });

  it("alterado, trocar de empresa pergunta e só troca depois da confirmação", async () => {
    await using screen = await render(<Console />, at());
    await openForm();
    await taker.fill("Tomador Sintético Ltda");
    const picker = page.getByRole("combobox", { name: "Empresa prestadora" });
    const choose = async () => {
      await picker.click();
      await page.getByRole("option", { name: /Jatobá/ }).click();
    };
    await choose();
    await stay();
    await expect.element(taker).toHaveValue("Tomador Sintético Ltda");
    await expect.element(picker).toHaveFocus();
    expect(address(screen).search).toEqual({
      company: ipe.id,
      env: "sandbox",
      view: "new",
    });
    await choose();
    await discard();
    await expect.element(list).toBeVisible();
    expect(address(screen).search).toEqual({ company: jatoba.id, env: "sandbox" });
  });

  it("alterado, o Voltar pergunta; ficar repõe o endereço e sair volta à lista", async () => {
    await using _screen = await render(<Console />, at());
    await openForm();
    await taker.fill("Tomador Sintético Ltda");
    window.history.back();
    await stay();
    await expect.poll(() => new URLSearchParams(window.location.search).get("view")).toBe("new");
    await expect.element(taker).toHaveValue("Tomador Sintético Ltda");
    await expect.element(taker).toHaveFocus();
    // Forward with the question open returns to the form: there is no exit left to confirm.
    window.history.back();
    await asks();
    window.history.forward();
    await expect.element(question).not.toBeInTheDocument();
    await expect.element(taker).toHaveValue("Tomador Sintético Ltda");
    window.history.back();
    await discard();
    await expect.element(list).toBeVisible();
    expect(new URLSearchParams(window.location.search).get("view")).toBeNull();
  });

  it("Voltar duas vezes e ficar repõe o endereço do formulário", async () => {
    const { path, ...options } = at();
    await using screen = await render(<Console />, { ...options, path: "/app/equipe/documents" });
    await screen.router.navigate({ href: path });
    await openForm();
    await taker.fill("Tomador Sintético Ltda");
    const { href } = window.location;
    window.history.back();
    await asks();
    window.history.back();
    await expect.poll(() => window.history.state.__TSR_index).toBe(0);
    await stay();
    await expect.poll(() => window.location.href).toBe(href);
    expect(window.history.state.__TSR_index).toBe(2);
    expect(address(screen).search).toEqual({
      company: ipe.id,
      env: "sandbox",
      view: "new",
    });
    await expect.element(taker).toHaveValue("Tomador Sintético Ltda");
  });

  it("um pedido do outro ambiente no endereço pergunta, porque o aviso toma o lugar (#1512)", async () => {
    const { path, ...options } = at();
    await using screen = await render(<Console />, {
      ...options,
      path: `${path}&env=production&view=new`,
    });
    await screen.router.navigate({ href: path });
    await openForm();
    await taker.fill("Tomador Sintético Ltda");
    const { href } = window.location;
    window.history.go(-2);
    await stay();
    await expect.poll(() => window.location.href).toBe(href);
    await expect.element(taker).toHaveValue("Tomador Sintético Ltda");
  });

  describe("com outra camada do painel aberta, o Voltar", () => {
    const { innerWidth, innerHeight } = window;
    beforeEach(() => page.viewport(1280, 900));
    afterEach(() => page.viewport(innerWidth, innerHeight));
    /** The altered form in the shell, one step after another page. */
    async function altered(screen: Rendered) {
      // As in the page: what is outside the open modal layer is inert.
      screen.container.id = "root";
      await screen.router.navigate({ href: at().path });
      await openForm();
      await taker.fill("Tomador Sintético Ltda");
      return window.location.href;
    }
    /** Back asks, the layer is gone and only the dialog answers; staying keeps the address. */
    async function asksAlone(layer: Locator, href: string) {
      window.history.back();
      await asks();
      await expect.element(layer).not.toBeInTheDocument();
      await expect
        .element(question.getByRole("button", { name: "Continuar preenchendo" }))
        .toHaveFocus();
      await stay();
      await expect.poll(() => window.location.href).toBe(href);
      await expect.element(taker).toHaveValue("Tomador Sintético Ltda");
    }
    const from = () => ({ ...at(), path: "/app/equipe/documents" });

    it("fecha a paleta, e o foco volta ao campo", async () => {
      await using screen = await render(<InShell />, from());
      const href = await altered(screen);
      await userEvent.keyboard("{Control>}k{/Control}");
      const palette = page.getByRole("dialog", { name: "Buscar ou ir para" });
      await expect.element(palette).toBeVisible();
      await asksAlone(palette, href);
      await expect.element(taker).toHaveFocus();
    });

    it("fecha o menu aberto, e o foco volta ao botão dele", async () => {
      await using screen = await render(<InShell />, from());
      const href = await altered(screen);
      // At the top already: a scroll made by Back would close the menu by itself.
      window.scrollTo(0, 0);
      const button = page.getByRole("button", { name: /menu da conta/ });
      await button.click();
      const menu = page.getByRole("menu");
      await expect.element(menu).toBeVisible();
      await asksAlone(menu, href);
      await expect.element(button).toHaveFocus();
    });

    it("deixa a gaveta do celular inerte até a resposta", async () => {
      await page.viewport(375, 812);
      await using screen = await render(<InShell />, from());
      const href = await altered(screen);
      await page.getByRole("button", { name: "Abrir menu" }).click();
      const destination = page.getByRole("link", { name: "Organizações" });
      await expect.element(destination).toBeVisible();
      window.history.back();
      await asks();
      expect(destination.element().closest("[inert]")).toBe(screen.container);
      await stay();
      await expect.poll(() => window.location.href).toBe(href);
    });
  });

  it("alterado, trocar de ambiente pergunta e só troca depois da confirmação", async () => {
    await using _screen = await render(<Console />, at());
    await openForm();
    await taker.fill("Tomador Sintético Ltda");
    const production = page.getByRole("radio", { name: "Produção" });
    await production.click();
    await stay();
    await expect.element(production).not.toBeChecked();
    await expect.element(taker).toHaveValue("Tomador Sintético Ltda");
    await production.click();
    await discard();
    await expect.element(production).toBeChecked();
    await expect.element(taker).not.toBeInTheDocument();
  });

  it("se o formulário some com a pergunta aberta, a navegação pedida segue", async () => {
    const convex = server();
    await using screen = await render(<Console />, at(convex));
    await openForm();
    await taker.fill("Tomador Sintético Ltda");
    await page.getByRole("link", { name: "Documentos" }).click();
    await asks();
    convex.answer(api.issuanceConsole.context, { ...issuanceContext, canIssue: false });
    await expect.element(other).toBeVisible();
    expect(address(screen).pathname).toBe("/app/equipe/documents");
  });

  async function fillValid() {
    const fields: Array<[string, string]> = [
      ["CPF ou CNPJ do tomador", "11.444.777/0001-61"],
      ["Nome ou razão social", "Tomador Sintético Ltda"],
      ["Código IBGE do município", "3550308"],
      ["CEP", "01001-000"],
      ["Logradouro", "Praça da Sé"],
      ["Número", "100"],
      ["Bairro", "Sé"],
      ["Valor do serviço", "1500,00"],
    ];
    for (const [label, value] of fields)
      await page.getByLabelText(label, { exact: true }).fill(value);
  }
  /** A request the test answers when it wants. */
  function heldRequest(convex: FakeConvex) {
    type Accepted = { reused: boolean; issuanceId: string };
    let accept: (accepted: Accepted) => void = () => undefined;
    const answered = new Promise<Accepted>((resolve) => (accept = resolve));
    convex.handle(api.issuanceConsole.request, () => answered);
    return { accept: () => accept({ reused: false, issuanceId: "i9" }) };
  }

  it("aceito pelo servidor, abre a emissão sem perguntar", async () => {
    const convex = server();
    const held = heldRequest(convex);
    await using screen = await render(<Console />, at(convex));
    await openForm();
    await fillValid();
    await page.getByRole("button", { name: "Pedir emissão" }).click();
    held.accept();
    await expect
      .poll(() => address(screen).search)
      .toEqual({ company: ipe.id, env: "sandbox", issuance: "i9" });
    await expect.element(question).not.toBeInTheDocument();
    expect(closingAsks()).toBe(false);
  });

  it("durante o envio, diz que sair não cancela o pedido, e a resposta não puxa a pessoa de volta", async () => {
    const convex = server();
    const held = heldRequest(convex);
    await using screen = await render(<Console />, at(convex));
    await openForm();
    await fillValid();
    await page.getByRole("button", { name: "Pedir emissão" }).click();
    await page.getByRole("link", { name: "Documentos" }).click();
    await expect.element(question.getByText(/sair não o cancela/)).toBeVisible();
    // Accepted with the question open: nothing is left to lose, and the exit asked for goes on.
    held.accept();
    await expect.element(other).toBeVisible();
    await expect.element(question).not.toBeInTheDocument();
    expect(address(screen).pathname).toBe("/app/equipe/documents");
  });

  it("sem resposta do servidor, avisa do envio incerto e reenvia com a mesma chave", async () => {
    const convex = server();
    convex.handle(api.issuanceConsole.request, () => Promise.reject(new Error("sem resposta")));
    await using _screen = await render(<Console />, at(convex));
    await openForm();
    await fillValid();
    const send = page.getByRole("button", { name: "Pedir emissão" });
    await send.click();
    await expect.element(page.getByText(/Não foi possível confirmar o pedido/)).toBeVisible();
    await page.getByRole("link", { name: "Documentos" }).click();
    await expect.element(question.getByText(/confira na lista de emissões/)).toBeVisible();
    await answer("Ficar nesta tela");
    await send.click();
    const keys = () =>
      convex.calls
        .filter((call) => call.name === "issuanceConsole:request")
        .map((call) => call.args.idempotencyKey);
    await expect.poll(() => keys().length).toBe(2);
    expect(new Set(keys()).size).toBe(1);
  });
});

describe("cadastro de empresa", () => {
  const at = (convex = server()) => ({
    convex,
    path: "/app/equipe/companies",
    browserHistory: true,
  });
  async function openForm() {
    await page.getByRole("button", { name: "Cadastrar empresa" }).click();
    await expect.element(cnpj).toBeVisible();
  }
  const cnpj = page.getByLabelText("CNPJ", { exact: true });

  it("intacto, 'Cancelar' fecha sem perguntar; alterado, pergunta e mantém o digitado", async () => {
    await using _screen = await render(<Console />, at());
    await openForm();
    const cancel = page.getByRole("button", { name: "Cancelar" });
    await cancel.click();
    await expect.element(cnpj).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Cadastrar empresa" }).click();
    await cnpj.fill("11.222.333/0001-81");
    expect(closingAsks()).toBe(true);
    await cancel.click();
    await stay();
    await expect.element(cnpj).toHaveValue("11.222.333/0001-81");
    await expect.element(cancel).toHaveFocus();
    // The link to this same page keeps the form open: nothing to confirm.
    await page.getByRole("link", { name: "Empresas", exact: true }).click();
    await expect.element(cnpj).toHaveValue("11.222.333/0001-81");
    await expect.element(question).not.toBeInTheDocument();
    await page.getByRole("link", { name: "Documentos" }).click();
    await discard();
    await expect.element(page.getByRole("heading", { name: "Outra página" })).toBeVisible();
  });

  it("CNPJ já cadastrado e cadastro salvo levam à empresa sem perguntar", async () => {
    const convex = server();
    convex.handle(api.registry.lookup, () => ({ kind: "existing", companyId: "c2" }));
    convex.handle(api.companies.create, () => ({ companyId: "c9", reused: false }));
    {
      await using screen = await render(<Console />, at(convex));
      await openForm();
      await cnpj.fill("11.222.333/0001-81");
      await page.getByRole("button", { name: "Consultar CNPJ" }).click();
      await page.getByRole("link", { name: "Ver empresa cadastrada" }).click();
      await expect.poll(() => address(screen).pathname).toBe("/app/equipe/companies/c2");
      await expect.element(question).not.toBeInTheDocument();
    }
    await using screen = await render(<Console />, at(convex));
    await openForm();
    await fillValid();
    await page.getByRole("button", { name: "Salvar empresa" }).click();
    await expect.poll(() => address(screen).pathname).toBe("/app/equipe/companies/c9");
    await expect.element(question).not.toBeInTheDocument();
    expect(closingAsks()).toBe(false);
  });

  async function fillValid() {
    await cnpj.fill("11.222.333/0001-81");
    await page.getByRole("button", { name: "Preencher manualmente" }).click();
    const fields: Array<[string | RegExp, string]> = [
      ["Nome da empresa", "Jatobá Software Ltda"],
      ["Logradouro", "Rua das Amostras"],
      ["Número", "100"],
      ["Bairro", "Centro"],
      ["Município", "Campinas"],
      ["UF", "SP"],
      ["CEP", "13010-000"],
    ];
    for (const [label, value] of fields) await page.getByLabelText(label).fill(value);
  }

  it("empresa já existente não responde pela pessoa a saída que esperava", async () => {
    const convex = server();
    let accept: () => void = () => undefined;
    const answered = new Promise((resolve) => {
      accept = () => resolve({ companyId: "c2", reused: true });
    });
    convex.handle(api.companies.create, () => answered);
    await using screen = await render(<Console />, at(convex));
    await openForm();
    await fillValid();
    await page.getByRole("button", { name: "Salvar empresa" }).click();
    await page.getByRole("link", { name: "Documentos" }).click();
    await asks();
    accept();
    const existing = page.getByRole("link", { name: "Ver empresa cadastrada" });
    await expect.element(existing).toBeInTheDocument();
    await stay();
    expect(address(screen).pathname).toBe("/app/equipe/companies");
    // What was typed was answered by the existing company; a field changed after that was not.
    expect(closingAsks()).toBe(false);
    const name = page.getByLabelText("Nome da empresa");
    await name.fill("Outro nome");
    expect(closingAsks()).toBe(true);
    await name.fill("Jatobá Software Ltda");
    await existing.click();
    await expect.poll(() => address(screen).pathname).toBe("/app/equipe/companies/c2");
    await expect.element(question).not.toBeInTheDocument();
  });

  it.each([
    ["", "/app/equipe/companies"],
    [" com barra final no endereço", "/app/equipe/companies/"],
  ])(
    "trocar de ambiente%s mantém o cadastro aberto, sem perguntar, e protegido",
    async (_, path) => {
      const convex = server();
      convex.handle(api.companies.create, () => ({ companyId: "c9", reused: false }));
      await using screen = await render(<Console />, { ...at(convex), path });
      await openForm();
      await fillValid();
      await page.getByRole("radio", { name: "Produção" }).click();
      await expect.element(question).not.toBeInTheDocument();
      await expect.element(page.getByRole("button", { name: "Entendi" })).toBeVisible();
      vi.setSystemTime(Date.now() + 500);
      await page.getByRole("button", { name: "Entendi" }).click();
      await expect.element(cnpj).toHaveValue("11.222.333/0001-81");
      expect(closingAsks()).toBe(true);
      await page.getByRole("button", { name: "Salvar empresa" }).click();
      await expect.poll(() => address(screen).pathname).toBe("/app/equipe/companies/c9");
    },
  );
});
