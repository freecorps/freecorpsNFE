import { page } from "vite-plus/test/browser";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render } from "../../test/render";
import { IssuanceForm } from "./issuance-form";
import type { IssuanceScope } from "./municipality";

const scope = {
  organizationId: "org",
  companyId: "company",
  environment: "sandbox",
} as unknown as IssuanceScope;
afterEach(() => vi.useRealTimers());

describe("saída da correção sem resposta (#1400)", () => {
  it("pergunta antes de sair mesmo quando a correção foi enviada como abriu", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 9, 8, 15));
    const convex = new FakeConvex();
    convex.answer(api.nfseProfiles.get, {
      opSimpNac: 1,
      issuerEmail: "fiscal@prestador.example",
      activities: [
        {
          code: "licenca",
          label: "Licenciamento sintético",
          cnae: "6202300",
          lc116Item: "01.05",
          cTribNac: "010501",
        },
      ],
      version: 1,
    });
    convex.answer(api.issuanceConsole.resubmission, {
      activityCode: "licenca",
      competence: "2026-09",
      issuerEmail: "fiscal@prestador.example",
      market: "domestic",
      taker: {
        kind: "national",
        document: "11444777000161",
        name: "Tomador Sintético Ltda",
        address: {
          municipalityCode: "3550308",
          postalCode: "01001000",
          street: "Praça da Sé",
          number: "100",
          district: "Sé",
        },
      },
      description: "Licença de uso",
      amount: { currency: "BRL", value: "1500.25" },
      issRate: "2.5000",
      issWithheld: false,
    });
    convex.handle(api.issuanceConsole.request, () => {
      throw new Error("resposta perdida");
    });
    const onCancel = vi.fn();
    await using screen = await render(
      <IssuanceForm
        contextKey="k"
        scope={scope}
        transport="simulated"
        onCreated={() => {}}
        onCancel={onCancel}
        correction={{ issuanceId: "i1", label: "DPS série 1 nº 7" }}
      />,
      { convex },
    );
    await screen.getByRole("button", { name: "Pedir emissão" }).click();
    await expect.element(screen.getByText(/Não foi possível confirmar o pedido/)).toBeVisible();
    await screen.getByRole("button", { name: "Descartar" }).click();
    await expect
      .element(page.getByRole("alertdialog", { name: "Sair sem ver a resposta?" }))
      .toBeVisible();
    expect(onCancel).not.toHaveBeenCalled();
  });
});
