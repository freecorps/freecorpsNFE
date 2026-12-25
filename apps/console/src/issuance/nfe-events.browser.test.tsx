import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useRouter, useSearch } from "@tanstack/react-router";
import { ConvexError } from "convex/values";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render, type Rendered } from "../../test/render";
import { NfeCancellationCard, NfeVoidings } from "./nfe-events";
import { NfeIssuanceWork, type NfeIssuanceSearch } from "./nfe-issuances";
import type { NfeScope } from "./nfe-profile";
import type { Organization } from "../organizations/organizations";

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
    .toHaveAccessibleDescription(/Descreva a justificativa com 15 a 255 caracteres/);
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
  convex.answer(api.nfeIssuanceConsole.voidings, { page: [], nextCursor: null });
  await using screen = await render(<NfeVoidings org={org} scope={scope} demonstration={false} />, {
    convex,
  });
  await screen.getByRole("button", { name: "Inutilizar uma faixa" }).click();
  const first = screen.getByLabelText("Número inicial"),
    last = screen.getByLabelText("Número final"),
    reason = screen.getByLabelText("Justificativa");
  // A série é a do perfil, com a mesma orientação (#1256).
  const series = screen.getByLabelText("Série");
  await expect.element(series).toHaveAccessibleDescription("De 0 a 889.");
  await series.fill("");
  await userEvent.keyboard("{Enter}");
  await expect.element(series).toHaveFocus();
  await expect.element(series).toHaveAccessibleDescription(/Informe uma série de 0 a 889\./);
  await series.fill("1");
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

it("faixa: a resposta perdida reenvia a mesma chave quando o alvo é o mesmo, escrito de outro jeito", async () => {
  const convex = new FakeConvex();
  convex.answer(api.nfeIssuanceConsole.voidings, { page: [], nextCursor: null });
  convex.handle(api.nfeIssuanceConsole.voidNumbers, () => {
    throw new Error("resposta perdida");
  });
  await using screen = await render(<NfeVoidings org={org} scope={scope} demonstration={false} />, {
    convex,
  });
  await screen.getByRole("button", { name: "Inutilizar uma faixa" }).click();
  const first = screen.getByLabelText("Número inicial"),
    last = screen.getByLabelText("Número final");
  async function send() {
    await screen.getByRole("button", { name: "Revisar inutilização" }).click();
    settle();
    await page.getByRole("button", { name: "Confirmar inutilização" }).click();
    await expect.element(screen.getByRole("alert")).toHaveFocus();
    await expect
      .element(screen.getByRole("alert"))
      .toMatchTextContent(/a mesma tentativa não gera dois pedidos/);
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  }
  await first.fill("006");
  await screen.getByLabelText("Justificativa").fill("Faixa rejeitada pelo autorizador");
  await send();
  await first.fill("6");
  await send();
  await last.fill("6");
  await send();
  await last.fill("7");
  await send();
  const sent = convex.calls.map(({ args }) => args as { idempotencyKey: string; target: unknown });
  expect(sent.map(({ target }) => target)).toEqual([
    { series: "1", first: 6, last: 6 },
    { series: "1", first: 6, last: 6 },
    { series: "1", first: 6, last: 6 },
    { series: "1", first: 6, last: 7 },
  ]);
  const keys = sent.map(({ idempotencyKey }) => idempotencyKey);
  expect(new Set(keys.slice(0, 3)).size).toBe(1);
  expect(keys[3]).not.toBe(keys[0]);
});

const voidingRow = (number: number, held = false) => ({
  id: `v${number}`,
  operationId: `op-${number}`,
  operationState: held ? "paused" : "succeeded",
  series: "1",
  first: number,
  last: number,
  state: held ? "processing" : "registered",
  justification: "Numero rejeitado pelo autorizador",
  protocol: null,
  duplicate: false,
  code: null,
  rejections: [],
  decision: {
    hold: held ? { code: "NFE_VOIDING_CONFLICT", rejections: [], at: NOW } : null,
    release: null,
    paused: held,
    current: held,
  },
  artifacts: [],
  createdAt: NOW,
  updatedAt: NOW,
});

