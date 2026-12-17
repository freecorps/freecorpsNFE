// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import { NfseProfile } from "./nfse-profile";
import { validateProfile } from "./nfse-profile-draft";
import { discardDrafts } from "../lib/form-drafts";
import { COM_EXT_DEFAULT_CODES } from "../../../../platform/convex/lib/nfseProfileRules";

/** `COM_EXT_DEFAULTS` as the server stores a group. */
const COM_EXT_NUMBERS = {
  mdPrestacao: 1,
  vincPrest: 0,
  mecAFComexP: "01",
  mecAFComexT: "01",
  movTempBens: 1,
  mdic: 0,
};

const state = vi.hoisted(() => ({
  profile: undefined as Record<string, unknown> | null | undefined,
  sequences: [] as Array<Record<string, unknown>> | undefined,
  references: vi.fn((_args: Record<string, unknown>): unknown => undefined),
  mutate: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args: Record<string, unknown>) => {
    const name = getFunctionName(fn);
    if (name === "nfseProfiles:sequences") return state.sequences;
    if (name === "references:search") return state.references(args);
    return state.profile;
  },
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
    state.mutate(getFunctionName(fn), args),
}));
type Props = Parameters<typeof NfseProfile>[0];
const org = {
  id: "org",
  slug: "org",
  membershipId: "m1",
  membershipVersion: 1,
} as unknown as Props["org"];
const company = (manage: boolean) =>
  ({
    id: "company",
    kind: "declared",
    accessVersion: "a1",
    address: { state: "SP" },
    capabilities: { read: true, manage, operateDocuments: manage },
  }) as unknown as Props["company"];
const saved = {
  municipalityCode: "3550308",
  opSimpNac: 3,
  regApTribSN: 1,
  regEspTrib: 0,
  dpsSeries: "1",
  activities: [
    {
      code: "licenca",
      label: "Licenciamento sintético",
      cnae: "6202300",
      lc116Item: "01.05",
      cTribNac: "010501",
    },
  ],
  version: 2,
  updatedAt: 1,
};
afterEach(() => {
  cleanup();
  // Unsaved edits stay in this tab's memory across remounts; each test starts without them.
  discardDrafts();
  vi.useRealTimers();
  vi.resetAllMocks();
  state.profile = undefined;
  state.sequences = [];
});
const submit = (name: RegExp | string) =>
  act(async () => {
    fireEvent.submit(screen.getByRole("button", { name }).closest("form")!);
  });
async function openForm(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}
const flushFrames = () => act(() => new Promise((resolve) => requestAnimationFrame(resolve)));

it("mostra carregamento e deixa claro que salvar não emite e onde fica a emissão em sandbox", () => {
  render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  expect(screen.getByRole("status").textContent).toContain("Carregando perfil de emissão");
  const note = screen.getByRole("note").textContent;
  expect(note).toContain("salvar não emite");
  expect(note).toContain("sem validade fiscal");
  expect(note).toContain("Produção fica desligada");
});

it("sem perfil, quem só lê vê o estado vazio, nenhum formulário e o passo seguinte explicado", () => {
  state.profile = null;
  render(<NfseProfile org={org} company={company(false)} contextKey="k" />);
  expect(screen.getByText(/Um proprietário ou administrador pode criá-lo/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /perfil/ })).toBeNull();
  expect(screen.getByText(/Somente leitura/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "2. Numeração da DPS" })).toBeTruthy();
  expect(screen.getByText(/Disponível depois de salvar o perfil/).textContent).toContain(
    "trava na primeira emissão",
  );
});

