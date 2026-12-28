// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import { NfseProfile } from "./nfse-profile";
import { discardDrafts } from "../lib/form-drafts";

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

it("mostra e edita a regra de câmbio da exportação, com o padrão quando o perfil não tem", async () => {
  state.profile = saved;
  state.mutate.mockResolvedValue({ version: 3, changed: true });
  render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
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
});

it("a permanência no Emissor Nacional só aparece para não optante de São Paulo e pode ser retirada", async () => {
  const { regApTribSN: _sn, ...rest } = saved;
  state.profile = { ...rest, opSimpNac: 1, formerSimples: true };
  state.mutate.mockResolvedValue({ version: 3, changed: true });
  render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  const label = "Saiu do Simples Nacional e continua no Emissor Nacional";
  const option = { name: new RegExp(`^${label}`) };
  expect(screen.getByText(`${label}.`)).toBeTruthy();
  await openForm("Editar perfil");
  const regime = screen.getByLabelText("Situação no Simples Nacional");
  fireEvent.change(regime, { target: { value: "3" } });
  expect(screen.queryByRole("checkbox", option)).toBeNull();
  fireEvent.change(regime, { target: { value: "1" } });
  const box = screen.getByRole("checkbox", option) as HTMLInputElement;
  expect(box.checked).toBe(true);
  await submit(/Salvar perfil/);
  expect(state.mutate.mock.calls[0]![1]).toMatchObject({ opSimpNac: 1, formerSimples: true });
  await openForm("Editar perfil");
  fireEvent.click(screen.getByRole("checkbox", option));
  await submit(/Salvar perfil/);
  expect(state.mutate.mock.calls[1]![1]).not.toHaveProperty("formerSimples");
});

