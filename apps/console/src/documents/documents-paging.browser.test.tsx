import { afterEach, describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render, type Rendered } from "../../test/render";
import { FixedProductEnvironment } from "../lib/product-environment";
import { Documents } from "./documents";

const { innerWidth: width, innerHeight: height } = window;
afterEach(() => page.viewport(width, height));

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
  convex.answer(api.documents.served, false);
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

describe("página da lista no endereço (#1360)", () => {
  const { numérico: numbered } = pagers;
  const summary = `${path}&completeness=summary`;
  /** The server as it is: a page past the last is the last one; the summaries take only cursors. */
  function answered() {
    const convex = server();
    for (const page of [1, 2, 3]) {
      convex.answer(api.documents.list, numbered.answer(page), { page });
      convex.answer(
        api.documents.list,
        pagers["por cursor"].answer(page),
        page === 1
          ? { cursor: null, page: 1, completeness: "summary" }
          : { cursor: `cursor-${page}`, completeness: "summary" },
      );
    }
    convex.answer(api.documents.list, numbered.answer(PAGES), { page: 9 });
    convex.answer(
      api.documents.list,
      { page: [], nextCursor: null, position: { page: 1, total: 0 } },
      { page: 1, status: "authorized" },
    );
    return convex;
  }
  const issuer = (screen: Rendered, page: number) =>
    screen.getByText(`Fornecedor da página ${page}`);
  const search = (screen: Rendered) => screen.router.state.location.search as { page?: number };
  const button = (screen: Rendered, name: string) => screen.getByRole("button", { name });

  it.each([
    ["por posição", path],
    ["por cursor", summary],
  ])("%s: o endereço abre a página, e voltar e avançar a percorrem", async (_name, address) => {
    await using screen = await render(documents, {
      convex: answered(),
      path: `${address}&page=2`,
    });
    await expect.element(issuer(screen, 2)).toBeVisible();
    await button(screen, "Próxima página").click();
    await expect.element(issuer(screen, 3)).toBeVisible();
    expect(search(screen).page).toBe(3);
    screen.router.history.back();
    await expect.element(issuer(screen, 2)).toBeVisible();
    screen.router.history.forward();
    await expect.element(issuer(screen, 3)).toBeVisible();
    await button(screen, "Ir para a página 1").click();
    await expect.element(issuer(screen, 1)).toBeVisible();
    expect(search(screen).page).toBeUndefined();
  });

  it.each([
    ["por posição", path],
    ["por cursor", summary],
  ])(
    "%s: a página que não existe abre a primeira, sem ficar no histórico",
    async (_name, address) => {
      await using screen = await render(documents, {
        convex: answered(),
        path: `${address}&page=9`,
      });
      await expect.element(issuer(screen, 1)).toBeVisible();
      expect(search(screen).page).toBeUndefined();
      expect(screen.router.history.length).toBe(1);
    },
  );

  it("outro filtro começa na primeira", async () => {
    await using screen = await render(documents, { convex: answered(), path: `${path}&page=3` });
    await expect.element(issuer(screen, 3)).toBeVisible();
    await screen.getByLabelText("Situação fiscal").selectOptions("authorized");
    await expect.element(screen.getByText("Nenhum documento encontrado")).toBeVisible();
    expect(search(screen).page).toBeUndefined();
  });

  it("a nota aberta guarda a página, e a volta devolve a lista nela", async () => {
    await using screen = await render(documents, { convex: answered(), path: `${path}&page=2` });
    await button(screen, "NF-e 2").click();
    // Still mounted under the document, only hidden.
    const row = () => screen.container.querySelector("[data-document-row]");
    await expect.poll(() => row()?.checkVisibility()).toBe(false);
    expect(search(screen)).toMatchObject({ document: "document-2", page: 2 });
    // The list's title left with it, and `screen` finds the page by that text.
    screen.container.querySelector<HTMLElement>('nav[aria-label="Voltar"] button')!.click();
    await expect.element(issuer(screen, 2)).toBeVisible();
    expect(search(screen)).toMatchObject({ page: 2 });
  });

  it("por cursor, voltar uma página fica nela mesmo se ela virou a última", async () => {
    await using screen = await render(documents, {
      convex: answered(),
      path: `${summary}&page=2`,
    });
    await expect.element(issuer(screen, 2)).toBeVisible();
    await button(screen, "Próxima página").click();
    await expect.element(issuer(screen, 3)).toBeVisible();
    // The list shrank meanwhile; page 2 is still in the cache of queries.
    screen.convex.answer(
      api.documents.list,
      { ...pagers["por cursor"].answer(2), nextCursor: null },
      { cursor: "cursor-2", completeness: "summary" },
    );
    await button(screen, "Página anterior").click();
    await expect.element(issuer(screen, 2)).toBeVisible();
    expect(search(screen).page).toBe(2);
  });

  it("a página pedida que sumiu leva o foco à primeira", async () => {
    await using screen = await render(documents, { convex: answered(), path });
    await expect.element(issuer(screen, 1)).toBeVisible();
    screen.convex.answer(api.documents.list, numbered.answer(2), { page: 3 });
    await button(screen, "Ir para a página 3").click();
    await expect.poll(() => search(screen).page).toBeUndefined();
    await expect.element(screen.getByText(/^Página 1/)).toHaveFocus();
  });

  it("a troca abandonada pelo voltar do navegador não move o foco ao avançar", async () => {
    const convex = answered();
    convex.answer(api.documents.list, undefined, { page: 2 });
    await using screen = await render(documents, { convex, path });
    await button(screen, "Próxima página").click();
    await expect.poll(() => search(screen).page).toBe(2);
    screen.router.history.back();
    await expect.element(issuer(screen, 1)).toBeVisible();
    convex.answer(api.documents.list, numbered.answer(2), { page: 2 });
    screen.router.history.forward();
    await expect.element(issuer(screen, 2)).toBeVisible();
    expect(document.activeElement).toBe(document.body);
  });

  it("o endereço de uma nota, com aba e página, volta à página sem a aba", async () => {
    await using screen = await render(documents, {
      convex: answered(),
      path: `${path}&page=2&document=document-2&aba=json`,
    });
    screen.container.querySelector<HTMLElement>('nav[aria-label="Voltar"] button')!.click();
    await expect.poll(() => screen.container.textContent).toContain("Fornecedor da página 2");
    expect(search(screen)).toMatchObject({ page: 2 });
    expect(search(screen)).not.toHaveProperty("aba", "json");
  });
});

