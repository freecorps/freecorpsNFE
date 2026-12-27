import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { api } from "../../../../platform/convex/_generated/api";
import { accessKeyDigit } from "../../../../packages/fiscal-core/src/accessKey";
import { FakeConvex, render } from "../../test/render";
import { Captures } from "./captures";

// A recuperação pela chave na aba Captura (#549), no Chromium: o foco real e a largura de celular.

const operator = {
  id: "org",
  slug: "equipe",
  name: "Equipe",
  role: "operator",
  capabilities: { operateDocuments: true, manageOrganization: false },
} as unknown as Parameters<typeof Captures>[0]["org"];
/** A fictitious NF-e key with a valid digit (SP, 06/2026, CNPJ 11.222.333/0001-81, model 55). */
const base = "3526061122233300018155001000000123112345678";
const KEY = `${base}${accessKeyDigit(base)}`;
const stream = {
  id: "stream",
  organizationId: "org",
  companyId: "company",
  projectId: "console",
  environment: "sandbox",
  state: "active",
  version: 5,
  checkpoint: "000000000000002",
  sourceCursor: null,
  nextAllowedAt: 0,
  lastAttemptAt: null,
  lastSuccessAt: null,
  code: null,
  received: 2,
  operationId: null,
  operationState: "succeeded",
  certificateState: "active",
  certificateExpiresAt: null,
  origin: { kind: "console", integration: null },
  sourceMaxNsu: null,
  gap: { lost: null, recovering: null, accepted: [] },
};
function sandbox(convex: FakeConvex) {
  convex.answer(api.captureRelease.status, {
    available: false,
    state: "none",
    blocked: false,
    minIntervalHours: 1,
    updatedAt: null,
    canManage: false,
    requirements: { declared: true, certificate: true },
    terms: "captura-fiscal-2026-10-22",
    acceptedTerms: null,
  });
  convex.answer(api.captures.get, stream, { environment: "sandbox" });
  convex.answer(api.captures.history, [], { environment: "sandbox" });
  convex.answer(api.documents.summaryCount, { count: 0, more: false });
}

describe("recuperar NF-e pela chave (#549)", () => {
  it("chave inválida: a mensagem fica no campo, com o foco, e nada sai", async () => {
    const convex = new FakeConvex();
    sandbox(convex);
    await using screen = await render(<Captures org={operator} companyId={"company" as never} />, {
      convex,
    });
    const field = screen.getByLabelText("Chave de acesso da NF-e");
    await field.fill(`${KEY.slice(0, 40)}`);
    await screen.getByRole("button", { name: "Recuperar NF-e" }).click();
    await expect.element(field).toHaveFocus();
    await expect.element(field).toHaveAttribute("aria-invalid", "true");
    await expect
      .element(
        screen.getByText("A chave tem 40 de 44 posições. Confira no DANFE se faltou algum grupo."),
      )
      .toBeVisible();
    expect(convex.calls).toEqual([]);
  });

  it("durante o pedido o campo não muda; recusado, o motivo sai ao digitar outra chave", async () => {
    const convex = new FakeConvex();
    sandbox(convex);
    let fail: (error: Error) => void = () => undefined;
    convex.handle(
      api.captures.recoverKey,
      () => new Promise<never>((_, reject) => (fail = reject)),
    );
    await using screen = await render(<Captures org={operator} companyId={"company" as never} />, {
      convex,
    });
    const field = screen.getByLabelText("Chave de acesso da NF-e");
    await field.fill(KEY);
    await screen.getByRole("button", { name: "Recuperar NF-e" }).click();
    await expect.element(screen.getByRole("button", { name: "Enviando…" })).toBeVisible();
    await field.click();
    await userEvent.keyboard("{End}9");
    await expect.element(field).toHaveValue(KEY);
    fail(new Error("conexão caiu"));
    const reason = screen.getByText(/a mesma chave reaproveita o pedido/);
    await expect.element(reason).toBeVisible();
    await field.click();
    await userEvent.keyboard("{End}9");
    await expect.element(field).toHaveValue(`${KEY}9`);
    await expect.element(reason).not.toBeInTheDocument();
  });

  it("no celular, a chave inteira e o desfecho cabem sem rolagem lateral", async () => {
    await page.viewport(375, 800);
    const convex = new FakeConvex();
    sandbox(convex);
    convex.answer(api.operations.get, {
      id: "op1",
      state: "succeeded",
      generation: 0,
      attempts: 1,
      nextAttemptAt: null,
      code: null,
      result: JSON.stringify({
        accessKey: KEY,
        outcome: "summary",
        status: "138",
        envelopes: 1,
        reused: 0,
        documentId: null,
      }),
      uncertain: false,
    });
    await using screen = await render(
      <Captures
        org={operator}
        companyId={"company" as never}
        recovery="sandbox:op1"
        onRecovery={() => undefined}
      />,
      { convex },
    );
    await expect.element(screen.getByText("Só o resumo")).toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Ver o resumo em Documentos" }))
      .toBeVisible();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(375);
  });
});