it("o aviso de IBS/CBS vira com o dia de Brasília, com o formulário aberto (#1400)", () => {
  vi.useFakeTimers();
  // 23:58 of 28/02/2027 in Brasília; the Simples requirement starts on 01/03/2027.
  vi.setSystemTime(Date.UTC(2027, 2, 1, 2, 58));
  state.profile = saved;
  render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  fireEvent.click(screen.getByRole("button", { name: "Editar perfil" }));
  const notice = /Exportação que já exige a classificação/;
  expect(screen.queryByText(notice)).toBeNull();
  act(() => {
    vi.advanceTimersByTime(3 * 60_000);
  });
  expect(screen.getByText(notice)).toBeTruthy();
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
  fireEvent.change(screen.getByLabelText("Tributos municipais aproximados, em % (opcional)"), {
    target: { value: "2,01" },
  });
  await submit(/Salvar perfil/);
  const args = state.mutate.mock.calls[0]![1] as { activities: Array<Record<string, unknown>> };
  expect(args.activities[0]).toMatchObject({
    approxTaxRates: { federal: "3.45", state: "0", municipal: "2.01" },
  });
  unmount();
  state.profile = {
    ...saved,
    activities: [
      {
        ...saved.activities[0]!,
        approxTaxRates: { federal: "3.45", state: "0.00", municipal: "2.01" },
      },
    ],
  };
  render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  expect(
    screen.getByText(/Tributos aproximados: federais 3,45% · estaduais 0,00% · municipais 2,01%/),
  ).toBeTruthy();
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

it("mostra a numeração, explica a trava e define o número inicial só nas séries livres", async () => {
  state.profile = saved;
  state.sequences = [
    { environment: "sandbox", series: "1", start: 1, next: 4, locked: true, startSetAt: null },
    { environment: "production", series: "1", start: 1, next: 1, locked: false, startSetAt: null },
  ];
  state.mutate.mockRejectedValueOnce(new ConvexError({ code: "DPS_START_LOCKED" }));
  render(<NfseProfile org={org} company={company(true)} contextKey="k" />);
  const select = screen.getByLabelText("Série e ambiente") as HTMLSelectElement;
  expect([...select.options].map((option) => option.textContent)).toEqual(["Série 1 · Produção"]);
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

/** One series of the numbering in an environment, free unless `over` says otherwise. */
const sequence = (environment: string, series: string, over: Record<string, unknown> = {}) => ({
  environment,
  series,
  start: 1,
  next: 1,
  locked: false,
  startSetAt: null,
  ...over,
});
/** The company's screen with these series; `update` is the subscription answering again. */
function numbering(...rows: Array<Record<string, unknown>>) {
  state.profile = saved;
  state.sequences = rows;
  // New props each time: the screen is memoized, and the mocked query is no subscription.
  const ui = () => <NfseProfile org={{ ...org }} company={company(true)} contextKey="k" />;
  const { rerender } = render(ui());
  return {
    update: (...next: Array<Record<string, unknown>>) => {
      state.sequences = next;
      rerender(ui());
    },
    series: () => screen.getByLabelText<HTMLSelectElement>("Série e ambiente"),
    number: () => screen.getByLabelText<HTMLInputElement>("Número inicial"),
  };
}

describe("número inicial da DPS (#1284)", () => {
  it("série que trava no sandbox durante a edição não leva o número para a produção", async () => {
    const form = numbering(sequence("sandbox", "1"), sequence("production", "1"));
    fireEvent.change(form.number(), { target: { value: "500" } });
    form.update(sequence("sandbox", "1", { next: 2, locked: true }), sequence("production", "1"));
    await submit("Definir número inicial");
    expect(state.mutate).not.toHaveBeenCalled();
    expect(form.series().value).toBe("");
    expect(form.series().getAttribute("aria-invalid")).toBe("true");
    expect(form.number().value).toBe("");
    expect(screen.getByText(/A série 1 do sandbox teve um número reservado/)).toBeTruthy();

    fireEvent.change(form.series(), { target: { value: "production:1" } });
    expect(screen.queryByText(/teve um número reservado/)).toBeNull();
    fireEvent.change(form.number(), { target: { value: "70" } });
    state.mutate.mockResolvedValueOnce({ series: "1", start: 70, changed: true });
    await submit("Definir número inicial");
    expect(state.mutate).toHaveBeenCalledExactlyOnceWith("nfseProfiles:setDpsStart", {
      organizationId: "org",
      companyId: "company",
      environment: "production",
      series: "1",
      start: 70,
    });
    expect(screen.getByText("A série 1 da produção começa no número 70.")).toBeTruthy();
  });

  it("série livre que surge antes da editada não recebe o número digitado", async () => {
    const form = numbering(sequence("production", "1"));
    fireEvent.change(form.number(), { target: { value: "500" } });
    form.update(sequence("sandbox", "1"), sequence("production", "1"));
    state.mutate.mockResolvedValueOnce({ series: "1", start: 500, changed: true });
    await submit("Definir número inicial");
    expect(state.mutate).toHaveBeenCalledWith(
      "nfseProfiles:setDpsStart",
      expect.objectContaining({ environment: "production", series: "1", start: 500 }),
    );
  });

  it("trocar o sandbox pela produção no seletor não leva o número digitado", async () => {
    const form = numbering(sequence("sandbox", "1"), sequence("production", "1"));
    fireEvent.change(form.number(), { target: { value: "500" } });
    fireEvent.change(form.series(), { target: { value: "production:1" } });
    expect(form.number().value).toBe("");
    await submit("Definir número inicial");
    expect(state.mutate).not.toHaveBeenCalled();
  });

  it("perfil salvo por outra sessão não troca a série e o ambiente que a pessoa escolheu", () => {
    const rows = [sequence("sandbox", "1"), sequence("production", "1")];
    const form = numbering(...rows);
    fireEvent.change(form.series(), { target: { value: "production:1" } });
    fireEvent.change(form.number(), { target: { value: "500" } });
    state.profile = { ...saved, version: 3 };
    form.update(...rows);
    expect(form.series().value).toBe("production:1");
    expect(form.number().value).toBe("500");

    state.profile = { ...saved, version: 4, dpsSeries: "2" };
    form.update(sequence("sandbox", "2"), sequence("production", "2"));
    expect(screen.getByText(/A série 1 da produção saiu do perfil de emissão/)).toBeTruthy();
    expect(form.series().value).toBe("");
    expect(form.number().value).toBe("");
  });

  it("série esgotada aparece sem próximo número, e só a do perfil pede outra série", () => {
    const spent = { start: 999_999_999_999_999, next: null, locked: true };
    numbering(sequence("sandbox", "1", spent), sequence("sandbox", "2", spent));
    const [current, former] = screen
      .getAllByText(/^Série [12] · Sandbox/)
      .map((title) => title.closest("li")!.textContent);
    expect(current).toContain("Série esgotada");
    expect(current).toContain("escolha outra série no perfil de emissão");
    expect(current).not.toContain("próximo número");
    expect(former).toContain("Série esgotada");
    expect(former).not.toContain("escolha outra série");
    expect(former).toContain("não está em uso");
  });
});

describe("série da DPS fora do perfil (#1292)", () => {
  const options = (select: HTMLSelectElement) =>
    [...select.options].map((option) => option.textContent);
  /** What the list says of a series in an environment. */
  const row = (title: string) =>
    screen
      .getAllByRole("listitem")
      .map((item) => item.textContent!)
      .find((text) => text.startsWith(title))!;
  const both = (series: string) => [sequence("sandbox", series), sequence("production", series)];
  const started = sequence("sandbox", "1", { start: 500, next: 500, startSetAt: 1 });

  it("não aparece no seletor nem como livre, e a lista diz que não está em uso", () => {
    const form = numbering(started, sequence("sandbox", "2"), sequence("production", "2"));
    state.profile = { ...saved, version: 3, dpsSeries: "2" };
    form.update(started, ...both("2"));
    expect(options(form.series()).filter((text) => text !== "Escolha")).toEqual([
      "Série 2 · Sandbox",
      "Série 2 · Produção",
    ]);
    expect(row("Série 1 · Sandbox")).toContain("Começa em 500");
    expect(row("Série 1 · Sandbox")).toContain("não está em uso");
    expect(row("Série 1 · Sandbox")).not.toMatch(/livre|Pode mudar/);
    expect(row("Série 2 · Sandbox")).toContain("Número inicial livre");
    // Nothing of the profile is locked: the form has no locked series to explain.
    expect(screen.queryByText(/o número inicial delas já travou/)).toBeNull();
  });

  it("que já emitiu mantém a numeração na lista, sem aparecer em uso", () => {
    const issued = sequence("sandbox", "1", { next: 8, locked: true });
    const form = numbering(issued);
    state.profile = { ...saved, version: 3, dpsSeries: "2" };
    const locked = both("2").map((item) => ({ ...item, next: 2, locked: true }));
    form.update(issued, sequence("production", "1"), ...locked);
    expect(row("Série 1 · Sandbox")).toContain("próximo número 8");
    expect(row("Série 1 · Sandbox")).toContain("não está em uso");
    expect(row("Série 1 · Sandbox")).not.toContain("Numeração em uso");
    expect(row("Série 2 · Sandbox")).toContain("Numeração em uso");
    // The free series 1 of the production is out of the profile: there is no number to set.
    expect(screen.queryByLabelText("Série e ambiente")).toBeNull();
    expect(screen.getByText(/Todas as séries do perfil já têm número reservado/)).toBeTruthy();
  });

  it("troca com o formulário aberto descarta o número; de volta ao perfil, ela é oferecida", async () => {
    const form = numbering(started, sequence("production", "1"));
    fireEvent.change(form.number(), { target: { value: "700" } });
    state.profile = { ...saved, version: 3, dpsSeries: "2" };
    form.update(started, ...both("2"));
    expect(screen.getByText(/A série 1 do sandbox saiu do perfil de emissão/)).toBeTruthy();
    expect(form.series().value).toBe("");
    expect(form.number().value).toBe("");
    await submit("Definir número inicial");
    expect(state.mutate).not.toHaveBeenCalled();

    state.profile = { ...saved, version: 4 };
    form.update(started, sequence("production", "1"));
    expect(row("Série 1 · Sandbox")).toContain("Número inicial livre");
    fireEvent.change(form.series(), { target: { value: "sandbox:1" } });
    expect(screen.queryByText(/saiu do perfil de emissão/)).toBeNull();
    fireEvent.change(form.number(), { target: { value: "700" } });
    state.mutate.mockResolvedValueOnce({ series: "1", start: 700, changed: true });
    await submit("Definir número inicial");
    expect(state.mutate).toHaveBeenCalledExactlyOnceWith(
      "nfseProfiles:setDpsStart",
      expect.objectContaining({ environment: "sandbox", series: "1", start: 700 }),
    );
  });

  it("a série de Campinas do perfil continua oferecida", () => {
    const form = numbering(sequence("sandbox", "1"), sequence("sandbox", "10001"));
    state.profile = { ...saved, version: 3, campinasDpsSeries: "10001" };
    form.update(sequence("sandbox", "1"), sequence("sandbox", "10001"));
    expect(options(form.series())).toContain("Série 10001 · Sandbox");
    expect(row("Série 10001 · Sandbox")).toContain("Número inicial livre");
  });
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
});

it("empresa arquivada só lê o perfil, também para quem gerencia (#1040)", () => {
  state.profile = saved;
  render(<NfseProfile org={org} company={{ ...company(true), archived: true }} contextKey="k" />);
  expect(screen.getByText("O perfil de uma empresa arquivada não pode ser alterado.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /editar|criar|definir|salvar/i })).toBeNull();
});
