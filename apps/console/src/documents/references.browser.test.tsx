import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render, type Rendered } from "../../test/render";
import { References } from "./references";

// The consultation in the URL (#1140), with the real router: what a link, a reload, back and
// forward open, and what each control writes in the address.

const org = {
  id: "org",
  slug: "equipe",
  name: "Equipe Ipê",
  role: "owner",
  capabilities: { manageOrganization: true },
} as unknown as Parameters<typeof References>[0]["org"];
const path = "/app/equipe/references";

beforeEach(() => localStorage.setItem("fnfe:console-company:org", "c1"));
afterEach(() => localStorage.clear());

/** Every table answers one CST row, and a second page. */
function server() {
  const convex = new FakeConvex();
  convex.answer(api.deployment.current, { environment: "sandbox" });
  convex.answer(api.consoleCompany.context, {
    id: "c1",
    name: "Empresa Fictícia",
    cnpj: "11222333000181",
    kind: "declared",
    canRead: true,
  });
  convex.answer(api.companies.list, { page: [], isDone: true, continueCursor: "" });
  convex.answer(api.references.search, {
    manifest: {
      source: "Fonte de teste",
      sourceUrl: "https://exemplo.invalid/tabela",
      sourceVersion: "1",
      version: "v1",
      retrievedAt: "2026-12-01T00:00:00Z",
      coverage: "intervals",
    },
    date: "2026-10-05",
    page: [
      {
        code: "200",
        description: "Linha de teste",
        state: null,
        validFrom: null,
        validTo: null,
        status: "valid",
        details: { kind: "cst-ibs-cbs" },
      },
    ],
    nextCursor: "cursor-2",
  });
  return convex;
}
const screenOf = <References org={org} contextKey="k" />;
/** The console opened at the address, with the search given. */
const at = (search: string) => ({ convex: server(), path: path + search });

/** The distinct consultations asked to the server, in order, without the scope. */
function asked({ convex }: Rendered) {
  const all = convex.subscriptions
    .filter(({ name }) => name === "references:search")
    .map(({ args }) => {
      const { organizationId: _o, companyId: _c, contextKey: _k, limit: _l, ...rest } = args;
      return JSON.stringify(rest);
    });
  return all
    .filter((args, index) => args !== all[index - 1])
    .map((args) => JSON.parse(args) as unknown);
}
const address = ({ router }: Rendered) => router.state.location.search as Record<string, unknown>;
const table = page.getByLabelText("Tabela", { exact: true });
const mode = page.getByLabelText("Tipo de pesquisa");
const text = page.getByLabelText("Código ou descrição");
const date = page.getByLabelText("Data de referência");
const send = page.getByRole("button", { name: "Pesquisar" });

it("o link abre direto na consulta, nos campos e no servidor", async () => {
  await using screen = await render(
    screenOf,
    at("?table=cfop&q=%225102%22&mode=exact&date=2026-10-05"),
  );
  await expect.element(table).toHaveValue("cfop");
  await expect.element(mode).toHaveValue("exact");
  await expect.element(text).toHaveValue("5102");
  await expect.element(date).toHaveValue("2026-10-05");
  expect(asked(screen)).toEqual([{ dataset: "cfop", date: "2026-10-05", code: "5102" }]);
});

it.each([
  ["tabela inexistente", "?table=cest&q=cafe&date=2026-10-05", { dataset: "municipalities" }],
  ["tabela com nome de Object", "?table=toString&q=cafe&date=2026-10-05", {}],
  ["modo desconhecido", "?table=ncm&q=cafe&mode=fuzzy&date=2026-10-05", { dataset: "ncm" }],
  [
    "código que a tabela não aceita",
    "?table=ncm&q=cafe&mode=exact&date=2026-10-05",
    { dataset: "ncm" },
  ],
  ["cursor alheio", "?table=ncm&q=cafe&date=2026-10-05&cursor=vencido", { dataset: "ncm" }],
  [
    "busca longa demais",
    `?table=ncm&q=${"a".repeat(101)}&date=2026-10-05`,
    { dataset: "ncm", q: "" },
  ],
])("parâmetro inválido (%s) cai no padrão, sem erro", async (_name, search, expected) => {
  await using screen = await render(screenOf, at(search));
  await expect.element(page.getByText("Linha de teste")).toBeVisible();
  expect(asked(screen)).toEqual([
    { dataset: "municipalities", date: "2026-10-05", q: "cafe", ...expected },
  ]);
});

it("um dia que não existe abre o dia de hoje", async () => {
  await using screen = await render(screenOf, at("?table=ncm&date=2026-02-30"));
  await expect.element(date).not.toHaveValue("");
  const today = (date.element() as HTMLInputElement).value;
  expect(asked(screen)).toEqual([{ dataset: "ncm", date: today, q: "" }]);
});

it("digitar não navega nem consulta; pesquisar faz uma entrada e mantém o foco", async () => {
  await using screen = await render(screenOf, at("?table=ncm&date=2026-10-05"));
  await expect.element(page.getByText("Linha de teste")).toBeVisible();
  const entries = screen.router.history.length;
  await userEvent.type(text, "café");
  expect(screen.router.history.length).toBe(entries);
  expect(asked(screen)).toHaveLength(1);
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => address(screen)).toEqual({ table: "ncm", q: "café", date: "2026-10-05" });
  expect(screen.router.history.length).toBe(entries + 1);
  await expect.element(text).toHaveFocus();
  expect(asked(screen)).toEqual([
    { dataset: "ncm", date: "2026-10-05", q: "" },
    { dataset: "ncm", date: "2026-10-05", q: "café" },
  ]);
});

