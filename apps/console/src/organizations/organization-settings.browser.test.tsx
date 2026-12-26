import { expect, it, vi } from "vite-plus/test";
import { page as browser, userEvent } from "vite-plus/test/browser";
import { ConvexError } from "convex/values";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render } from "../../test/render";
import { FocusKeeper } from "../lib/focus-keeper";
import { OrganizationScopeProvider } from "./organization-scope";
import { OrganizationSettingsRoute } from "./organization-settings";
import type { Organization } from "./organizations";

// A troca de papel em Membros (#1027), no Chromium: a versão nova do membro remonta a linha, e o
// navegador de verdade tira o foco do controle que saiu.

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useParams: () => ({ organizationSlug: "equipe", section: "members" }),
}));

const org: Organization = {
  id: "org" as Organization["id"],
  name: "Equipe Ipê",
  slug: "equipe",
  role: "owner",
  membershipId: "m1" as Organization["membershipId"],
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
const page = <T,>(rows: T[]) => ({ page: rows, isDone: true, continueCursor: "" });
/** Two members with the same name: only the e-mail tells their rows apart. */
const members = (role: string, version: number) =>
  page([
    { id: "m1", name: "Ana Dona", email: "ana@exemplo.invalid", role: "owner", version: 1 },
    { id: "m2", name: "Bia Souza", email: "bia@exemplo.invalid", role, version },
    { id: "m3", name: "Bia Souza", email: "souza@exemplo.invalid", role: "viewer", version: 1 },
  ]);
function server() {
  const convex = new FakeConvex();
  convex.answer(api.organizations.members, members("operator", 1));
  convex.answer(api.invitations.list, page([]));
  convex.answer(api.companies.list, page([]));
  convex.answer(api.account.capabilities, { invitationEmail: true });
  return convex;
}
const membersPage = (
  <OrganizationScopeProvider value={{ org, contextKey: "k" }}>
    <OrganizationSettingsRoute />
    <FocusKeeper />
  </OrganizationScopeProvider>
);
const saved = "Papel atualizado: Bia Souza, bia@exemplo.invalid, agora Administrador.";

it("trocar o papel anuncia o resultado e devolve o foco à linha, só depois da resposta", async () => {
  const convex = server();
  let respond = () => {};
  convex.handle(
    api.organizations.changeRole,
    () =>
      new Promise((resolve) => {
        respond = () => resolve(null);
      }),
  );
  await using screen = await render(membersPage, { convex });
  const role = screen.getByLabelText("Papel de Bia Souza, bia@exemplo.invalid");
  await role.selectOptions("admin");
  const save = screen.getByRole("button", {
    name: "Salvar papel de Bia Souza, bia@exemplo.invalid",
  });
  (save.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(role).toBeDisabled();
  expect(screen.container.textContent).not.toContain("Papel atualizado");
  // The server's transition brings the new version of the row together with the answer.
  convex.answer(api.organizations.members, members("admin", 2));
  respond();
  await expect.element(screen.getByText(saved)).toHaveAttribute("role", "status");
  await expect.element(role).toHaveFocus();
  await expect.element(role).toHaveValue("admin");
});

it("sem login recente, promover e convidar um gestor pedem a senha da conta (#1045)", async () => {
  const convex = server();
  const refuse = () => Promise.reject(new ConvexError({ code: "RECENT_LOGIN_REQUIRED" }));
  convex.handle(api.organizations.changeRole, refuse);
  convex.handle(api.invitations.send, refuse);
  await using screen = await render(membersPage, { convex });
  const password = browser.getByLabelText("Senha da conta");
  await screen.getByLabelText("Papel de Bia Souza, bia@exemplo.invalid").selectOptions("admin");
  await screen
    .getByRole("button", { name: "Salvar papel de Bia Souza, bia@exemplo.invalid" })
    .click();
  await expect.element(password).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect
    .element(screen.getByText("Confirme a senha da sua conta para concluir esta ação."))
    .toBeVisible();
  await screen.getByLabelText("E-mail da pessoa").fill("ana@exemplo.invalid");
  await screen.getByLabelText("Papel no convite").selectOptions("admin");
  await screen.getByRole("button", { name: "Enviar convite" }).click();
  await expect.element(password).toBeVisible();
});

it("o limite diário do destinatário aparece no campo do e-mail, sem anunciar envio (#1267)", async () => {
  const convex = server();
  convex.handle(api.invitations.send, () =>
    Promise.reject(new ConvexError({ code: "INVITATION_DAILY_LIMIT" })),
  );
  await using screen = await render(membersPage, { convex });
  const email = screen.getByLabelText("E-mail da pessoa");
  await email.fill("caio@exemplo.invalid");
  await screen.getByRole("button", { name: "Enviar convite" }).click();
  await expect
    .element(email)
    .toHaveAccessibleDescription(/Este e-mail atingiu o limite diário de convites/);
  await expect.element(email).toHaveFocus();
  await expect.element(email).toHaveValue("caio@exemplo.invalid");
  expect(screen.container.textContent).not.toContain("Convite enviado");
});

it("a recusa não anuncia sucesso e mantém o foco no botão", async () => {
  const convex = server();
  convex.handle(api.organizations.changeRole, () => Promise.reject(new Error("rede")));
  await using screen = await render(membersPage, { convex });
  await screen.getByLabelText("Papel de Bia Souza, bia@exemplo.invalid").selectOptions("admin");
  const save = screen.getByRole("button", {
    name: "Salvar papel de Bia Souza, bia@exemplo.invalid",
  });
  (save.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(save).toHaveFocus();
  expect(screen.container.textContent).not.toContain("Papel atualizado");
});

it("a recusa de uma linha não tira o foco devido à outra, salva ao mesmo tempo", async () => {
  const convex = server();
  const answers = new Map<unknown, { accept: () => void; refuse: () => void }>();
  convex.handle(
    api.organizations.changeRole,
    ({ membershipId }) =>
      new Promise((resolve, reject) => {
        answers.set(membershipId, {
          accept: () => resolve(null),
          refuse: () => reject(new Error("rede")),
        });
      }),
  );
  await using screen = await render(membersPage, { convex });
  for (const email of ["bia@exemplo.invalid", "souza@exemplo.invalid"]) {
    await screen.getByLabelText(`Papel de Bia Souza, ${email}`).selectOptions("developer");
    const save = screen.getByRole("button", { name: `Salvar papel de Bia Souza, ${email}` });
    (save.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
  }
  await expect.poll(() => answers.size).toBe(2);
  answers.get("m2")?.refuse();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  const saved = members("operator", 1);
  convex.answer(
    api.organizations.members,
    page(
      saved.page.map((member) =>
        member.id === "m3" ? { ...member, role: "developer", version: 2 } : member,
      ),
    ),
  );
  answers.get("m3")?.accept();
  await expect
    .element(screen.getByLabelText("Papel de Bia Souza, souza@exemplo.invalid"))
    .toHaveFocus();
});

it("sem mais páginas, o rodapé das listas não ocupa espaço nem desenha borda", async () => {
  await using screen = await render(membersPage, { convex: server() });
  await expect.element(screen.getByLabelText(/^Papel de Bia Souza, bia/)).toBeVisible();
  const footers = [...screen.container.querySelectorAll<HTMLElement>(".gestao-footer")];
  expect(footers.map((footer) => footer.offsetHeight)).toEqual([0, 0]);
});

it("convite sem vaga: o gestor lê que nada foi enviado e onde resolver, com o e-mail no campo", async () => {
  const convex = server();
  convex.handle(api.invitations.send, () => {
    throw new ConvexError({ code: "QUOTA_EXCEEDED" });
  });
  await using screen = await render(membersPage, { convex });
  const email = screen.getByLabelText("E-mail da pessoa");
  await email.fill("nova@exemplo.invalid");
  await screen.getByRole("button", { name: "Enviar convite" }).click();
  const alert = screen.getByRole("alert");
  await expect.element(alert.getByText(/limite de membros do plano/)).toBeVisible();
  await expect.element(alert.getByText(/o convite não foi enviado/)).toBeVisible();
  await expect.element(alert.getByText(/Uso e plano/)).toBeVisible();
  expect(alert.element().textContent).not.toContain("documentos");
  await expect.element(email).toHaveValue("nova@exemplo.invalid");
});

it.each(["PLAN_REQUIRED", "PLAN_INACTIVE"])(
  "%s no envio: o gestor lê que o convite não saiu antes da orientação do plano",
  async (code) => {
    const convex = server();
    convex.handle(api.invitations.send, () => {
      throw new ConvexError({ code });
    });
    await using screen = await render(membersPage, { convex });
    await screen.getByLabelText("E-mail da pessoa").fill("nova@exemplo.invalid");
    await screen.getByRole("button", { name: "Enviar convite" }).click();
    await expect
      .element(screen.getByRole("alert").getByText(/^O convite não foi enviado\. .*Uso e plano/))
      .toBeVisible();
  },
);
