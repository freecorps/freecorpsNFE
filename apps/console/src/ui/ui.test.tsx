// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { Button } from "./button";
import { ConfirmDialog, NoticeDialog } from "./dialog";
import { CommandPalette, type Command } from "./command-palette";
import { CodeBlock } from "./code-block";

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
});
