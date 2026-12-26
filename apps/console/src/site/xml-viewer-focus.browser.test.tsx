import { afterEach, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { exampleXml, XmlViewer } from "../../../docs/app/components/xml-viewer.tsx";
import demoXml from "../../public/examples/nfe-demonstracao.xml?raw";
import { render } from "../../test/render";

// O visualizador dos guias (apps/docs), aqui porque os testes de navegador rodam no projeto do
// console: fechar a nota remove o botão focado, e o foco volta ao seletor de arquivo (#1265);
// a leitura que demora ou falha não tira o foco do controle que a pediu (#1297).
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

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

const failure = "Não deu para mostrar esta nota";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: Error) => void;
}
function deferred<T>(): Deferred<T> {
  const parts = {} as Deferred<T>;
  parts.promise = new Promise<T>((resolve, reject) => {
    parts.resolve = resolve;
    parts.reject = reject;
  });
  return parts;
}

/** O XML de exemplo que só responde quando o teste manda; `calls` conta os pedidos. */
function slowExample() {
  const pending: Array<Deferred<Response>> = [];
  const fetched = vi.fn(() => {
    const next = deferred<Response>();
    pending.push(next);
    return next.promise;
  });
  vi.stubGlobal("fetch", fetched);
  return { fetched, last: () => pending.at(-1)! };
}

async function focusExample(screen: Awaited<ReturnType<typeof render>>) {
  const example = screen.getByRole("button", { name: "Usar a nota de exemplo" });
  await expect.element(example).toBeEnabled();
  await userEvent.keyboard("{Tab}{Tab}");
  await expect.element(example).toHaveFocus();
  return example;
}

it.each([
  [
    "por erro HTTP",
    (request: Deferred<Response>) => request.resolve(new Response(null, { status: 503 })),
  ],
  ["por rede", (request: Deferred<Response>) => request.reject(new TypeError("Failed to fetch"))],
])(
  "mantém o foco no botão quando o exemplo demora e falha %s, e tenta de novo um pedido por vez",
  async (_, fail) => {
    const { fetched, last } = slowExample();
    await using screen = await render(<XmlViewer />);
    const example = await focusExample(screen);
    await userEvent.keyboard("{Enter}");
    const live = screen.container.querySelector('[aria-live="polite"]');
    await expect.element(screen.getByText("Lendo o arquivo…")).toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    expect(fetched).toHaveBeenCalledTimes(1);
    fail(last());
    await expect.element(screen.getByText(failure)).toBeInTheDocument();
    await expect.element(example).toHaveFocus();
    // A mesma região, na página desde antes da leitura, é a que o leitor de tela anuncia.
    expect(live?.isConnected).toBe(true);
    expect(live?.textContent).toContain(failure);

    await userEvent.keyboard("{Enter}{Enter}");
    expect(fetched).toHaveBeenCalledTimes(2);
    last().resolve(new Response(demoXml));
    await expect.element(screen.getByRole("heading", note)).toHaveFocus();
  },
);

it("mantém o foco no seletor quando a leitura do próprio arquivo demora e falha", async () => {
  const read = deferred<ArrayBuffer>();
  vi.spyOn(Blob.prototype, "arrayBuffer").mockReturnValue(read.promise);
  await using screen = await render(<XmlViewer />);
  const picker = screen.getByLabelText("Escolher arquivo XML");
  await expect.element(picker).toBeEnabled();
  await userEvent.keyboard("{Tab}");
  await expect.element(picker).toHaveFocus();
  await picker.upload(new File([demoXml], "nota.xml", { type: "application/xml" }));
  await expect.element(screen.getByText("Lendo o arquivo…")).toBeInTheDocument();
  // Durante a leitura, o seletor segue com o foco e não abre outra escolha.
  await expect.element(picker).toHaveFocus();
  const click = new MouseEvent("click", { bubbles: true, cancelable: true });
  picker.element().dispatchEvent(click);
  expect(click.defaultPrevented).toBe(true);
  read.reject(new DOMException("sem leitura", "NotReadableError"));
  await expect.element(screen.getByText(failure)).toBeInTheDocument();
  await expect.element(picker).toHaveFocus();
});

it.each([
  ["falha", () => new Response(null, { status: 503 }), failure],
  ["chega", () => new Response(demoXml), /^A NF-e \d+ foi aberta/],
])("não puxa o foco de quem saiu durante a espera quando o exemplo %s", async (_, answer, said) => {
  const { last } = slowExample();
  await using screen = await render(
    <>
      <XmlViewer />
      <a href="#depois">Depois do visualizador</a>
    </>,
  );
  await focusExample(screen);
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByText("Lendo o arquivo…")).toBeInTheDocument();
  const after = screen.getByRole("link", { name: "Depois do visualizador" });
  await userEvent.keyboard("{Tab}");
  await expect.element(after).toHaveFocus();
  last().resolve(answer());
  // Sem o foco para dizer o desfecho, quem diz é a região `aria-live`.
  await expect.element(screen.getByText(said)).toBeInTheDocument();
  expect(screen.container.querySelector('[aria-live="polite"]')?.textContent).toMatch(said);
  await expect.element(after).toHaveFocus();
});

it("não puxa o foco de quem clicou num texto durante a espera", async () => {
  const { last } = slowExample();
  await using screen = await render(
    <>
      <XmlViewer />
      <p>Texto do guia</p>
    </>,
  );
  await focusExample(screen);
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByText("Lendo o arquivo…")).toBeInTheDocument();
  await screen.getByText("Texto do guia").click();
  await expect.element(document.body).toHaveFocus();
  last().resolve(new Response(demoXml));
  await expect.element(screen.getByText(/^A NF-e \d+ foi aberta/)).toBeInTheDocument();
  await expect.element(document.body).toHaveFocus();
});

it("leva o foco à nota nova quando o arquivo é solto com o foco na anterior", async () => {
  await using screen = await render(<XmlViewer />);
  const drop = () => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([demoXml], "nota.xml", { type: "application/xml" }));
    screen
      .getByText(/^Escolha o XML da NF-e/)
      .element()
      .dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
  };
  await expect.element(screen.getByLabelText("Escolher arquivo XML")).toBeEnabled();
  drop();
  const heading = screen.getByRole("heading", note);
  await expect.element(heading).toHaveFocus();
  const previous = heading.element();
  drop();
  await expect.poll(() => previous.isConnected).toBe(false);
  await expect.element(heading).toHaveFocus();
});