it("a inutilização retida de uma página antiga aparece com a ação, e um pedido novo volta à primeira", async () => {
  const row = voidingRow;
  const convex = new FakeConvex();
  convex.answer(
    api.nfeIssuanceConsole.voidings,
    { page: [row(9)], nextCursor: "p2" },
    { cursor: null },
  );
  convex.handle(api.nfeIssuanceConsole.voidNumbers, () => ({ reused: false, voidingId: "v10" }));
  await using _screen = await render(
    <NfeVoidings org={org} scope={scope} demonstration={false} />,
    {
      convex,
    },
  );
  // `page`, não `screen`: o localizador da tela parte do texto dela, que muda com a página.
  await expect.element(page.getByText(/^Série 1 nº 9/)).toBeVisible();
  await page.getByRole("button", { name: "Próxima página" }).click();
  // O botão some enquanto a página carrega: o foco espera no título, acima das linhas novas.
  await expect.element(page.getByRole("heading", { name: "Inutilizações" })).toHaveFocus();
  convex.answer(
    api.nfeIssuanceConsole.voidings,
    { page: [row(2, true)], nextCursor: null },
    { cursor: "p2" },
  );
  await expect.element(page.getByText("Inutilização retida")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Encerrar a retenção" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Próxima página" })).toBeDisabled();

  await page.getByRole("button", { name: "Inutilizar uma faixa" }).click();
  await page.getByLabelText("Número inicial").fill("10");
  await page.getByLabelText("Justificativa").fill("Numero rejeitado pelo autorizador");
  await page.getByRole("button", { name: "Revisar inutilização" }).click();
  settle();
  await page.getByRole("button", { name: "Confirmar inutilização" }).click();
  await expect.element(page.getByText(/^Série 1 nº 9/)).toBeVisible();
  await expect.element(page.getByText("Inutilização retida")).not.toBeInTheDocument();
});

const issuanceRow = (number: number, state = "rejected") => ({
  id: `nfe-${number}`,
  state,
  operationState: "succeeded",
  series: "1",
  number,
  issuedAt: "2026-12-10T10:00:00-03:00",
  recipient: { cnpj: "11444777000161", name: "Destinatário Fictício" },
  invoiceAmount: "1234.50",
  rejections: [],
});
/** Answers the issuances with a held cancellation, by number. */
const answerHeldCancellations = (
  convex: FakeConvex,
  numbers: number[],
  nextCursor: string | null = null,
) =>
  convex.answer(
    api.nfeIssuanceConsole.list,
    { page: numbers.map((number) => issuanceRow(number, "authorized")), nextCursor },
    { state: "cancellation_held" },
  );

const savedProfile = {
  stateRegistration: "123456789",
  taxRegime: "3",
  series: "1",
  cityCode: "3550308",
  phone: null,
  version: 1,
  updatedAt: NOW,
};
/** The company's screen on the real router, with a list of two pages. */
function companyScreen(convex: FakeConvex, canManage = false) {
  const row = issuanceRow;
  convex.answer(api.nfeIssuanceConsole.voidings, { page: [], nextCursor: null });
  convex.answer(api.nfeIssuanceConsole.voidings, { page: [], nextCursor: null }, { held: true });
  convex.answer(api.nfeIssuanceConsole.profile, savedProfile);
  convex.answer(api.nfeIssuanceConsole.sequences, []);
  convex.answer(api.nfeIssuanceConsole.list, { page: [row(9)], nextCursor: "p2" });
  convex.answer(
    api.nfeIssuanceConsole.list,
    { page: [row(6)], nextCursor: null },
    { cursor: "p2" },
  );
  answerHeldCancellations(convex, []);
  function Screen() {
    const search = useSearch({ strict: false }) as NfeIssuanceSearch;
    const { history } = useRouter();
    return (
      <NfeIssuanceWork
        org={{ ...org, id: "org", slug: "equipe" } as unknown as Organization}
        company={{ name: "Empresa Fictícia", kind: "declared", canManage }}
        scope={scope}
        search={search}
        change={(next) => history.push(`/?${new URLSearchParams(next).toString()}`)}
      />
    );
  }
  return <Screen />;
}
/** The list's second page with a valid range typed and its confirmation open, the detail ahead. */
async function reviewRange(screen: Rendered) {
  const { history } = screen.router;
  const back = screen.getByRole("button", { name: "Voltar à lista de emissões NF-e" });
  await screen.getByRole("button", { name: "NF-e série 1 nº 9" }).click();
  await expect.element(back).toBeVisible();
  // Opening by the row leaves the focus as it always did; only the confirmation moves it.
  await expect.element(back).not.toHaveFocus();
  history.back();
  await screen.getByRole("button", { name: "Próxima página" }).click();
  await expect.element(screen.getByText("NF-e série 1 nº 6")).toBeVisible();
  await screen.getByRole("button", { name: "Inutilizar uma faixa" }).click();
  await screen.getByLabelText("Número inicial").fill("6");
  await screen.getByLabelText("Justificativa").fill("Faixa rejeitada pelo autorizador");
  await screen.getByRole("button", { name: "Revisar inutilização" }).click();
  await expect.element(page.getByRole("alertdialog")).toBeVisible();
  return { history, back };
}