it("mostra e edita a regra de câmbio da exportação, com o padrão quando o perfil não tem", async () => {
  state.profile = saved;
  state.mutate.mockResolvedValue({ version: 3, changed: true });
  render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  expect(
    screen.getByText(
      /^PTAX de venda do dia útil anterior à data da emissão, com o valor em reais arredondado ao centavo mais próximo\./,
    ),
  ).toBeTruthy();
  expect(screen.getByText("Regra padrão da plataforma.")).toBeTruthy();
  await openForm("Editar perfil");
  const choose = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  expect((screen.getByLabelText("Cotação PTAX") as HTMLSelectElement).value).toBe("sale");
  choose("Cotação PTAX", "purchase");
  choose("Arredondamento em reais", "truncate");
  expect((screen.getByLabelText("Data de referência da PTAX") as HTMLSelectElement).value).toBe(
    "issue",
  );
  choose("Data de referência da PTAX", "invoice");
  await submit("Salvar perfil");
  expect(state.mutate).toHaveBeenCalledWith(
    "nfseProfiles:save",
    expect.objectContaining({
      exchangeRule: { quote: "purchase", rounding: "truncate", reference: "invoice" },
    }),
  );
});

it("o erro do servidor aponta o campo da atividade, não só o índice", async () => {
  state.profile = null;
  state.mutate.mockRejectedValueOnce(new ConvexError({ code: "DUPLICATE_ACTIVITY", activity: 0 }));
  render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  await openForm("Criar perfil de emissão");
  const fill = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fill("Código IBGE do município", "3550308");
  fill("Série da DPS", "1");
  fill("Código interno", "licenca");
  fill("Rótulo", "Licenciamento");
  fill("CNAE", "6202-3/00");
  fill("Item da LC 116", "01.05");
  fill("Código de tributação nacional", "010501");
  // The regime of the Simples only appears for ME/EPP.
  expect(screen.queryByLabelText("Regime de apuração no Simples Nacional")).toBeNull();
  await submit(/^Criar perfil$/);
  expect(state.mutate).toHaveBeenCalledWith(
    "nfseProfiles:save",
    expect.objectContaining({
      organizationId: "org",
      companyId: "company",
      expectedVersion: 0,
      municipalityCode: "3550308",
      opSimpNac: 1,
      dpsSeries: "1",
    }),
  );
  const args = state.mutate.mock.calls[0]![1] as Record<string, unknown>;
  expect(args).not.toHaveProperty("regApTribSN");
  expect(args).not.toHaveProperty("municipalRegistration");
  const code = screen.getByLabelText("Código interno");
  expect(code.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById("nfse-activity-0-code-error")!.textContent).toContain(
    "Atividade repetida",
  );
  expect(screen.getByRole("alert").textContent).toContain("Atividade 1, Código interno");
  expect(
    (screen.getByRole("button", { name: /^Criar perfil$/ }) as HTMLButtonElement).disabled,
  ).toBe(false);
});

it("valida as regras do servidor em todos os campos de uma vez", () => {
  const errors = validateProfile(
    {
      municipalRegistration: "",
      issuerEmail: "sem-arroba",
      municipalityCode: "3304557",
      opSimpNac: 1,
      regApTribSN: 1,
      regEspTrib: 0,
      dpsSeries: "0",
      campinasDpsSeries: "5",
      exchangeQuote: "sale" as const,
      // A recovered draft with a value the selects never offer.
      exchangeRounding: "half-even" as never,
      exchangeReference: "payment" as never,
      activities: [
        {
          code: "a",
          label: "A",
          cnae: "6202300",
          lc116Item: "01.05",
          cTribNac: "010601",
          nbs: "",
          cTribMun: "",
          cTribMunAtSefin: "",
          cPaisPrestacaoFromTaker: "",
          cPaisResultOmitted: "",
          approxTaxFederal: "",
          approxTaxState: "",
          ibsCIndOp: "100501",
          ibsCst: "",
          ibsCClassTrib: "000001",
          ...COM_EXT_DEFAULT_CODES,
          // Only the produção restrita layout knows 5; the select never offers it.
          mdPrestacao: "5",
          // A recovered draft: retention without the CST.
          pisCofinsCst: "",
          pisCofinsRetention: "2",
          description: "",
        },
        {
          code: "b",
          label: "B",
          cnae: "6202300",
          lc116Item: "01.05",
          cTribNac: "010501",
          nbs: "",
          cTribMun: "",
          cTribMunAtSefin: "",
          ibsCIndOp: "",
          ibsCst: "",
          ibsCClassTrib: "",
          cPaisPrestacaoFromTaker: "",
          cPaisResultOmitted: "",
          approxTaxFederal: "",
          approxTaxState: "",
          ...COM_EXT_DEFAULT_CODES,
          // Codes the selects never offer: outside the XSD table, and a withheld type.
          pisCofinsCst: "10",
          pisCofinsRetention: "1",
          description: "",
        },
      ],
    },
    "SP",
  );
  expect(errors).toEqual({
    "nfse-municipality": expect.stringContaining("município de SP"),
    "nfse-email": expect.stringContaining("e-mail"),
    "nfse-series": expect.stringContaining("não pode ser zero"),
    "nfse-campinas-series": expect.stringContaining("10001"),
    // Each invalid choice points at its own field.
    "nfse-exchange-rounding": expect.stringContaining("regra de câmbio"),
    "nfse-exchange-reference": expect.stringContaining("regra de câmbio"),
    "nfse-activity-0-cTribNac": expect.stringContaining("começar pelo item"),
    "nfse-activity-0-ibsCst": "A classificação IBS/CBS exige os três campos.",
    "nfse-activity-0-mdPrestacao": expect.stringContaining("comExt"),
    "nfse-activity-0-pisCofinsCst": expect.stringContaining("para informar o tipo de retenção"),
    "nfse-activity-1-pisCofinsCst": expect.stringContaining("tabela da NFS-e nacional"),
    "nfse-activity-1-pisCofinsRetention": expect.stringContaining("não retidos"),
  });
});