it("trocar a tabela deixa o texto e o código exato, guarda a data e o foco", async () => {
  await using screen = await render(
    screenOf,
    at("?table=cfop&q=%225102%22&mode=exact&date=2026-10-05"),
  );
  (table.element() as HTMLElement).focus();
  await userEvent.selectOptions(table, "ncm");
  await expect.poll(() => address(screen)).toEqual({ table: "ncm", date: "2026-10-05" });
  await expect.element(text).toHaveValue("");
  await expect.element(mode).toHaveValue("prefix");
  await expect.element(date).toHaveValue("2026-10-05");
  await expect.element(table).toHaveFocus();
});

it("o que se digita e envia antes de o endereço chegar vale para a tabela nova", async () => {
  await using screen = await render(screenOf, at("?table=ncm&q=cafe&date=2026-10-05"));
  await expect.element(page.getByText("Linha de teste")).toBeVisible();
  // In one task: the router only delivers the address of the new table after it.
  const select = table.element() as HTMLSelectElement;
  const input = text.element() as HTMLInputElement;
  select.value = "cfop";
  select.dispatchEvent(new Event("change", { bubbles: true }));
  input.value = "5102";
  input.form!.requestSubmit();
  await expect
    .poll(() => address(screen))
    .toEqual({ table: "cfop", q: "5102", date: "2026-10-05" });
  await expect.element(table).toHaveValue("cfop");
  await expect.element(text).toHaveValue("5102");
});

it("tentar novamente refaz a consulta que falhou e deixa o foco no lugar", async () => {
  const options = at("?table=ncm&q=cafe&date=2026-10-05");
  const { convex } = options;
  convex.answer(api.references.search, new Error("falhou"));
  await using _screen = await render(screenOf, options);
  const retry = page.getByRole("button", { name: "Tentar novamente" });
  await expect.element(retry).toBeVisible();
  convex.answer(api.references.search, undefined);
  (retry.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(retry).not.toBeInTheDocument();
  await expect.poll(() => document.activeElement?.tagName).toMatch(/^H[1-4]$/);
});

it("voltar e avançar refazem a consulta e os campos, na primeira página", async () => {
  await using screen = await render(screenOf, at("?table=ncm&q=cafe&date=2026-10-05"));
  await page.getByRole("button", { name: "Próxima página" }).click();
  await expect.element(page.getByRole("button", { name: "Voltar ao início" })).toBeVisible();
  // The page stays out of the address: the cursor belongs to a version of the table.
  expect(address(screen)).toEqual({ table: "ncm", q: "cafe", date: "2026-10-05" });
  await userEvent.selectOptions(table, "cst-ibs-cbs");
  await page.getByRole("button", { name: "Ver classificações (cClassTrib)" }).click();
  await expect.element(table).toHaveValue("cclasstrib");
  await expect.element(text).toHaveValue("200");
  screen.router.history.go(-2);
  await expect.element(table).toHaveValue("ncm");
  await expect.element(text).toHaveValue("cafe");
  screen.router.history.go(2);
  await expect.element(table).toHaveValue("cclasstrib");
  await expect.element(text).toHaveValue("200");
  const day = { date: "2026-10-05" };
  await expect
    .poll(() => asked(screen))
    .toEqual([
      { ...day, dataset: "ncm", q: "cafe" },
      { ...day, dataset: "ncm", q: "cafe", cursor: "cursor-2" },
      { ...day, dataset: "cst-ibs-cbs", q: "" },
      { ...day, dataset: "cclasstrib", q: "200" },
      { ...day, dataset: "ncm", q: "cafe" },
      { ...day, dataset: "cclasstrib", q: "200" },
    ]);
});

it("pesquisar de novo a mesma consulta volta à primeira página, sem outra entrada", async () => {
  await using screen = await render(screenOf, at("?table=ncm&q=cafe&date=2026-10-05"));
  const entries = screen.router.history.length;
  await page.getByRole("button", { name: "Próxima página" }).click();
  await expect.element(page.getByRole("button", { name: "Voltar ao início" })).toBeVisible();
  await send.click();
  await expect
    .element(page.getByRole("button", { name: "Voltar ao início" }))
    .not.toBeInTheDocument();
  expect(screen.router.history.length).toBe(entries);
});

it("código exato incompleto é apontado no campo, sem navegar nem consultar", async () => {
  await using screen = await render(screenOf, at("?table=ncm&date=2026-10-05"));
  await userEvent.selectOptions(mode, "exact");
  await text.fill("5102");
  await send.click();
  await expect.element(text).toHaveFocus();
  await expect
    .element(text)
    .toHaveAccessibleDescription(
      expect.stringContaining("Informe os 8 dígitos do código, sem pontuação."),
    );
  expect(address(screen)).toEqual({ table: "ncm", date: "2026-10-05" });
  expect(asked(screen)).toHaveLength(1);
  // As a prefix the same text is fine: the error leaves with the mode.
  await userEvent.selectOptions(mode, "prefix");
  await expect.element(text).not.toHaveAttribute("aria-invalid");
  await expect.element(text).toHaveValue("5102");
});