it("faixa: avançar para o detalhe fecha a confirmação; voltar acha a página e o que foi digitado", async () => {
  const convex = new FakeConvex();
  await using screen = await render(companyScreen(convex), { convex, path: "/?company=company" });
  const { history, back } = await reviewRange(screen);
  const dialog = page.getByRole("alertdialog");
  history.forward();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(back).toHaveFocus();

  history.back();
  await expect.element(screen.getByText("NF-e série 1 nº 6")).toBeVisible();
  await expect.element(screen.getByLabelText("Número inicial")).toHaveValue("6");
  await expect
    .element(screen.getByLabelText("Justificativa"))
    .toHaveValue("Faixa rejeitada pelo autorizador");
  await expect.element(dialog).not.toBeInTheDocument();
  expect(convex.calls).toEqual([]);
});

it("faixa: avançar durante o envio mantém o formulário travado até a resposta, com um envio só", async () => {
  const convex = new FakeConvex();
  let accept: (value: unknown) => void, refuse: (error: unknown) => void;
  convex.handle(
    api.nfeIssuanceConsole.voidNumbers,
    () =>
      new Promise((resolve, reject) => {
        accept = resolve;
        refuse = reject;
      }) as unknown,
  );
  await using screen = await render(companyScreen(convex), { convex, path: "/?company=company" });
  const { history, back } = await reviewRange(screen);
  const dialog = page.getByRole("alertdialog"),
    first = screen.getByLabelText("Número inicial"),
    reason = screen.getByLabelText("Justificativa"),
    review = screen.getByRole("button", { name: "Revisar inutilização" }),
    leave = screen.getByRole("button", { name: "Voltar", exact: true }),
    confirm = page.getByRole("button", { name: "Confirmar inutilização" });
  const keys = () =>
    convex.calls.map(({ args }) => (args as { idempotencyKey: string }).idempotencyKey);
  async function sendAndLeave() {
    settle();
    // Two clicks in the same task, before the button is disabled: still one request.
    const button = confirm.element() as HTMLButtonElement;
    button.click();
    button.click();
    history.forward();
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(back).toHaveFocus();
  }
  async function locked() {
    await expect.element(first).toBeDisabled();
    await expect.element(reason).toBeDisabled();
    await expect.element(review).toBeDisabled();
    await expect.element(leave).toBeDisabled();
    await expect.element(screen.getByText(/Aguardando o servidor aceitar o pedido/)).toBeVisible();
  }

  // Refused with the list still hidden: the detail keeps the focus.
  await sendAndLeave();
  refuse!(new ConvexError({ code: "NFE_VOIDING_NUMBER_PENDING", field: "number:6" }));
  await expect.element(first).toHaveAttribute("aria-invalid", "true");
  await expect.element(back).toHaveFocus();
  history.back();
  await expect.element(first).toBeEnabled();
  await expect.element(first).toHaveValue("6");
  await expect.element(first).toHaveAccessibleDescription(/Primeiro número recusado: 6\./);

  // Lost with the list shown again: locked until then, and the same attempt afterwards.
  await review.click();
  await expect.element(confirm).toBeEnabled();
  await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
  await sendAndLeave();
  history.back();
  await locked();
  refuse!(new Error("resposta perdida"));
  await expect.element(review).toBeEnabled();
  await expect
    .element(screen.getByRole("alert"))
    .toMatchTextContent(/a mesma tentativa não gera dois pedidos/);
  await expect.element(reason).toHaveValue("Faixa rejeitada pelo autorizador");

  await review.click();
  await expect.element(confirm).toBeEnabled();
  await sendAndLeave();
  history.back();
  await locked();
  accept!({ reused: false, voidingId: "v1" });
  await expect.element(screen.getByRole("button", { name: "Inutilizar uma faixa" })).toBeVisible();
  await expect.element(reason).not.toBeInTheDocument();
  expect(keys()).toHaveLength(3);
  expect(new Set(keys()).size).toBe(1);
});

