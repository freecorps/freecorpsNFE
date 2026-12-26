// O alvo de toque sai do layout: depende da media query, da cascata e do conteúdo, que só o
// navegador calcula. Três correções repetidas (#722, #1139, #1198) deixaram controles de fora.
import { afterEach, expect, it } from "vite-plus/test";
import { cdp, page } from "vite-plus/test/browser";
// Só os tipos: o provider Playwright dá `send` à sessão CDP do `cdp()`.
import type {} from "vite-plus/test/browser-playwright";
import { render } from "../../test/render";
import { Combobox } from "./combobox";
import { CommandPalette } from "./command-palette";
import { DataTable } from "./data-table";
import { Checkbox } from "./form";

const touch = (enabled: boolean) => cdp().send("Emulation.setTouchEmulationEnabled", { enabled });
// A página do Chromium é a mesma para os outros arquivos da suíte.
afterEach(() => touch(false));

const noop = () => undefined;
const controls = (
  <>
    <Combobox
      id="empresa"
      options={[]}
      selectedLabel="Empresa Sintética de Nome Comprido Ltda"
      query=""
      onQueryChange={noop}
      onSelect={noop}
      listLabel="Empresas"
      toggleLabel="Mostrar empresas"
    />
    <Checkbox label="Ler documentos" />
    <DataTable
      caption="Projetos"
      columns={[
        {
          key: "name",
          header: "Projeto",
          primary: true,
          cell: () => (
            <a className="ui-link" href="#projeto">
              Projeto sintético
            </a>
          ),
        },
      ]}
      rows={["projeto"]}
      rowKey={(row) => row}
    />
    <a className="ui-link ui-link--action" href="#certificado">
      Ver certificado
    </a>
    <details className="gestao-details gestao-details--plain">
      <summary>Ver cotas e capacidade</summary>
    </details>
    <ul className="reference-rows">
      <li>
        <details>
          <summary>Outros dados</summary>
        </details>
      </li>
    </ul>
    <label className="signup-cycle__option">
      <input type="radio" name="ciclo" /> Mensal
    </label>
    <CommandPalette
      open
      onClose={noop}
      commands={[{ id: "inicio", label: "Início", group: "Navegação", run: noop }]}
    />
  </>
);
// O tamanho do layout, sem o `scale` da entrada da paleta.
const box = (selector: string) => {
  const { offsetWidth: width, offsetHeight: height } =
    document.querySelector<HTMLElement>(selector)!;
  return { width, height };
};
const heights = () => ({
  "opção da paleta": box(".ui-palette__option").height,
  "caixa de seleção": box(".ui-checkbox").height,
  "link na tabela": box(".ui-table .ui-link").height,
  "link avulso": box(".ui-link--action").height,
  "cotas do plano": box(".gestao-details--plain > summary").height,
  "dados da referência": box(".reference-rows summary").height,
  "ciclo do plano": box(".signup-cycle__option").height,
});

it("no toque, os controles medem pelo menos 44 px e o texto do campo não passa sob a seta", async () => {
  await touch(true);
  expect(matchMedia("(pointer: coarse)").matches).toBe(true);
  await using _screen = await render(controls);
  await expect.element(page.getByRole("option", { name: "Início" })).toBeVisible();
  const small = Object.entries(heights()).filter(([, height]) => height < 44);
  expect(small).toEqual([]);
  const toggle = box(".ui-combobox__toggle");
  expect(toggle.width).toBe(44);
  expect(toggle.height).toBeGreaterThanOrEqual(44);
  const field = document.querySelector<HTMLInputElement>(".ui-combobox__input")!;
  expect(parseFloat(getComputedStyle(field).paddingRight)).toBeGreaterThanOrEqual(toggle.width);
});

it("com mouse, a paleta e a seta mantêm o tamanho compacto", async () => {
  await using _screen = await render(controls);
  await expect.element(page.getByRole("option", { name: "Início" })).toBeVisible();
  expect(matchMedia("(pointer: coarse)").matches).toBe(false);
  expect(heights()["opção da paleta"]).toBe(40);
  expect(box(".ui-combobox__toggle").width).toBe(36);
  for (const name of [
    "caixa de seleção",
    "cotas do plano",
    "dados da referência",
    "ciclo do plano",
  ] as const)
    expect(heights()[name], name).toBeLessThan(44);
});
