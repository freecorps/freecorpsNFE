// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { Button } from "./button";
import { ConfirmDialog, NoticeDialog } from "./dialog";
import { Menu, MenuItem, MenuRadioItem } from "./menu";
import { Tabs } from "./tabs";
import { CopyButton } from "./copy-button";
import { CursorPager, firstPage, pageWindow, type PageCursor } from "./pagination";
import { CommandPalette, filterCommands, type Command } from "./command-palette";
import { DataTable } from "./data-table";
import { CodeBlock } from "./code-block";
import { readThemePreference, setThemePreference, THEME_STORAGE_KEY } from "./theme";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("exibe conteúdo externo como texto sem criar elementos HTML", () => {
  const content = '<img src="x">';
  render(<CodeBlock label="XML original">{content}</CodeBlock>);
  const block = screen.getByLabelText("XML original");
  expect(block.querySelector("img")).toBeNull();
  expect(block.textContent).toBe(content);
});

function DialogHarness({ onConfirm }: { onConfirm: () => Promise<string> }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Revogar acesso</button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Revogar o acesso?"
        description="A pessoa deixa de ver os documentos."
        confirmLabel="Confirmar revogação"
        busyLabel="Revogando…"
        onConfirm={onConfirm}
      />
    </>
  );
}

describe("NoticeDialog", () => {
  it("prende o resto da página atrás, só fecha no botão e devolve o foco", () => {
    const root = document.createElement("div");
    root.id = "root";
    document.body.append(root);
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <Button onClick={() => setOpen(true)}>Abrir</Button>
          <NoticeDialog open={open} onClose={() => setOpen(false)} title="Aviso" settleMs={0} />
        </>
      );
    }
    render(<Harness />, { container: root });
    const opener = screen.getByRole("button", { name: "Abrir" });
    opener.focus();
    fireEvent.click(opener);
    const dialog = screen.getByRole("dialog", { name: "Aviso" });
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Entendi" }));
    expect(root.hasAttribute("inert")).toBe(true);
    // Neither a click outside nor Esc dismisses it.
    fireEvent.mouseDown(dialog.parentElement!);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.getByRole("dialog")).toBe(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "Entendi" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(root.hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(opener);
    root.remove();
  });
});