/** Answers the held voidings of the company's screen with `rows`. */
const answerHeld = (
  convex: FakeConvex,
  rows: Array<ReturnType<typeof voidingRow>>,
  nextCursor: string | null = null,
) => convex.answer(api.nfeIssuanceConsole.voidings, { page: rows, nextCursor }, { held: true });

it("a retida fora da primeira página é avisada no topo, o aviso leva até ela e some com a decisão", async () => {
  const convex = new FakeConvex();
  const element = companyScreen(convex);
  convex.answer(api.nfeIssuanceConsole.voidings, { page: [voidingRow(90)], nextCursor: "p2" });
  answerHeld(convex, [voidingRow(2, true), voidingRow(3, true)]);
  await using _screen = await render(element, { convex, path: "/?company=company" });
  await expect.element(page.getByText("Há 2 inutilizações retidas")).toBeVisible();
  await expect.element(page.getByText(/A numeração fica presa/)).toBeVisible();
  await expect.element(page.getByText(/^Série 1 nº 2/)).not.toBeInTheDocument();

  await page.getByRole("button", { name: "Ver inutilizações retidas" }).click();
  const title = page.getByRole("heading", { name: "Inutilizações retidas" });
  await expect.element(title).toHaveFocus();
  await expect.element(page.getByText(/^Série 1 nº 90/)).not.toBeInTheDocument();
  await expect.element(page.getByText(/^Série 1 nº 3/)).toBeVisible();

  // O servidor tira a linha da lista antes de responder à decisão.
  convex.handle(api.nfeIssuanceConsole.releaseHold, () => {
    answerHeld(convex, [voidingRow(3, true)]);
    return { reused: false };
  });
  await page.getByRole("button", { name: "Encerrar a retenção" }).first().click();
  await page
    .getByLabelText("Evidência conferida no autorizador")
    .fill("Consulta no portal do autorizador: numero livre");
  await page.getByRole("button", { name: "Confirmar encerramento" }).click();
  await expect
    .element(page.getByRole("status").filter({ hasText: "Retenção encerrada" }))
    .toMatchTextContent(/Série 1 nº 2: a numeração/);
  await expect.element(title).toHaveFocus();
  await expect.element(page.getByText("Há 1 inutilização retida")).toBeVisible();
  await expect.element(page.getByText(/A numeração fica presa/)).toBeVisible();

  answerHeld(convex, []);
  await expect.element(page.getByText(/^Há /)).not.toBeInTheDocument();
  await expect.element(page.getByText("Nenhuma inutilização retida nesta empresa.")).toBeVisible();
  await page.getByRole("button", { name: "Ver todas as inutilizações" }).click();
  await expect.element(page.getByText(/^Série 1 nº 90/)).toBeVisible();
  await expect
    .element(page.getByRole("heading", { name: "Inutilizações", exact: true }))
    .toHaveFocus();
});

it("mais retidas que uma página: o aviso não finge a contagem", async () => {
  const convex = new FakeConvex();
  const element = companyScreen(convex);
  const rows = Array.from({ length: 20 }, (_, index) => voidingRow(index + 1, true));
  answerHeld(convex, rows, "h2");
  await using _screen = await render(element, { convex, path: "/?company=company" });
  await expect.element(page.getByText("Há 20 ou mais inutilizações retidas")).toBeVisible();
});

it("do detalhe, aberto direto pelo endereço, vai às retidas; reabrir e voltar não rouba o foco", async () => {
  const convex = new FakeConvex();
  const element = companyScreen(convex);
  answerHeld(convex, [voidingRow(9, true)]);
  convex.answer(api.nfeIssuanceConsole.detail, {
    ...authorized,
    id: "nfe-9",
    number: 9,
    state: "rejected",
    operationState: "succeeded",
    protocol: null,
    artifacts: [],
    issuedAt: "2026-12-10T10:00:00-03:00",
    voiding: { state: "processing", protocol: null, code: null },
    voidingHeld: true,
  });
  await using screen = await render(element, {
    convex,
    path: "/?company=company&issuance=nfe-9",
  });
  await page.getByRole("button", { name: "Ver inutilizações retidas" }).click();
  const title = page.getByRole("heading", { name: "Inutilizações retidas" });
  await expect.element(title).toHaveFocus();
  await expect.element(page.getByText(/^Série 1 nº 9/)).toBeVisible();

  const row = page.getByRole("button", { name: "NF-e série 1 nº 9" });
  await row.click();
  await page.getByRole("button", { name: "Voltar à lista de emissões NF-e" }).click();
  await expect.element(row).toHaveFocus();
  // O filtro continua no endereço.
  expect(screen.router.state.location.search).toMatchObject({ voidings: "held" });
});

