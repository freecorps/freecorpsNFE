// O índice das seções gruda no topo e a âncora para abaixo dele. O quanto ele cobre sai da quebra
// de linha e do que mais fica fixo no topo, que só o navegador calcula.
import { afterEach, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render } from "../../test/render";
import { AppShell } from "../organizations/app-shell";
import { IssuanceDetail } from "./issuances";
import type { IssuanceScope } from "./municipality";

const [width, height] = [innerWidth, innerHeight];
// A página do Chromium é a mesma para os outros arquivos da suíte.
afterEach(() => page.viewport(width, height));

const createdAt = Date.UTC(2026, 9, 8, 15);
const scope = {
  organizationId: "org",
  companyId: "company",
  environment: "sandbox",
} as unknown as IssuanceScope;
const detail = {
  issuance: {
    id: "i1",
    operationId: "op",
    operationState: "succeeded",
    state: "authorized",
    transport: "simulated",
    target: "sefin-nacional",
    series: "1",
    number: 7,
    issueDate: "2026-10-05",
    competence: "2026-10",
    market: "domestic",
    amount: { currency: "BRL", value: "1500.25" },
    serviceBrl: "1500.25",
    accessKey: null,
    nfseNumber: null,
    rejections: [],
    artifacts: [],
    cancellation: null,
    createdAt,
    updatedAt: createdAt,
  },
  snapshot: {
    acceptedAt: createdAt,
    dhEmi: "2026-10-05T12:00:00-03:00",
    dCompet: "2026-10-05",
    issuer: { cnpj: "11222333000181", name: "Prestador Sintético", email: null },
    profileVersion: 1,
    municipalityCode: "3550308",
    activity: { code: "licenca", label: "Licenciamento sintético", cTribNac: "010501", nbs: null },
    taker: {
      kind: "national",
      document: "11444777000161",
      name: "Tomador Sintético Ltda",
      email: null,
      address: {
        municipalityCode: "3550308",
        postalCode: "01001000",
        street: "Praça da Sé",
        number: "100",
        complement: null,
        district: "Sé",
      },
    },
    description: "Licença de uso",
    iss: { rate: "2.50", withheld: false, amount: "37.51" },
  },
  events: [],
  canCancel: true,
};

for (const size of [320, 390, 1280])
  it(`a ${size} px, o índice fica à vista e não cobre a seção escolhida`, async () => {
    await page.viewport(size, 700);
    const convex = new FakeConvex();
    convex.answer(api.issuanceConsole.detail, detail);
    await using screen = await render(
      <AppShell
        account={{ name: "Pessoa Sintética", role: "Conta" }}
        tools={{ diagnostics: false, prototype: false, components: false }}
        deployment={{ environment: "sandbox", confirmed: true }}
        version="abcdef1234"
        onSignOut={() => undefined}
        signingOut={false}
      >
        <IssuanceDetail scope={scope} issuanceId="i1" />
      </AppShell>,
      { convex },
    );
    const index = screen.getByRole("navigation", { name: "Seções da emissão" });
    await index.getByRole("link", { name: "Valores" }).click();
    const top = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().top;
    await expect.poll(() => top("#issuance-values-section")).toBeLessThan(200);
    const box = index.element().getBoundingClientRect();
    expect(top("#issuance-values-section")).toBeGreaterThanOrEqual(box.bottom);
    // Nem a faixa do Sandbox nem a barra do telefone passam por cima do índice.
    const fixed = [".app-env-banner", ".app-topbar"]
      .map((selector) => document.querySelector(selector)?.getBoundingClientRect().bottom ?? 0)
      .reduce((a, b) => Math.max(a, b));
    expect(box.top).toBeGreaterThanOrEqual(fixed);
    expect(document.documentElement.scrollWidth).toBe(size);
  });

it("o pedido de cancelamento abre no primeiro campo e devolve o foco ao botão (#1363)", async () => {
  const convex = new FakeConvex();
  convex.answer(api.issuanceConsole.detail, detail);
  await using _screen = await render(<IssuanceDetail scope={scope} issuanceId="i1" />, { convex });
  const open = page.getByRole("button", { name: "Cancelar NFS-e", exact: true });
  await expect.element(open).toBeVisible();
  (open.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByLabelText("Motivo", { exact: true })).toHaveFocus();
  await page.getByRole("button", { name: "Voltar", exact: true }).click();
  await expect.element(open).toHaveFocus();
});