describe("ConfirmDialog", () => {
  it("abre no Cancelar, prende o Tab, fecha com Esc e devolve o foco a quem abriu", () => {
    render(<DialogHarness onConfirm={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: "Revogar acesso" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("alertdialog", { name: "Revogar o acesso?" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.getAttribute("aria-describedby")).toBeTruthy();
    const cancel = screen.getByRole("button", { name: "Cancelar" });
    const confirm = screen.getByRole("button", { name: "Confirmar revogação" });
    expect(document.activeElement).toBe(cancel);
    confirm.focus();
    fireEvent.keyDown(confirm, { key: "Tab" });
    expect(document.activeElement).toBe(cancel);
    fireEvent.keyDown(cancel, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(confirm);
    fireEvent.keyDown(confirm, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("não fecha numa recusa do servidor e fecha quando ele confirma", async () => {
    const onConfirm = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce("Este membro foi alterado.")
      .mockResolvedValueOnce("");
    render(<DialogHarness onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("button", { name: "Revogar acesso" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirmar revogação" }));
    });
    expect(screen.getByRole("alert").textContent).toBe("Este membro foi alterado.");
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirmar revogação" }));
    });
    expect(onConfirm).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("aberto por um clique que não focou o botão (Safari), devolve o foco ao destino indicado", () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <h3 tabIndex={-1}>Captura</h3>
          <button onClick={() => setOpen(true)}>Pausar</button>
          <ConfirmDialog
            open={open}
            onOpenChange={setOpen}
            title="Pausar?"
            confirmLabel="Pausar"
            busyLabel="Pausando…"
            onConfirm={vi.fn()}
            returnFocusTo={() => screen.getByRole("heading", { name: "Captura" })}
          />
        </>
      );
    }
    render(<Harness />);
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(screen.getByRole("button", { name: "Pausar" }));
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Captura" }));
  });
});

describe("Menu", () => {
  function Harness({ onSelect }: { onSelect: (value: string) => void }) {
    return (
      <Menu trigger="Conta">
        <MenuRadioItem checked onSelect={() => onSelect("claro")}>
          Claro
        </MenuRadioItem>
        <MenuItem onSelect={() => onSelect("organizacoes")}>Todas as organizações</MenuItem>
        <MenuItem onSelect={() => onSelect("sair")}>Sair</MenuItem>
      </Menu>
    );
  }
  it("abre pelo teclado, percorre com as setas, Home e End, e Esc devolve o foco", () => {
    render(<Harness onSelect={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: "Conta" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const items = [...document.querySelectorAll<HTMLElement>("[role^=menuitem]")];
    expect(document.activeElement).toBe(items[0]);
    expect(items[0]!.getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(items[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1]!, { key: "End" });
    expect(document.activeElement).toBe(items[2]);
    fireEvent.keyDown(items[2]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: "t" });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1]!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
  it("executa o item escolhido e fecha; um clique fora fecha sem executar", () => {
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    const trigger = screen.getByRole("button", { name: "Conta" });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitem", { name: "Sair" }));
    expect(onSelect).toHaveBeenCalledWith("sair");
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(trigger);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});

describe("Tabs", () => {
  it("troca e foca a aba pelas setas, Home e End, montando só o painel ativo", () => {
    const change = vi.fn();
    render(
      <Tabs
        label="Seções"
        onValueChange={change}
        tabs={[
          { id: "a", label: "Resumo", content: <p>Painel resumo</p> },
          { id: "b", label: "Fiscal", content: <p>Painel fiscal</p> },
          { id: "c", label: "Certificado", content: <p>Painel certificado</p> },
        ]}
      />,
    );
    const [first, second, third] = screen.getAllByRole("tab");
    expect(first!.getAttribute("aria-selected")).toBe("true");
    expect(second!.tabIndex).toBe(-1);
    expect(screen.queryByText("Painel fiscal")).toBeNull();
    fireEvent.keyDown(first!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(second);
    expect(screen.getByRole("tabpanel").textContent).toBe("Painel fiscal");
    fireEvent.keyDown(second!, { key: "End" });
    expect(document.activeElement).toBe(third);
    fireEvent.keyDown(third!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first!, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(third);
    fireEvent.keyDown(third!, { key: "Home" });
    expect(change).toHaveBeenLastCalledWith("a");
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(first!.id);
  });
});

describe("CopyButton", () => {
  it("diz que copiou e, sem área de transferência, pede a cópia manual", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<CopyButton value="fnfe_live_123" label="Copiar chave" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copiar chave" }));
    });
    expect(writeText).toHaveBeenCalledWith("fnfe_live_123");
    expect(screen.getByRole("status").textContent).toBe("Copiado.");
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copiar chave" }));
    });
    expect(screen.getByRole("status").textContent).toMatch(/copie manualmente/);
  });
});

describe("CursorPager", () => {
  it("some sem outras páginas e anda para a frente e para trás guardando o cursor", () => {
    const { container, rerender } = render(
      <CursorPager label="Páginas" cursor={firstPage} nextCursor={null} onChange={vi.fn()} />,
    );
    expect(container.textContent).toBe("");
    const onChange = vi.fn();
    rerender(
      <CursorPager label="Páginas" cursor={firstPage} nextCursor="c2" onChange={onChange} />,
    );
    expect(
      (screen.getByRole("button", { name: "Página anterior" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
    expect(onChange).toHaveBeenLastCalledWith({ current: "c2", previous: [null] });
    const second: PageCursor = { current: "c2", previous: [null] };
    rerender(<CursorPager label="Páginas" cursor={second} nextCursor={null} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Página anterior" }));
    expect(onChange).toHaveBeenLastCalledWith(firstPage);
  });
});

describe("NumberedPager", () => {
  it("mostra a primeira, a última, a atual e as vizinhas, com reticências no lugar de duas ou mais", () => {
    expect(pageWindow(1, 1)).toEqual([1]);
    expect(pageWindow(3, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(pageWindow(1, 10)).toEqual([1, 2, "gap", 10]);
    expect(pageWindow(10, 10)).toEqual([1, "gap", 9, 10]);
    expect(pageWindow(5, 10)).toEqual([1, "gap", 4, 5, 6, "gap", 10]);
    // A single hidden page takes the room of the ellipsis, so it shows.
    expect(pageWindow(4, 10)).toEqual([1, 2, 3, 4, 5, "gap", 10]);
    expect(pageWindow(7, 10)).toEqual([1, "gap", 6, 7, 8, 9, 10]);
  });
});

describe("CommandPalette", () => {
  const run = vi.fn();
  const commands: Command[] = [
    { id: "1", label: "Documentos", group: "Ir para", run: () => run("documentos") },
    {
      id: "2",
      label: "Nova emissão NFS-e",
      group: "Ações",
      keywords: "nfse",
      run: () => run("emissao"),
    },
    { id: "3", label: "Importar XML", group: "Ações", run: () => run("importar") },
  ];
  beforeEach(() => run.mockReset());
  it("põe antes quem começa pelo que foi digitado, sem desfazer a ordem do resto", () => {
    const list: Command[] = [
      { id: "a", label: "Importar XML", group: "Ações", keywords: "documentos", run },
      { id: "b", label: "Exportar documentos", group: "Ações", run },
      { id: "c", label: "Documentos", group: "Ir para", run },
    ];
    expect(filterCommands(list, "doc").map((c) => c.id)).toEqual(["c", "b", "a"]);
  });
  it("escolhe com as setas, executa com Enter e devolve o foco ao fechar", () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>Buscar</button>
          <CommandPalette open={open} onClose={() => setOpen(false)} commands={commands} />
        </>
      );
    }
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "Buscar" });
    trigger.focus();
    fireEvent.click(trigger);
    const input = screen.getByRole("combobox", { name: "Buscar telas e ações" });
    expect(document.activeElement).toBe(input);
    expect(screen.getAllByRole("option")[0]!.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    const options = screen.getAllByRole("option");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[1]!.id);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "inexistente" } });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("status").textContent).toMatch(/Nada encontrado/);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("DataTable", () => {
  it("carregando, mantém a tabela com linhas de esqueleto no lugar das linhas e do vazio (#645)", () => {
    const columns = [
      {
        key: "doc",
        header: "Documento",
        primary: true,
        placeholder: <span className="marca">sob medida</span>,
        cell: (row: { id: string }) => row.id,
      },
      { key: "total", header: "Total", cell: () => "R$ 1,00" },
    ];
    const { container } = render(
      <DataTable
        label="Emissões"
        columns={columns}
        rows={[{ id: "NFS-e 1" }]}
        rowKey={(r) => r.id}
        empty={<p>Nenhuma emissão</p>}
        loading={{ label: "Carregando as emissões…", rows: 2 }}
      />,
    );
    // The header stays, the rows wait: two skeleton rows, out of the accessibility tree.
    expect(screen.getByRole("table", { name: "Emissões" })).toBeTruthy();
    expect(screen.getAllByRole("columnheader")).toHaveLength(2);
    expect(screen.getByRole("status").textContent).toBe("Carregando as emissões…");
    expect(screen.queryByText("NFS-e 1")).toBeNull();
    expect(screen.queryByText("Nenhuma emissão")).toBeNull();
    const placeholders = container.querySelectorAll('tbody tr[aria-hidden="true"]');
    expect(placeholders).toHaveLength(2);
    // Each cell keeps the data-label of its column, and a column draws its own placeholder.
    expect(placeholders[0]!.querySelector("[data-primary] .marca")).toBeTruthy();
    expect(placeholders[0]!.querySelector('[data-label="Total"] .ui-skeleton')).toBeTruthy();
  });
});

/**
 * O jsdom não anima: `getAnimations` some e as camadas saem na hora. Aqui cada camada ganha uma
 * saída controlada pelo teste, que termina quando `finish` é chamado.
 */
function stubExitAnimation({ endTime = 120 } = {}) {
  let finish = () => {};
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const animation = { effect: { getComputedTiming: () => ({ endTime }) }, finished };
  Object.defineProperty(Element.prototype, "getAnimations", {
    configurable: true,
    value: () => [animation],
  });
  return {
    finish: () => act(async () => finish()),
    restore: () => delete (Element.prototype as { getAnimations?: unknown }).getAnimations,
  };
}

describe("saída das camadas", () => {
  it("o diálogo fica montado, inerte, até a saída terminar, sem segurar a página", async () => {
    const exit = stubExitAnimation();
    try {
      render(<DialogHarness onConfirm={vi.fn()} />);
      const trigger = screen.getByRole("button", { name: "Revogar acesso" });
      trigger.focus();
      fireEvent.click(trigger);
      expect(document.documentElement.hasAttribute("data-scroll-lock")).toBe(true);
      const dialog = screen.getByRole("alertdialog");
      fireEvent.keyDown(dialog, { key: "Escape" });
      const backdrop = dialog.parentElement!;
      expect(backdrop.isConnected).toBe(true);
      expect(backdrop.getAttribute("data-state")).toBe("closed");
      expect(backdrop.hasAttribute("inert")).toBe(true);
      // A página volta na hora: foco em quem abriu e rolagem destravada, durante a saída.
      expect(document.activeElement).toBe(trigger);
      expect(document.documentElement.hasAttribute("data-scroll-lock")).toBe(false);
      await exit.finish();
      expect(backdrop.isConnected).toBe(false);
    } finally {
      exit.restore();
    }
  });

  it("reabrir durante a saída mantém o diálogo aberto", async () => {
    const exit = stubExitAnimation();
    try {
      render(<DialogHarness onConfirm={vi.fn()} />);
      const trigger = screen.getByRole("button", { name: "Revogar acesso" });
      fireEvent.click(trigger);
      fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
      fireEvent.click(trigger);
      await exit.finish();
      const backdrop = screen.getByRole("alertdialog").parentElement!;
      expect(backdrop.getAttribute("data-state")).toBe("open");
      expect(backdrop.hasAttribute("inert")).toBe(false);
    } finally {
      exit.restore();
    }
  });

  it("a paleta reaberta durante a saída recomeça vazia", async () => {
    const exit = stubExitAnimation();
    try {
      function Harness() {
        const [open, setOpen] = useState(false);
        return (
          <>
            <button onClick={() => setOpen(true)}>Buscar</button>
            <CommandPalette
              open={open}
              onClose={() => setOpen(false)}
              commands={[{ id: "1", label: "Documentos", group: "Ir para", run: () => undefined }]}
            />
          </>
        );
      }
      render(<Harness />);
      fireEvent.click(screen.getByRole("button", { name: "Buscar" }));
      fireEvent.change(screen.getByRole("combobox"), { target: { value: "inexistente" } });
      fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
      fireEvent.click(screen.getByRole("button", { name: "Buscar" }));
      expect((screen.getByRole("combobox") as HTMLInputElement).value).toBe("");
      await exit.finish();
    } finally {
      exit.restore();
    }
  });
});

describe("tema", () => {
  beforeEach(() => localStorage.clear());
  it("guarda só a escolha explícita e aplica o tema resolvido na raiz", async () => {
    const dark = { matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => dark),
    );
    setThemePreference("light");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");
    setThemePreference("system");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
    expect(readThemePreference()).toBe("system");
    // "Sistema" segue a preferência do sistema operacional.
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("dark"));
    expect(document.documentElement.dataset.themePreference).toBe("system");
    localStorage.setItem(THEME_STORAGE_KEY, "qualquer");
    expect(readThemePreference()).toBe("system");
    vi.unstubAllGlobals();
  });
});