it("cancelamento retido fora da primeira página: o aviso leva às notas e some quando não resta nenhum", async () => {
  const convex = new FakeConvex();
  const element = companyScreen(convex);
  answerHeldCancellations(convex, [3, 2]);
  await using screen = await render(element, { convex, path: "/?company=company" });
  const newest = page.getByRole("button", { name: "NF-e série 1 nº 9" });
  await expect.element(newest).toBeVisible();
  await expect.element(page.getByText("Há 2 cancelamentos retidos")).toBeVisible();

  const show = page.getByRole("button", { name: "Ver cancelamentos retidos" });
  await show.click();
  const filter = page.getByLabelText("Situação");
  await expect.element(filter).toHaveFocus();
  await expect.element(filter).toHaveValue("cancellation_held");
  await expect.element(newest).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "NF-e série 1 nº 3" })).toBeVisible();
  // Já à mostra, o aviso volta a levar o foco até elas.
  await show.click();
  await expect.element(filter).toHaveFocus();

  // Sobra uma: o aviso abre a própria nota, e o filtro continua na volta.
  answerHeldCancellations(convex, [2]);
  await expect.element(page.getByText("Há 1 cancelamento retido")).toBeVisible();
  convex.answer(api.nfeIssuanceConsole.detail, {
    ...authorized,
    id: "nfe-2",
    number: 2,
    artifacts: [],
    issuedAt: "2026-12-10T10:00:00-03:00",
    voidingHeld: false,
  });
  await page.getByRole("button", { name: "Ver cancelamento retido" }).click();
  await expect
    .element(page.getByRole("heading", { level: 1, name: "NF-e série 1 nº 2" }))
    .toBeVisible();
  expect(screen.router.state.location.search).toMatchObject({ state: "cancellation_held" });

  answerHeldCancellations(convex, []);
  await page.getByRole("button", { name: "Voltar à lista de emissões NF-e" }).click();
  await expect.element(page.getByText("Nenhuma emissão com cancelamento retido")).toBeVisible();
  await expect.element(page.getByText(/^Há /)).not.toBeInTheDocument();
});

it("mais cancelamentos retidos que uma página: o aviso não finge a contagem e volta à primeira", async () => {
  const convex = new FakeConvex();
  const element = companyScreen(convex);
  answerHeldCancellations(convex, [1], "h2");
  convex.answer(
    api.nfeIssuanceConsole.list,
    { page: [], nextCursor: null },
    { state: "cancellation_held", cursor: "h2" },
  );
  await using _screen = await render(element, { convex, path: "/?company=company" });
  await expect.element(page.getByText("Há 1 ou mais cancelamentos retidos")).toBeVisible();
  const show = page.getByRole("button", { name: "Ver cancelamentos retidos" });
  await show.click();
  // As decisões podem esvaziar a página aberta: o aviso não aponta para uma lista vazia.
  await page.getByRole("button", { name: "Próxima página" }).click();
  await expect.element(page.getByText("Nenhuma emissão nesta página")).toBeVisible();
  await show.click();
  await expect.element(page.getByRole("button", { name: "NF-e série 1 nº 1" })).toBeVisible();
});

it("faixa pedida com as retidas à mostra: aceita depois de abrir uma emissão, a emissão segue aberta", async () => {
  const convex = new FakeConvex();
  const element = companyScreen(convex);
  answerHeld(convex, [voidingRow(2, true)]);
  let accept: (value: unknown) => void;
  convex.handle(
    api.nfeIssuanceConsole.voidNumbers,
    () => new Promise((resolve) => (accept = resolve)) as unknown,
  );
  await using screen = await render(element, {
    convex,
    path: "/?company=company&voidings=held",
  });
  const { history, back } = await reviewRange(screen);
  settle();
  (
    page.getByRole("button", { name: "Confirmar inutilização" }).element() as HTMLButtonElement
  ).click();
  history.forward();
  await expect.element(back).toHaveFocus();
  accept!({ reused: false, voidingId: "v10" });
  await expect
    .poll(() => screen.router.state.location.search)
    .toEqual({ company: "company", issuance: "nfe-9" });
  await expect.element(back).toBeVisible();
});