it("o gestor edita o perfil existente com a versão esperada e volta ao resumo", async () => {
  state.profile = saved;
  state.mutate.mockResolvedValueOnce({ version: 2, changed: false });
  render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  expect(screen.queryByLabelText("Regime de apuração no Simples Nacional")).toBeNull();
  await openForm("Editar perfil");
  expect(screen.getByLabelText("Regime de apuração no Simples Nacional")).toBeTruthy();
  await submit(/Salvar perfil/);
  expect(state.mutate).toHaveBeenCalledWith(
    "nfseProfiles:save",
    expect.objectContaining({ expectedVersion: 2, regApTribSN: 1 }),
  );
  expect(screen.getByText("Nenhuma alteração para salvar.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Salvar perfil/ })).toBeNull();
  await flushFrames();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Editar perfil" }));
});

it("envia e-mail, série de Campinas, cTribMun e IBS/CBS só quando preenchidos", async () => {
  state.profile = {
    ...saved,
    issuerEmail: "fiscal@prestador.example",
    campinasDpsSeries: "10001",
    activities: [
      {
        ...saved.activities[0],
        cTribMun: "001",
        ibsCbs: { cIndOp: "100501", cst: "000", cClassTrib: "000001" },
      },
    ],
  };
  state.mutate.mockResolvedValueOnce({ version: 3, changed: true });
  render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  await openForm("Editar perfil");
  // An incomplete IBS/CBS group stays in the form and names the missing field.
  fireEvent.change(screen.getByLabelText("IBS/CBS: CST (opcional)"), { target: { value: "" } });
  await submit(/Salvar perfil/);
  expect(state.mutate).not.toHaveBeenCalled();
  expect(document.getElementById("nfse-activity-0-ibsCst-error")!.textContent).toContain(
    "três campos",
  );
  fireEvent.change(screen.getByLabelText("IBS/CBS: CST (opcional)"), { target: { value: "000" } });
  await submit(/Salvar perfil/);
  const args = state.mutate.mock.calls[0]![1] as {
    issuerEmail?: string;
    campinasDpsSeries?: string;
    activities: Array<Record<string, unknown>>;
  };
  expect(args.issuerEmail).toBe("fiscal@prestador.example");
  expect(args.campinasDpsSeries).toBe("10001");
  expect(args.activities[0]).toMatchObject({
    cTribMun: "001",
    ibsCbs: { cIndOp: "100501", cst: "000", cClassTrib: "000001" },
  });
  expect(screen.getByText(/Próximo passo: confira a numeração da DPS/)).toBeTruthy();
});

it("envia o cTribMun à Sefin só marcado e com o código, e o resumo diz isso", async () => {
  state.profile = saved;
  state.mutate.mockResolvedValueOnce({ version: 3, changed: true });
  const { unmount } = render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  await openForm("Editar perfil");
  const option = screen.getByLabelText(/Enviar o código municipal também à Sefin Nacional/);
  expect((option as HTMLInputElement).checked).toBe(false);
  fireEvent.click(option);
  // Checked without the code: the form points to the code and sends nothing.
  await submit(/Salvar perfil/);
  expect(state.mutate).not.toHaveBeenCalled();
  expect(document.getElementById("nfse-activity-0-cTribMun-error")!.textContent).toContain(
    "também à Sefin Nacional",
  );
  fireEvent.change(screen.getByLabelText("Código de tributação municipal (opcional)"), {
    target: { value: "001" },
  });
  await submit(/Salvar perfil/);
  const args = state.mutate.mock.calls[0]![1] as { activities: Array<Record<string, unknown>> };
  expect(args.activities[0]).toMatchObject({ cTribMun: "001", cTribMunAtSefin: true });
  unmount();
  state.profile = {
    ...saved,
    activities: [{ ...saved.activities[0]!, cTribMun: "001", cTribMunAtSefin: true }],
  };
  render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  expect(screen.getByText(/Tributação municipal 001, também na Sefin Nacional/)).toBeTruthy();
});

it("as opções de exportação saem desmarcadas, vão só marcadas e o resumo as mostra", async () => {
  state.profile = saved;
  state.mutate.mockResolvedValue({ version: 3, changed: true });
  const { unmount } = render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  await openForm("Editar perfil");
  const group = screen.getByRole("group", { name: "Só na exportação" });
  const place = within(group).getByLabelText(/Local da prestação no país do tomador/);
  const result = within(group).getByLabelText(/Omitir o país do resultado/);
  expect((place as HTMLInputElement).checked).toBe(false);
  expect((result as HTMLInputElement).checked).toBe(false);
  // Unchecked, the activity goes without them, like a profile saved before #474.
  await submit(/Salvar perfil/);
  const plain = state.mutate.mock.calls[0]![1] as { activities: Array<Record<string, unknown>> };
  expect(plain.activities[0]).not.toHaveProperty("cPaisPrestacaoFromTaker");
  expect(plain.activities[0]).not.toHaveProperty("cPaisResultOmitted");
  unmount();
  state.mutate.mockClear();
  const again = render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  await openForm("Editar perfil");
  fireEvent.click(screen.getByLabelText(/Local da prestação no país do tomador/));
  fireEvent.click(screen.getByLabelText(/Omitir o país do resultado/));
  await submit(/Salvar perfil/);
  const args = state.mutate.mock.calls[0]![1] as { activities: Array<Record<string, unknown>> };
  expect(args.activities[0]).toMatchObject({
    cPaisPrestacaoFromTaker: true,
    cPaisResultOmitted: true,
  });
  again.unmount();
  state.profile = {
    ...saved,
    activities: [
      { ...saved.activities[0]!, cPaisPrestacaoFromTaker: true, cPaisResultOmitted: true },
    ],
  };
  render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  expect(
    screen.getByText(
      "Na exportação: local da prestação no país do tomador · sem país do resultado",
    ),
  ).toBeTruthy();
});

it("envia os tributos aproximados com vírgula como ponto, o vazio como zero, e o resumo os mostra", async () => {
  state.profile = saved;
  state.mutate.mockResolvedValueOnce({ version: 3, changed: true });
  const { unmount } = render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  await openForm("Editar perfil");
  const federal = screen.getByLabelText("Tributos federais aproximados, em % (opcional)");
  expect(federal.getAttribute("inputmode")).toBe("decimal");
  fireEvent.change(federal, { target: { value: "100,5" } });
  await submit(/Salvar perfil/);
  expect(state.mutate).not.toHaveBeenCalled();
  expect(document.getElementById("nfse-activity-0-approxTaxFederal-error")!.textContent).toContain(
    "de 0 a 100",
  );
  fireEvent.change(federal, { target: { value: "3,45" } });
  await submit(/Salvar perfil/);
  const args = state.mutate.mock.calls[0]![1] as { activities: Array<Record<string, unknown>> };
  expect(args.activities[0]).toMatchObject({ approxTaxRates: { federal: "3.45", state: "0" } });
  unmount();
  state.profile = {
    ...saved,
    activities: [{ ...saved.activities[0]!, approxTaxRates: { federal: "3.45", state: "0.00" } }],
  };
  render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  expect(screen.getByText(/Tributos aproximados: federais 3,45% · estaduais 0,00%/)).toBeTruthy();
});

it("envia o PIS/COFINS só com o CST, oferece só retenções sem retenção e o resumo mostra", async () => {
  state.profile = saved;
  state.mutate.mockResolvedValueOnce({ version: 3, changed: true });
  const { unmount } = render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  await openForm("Editar perfil");
  const cst = screen.getByLabelText("PIS/COFINS: CST (opcional)") as HTMLSelectElement;
  const retention = screen.getByLabelText(
    "PIS/COFINS: tipo de retenção (opcional)",
  ) as HTMLSelectElement;
  expect(cst.value).toBe("");
  // Every CST of the XSD, plus "não informar"; only the two types without retention.
  expect(cst.options).toHaveLength(35);
  // In code order: "00" first, though integer-like keys come first in the table object.
  expect([...cst.options].slice(0, 3).map((o) => o.value)).toEqual(["", "00", "01"]);
  expect(cst.options[cst.options.length - 1]!.value).toBe("99");
  expect([...retention.options].map((o) => o.value)).toEqual(["", "0", "2"]);
  fireEvent.change(retention, { target: { value: "2" } });
  // Retention without the CST: the form points to the CST and sends nothing.
  await submit(/Salvar perfil/);
  expect(state.mutate).not.toHaveBeenCalled();
  expect(document.getElementById("nfse-activity-0-pisCofinsCst-error")!.textContent).toContain(
    "para informar o tipo de retenção",
  );
  fireEvent.change(cst, { target: { value: "00" } });
  await submit(/Salvar perfil/);
  const args = state.mutate.mock.calls[0]![1] as { activities: Array<Record<string, unknown>> };
  expect(args.activities[0]!.pisCofins).toEqual({ cst: "00", tpRetPisCofins: "2" });
  unmount();
  state.profile = {
    ...saved,
    activities: [{ ...saved.activities[0]!, pisCofins: { cst: "00", tpRetPisCofins: "2" } }],
  };
  render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  expect(screen.getByText("PIS/COFINS: CST 00 · PIS/COFINS Não Retidos")).toBeTruthy();
});

it("remover uma atividade pede confirmação e devolve o foco", async () => {
  state.profile = {
    ...saved,
    activities: [saved.activities[0], { ...saved.activities[0], code: "outra", cnae: "6201501" }],
  };
  render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  await openForm("Editar perfil");
  expect(screen.getAllByRole("group", { name: /Atividade/ })).toHaveLength(2);
  // A click focuses the button in the browser; jsdom does not.
  screen.getByRole("button", { name: "Remover atividade 2" }).focus();
  fireEvent.click(screen.getByRole("button", { name: "Remover atividade 2" }));
  await flushFrames();
  const dialog = screen.getByRole("alertdialog", { name: "Remover a atividade 2 do formulário?" });
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancelar" }));
  fireEvent.keyDown(dialog, { key: "Escape" });
  await flushFrames();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remover atividade 2" }));
  fireEvent.click(screen.getByRole("button", { name: "Remover atividade 2" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar remoção" }));
  });
  await flushFrames();
  expect(screen.queryByText("Atividade 2")).toBeNull();
  expect(document.activeElement?.textContent).toBe("Atividade 1");
});

it("sem a tabela de municípios, o código continua editável e o motivo aparece", async () => {
  state.profile = null;
  state.references.mockImplementation(() => ({
    unavailable: true,
    dataset: "municipalities",
    date: "2026-10-08",
  }));
  render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  await openForm("Criar perfil de emissão");
  fireEvent.change(screen.getByLabelText("Código IBGE do município"), {
    target: { value: "3550308" },
  });
  expect(screen.getByText(/Tabela de municípios indisponível agora/)).toBeTruthy();
  expect(screen.getByLabelText("Código IBGE do município")).toBeTruthy();
});

it("mostra a numeração, explica a trava e define o número inicial só nas séries livres", async () => {
  state.profile = saved;
  state.sequences = [
    { environment: "sandbox", series: "1", start: 1, next: 4, locked: true, startSetAt: null },
    { environment: "production", series: "1", start: 1, next: 1, locked: false, startSetAt: null },
  ];
  state.mutate.mockRejectedValueOnce(new ConvexError({ code: "DPS_START_LOCKED" }));
  render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  // The description does not promise number 1 when a row may start elsewhere.
  const card = screen.getByRole("region", { name: "2. Numeração da DPS" });
  expect(card.textContent).toContain("Ela começa no número 1 ou no que você definir");
  expect(card.textContent).not.toContain("salvo se você definir outro");
  expect(screen.getByText("Começa em 1 · próximo número 4")).toBeTruthy();
  expect(screen.getByText("Numeração em uso")).toBeTruthy();
  expect(screen.getByText(/Travado: a plataforma já reservou/)).toBeTruthy();
  expect(screen.getByText(/Pode mudar até a primeira emissão/)).toBeTruthy();
  const select = screen.getByLabelText("Série e ambiente") as HTMLSelectElement;
  expect([...select.options].map((option) => option.textContent)).toEqual(["Série 1 · Produção"]);
  // The locked series is missing from the select, and the select says why.
  expect(select.getAttribute("aria-describedby")).toBe("nfse-start-series-help");
  expect(document.getElementById("nfse-start-series-help")!.textContent).toBe(
    "Séries com numeração em uso não aparecem aqui: o número inicial delas já travou.",
  );
  const input = screen.getByLabelText("Número inicial");
  fireEvent.change(input, { target: { value: "0" } });
  await submit("Definir número inicial");
  expect(state.mutate).not.toHaveBeenCalled();
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById("nfse-start-number-error")!.textContent).toContain(
    "número inteiro",
  );
  fireEvent.change(input, { target: { value: "120" } });
  await submit("Definir número inicial");
  expect(state.mutate).toHaveBeenCalledWith("nfseProfiles:setDpsStart", {
    organizationId: "org",
    companyId: "company",
    environment: "production",
    series: "1",
    start: 120,
  });
  expect(screen.getByRole("alert").textContent).toContain("não muda mais");
});

describe("rascunho do perfil (#31)", () => {
  const series = () => screen.getByLabelText<HTMLInputElement>("Série da DPS");
  const saveButton = () => screen.getByRole<HTMLButtonElement>("button", { name: /Salvar perfil/ });
  async function editSeries(value: string) {
    await openForm("Editar perfil");
    fireEvent.change(series(), { target: { value } });
  }

  it("uma versão nova com alterações locais vira conflito; manter as minhas salva sobre ela", async () => {
    state.profile = saved;
    state.mutate.mockResolvedValue({ version: 4, changed: true });
    const view = render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
    await editSeries("7");
    state.profile = {
      ...saved,
      version: 3,
      dpsSeries: "5",
      opSimpNac: 1,
      exchangeRule: { quote: "purchase", rounding: "half-up" },
    };
    view.rerender(<NfseProfile org={org} company={company(true)} contextKey="k-nova" />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "Outra sessão salvou o perfil de emissão enquanto você editava",
    );
    expect(series().value).toBe("7");
    expect(saveButton().disabled).toBe(true);
    const rows = within(alert)
      .getAllByRole("row")
      .map((row) => row.textContent);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/Situação no Simples Nacional.*Não optante.*Optante ME\/EPP/),
        expect.stringMatching(/Série da DPS.*5.*7/),
        expect.stringMatching(/Cotação PTAX.*Compra.*Venda/),
      ]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Manter minhas alterações" }));
    await submit(/Salvar perfil/);
    expect(state.mutate).toHaveBeenCalledWith(
      "nfseProfiles:save",
      expect.objectContaining({ expectedVersion: 3, dpsSeries: "7", opSimpNac: 3 }),
    );
  });

  it("um salvamento que a queda interrompeu volta como a própria versão, mesmo normalizada", async () => {
    state.profile = saved;
    let resolve: (value: { version: number; changed: boolean }) => void = () => {};
    state.mutate.mockImplementation(() => new Promise((done) => (resolve = done)));
    const first = render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
    await openForm("Editar perfil");
    // Apuração 2, then not an ME/EPP: the server drops the apuração and reads it back as 1.
    fireEvent.change(screen.getByLabelText("Regime de apuração no Simples Nacional"), {
      target: { value: "2" },
    });
    fireEvent.change(screen.getByLabelText("Situação no Simples Nacional"), {
      target: { value: "1" },
    });
    await submit(/Salvar perfil/);
    first.unmount();
    const { regApTribSN: _dropped, ...rest } = saved;
    state.profile = { ...rest, opSimpNac: 1, version: 3 };
    render(<NfseProfile org={org} company={company(true)} contextKey="k2" />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(saveButton().disabled).toBe(true);
    await act(async () => resolve({ version: 3, changed: true }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Recuperamos as alterações que você ainda não salvou")).toBeNull();
    expect(saveButton().disabled).toBe(false);
  });

  it("descartar as minhas mostra a versão salva por outra sessão", async () => {
    state.profile = saved;
    const view = render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
    await editSeries("7");
    state.profile = { ...saved, version: 3, dpsSeries: "5" };
    view.rerender(<NfseProfile org={org} company={company(true)} contextKey="k-nova" />);
    fireEvent.click(
      screen.getByRole("button", { name: "Descartar as minhas e usar a versão salva" }),
    );
    expect(series().value).toBe("5");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

it("a recusa do servidor a um código comExt reabre o trecho e aponta o campo", async () => {
  state.profile = saved;
  state.mutate.mockRejectedValueOnce(
    new ConvexError({ code: "INVALID_COMEXT", activity: 0, field: "mecAFComexT" }),
  );
  render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  await openForm("Editar perfil");
  const section = screen.getByText("Exportação: grupo comExt").closest("details")!;
  expect(section.open).toBe(false);
  await submit(/Salvar perfil/);
  expect(section.open).toBe(true);
  expect(document.getElementById("nfse-activity-0-mecAFComexT-error")!.textContent).toContain(
    "comExt",
  );
});

it("um código comExt fora da lista aparece como está e trava o envio no campo", async () => {
  // A value the selects never offer, as a recovered draft could bring.
  state.profile = {
    ...saved,
    activities: [{ ...saved.activities[0]!, comExt: { ...COM_EXT_NUMBERS, mdic: 2 } }],
  };
  render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  await openForm("Editar perfil");
  const mdic = screen.getByLabelText("Envio ao MDIC") as HTMLSelectElement;
  expect(mdic.value).toBe("2");
  expect(mdic.selectedOptions[0]!.textContent).toBe("2: código fora do leiaute");
  await submit(/Salvar perfil/);
  expect(state.mutate).not.toHaveBeenCalled();
  expect(document.getElementById("nfse-activity-0-mdic-error")!.textContent).toContain("comExt");
});

it("remover uma atividade não passa a abertura do trecho comExt para a que sobe de posição", async () => {
  state.profile = {
    ...saved,
    activities: [
      saved.activities[0]!,
      {
        ...saved.activities[0]!,
        code: "outra",
        cnae: "6201501",
        comExt: { ...COM_EXT_NUMBERS, vincPrest: 3 },
      },
    ],
  };
  render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  await openForm("Editar perfil");
  const sections = () =>
    screen.getAllByText(/^Exportação: grupo comExt/).map((text) => text.closest("details")!);
  expect(sections().map((section) => section.open)).toEqual([false, true]);
  fireEvent.click(screen.getByRole("button", { name: "Remover atividade 1" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar remoção" }));
  });
  await flushFrames();
  // The off-default activity is now the first one, and its section stays open.
  expect(sections().map((section) => section.open)).toEqual([true]);
  expect(screen.getByText("Exportação: grupo comExt (fora do padrão)")).toBeTruthy();
});
