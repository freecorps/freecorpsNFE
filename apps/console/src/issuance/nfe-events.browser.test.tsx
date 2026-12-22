import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { ConvexError } from "convex/values";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render } from "../../test/render";
import { NfeCancellationCard, NfeVoidings } from "./nfe-events";
import type { NfeScope } from "./nfe-profile";

/** Cancelar e inutilizar a NF-e (#1030): o foco e o diálogo, com evento e foco reais. */
const org = { role: "owner" } as const;
const scope = { organizationId: "org", companyId: "company" } as unknown as NfeScope;
const NOW = Date.parse("2026-12-10T20:00:00-03:00");
type View = Parameters<typeof NfeCancellationCard>[0]["view"];
const authorized = {
  id: "nfe-1",
  environment: "sandbox",
  transport: "simulated",
  state: "authorized",
  series: "1",
  number: 7,
  recipient: { cnpj: "11444777000161", name: "Destinatário Fictício" },
  invoiceAmount: "1234.50",
  protocol: { status: "100", number: "1", receivedAt: "2026-12-10T10:00:05-03:00", reason: null },
  cancellations: [],
  cancellationDecisions: [],
  voiding: null,
  rejections: [],
} as unknown as View;

beforeEach(() => {
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});
/** Depois de abrir, o diálogo ignora por um instante os cliques do gesto que o abriu. */
const settle = () => vi.setSystemTime(Date.now() + 400);

it("cancelar: o erro fica no campo com o foco; só a confirmação do diálogo envia, uma vez", async () => {
  const convex = new FakeConvex();
  let accept: (value: unknown) => void;
  convex.handle(
    api.nfeIssuanceConsole.cancel,
    () => new Promise((resolve) => (accept = resolve)) as unknown,
  );
  await using screen = await render(
    <NfeCancellationCard org={org} scope={scope} view={authorized} />,
    { convex },
  );
  await screen.getByRole("button", { name: "Cancelar esta NF-e" }).click();
  const reason = screen.getByLabelText("Justificativa");
  const review = screen.getByRole("button", { name: "Revisar cancelamento" });
  await reason.fill("curta");
  await review.click();
  await expect.element(reason).toHaveFocus();
  await expect.element(reason).toHaveAttribute("aria-invalid", "true");
  await expect
    .element(reason)
    .toHaveAccessibleDescription(/Descreva a justificativa com 15 a 255 caracteres\./);
  await expect.element(screen.getByRole("alert")).toMatchTextContent(/Justificativa: Descreva/);
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  expect(convex.calls).toEqual([]);

  await reason.fill("Pedido cancelado pelo comprador");
  await expect.element(reason).not.toHaveAttribute("aria-invalid");
  await review.click();
  const dialog = page.getByRole("alertdialog", { name: "Cancelar esta NF-e?" });
  await expect.element(dialog).toMatchTextContent(/não pode ser desfeito/);
  await expect.element(dialog).toMatchTextContent(/NF-e série 1 nº 7/);
  await expect.element(dialog).toMatchTextContent(/Sandbox, no autorizador simulado/);
  // Desistir não envia, devolve o foco e guarda o que foi digitado.
  await userEvent.keyboard("{Escape}");
  await expect.element(review).toHaveFocus();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(reason).toHaveValue("Pedido cancelado pelo comprador");
  expect(convex.calls).toEqual([]);

  await review.click();
  settle();
  const confirm = page.getByRole("button", { name: "Confirmar cancelamento" });
  const button = confirm.element() as HTMLButtonElement;
  await confirm.click();
  await expect.element(page.getByRole("button", { name: "Enviando…" })).toBeDisabled();
  button.click();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).toBeVisible();
  expect(convex.calls).toHaveLength(1);
  accept!({ reused: false, issuanceId: "nfe-1" });
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Cancelar esta NF-e" })).toHaveFocus();
  expect(convex.calls).toHaveLength(1);
});

it("inutilizar uma faixa: cada erro no seu campo e o foco no primeiro; confirmar envia uma vez", async () => {
  const convex = new FakeConvex();
  convex.answer(api.nfeIssuanceConsole.voidings, []);
  await using screen = await render(<NfeVoidings org={org} scope={scope} demonstration={false} />, {
    convex,
  });
  await screen.getByRole("button", { name: "Inutilizar uma faixa" }).click();
  const first = screen.getByLabelText("Número inicial"),
    last = screen.getByLabelText("Número final"),
    reason = screen.getByLabelText("Justificativa");
  await first.fill("9");
  await last.fill("6");
  // Enter num campo envia o formulário, como o botão.
  await userEvent.keyboard("{Enter}");
  await expect.element(last).toHaveFocus();
  await expect.element(last).toHaveAttribute("aria-invalid", "true");
  await expect.element(last).toHaveAccessibleDescription(/maior ou igual ao inicial/);
  await expect.element(reason).toHaveAttribute("aria-invalid", "true");
  await expect.element(first).not.toHaveAttribute("aria-invalid");
  await expect.element(screen.getByRole("alert")).toMatchTextContent(/Confira os 2 campos/);
  expect(convex.calls).toEqual([]);

  await first.fill("6");
  await last.fill("8");
  await reason.fill("Faixa rejeitada pelo autorizador");
  const review = screen.getByRole("button", { name: "Revisar inutilização" });
  await review.click();
  const dialog = page.getByRole("alertdialog", { name: "Inutilizar esta faixa?" });
  await expect.element(dialog).toMatchTextContent(/Série 1 nº 6 a 8 \(3 números\)/);
  settle();
  await page.getByRole("button", { name: "Revisar", exact: true }).click();
  await expect.element(review).toHaveFocus();
  expect(convex.calls).toEqual([]);

  // O servidor recusa um número: o diálogo fecha e o foco vai ao campo.
  convex.handle(api.nfeIssuanceConsole.voidNumbers, () => {
    throw new ConvexError({ code: "NFE_VOIDING_NUMBER_NOT_VOIDABLE", field: "number:6" });
  });
  await review.click();
  settle();
  await page.getByRole("button", { name: "Confirmar inutilização" }).click();
  await expect.element(first).toHaveFocus();
  await expect.element(first).toHaveAccessibleDescription(/Primeiro número recusado: 6\./);
  await expect.element(dialog).not.toBeInTheDocument();

  convex.handle(api.nfeIssuanceConsole.voidNumbers, () => ({ reused: false, voidingId: "v1" }));
  await review.click();
  settle();
  await page.getByRole("button", { name: "Confirmar inutilização" }).click();
  await expect.element(screen.getByRole("button", { name: "Inutilizar uma faixa" })).toHaveFocus();
  expect(convex.calls).toHaveLength(2);
});