/** Fills and saves the profile's form; the server answers the new profile before the mutation. */
async function saveProfile(screen: Rendered, answer: { version: number; changed: boolean }) {
  screen.convex.handle(api.nfeIssuanceConsole.saveProfile, () => {
    screen.convex.answer(api.nfeIssuanceConsole.profile, savedProfile);
    return answer;
  });
  await screen.getByRole("button", { name: "Salvar perfil NF-e" }).click();
}

it("primeiro perfil: a confirmação aparece no mesmo lugar, e o foco vai ao título do cartão (#1256)", async () => {
  const convex = new FakeConvex();
  const ui = companyScreen(convex, true);
  convex.answer(api.nfeIssuanceConsole.logo, null);
  convex.answer(api.nfeIssuanceConsole.profile, null);
  await using screen = await render(ui, { convex, path: "/?company=company" });
  const title = screen.getByRole("heading", { name: "Perfil NF-e", exact: true });
  const table = screen.getByRole("table", { name: "Emissões NF-e" });
  const profileFirst = () =>
    !!(title.element().compareDocumentPosition(table.element()) & Node.DOCUMENT_POSITION_FOLLOWING);
  await expect.element(table).toBeVisible();
  expect(profileFirst()).toBe(true);
  // Sem perfil não há o que inutilizar.
  await expect
    .element(screen.getByRole("heading", { name: "Inutilizações" }))
    .not.toBeInTheDocument();
  await screen.getByLabelText("Inscrição estadual").fill("123456789");
  await screen.getByLabelText("Município (código IBGE)").fill("3550308");
  await saveProfile(screen, { version: 1, changed: true });
  await expect.element(screen.getByRole("status")).toMatchTextContent(/Perfil NF-e salvo\./);
  await expect.element(title).toHaveFocus();
  expect(profileFirst()).toBe(true);
  await expect.element(screen.getByRole("heading", { name: "Inutilizações" })).toBeVisible();

  // Editar tira a confirmação anterior; salvar e desistir também devolvem o foco.
  await screen.getByRole("button", { name: "Editar perfil" }).click();
  await expect.element(screen.getByText("Perfil NF-e salvo.")).not.toBeInTheDocument();
  await saveProfile(screen, { version: 1, changed: false });
  await expect.element(screen.getByText("Nada mudou no perfil NF-e.")).toBeVisible();
  await expect.element(title).toHaveFocus();
  await screen.getByRole("button", { name: "Editar perfil" }).click();
  await screen.getByRole("button", { name: "Cancelar", exact: true }).click();
  await expect.element(title).toHaveFocus();
  await expect.element(screen.getByText("Nada mudou no perfil NF-e.")).not.toBeInTheDocument();
});

it("primeiro perfil: quem já foi a outro controle durante o envio fica nele (#1256)", async () => {
  const convex = new FakeConvex();
  const ui = companyScreen(convex, true);
  convex.answer(api.nfeIssuanceConsole.logo, null);
  convex.answer(api.nfeIssuanceConsole.profile, null);
  let answer: (value: unknown) => void;
  convex.handle(
    api.nfeIssuanceConsole.saveProfile,
    () => new Promise((resolve) => (answer = resolve)) as unknown,
  );
  await using screen = await render(ui, { convex, path: "/?company=company" });
  await screen.getByRole("button", { name: "Salvar perfil NF-e" }).click();
  const filter = screen.getByLabelText("Situação");
  (filter.element() as HTMLElement).focus();
  convex.answer(api.nfeIssuanceConsole.profile, savedProfile);
  answer!({ version: 1, changed: true });
  await expect.element(screen.getByText("Perfil NF-e salvo.")).toBeVisible();
  await expect.element(filter).toHaveFocus();
});

it("primeiro perfil: a resposta que chega antes do perfil novo também confirma e devolve o foco (#1256)", async () => {
  const convex = new FakeConvex();
  const ui = companyScreen(convex, true);
  convex.answer(api.nfeIssuanceConsole.logo, null);
  convex.answer(api.nfeIssuanceConsole.profile, null);
  convex.handle(api.nfeIssuanceConsole.saveProfile, () => ({ version: 1, changed: true }));
  await using screen = await render(ui, { convex, path: "/?company=company" });
  const save = screen.getByRole("button", { name: "Salvar perfil NF-e" });
  await save.click();
  await expect.element(save).toBeEnabled();
  convex.answer(api.nfeIssuanceConsole.profile, savedProfile);
  await expect.element(screen.getByText("Perfil NF-e salvo.")).toBeVisible();
  await expect
    .element(screen.getByRole("heading", { name: "Perfil NF-e", exact: true }))
    .toHaveFocus();
});
