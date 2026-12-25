import { afterEach, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { exampleXml, XmlViewer } from "../../../docs/app/components/xml-viewer.tsx";
import demoXml from "../../public/examples/nfe-demonstracao.xml?raw";
import { render } from "../../test/render";

// O visualizador dos guias (apps/docs), aqui porque os testes de navegador rodam no projeto do
// console: fechar a nota remove o botão focado, e o foco volta ao seletor de arquivo (#1265).
afterEach(() => vi.unstubAllGlobals());

const note = { name: /^NF-e \d/ };

it("devolve o foco ao seletor ao fechar pelo teclado a nota do próprio arquivo", async () => {
  await using screen = await render(<XmlViewer />);
  const picker = screen.getByLabelText("Escolher arquivo XML");
  await picker.upload(new File([demoXml], "nota.xml", { type: "application/xml" }));
  await expect.element(screen.getByRole("heading", note)).toHaveFocus();
  await userEvent.keyboard("{Tab}");
  await expect.element(screen.getByRole("button", { name: "Fechar esta nota" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByRole("heading", note)).not.toBeInTheDocument();
  await expect.element(picker).toHaveFocus();
});

it("devolve o foco ao seletor ao fechar pelo teclado a nota de exemplo", async () => {
  vi.stubGlobal("fetch", async (url: string) =>
    url === exampleXml ? new Response(demoXml) : new Response(null, { status: 404 }),
  );
  await using screen = await render(<XmlViewer />);
  const example = screen.getByRole("button", { name: "Usar a nota de exemplo" });
  await expect.element(example).toBeEnabled();
  await userEvent.keyboard("{Tab}{Tab}");
  await expect.element(example).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByRole("heading", note)).toHaveFocus();
  await userEvent.keyboard("{Tab}{Enter}");
  await expect.element(screen.getByRole("heading", note)).not.toBeInTheDocument();
  await expect.element(screen.getByLabelText("Escolher arquivo XML")).toHaveFocus();
});