it("o clique duplo na reconstrução pede uma só e não alcança o botão vizinho (#1361)", async () => {
  // Wide enough for the two actions to share a row, where a narrower button moves the next one.
  await page.viewport(1440, 900);
  const convex = server();
  convex.answer(api.documents.canProcess, true);
  convex.answer(api.documents.canReprocess, true);
  convex.answer(api.contentRead.documentDetailToken, "token");
  convex.handle(api.documentContentNode.documentDetailRead, () => ({
    contractVersion: "documents/1",
    model: "55",
    summary: { ...row(1), projectionState: "pending" },
    payload: {
      kind: "event",
      type: "110111",
      sequence: 1,
      occurredAt: "2026-10-03T09:00:00-03:00",
      description: "Cancelamento",
      author: { kind: "CNPJ", document: "11222333000181" },
    },
    version: { id: "version", source: "imported-xml", sha256: "ab".repeat(32) },
    previousFiscalSituation: null,
    fiscalSituation: null,
  }));
  // The server does not answer: the button is still waiting when the second click lands.
  convex.handle(api.documents.rebuild, () => new Promise(() => {}));
  await using screen = await render(documents, { convex, path: `${path}&document=document-1` });
  await screen.getByRole("button", { name: "Reconstruir a situação pelos originais" }).dblClick();
  const waiting = screen.getByRole("button", { name: "Pedindo a reconstrução da situação…" });
  await expect.element(waiting).toBeDisabled();
  // Opening the document also records its reading; only the actions on it matter here.
  const asked = convex.calls
    .map(({ name }) => name)
    .filter((name) => name.startsWith("documents:"));
  expect(asked).toEqual(["documents:rebuild"]);
});
