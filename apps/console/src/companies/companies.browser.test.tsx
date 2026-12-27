import { StrictMode } from "react";
import { ConvexError } from "convex/values";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useRouterState } from "@tanstack/react-router";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render } from "../../test/render";
import { ScreenAnnouncer } from "../lib/screen";
import type { Organization } from "../organizations/organizations";
import { Companies } from "./companies";

// Excluir empresa (#1363) no Chromium: o erro no campo, o foco e o aviso na lista.

const org = {
  id: "org",
  slug: "equipe",
  role: "owner",
  membershipId: "m1",
  membershipVersion: 1,
  capabilities: { manageOrganization: true, operateDocuments: true },
} as unknown as Organization;
const company = {
  id: "c1",
  name: "Oficina Sintética",
  cnpj: "11222333000181",
  kind: "declared",
  version: 3,
  accessVersion: 1,
  registryStatus: "not-consulted",
  fiscalAccess: "not-configured",
  fieldSources: { name: "manual", address: "manual" },
  address: {
    street: "Rua A",
    number: "1",
    complement: "",
    district: "Centro",
    city: "Campinas",
    state: "SP",
    postalCode: "13010000",
  },
  capabilities: { read: true, manage: true, operateDocuments: true },
};
const list = (rows: unknown[]) => ({ page: rows, isDone: true, continueCursor: "" });

function server() {
  const convex = new FakeConvex();
  convex.answer(api.companies.get, company);
  convex.answer(api.companies.deletion, { allowed: true });
  convex.answer(api.companies.list, list([company]));
  convex.answer(api.companies.list, list([]), { archived: true });
  convex.answer(api.certificates.list, list([]));
  convex.answer(api.nfseProfiles.get, null);
  return convex;
}
/** A lista ou a empresa, pelo endereço, como as rotas do console, com o foco da troca de tela. */
function Screen() {
  const path = useRouterState({ select: (state) => state.location.pathname });
  return (
    <main id="main">
      <ScreenAnnouncer />
      <Companies org={org} contextKey="k" companyId={path.split("/companies/")[1]} />
    </main>
  );
}
const ui = (
  <StrictMode>
    <Screen />
  </StrictMode>
);
const open = { path: "/app/equipe/companies/c1", browserHistory: true };
const confirmation = page.getByLabelText(/^Para confirmar/);
const submit = page.getByRole("button", { name: "Excluir empresa" });
const expand = () => page.getByText("Excluir empresa").first().click();
const done = page.getByText("Empresa Oficina Sintética excluída.");

it("sem o CNPJ, o erro fica no campo, com o foco, e nada vai ao servidor", async () => {
  const convex = server();
  await using _screen = await render(ui, { ...open, convex });
  await expand();
  await submit.click();
  await expect.element(confirmation).toHaveFocus();
  await expect.element(confirmation).toBeInvalid();
  await expect
    .element(confirmation)
    .toHaveAccessibleDescription(/Digite o CNPJ da empresa para confirmar\./);
  expect(convex.calls.filter((call) => call.kind === "mutation")).toEqual([]);
});

it("o CNPJ que o servidor recusa é erro do campo, e a empresa continua aberta", async () => {
  const convex = server();
  convex.handle(api.companies.remove, () => {
    throw new ConvexError({ code: "CONFIRMATION_MISMATCH" });
  });
  await using _screen = await render(ui, { ...open, convex });
  await expand();
  await confirmation.fill("00000000000191");
  await userEvent.keyboard("{Enter}");
  await expect.element(confirmation).toHaveFocus();
  await expect.element(confirmation).toBeInvalid();
  await expect.element(confirmation).toHaveValue("00000000000191");
  await expect.element(submit).toBeEnabled();
  await expect.element(done).not.toBeInTheDocument();
});

it("só depois de o servidor confirmar, a lista diz que excluiu, com o foco, e uma vez só", async () => {
  const convex = server();
  let confirm = () => {};
  const answer = new Promise<void>((resolve) => (confirm = resolve));
  convex.handle(api.companies.remove, () => answer);
  {
    await using screen = await render(ui, { ...open, convex });
    await expand();
    await confirmation.fill(company.cnpj);
    await userEvent.keyboard("{Enter}");
    // A assinatura perde a empresa antes de a mutation responder: ela sai, não fica "indisponível".
    convex.answer(api.companies.get, null);
    convex.answer(api.companies.list, list([]));
    await expect.element(submit).not.toBeInTheDocument();
    await expect.element(page.getByText("Empresa indisponível")).not.toBeInTheDocument();
    await expect.element(done).not.toBeInTheDocument();
    confirm();
    await expect.element(done).toBeVisible();
    expect(screen.router.state.location.pathname).toBe("/app/equipe/companies");
    await expect.poll(() => document.activeElement?.textContent).toContain("excluída");
  }
  // Abrir a lista de novo não repete o aviso.
  await using _screen = await render(ui, { ...open, path: "/app/equipe/companies", convex });
  await expect.element(page.getByRole("heading", { name: "Empresas", level: 1 })).toBeVisible();
  await expect.element(done).not.toBeInTheDocument();
});

it.each([
  { where: "outra empresa", path: "/app/equipe/companies/c2", told: false },
  { where: "a lista", path: "/app/equipe/companies", told: true },
])("quem foi para $where durante a exclusão fica lá", async ({ path, told }) => {
  const convex = server();
  let confirm = () => {};
  const answer = new Promise<void>((resolve) => (confirm = resolve));
  convex.handle(api.companies.remove, () => answer);
  await using screen = await render(ui, { ...open, convex });
  await expand();
  await confirmation.fill(company.cnpj);
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => convex.calls.some((call) => call.name === "companies:remove")).toBe(true);
  await screen.router.navigate({ href: path });
  const navigate = vi.spyOn(screen.router, "navigate");
  confirm();
  await answer;
  if (told) await expect.element(done).toBeVisible();
  // Dois quadros: a tela teve tempo de navegar, se fosse navegar.
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  expect(navigate).not.toHaveBeenCalled();
  expect(screen.router.state.location.pathname).toBe(path);
  expect(done.query() !== null).toBe(told);
});

it("o histórico diz quem fez e quem foi afetado (#1362)", async () => {
  const convex = server();
  const ana = { kind: "member", id: "m1", name: "Ana Dona", email: "ana@exemplo.invalid" };
  convex.answer(
    api.companies.activity,
    list([
      {
        id: "e1",
        action: "company.granted",
        actor: ana,
        affected: { kind: "member", id: "m2", name: "Bia Souza", email: null },
        createdAt: 1,
      },
      { id: "e2", action: "company.created", actor: ana, affected: null, createdAt: 0 },
    ]),
  );
  await using screen = await render(<Companies org={org} contextKey="k" companyId="c1" />, {
    path: "/app/equipe/companies/c1?aba=historico",
    convex,
  });
  await expect
    .element(
      screen.getByText(
        "Pessoa: Bia Souza (saiu da organização) · Autor: Ana Dona (ana@exemplo.invalid)",
      ),
    )
    .toBeVisible();
  await expect
    .element(screen.getByText("Autor: Ana Dona (ana@exemplo.invalid)", { exact: true }))
    .toBeVisible();
});
