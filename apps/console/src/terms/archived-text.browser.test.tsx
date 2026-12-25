import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { ArchivedText } from "./archived-text";

// O foco de quem tenta de novo pelo teclado (#1237), no Chromium: o botão fica desabilitado
// enquanto lê, e só o navegador de verdade tira dele o foco.
it("devolve o foco ao botão quando a nova tentativa também falha", async () => {
  const fail: Array<() => void> = [];
  vi.stubGlobal(
    "fetch",
    () => new Promise((_, reject) => fail.push(() => reject(new TypeError("Failed to fetch")))),
  );
  await using screen = await render(<ArchivedText url="/assets/termos.md" sha256="" />);
  fail[0]!();
  const retry = screen.getByRole("button", { name: "Tentar de novo" });
  await expect.element(retry).toBeVisible();
  await userEvent.keyboard("{Tab}");
  await expect.element(retry).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByRole("button", { name: "Carregando…" })).toBeDisabled();
  await expect.poll(() => document.activeElement).toBe(document.body);
  fail[1]!();
  await expect.element(retry).toHaveFocus();
});
