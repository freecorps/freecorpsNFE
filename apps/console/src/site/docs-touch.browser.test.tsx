import { afterEach, expect, it } from "vite-plus/test";
import { cdp, page } from "vite-plus/test/browser";
// Só os tipos: o provider Playwright dá `send` à sessão CDP do `cdp()`.
import type {} from "vite-plus/test/browser-playwright";
import css from "../../../docs/app/app.css?raw";
import { render } from "../../test/render";

// O CSS da documentação (apps/docs), aqui porque os testes de navegador rodam no projeto do
// console. As folhas do Tailwind e do Fumadocs não entram: `utilities` repete só as classes que
// dão aos controles deles o tamanho de mouse, numa camada, como no site.
const sheet = css.replace(/^@import .*$/gm, "");
const utilities = `@layer utilities {
  .flex { display: flex; } .h-9 { height: 36px; } .h-7 { height: 28px; } .items-center { align-items: center; }
  .flex-1 { flex: 1; } .shrink-0 { flex-shrink: 0; }
}`;
const [width, height] = [innerWidth, innerHeight];
const touch = (enabled: boolean) => cdp().send("Emulation.setTouchEmulationEnabled", { enabled });
// A página do Chromium é a mesma para os outros arquivos da suíte.
afterEach(async () => {
  await touch(false);
  await page.viewport(width, height);
});

const typescript = (
  <button type="button" className="h-7 shrink-0">
    TypeScript
  </button>
);
const controls = (
  <>
    <style>{utilities}</style>
    <style>{sheet}</style>
    <main id="conteudo" className="prose">
      <select className="api-example-select" aria-label="Linguagem">
        <option>curl</option>
      </select>
      <div className="flex h-9 items-center pe-1">
        <label className="flex h-7 flex-1 items-center">
          <input aria-label="Filtrar propriedades" />
        </label>
        {typescript}
      </div>
      <div className="flex h-9 items-center pe-1">
        <span>Resposta</span>
        {typescript}
      </div>
      <ul className="downloads">
        <li>
          <a href="#exemplo">exemplo.sh</a>
        </li>
      </ul>
      <details>
        <summary>Alternativa em Bash</summary>
      </details>
    </main>
  </>
);
const names = {
  linguagem: ".api-example-select",
  filtro: "label",
  "TypeScript ao lado do filtro": "label + button",
  "TypeScript sem filtro": "span + button",
  download: ".downloads a",
  "alternativa recolhida": "summary",
};
const heights = () =>
  Object.fromEntries(
    Object.entries(names).map(([name, selector]) => [
      name,
      document.querySelector<HTMLElement>(`#conteudo ${selector}`)!.offsetHeight,
    ]),
  );

it("no toque, os controles da documentação medem pelo menos 44 px", async () => {
  await touch(true);
  await using _screen = await render(controls);
  expect(Object.entries(heights()).filter(([, value]) => value < 44)).toEqual([]);
});

it("com mouse, eles mantêm o tamanho compacto", async () => {
  await using _screen = await render(controls);
  expect(heights()).toMatchObject({
    linguagem: 28,
    filtro: 28,
    "TypeScript ao lado do filtro": 28,
    "TypeScript sem filtro": 28,
    download: 36,
  });
});

it("em 200 px, o filtro encolhe e o botão TypeScript cabe na linha", async () => {
  await page.viewport(200, 600);
  await using _screen = await render(controls);
  const button = document.querySelector("#conteudo label + button")!;
  const right = (element: Element) => element.getBoundingClientRect().right;
  expect(right(button)).toBeLessThanOrEqual(right(button.parentElement!));
});
