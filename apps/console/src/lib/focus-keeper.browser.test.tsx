import { useState } from "react";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { FocusKeeper } from "./focus-keeper";

// Formulários que desabilitam um `<fieldset>` inteiro enquanto enviam (#657), no Chromium: o
// navegador tira o foco do campo, e ele volta quando o envio termina.

function Sending() {
  const [busy, setBusy] = useState(false);
  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
        }}
      >
        <fieldset disabled={busy}>
          <label htmlFor="name">Nome da chave</label>
          <input id="name" />
        </fieldset>
      </form>
      {/* The answer of the server, outside the form. */}
      <button type="button" tabIndex={-1} onClick={() => setBusy(false)}>
        Responder
      </button>
      <FocusKeeper />
    </>
  );
}

describe("foco de um fieldset desabilitado no envio (#657)", () => {
  it("volta ao campo quando o fieldset é reabilitado", async () => {
    await using screen = await render(<Sending />);
    const field = screen.getByLabelText("Nome da chave");
    await field.fill("Integração");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => document.activeElement).toBe(document.body);
    // Answering through the button's handler, without a click that would move the focus.
    (screen.getByRole("button", { name: "Responder" }).element() as HTMLButtonElement).click();
    await expect.poll(() => document.activeElement).toBe(field.element());
  });
});
