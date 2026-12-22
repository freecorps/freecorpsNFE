import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render, type Rendered } from "../../test/render";
import { FixedProductEnvironment } from "../lib/product-environment";
import { Documents } from "./documents";

const org = {
  id: "org",
  slug: "equipe",
  name: "Equipe",
  role: "owner",
  capabilities: { operateDocuments: true, manageOrganization: true },
} as unknown as Parameters<typeof Documents>[0]["org"];

const PAGES = 3;
/** A synthetic row that names its page, so the test can tell when the page arrived. */
const row = (page: number) => ({
  id: `document-${page}`,
  model: "55",
  key: "35261011222333000181550010000000071000000079",
  kind: "invoice",
  importedAt: Date.UTC(2026, 9, 8, 15, 30),
  issuedAt: "2026-10-02T10:00:00-03:00",
  number: String(page),
  issuer: `Fornecedor da página ${page}`,
  total: "150.00",
  completeness: "full-xml",
  source: "imported-xml",
  fiscalStatus: "unknown",
  projectionState: "ready",
  versionId: "version",
  resourceVersion: 1,
  processing: "complete",
});

/** What sets the two pagers apart: how a page is asked for and what the server answers. */
const pagers = {
  numérico: {
    asked: (page: number) => ({ cursor: null, page }),
    answer: (page: number) => ({
      page: [row(page)],
      nextCursor: null,
      position: { page, total: PAGES * 20 },
    }),
  },
  "por cursor": {
    asked: (page: number) =>
      page === 1 ? { cursor: null, page: 1 } : { cursor: `cursor-${page}` },
    answer: (page: number) => ({
      page: [row(page)],
      nextCursor: page < PAGES ? `cursor-${page + 1}` : null,
      position: null,
    }),
  },
};

function server() {
  const convex = new FakeConvex();
  convex.answer(api.deployment.current, { environment: "sandbox" });
  convex.answer(api.captureRelease.status, { state: "none" });
  convex.answer(api.documents.unclassifiedCount, { count: 0, more: false, latestAt: null });
  convex.answer(api.consoleCompany.context, {
    id: "company",
    name: "Empresa de teste",
    cnpj: "00000000000000",
    kind: "declared",
    canRead: true,
    canWrite: true,
    canManage: true,
  });
  convex.answer(api.companies.list, { page: [], isDone: true, continueCursor: "" });
  return convex;
}
const documents = (
  <FixedProductEnvironment environment="sandbox">
    {/* The shell's frame, where "Pular para o conteúdo" leaves the focus. */}
    <main id="main" tabIndex={-1}>
      <Documents org={org} contextKey="test" />
    </main>
  </FixedProductEnvironment>
);
const path = "/app/equipe/documents?company=company";

describe.each(Object.entries(pagers))("foco ao trocar de página, paginador %s", (_, pager) => {
  const arrive = (convex: FakeConvex, page: number) =>
    convex.answer(api.documents.list, pager.answer(page), pager.asked(page));
  function opened() {
    const convex = server();
    arrive(convex, 1);
    return convex;
  }
  const parts = (screen: Rendered) => {
    const pages = screen.getByRole("navigation", { name: "Páginas de documentos" });
    return {
      pages,
      marker: (page: number) => pages.getByText(new RegExp(`^Página ${page}`)),
      next: pages.getByRole("button", { name: "Próxima página" }),
      issuer: (page: number) => screen.getByText(`Fornecedor da página ${page}`),
    };
  };
  /**
   * Another answer for page 2. React runs the effects of the page's arrival before it draws this
   * one, so an assertion that the focus did not move comes after they had their chance.
   */
  async function update(screen: Rendered) {
    screen.convex.answer(
      api.documents.list,
      { ...pager.answer(2), page: [{ ...row(2), issuer: "Fornecedor atualizado" }] },
      pager.asked(2),
    );
    await expect.element(screen.getByText("Fornecedor atualizado")).toBeVisible();
  }

  it("vai à página atual quando a nova chega, e também com ela já em cache", async () => {
    await using screen = await render(documents, { convex: opened(), path });
    const list = parts(screen);
    // The first load leaves the focus alone.
    await expect.element(list.issuer(1)).toBeVisible();
    expect(document.activeElement).toBe(document.body);

    (list.next.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    // The pager leaves with the page while the next one loads.
    await expect.element(list.pages).not.toBeInTheDocument();
    arrive(screen.convex, 2);
    await expect.element(list.issuer(2)).toBeVisible();
    await expect.element(list.marker(2)).toHaveFocus();

    // Page 1 is still in the cache: it shows at once, with no loading in between.
    (list.pages.getByRole("button", { name: "Página anterior" }).element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(list.issuer(1)).toBeVisible();
    await expect.element(list.marker(1)).toHaveFocus();
  });

  it.each([
    ["um campo", "#documents-filter-key"],
    ["o conteúdo, por Pular para o conteúdo", "#main"],
  ])("não tira o foco que a pessoa levou durante a carga para %s", async (_name, target) => {
    await using screen = await render(documents, { convex: opened(), path });
    const list = parts(screen);
    (list.next.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(list.pages).not.toBeInTheDocument();
    const chosen = screen.container.querySelector<HTMLElement>(target)!;
    chosen.focus();
    expect(document.activeElement).toBe(chosen);
    arrive(screen.convex, 2);
    await expect.element(list.issuer(2)).toBeVisible();
    await expect.element(list.marker(2)).toBeVisible();
    await update(screen);
    expect(document.activeElement).toBe(chosen);
  });

  it("outros filtros descartam a troca, mesmo voltando a ela antes de a página chegar", async () => {
    await using screen = await render(documents, { convex: opened(), path });
    const list = parts(screen);
    (list.next.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(list.pages).not.toBeInTheDocument();
    // Another list, still loading when the browser goes back to the one with the pending page.
    screen.convex.answer(api.documents.list, undefined, { status: "authorized" });
    const status = screen.getByLabelText("Situação fiscal");
    screen.router.history.push(`${path}&status=authorized`);
    await expect.element(status).toHaveValue("authorized");
    screen.router.history.back();
    await expect.element(status).toHaveValue("");
    arrive(screen.convex, 2);
    await expect.element(list.marker(2)).toBeVisible();
    await update(screen);
    expect(document.activeElement).toBe(document.body);
  });

  it("uma atualização da lista depois da troca não mexe no foco", async () => {
    await using screen = await render(documents, { convex: opened(), path });
    const list = parts(screen);
    (list.next.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    arrive(screen.convex, 2);
    await expect.element(list.marker(2)).toHaveFocus();
    (document.activeElement as HTMLElement).blur();
    await update(screen);
    expect(document.activeElement).toBe(document.body);
  });
});
