// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import { emptyDraft, inputOf, validateDraft, type Draft } from "./issuance-draft";
import { IssuanceForm } from "./issuance-form";
import type { IssuanceScope } from "./municipality";
import { membershipRoles, organizationCapabilities } from "@freecorps/contracts/organizations";
import type { Organization } from "../organizations/organizations";
import { IssuanceDetail, issuanceAction, issuanceStatus } from "./issuances";

const state = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  mutate: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args?: unknown) =>
    args === "skip" ? undefined : state.queries[getFunctionName(fn)],
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
    state.mutate(getFunctionName(fn), args),
}));
vi.mock("@tanstack/react-router", () => ({
  useParams: () => ({ organizationSlug: "equipe" }),
  useBlocker: () => undefined,
  Link: ({
    children,
    to,
    search,
  }: {
    children: React.ReactNode;
    to: string;
    search?: Record<string, string>;
  }) => <a href={`${to}?${new URLSearchParams(search ?? {}).toString()}`}>{children}</a>,
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.useRealTimers();
  state.queries = {};
});

const NOW = Date.UTC(2026, 9, 8, 15); // 08/10/2026 12:00 in Brasília
const scope = {
  organizationId: "org",
  companyId: "company",
  environment: "sandbox",
} as unknown as IssuanceScope;
const activity = {
  code: "licenca",
  label: "Licenciamento sintético",
  cnae: "6202300",
  lc116Item: "01.05",
  cTribNac: "010501",
};
const profile = (opSimpNac: 1 | 2 | 3) => ({ opSimpNac, activities: [activity] });
it("aguarda o destino antes de exigir alíquota de regime especial", () => {
  const special = { ...profile(1), regEspTrib: 6 as const };
  expect(validateDraft(valid({ issRate: "" }), special, NOW)).not.toHaveProperty("issRate");
  const campinas = { ...special, municipalityCode: "3509502" };
  const incomplete = valid({ issueDate: "", issRate: "" });
  expect(validateDraft(incomplete, campinas, NOW)).toEqual({
    issueDate: "Informe a data da emissão da DPS.",
  });
  expect(inputOf(incomplete, campinas)).not.toHaveProperty("issRate");
  expect(validateDraft(valid({ issRate: "" }), campinas, NOW)).toHaveProperty("issRate");
});
const national: Draft["national"] = {
  document: "11.444.777/0001-61",
  name: "Tomador Sintético Ltda",
  email: "",
  municipalityCode: "3550308",
  postalCode: "01001-000",
  street: "Praça da Sé",
  number: "100",
  complement: "",
  district: "Sé",
};
const valid = (overrides: Partial<Draft> = {}): Draft => ({
  ...emptyDraft(NOW),
  activityCode: "licenca",
  issuerEmail: "fiscal@prestador.example",
  description: "Licença de uso",
  value: "1.500,25",
  issRate: "2,5",
  national,
  ...overrides,
});

describe("validação espelhada do servidor", () => {
  it("recusa documento, datas e moeda incoerentes", () => {
    const errors = validateDraft(
      valid({
        national: { ...national, document: "11.444.777/0001-62", postalCode: "123" },
        issueDate: "2026-10-09",
        competence: "2026-11",
        value: "0,00",
        issuerEmail: "sem-arroba",
      }),
      profile(1),
      NOW,
    );
    expect(Object.keys(errors).sort()).toEqual(
      [
        "amount.value",
        "competence",
        "issueDate",
        "issuerEmail",
        "taker.address.postalCode",
        "taker.document",
      ].sort(),
    );
    const exportErrors = validateDraft(
      valid({
        market: "export",
        currency: "BRL",
        foreign: { ...emptyDraft(NOW).foreign, name: "LLC", country: "BR", city: "X" },
      }),
      profile(1),
      NOW,
    );
    expect(exportErrors).toMatchObject({
      "amount.currency": expect.any(String),
      "taker.nif": expect.any(String),
      "taker.address.country": expect.any(String),
    });
  });
});

describe("formulário de emissão", () => {
  function fill() {
    const set = (label: string | RegExp, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    set("E-mail do prestador", "fiscal@prestador.example");
    set("Descrição do serviço", "Licença de uso");
    set("CPF ou CNPJ do tomador", national.document);
    set("Nome ou razão social", national.name);
    set("Código IBGE do município", national.municipalityCode);
    set("CEP", national.postalCode);
    set("Logradouro", national.street);
    set("Número", national.number);
    set("Complemento (opcional)", "Sala 12");
    set("Bairro", national.district);
    set("Valor do serviço", "1500,00");
    set("Alíquota do ISS (%)", "2");
  }

  it("muda a chave quando os dados mudam e mostra o erro do servidor no campo", async () => {
    state.queries["nfseProfiles:get"] = { ...profile(1), version: 1 };
    state.mutate.mockRejectedValueOnce(
      new ConvexError({ code: "ISSUANCE_FIELD_INVALID", field: "taker.address.municipalityCode" }),
    );
    state.mutate.mockResolvedValueOnce({ reused: false, issuanceId: "i2" });
    render(
      <IssuanceForm
        contextKey="k"
        scope={scope}
        transport="simulated"
        onCreated={() => {}}
        onCancel={() => {}}
      />,
    );
    fill();
    const form = screen.getByRole("button", { name: /Pedir emissão/ }).closest("form")!;
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(screen.getByLabelText("Código IBGE do município").getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(document.activeElement).toBe(screen.getByLabelText("Código IBGE do município"));
    expect(document.getElementById("issuance-submit-reason")!.textContent).toMatch(
      /O servidor recusou o campo Código IBGE do município/,
    );
    fireEvent.change(screen.getByLabelText("Código IBGE do município"), {
      target: { value: "3304557" },
    });
    await act(async () => {
      fireEvent.submit(form);
    });
    const keys = state.mutate.mock.calls.map(
      (call) => (call[1] as { idempotencyKey: string }).idempotencyKey,
    );
    expect(keys[1]).not.toBe(keys[0]);
  });

  const submitted = async (...answers: unknown[]) => {
    state.queries["nfseProfiles:get"] = { ...profile(1), version: 1 };
    for (const answer of answers) state.mutate.mockRejectedValueOnce(answer);
    state.mutate.mockResolvedValueOnce({ reused: true, issuanceId: "i1" });
    const element = () => (
      <IssuanceForm
        contextKey="k"
        scope={scope}
        transport="simulated"
        onCreated={() => {}}
        onCancel={() => {}}
      />
    );
    const { rerender } = render(element());
    fill();
    const form = screen.getByRole("button", { name: /Pedir emissão/ }).closest("form")!;
    const send = () =>
      act(async () => {
        fireEvent.submit(form);
      });
    await send();
    return Object.assign(send, { rerender: () => rerender(element()) });
  };
  const fillDescription = (value: string) =>
    fireEvent.change(screen.getByLabelText("Descrição do serviço"), { target: { value } });
  const keys = () =>
    state.mutate.mock.calls.map((call) => (call[1] as { idempotencyKey: string }).idempotencyKey);
  const reason = () => document.getElementById("issuance-submit-reason")?.textContent;
  const uncertain =
    "Não foi possível confirmar o pedido. Confira sua conexão e envie de novo: a mesma tentativa não emite duas vezes.";

  it("resposta perdida não vira recusa, e o reenvio repete a chave (#1400)", async () => {
    const send = await submitted(new Error("resposta perdida"));
    expect(reason()).toBe(uncertain);
    expect(document.activeElement?.id).toBe("issuance-submit-reason");
    await send();
    expect(keys()).toHaveLength(2);
    expect(keys()[1]).toBe(keys()[0]);
  });

  it("recusa com código diz uma vez que o servidor recusou, sem falar de conexão (#1400)", async () => {
    const send = await submitted(
      new ConvexError({ code: "CERTIFICATE_UNAVAILABLE" }),
      new ConvexError({ code: "CODIGO_NOVO" }),
    );
    expect(reason()).toBe(
      "O servidor recusou o pedido. A empresa não tem certificado A1 ativo e válido para este envio.",
    );
    await send();
    expect(reason()).toBe(
      "O servidor recusou o pedido (CODIGO_NOVO). Revise os dados e tente novamente.",
    );
    fillDescription("Outra descrição");
    expect(screen.queryByText(/segunda nota/)).toBeNull();
  });

  it("mudar os dados depois da resposta perdida avisa da segunda nota; voltar a eles repete a chave (#1400)", async () => {
    const send = await submitted(
      new Error("resposta perdida"),
      new ConvexError({ code: "CERTIFICATE_UNAVAILABLE" }),
    );
    fillDescription("Outra descrição");
    // The promise of the same attempt no longer holds for what is on screen.
    expect(reason()).toBeUndefined();
    const notice = screen.getByText(/pode emitir uma segunda nota/);
    expect(
      screen.getByRole("button", { name: "Pedir emissão" }).getAttribute("aria-describedby"),
    ).toBe(notice.closest("[id]")!.id);
    await send();
    // Refusing the second request says nothing about the first.
    expect(screen.getByText(/pode emitir uma segunda nota/)).toBeTruthy();
    fillDescription("Licença de uso");
    expect(screen.queryByText(/segunda nota/)).toBeNull();
    // The refusal was of the other data: this one is still without an answer.
    expect(reason()).toBe(uncertain);
    await send();
    const [first, second, third] = keys();
    expect(second).not.toBe(first);
    expect(third).toBe(first);
  });

  it.each([
    ["ISSUANCE_PRODUCTION_DISABLED", true],
    ["SCOPE_DENIED", true],
    ["CERTIFICATE_UNAVAILABLE", false],
    ["QUOTA_EXCEEDED", false],
  ])("reenvio recusado por %s: segue o aviso de segunda nota? %s (#1400)", async (code, warns) => {
    // Access and release refuse even a request already accepted; the certificate and the plan are
    // only checked when there is none.
    const send = await submitted(new Error("resposta perdida"), new ConvexError({ code }));
    await send();
    expect(reason()).toMatch(/^O servidor recusou o pedido/);
    fillDescription("Outra descrição");
    expect(screen.queryAllByText(/pode emitir uma segunda nota/)).toHaveLength(warns ? 1 : 0);
  });

  it("de volta aos dados sem resposta, some a falha dos outros dados (#1400)", async () => {
    const send = await submitted(new Error("resposta perdida"));
    fireEvent.change(screen.getByLabelText("CEP"), { target: { value: "123" } });
    await send();
    expect(screen.getByText("Confira 1 campo antes de pedir")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("CEP"), { target: { value: national.postalCode } });
    expect(screen.queryByText("Confira 1 campo antes de pedir")).toBeNull();
    expect(screen.getByLabelText("CEP").getAttribute("aria-invalid")).toBeNull();
    expect(reason()).toBe(uncertain);
  });

  it("o reenvio barrado pela tela diz o motivo, não a incerteza (#1400)", async () => {
    const send = await submitted(new Error("resposta perdida"));
    // The profile changed under the open form: the activity is no longer in it.
    state.queries["nfseProfiles:get"] = { ...profile(1), activities: [], version: 2 };
    send.rerender();
    await send();
    expect(state.mutate).toHaveBeenCalledTimes(1);
    expect(reason()).toMatch(/^O pedido não foi enviado/);
  });

  it("o resumo de erros separa o campo do motivo com dois-pontos", async () => {
    const send = await submitted(new ConvexError({ code: "RATE_LIMITED" }));
    fireEvent.change(screen.getByLabelText("CEP"), { target: { value: "123" } });
    await send();
    expect(screen.getByRole("link", { name: "CEP" }).closest("li")!.textContent).toMatch(
      /^CEP: \S/,
    );
  });

  it("a ajuda da data vira o dia de Brasília com o formulário aberto (#1400)", () => {
    vi.useFakeTimers();
    // 23:58 of 08/10/2026 in Brasília.
    vi.setSystemTime(Date.UTC(2026, 9, 9, 2, 58));
    state.queries["nfseProfiles:get"] = { ...profile(1), version: 1 };
    render(
      <IssuanceForm
        contextKey="k"
        scope={scope}
        transport="simulated"
        onCreated={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(screen.getByText("Data civil de Brasília, até 08/10/2026.")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(3 * 60_000);
    });
    expect(screen.getByText("Data civil de Brasília, até 09/10/2026.")).toBeTruthy();
  });

  it("mostra os tributos que a nota levará conforme a alíquota, a retenção e o mercado", () => {
    state.queries["nfseProfiles:get"] = {
      opSimpNac: 3,
      activities: [
        {
          ...activity,
          approxTaxRates: { federal: "3.45", state: "0.00", municipal: "2.01" },
          pisCofins: { cst: "00" },
        },
      ],
      version: 1,
    };
    render(
      <IssuanceForm
        contextKey="k"
        scope={scope}
        transport="simulated"
        onCreated={() => {}}
        onCancel={() => {}}
      />,
    );
    const text = () => screen.getByText(/^Tributos aproximados, sobre/).textContent;
    expect(text()).toContain("municipais 2,01%. PIS/COFINS: CST 00.");
    fireEvent.change(screen.getByLabelText("CPF ou CNPJ do tomador"), {
      target: { value: "11.222.333/0001-81" },
    });
    fireEvent.click(screen.getByLabelText("ISS retido pelo tomador"));
    expect(text()).toContain("municipais pelo ISS calculado");
    fireEvent.click(screen.getByRole("radio", { name: /Exportação/ }));
    expect(text()).toContain("municipais 0,00%");
    fireEvent.change(screen.getByLabelText("País (código ISO)"), { target: { value: "us" } });
    expect(document.getElementById("taker-country-preview")!.textContent).toBe(
      "Estados Unidos (US)",
    );
  });

  it("não envia nada com erro de validação e aponta os campos", async () => {
    state.queries["nfseProfiles:get"] = { ...profile(1), version: 1 };
    render(
      <IssuanceForm
        contextKey="k"
        scope={scope}
        transport="simulated"
        onCreated={() => {}}
        onCancel={() => {}}
      />,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Pedir emissão/ }));
    });
    expect(state.mutate).not.toHaveBeenCalled();
    const summary = document.getElementById("issuance-submit-reason")!;
    expect(summary.textContent).toMatch(
      /^O pedido não foi enviado\. Confira os \d+ campos: E-mail do prestador, Descrição do serviço/,
    );
    expect(
      screen.getByRole("button", { name: /Pedir emissão/ }).getAttribute("aria-describedby"),
    ).toBe("issuance-submit-reason");
  });
});

const view = {
  id: "i1",
  organizationId: "org",
  projectId: "project",
  companyId: "company",
  environment: "sandbox",
  operationId: "op",
  operationState: "reconciling",
  state: "processing",
  transport: "simulated",
  target: "sefin-nacional",
  series: "1",
  number: 7,
  dpsId: "DPS355030821122233300018100001000000000000007",
  issueDate: "2026-10-05",
  competence: "2026-10",
  market: "export",
  amount: { currency: "USD", value: "1000.00" },
  serviceBrl: "5432.10",
  exchangeRule: { quote: "sale", rounding: "half-up" },
  exchange: {
    currency: "USD",
    amount: "1000.00",
    rate: "5.432100",
    quoteDate: "2026-10-02",
    brlAmount: "5432.10",
    source: "simulated",
    frozenAt: NOW,
  },
  accessKey: null,
  nfseNumber: null,
  documentId: null,
  code: "TRANSPORT_UNCERTAIN",
  rejections: [],
  artifacts: [],
  cancellation: null,
  version: 3,
  createdAt: NOW,
  updatedAt: NOW,
};
const snapshot = {
  acceptedAt: NOW,
  dhEmi: "2026-10-05T12:00:00-03:00",
  dCompet: "2026-10-05",
  issuer: {
    cnpj: "11222333000181",
    name: "Prestador Sintético",
    email: "fiscal@prestador.example",
  },
  profileVersion: 1,
  municipalityCode: "3550308",
  activity: { code: "licenca", label: "Licenciamento sintético", cTribNac: "010501", nbs: null },
  taker: {
    kind: "foreign",
    nif: null,
    nifAbsence: 2,
    name: "Example LLC",
    email: null,
    address: {
      country: "US",
      city: "San Francisco",
      postalCode: "94105",
      state: "CA",
      street: "Market St",
      number: "548",
      complement: "Suite 400",
      district: "SoMa",
    },
  },
  description: "Software subscription",
  iss: { rate: null, withheld: false, amount: null },
};

describe("situação e detalhe", () => {
  it("só diz autorizada depois da resposta registrada", () => {
    expect(
      issuanceStatus({ state: "processing", operationState: "reconciling", cancellation: null }),
    ).toMatchObject({ label: "Em reconciliação" });
    expect(
      issuanceStatus({ state: "processing", operationState: "queued", cancellation: null }).label,
    ).toBe("Na fila");
    expect(
      issuanceStatus({ state: "processing", operationState: "running", cancellation: null }).label,
    ).toBe("Em execução");
    expect(
      issuanceStatus({
        state: "authorized",
        operationState: "succeeded",
        cancellation: { state: "processing" } as never,
      }).label,
    ).toBe("Cancelamento aguardando o fisco");
  });

  it("pausada, diz a quem cabe retomar: a de uma integração, só pela API (#1353)", () => {
    const paused = {
      state: "processing" as const,
      operationState: "paused" as const,
      operationId: "op" as Id<"operations">,
      cancellation: null,
    };
    const action = (kind: "console" | "integration") =>
      issuanceAction(paused, false, { kind, integration: kind === "console" ? null : "Loja" })
        .label;
    expect(action("console")).toMatch(/Administrador ou Proprietário retoma em Operação e suporte/);
    expect(action("integration")).toMatch(/projeto Loja.*POST \/v1\/operations\/op\/retry/);
    expect(action("integration")).not.toContain("Operação e suporte");
    expect(issuanceStatus(paused).note).not.toContain("Operação e suporte");
  });

  it("mostra reconciliação honesta, PTAX usada e o aviso de simulação", () => {
    state.queries["issuanceConsole:detail"] = {
      issuance: view,
      snapshot,
      events: [
        { kind: "accepted", code: null, at: NOW },
        { kind: "exchange_frozen", code: null, at: NOW },
        { kind: "submitted", code: null, at: NOW },
      ],
      canCancel: false,
    };
    render(<IssuanceDetail scope={scope} issuanceId="i1" onBack={() => {}} />);
    expect(screen.getAllByText("Em reconciliação").length).toBeGreaterThan(0);
    expect(screen.queryByText("Autorizada")).toBeNull();
    expect(screen.getByText(/não emita de novo/)).toBeTruthy();
    // Every mention of the declared date names the DPS (#1522).
    for (const term of ["Emissão da DPS", "Data da emissão da DPS"])
      expect(screen.getByText(term).nextElementSibling?.textContent).toBe("05/10/2026");
    expect(screen.getByText(/anterior à data da emissão da DPS \(05\/10\/2026\)/)).toBeTruthy();
    expect(screen.getByRole("note").textContent).toMatch(/sem validade fiscal/);
    expect(screen.queryByRole("button", { name: /Cancelar NFS-e/ })).toBeNull();
  });

  it("só leva a Operação e suporte quem abre a página (#1356)", () => {
    state.queries["issuanceConsole:detail"] = {
      issuance: view,
      snapshot,
      events: [],
      canCancel: false,
    };
    for (const role of membershipRoles) {
      const org = { slug: "equipe", capabilities: organizationCapabilities(role) } as Organization;
      const { unmount } = render(<IssuanceDetail org={org} scope={scope} issuanceId="i1" />);
      expect(!!screen.queryByRole("link", { name: "Abrir em Operação e suporte" }), role).toBe(
        role === "owner" || role === "admin",
      );
      unmount();
    }
  });

  it("leva ao documento publicado, no ambiente da nota; sem publicação, não promete o documento (#1131)", () => {
    const show = (fields: Record<string, unknown>) => {
      cleanup();
      state.queries["issuanceConsole:detail"] = {
        issuance: { ...view, code: null, ...fields },
        snapshot,
        events: [],
        canCancel: false,
      };
      render(<IssuanceDetail scope={scope} issuanceId="i1" onBack={() => {}} />);
      return screen.queryByRole("link", { name: "Abrir o documento publicado em Documentos" });
    };
    const unpublished = "O documento desta NFS-e ainda não está em Documentos.";
    for (const state of ["authorized", "cancelled"])
      expect(
        show({ state, environment: "production", documentId: "doc-1" })?.getAttribute("href"),
      ).toBe("/app/$organizationSlug/documents?company=company&document=doc-1&env=production");
    expect(show({ state: "authorized" })).toBeNull();
    expect(screen.getByText(unpublished)).toBeTruthy();
    for (const state of ["processing", "rejected"]) {
      expect(show({ state })).toBeNull();
      expect(screen.queryByText(unpublished)).toBeNull();
    }
  });

  it.each([
    ["paused", "Cancelamento pausado", /retoma o cancelamento em Operação e suporte/],
    ["failed", "Cancelamento falhou · sem desfecho", /Procure o suporte com a referência/],
  ])(
    "cancelamento parado (%s) não se diz em andamento e dá a referência dele (#1518)",
    (operationState, label, action) => {
      state.queries["issuanceConsole:detail"] = {
        issuance: {
          ...view,
          state: "authorized",
          code: null,
          cancellation: {
            id: "c1",
            operationId: "operacao-do-cancelamento",
            operationState,
            state: "processing",
            sequence: 1,
            reasonCode: "2",
            reason: "Serviço não prestado ao tomador sintético",
            code: null,
            rejections: [],
            alreadyRegistered: false,
            createdAt: NOW,
            updatedAt: NOW,
          },
        },
        snapshot,
        events: [],
        canCancel: false,
      };
      render(<IssuanceDetail scope={scope} issuanceId="i1" onBack={() => {}} />);
      expect(screen.getAllByText(label).length).toBeGreaterThan(1);
      expect(screen.getByText(action)).toBeTruthy();
      expect(screen.getByText("operacao-do-cancelamento")).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/[Ee]m andamento|aguarde o registro/);
    },
  );

  it("cancelamento por 'evento já registrado' sem o evento diz que ele será consultado de novo (#1001, #1056)", () => {
    const artifact = (id: string, kind: string) => ({
      id,
      kind,
      signed: true,
      size: 10,
      sha256: "a".repeat(64),
      createdAt: NOW,
    });
    const cancelled = (artifacts: Array<ReturnType<typeof artifact>>) => ({
      issuance: {
        ...view,
        state: "cancelled",
        code: null,
        artifacts,
        cancellation: {
          id: "c1",
          operationId: "o2",
          state: "registered",
          sequence: 1,
          reasonCode: "2",
          reason: "Serviço não prestado ao tomador sintético",
          code: null,
          rejections: [],
          alreadyRegistered: true,
          createdAt: NOW,
          updatedAt: NOW,
        },
      },
      snapshot,
      events: [],
      canCancel: false,
    });
    state.queries["issuanceConsole:detail"] = cancelled([artifact("a1", "cancel-request")]);
    const { unmount } = render(<IssuanceDetail scope={scope} issuanceId="i1" onBack={() => {}} />);
    expect(screen.getByText("Registrado (o fisco já tinha o evento)")).toBeTruthy();
    expect(screen.getByText("Evento de cancelamento não lido do fisco")).toBeTruthy();
    expect(screen.getByText(/consultado de novo automaticamente/)).toBeTruthy();
    unmount();

    state.queries["issuanceConsole:detail"] = cancelled([
      artifact("a1", "cancel-request"),
      artifact("a2", "cancel-event"),
    ]);
    const read = render(<IssuanceDetail scope={scope} issuanceId="i1" onBack={() => {}} />);
    expect(screen.getByText("Registrado (o fisco já tinha o evento)")).toBeTruthy();
    expect(screen.queryByText("Evento de cancelamento não lido do fisco")).toBeNull();
    expect(screen.queryByText("Evento de cancelamento recusado na leitura")).toBeNull();
    read.unmount();

    // Guardado, mas recusado pelo leitor: não promete outra consulta (#1373).
    state.queries["issuanceConsole:detail"] = {
      ...cancelled([artifact("a1", "cancel-request"), artifact("a2", "cancel-event")]),
      cancelEventRefused: true,
    };
    render(<IssuanceDetail scope={scope} issuanceId="i1" onBack={() => {}} />);
    expect(screen.getByText("Evento de cancelamento recusado na leitura")).toBeTruthy();
    expect(screen.queryByText(/consultado de novo automaticamente/)).toBeNull();
  });

  it("o tamanho de cada arquivo sai em bytes, KB ou MB (#1199)", () => {
    const artifact = (id: string, kind: string, size: number) => ({
      id,
      kind,
      signed: true,
      size,
      sha256: "a".repeat(64),
      createdAt: NOW,
    });
    state.queries["issuanceConsole:detail"] = {
      issuance: {
        ...view,
        artifacts: [
          artifact("a1", "dps", 512),
          artifact("a2", "nfse", 9_805),
          artifact("a3", "danfse", 5_242_880),
        ],
      },
      snapshot,
      events: [],
      canCancel: false,
    };
    render(<IssuanceDetail scope={scope} issuanceId="i1" onBack={() => {}} />);
    const sizes = screen
      .getAllByText(/^Assinado ·/)
      .map((note) => note.textContent!.split(" · ")[1]);
    expect(sizes).toEqual(["512 bytes", "9,6 KB", "5 MB"]);
  });

  it("avisa quando a lista de arquivos e o histórico mostram só os mais recentes (#1350)", () => {
    const detail = {
      issuance: view,
      snapshot,
      events: [{ kind: "cancelled", code: null, at: NOW }],
      canCancel: false,
    };
    state.queries["issuanceConsole:detail"] = detail;
    const whole = render(<IssuanceDetail scope={scope} issuanceId="i1" onBack={() => {}} />);
    expect(screen.queryByText(/mais recentes/)).toBeNull();
    whole.unmount();
    state.queries["issuanceConsole:detail"] = {
      ...detail,
      issuance: { ...view, historyTruncated: true },
      eventsTruncated: true,
    };
    render(<IssuanceDetail scope={scope} issuanceId="i1" onBack={() => {}} />);
    expect(screen.getByText(/pedidos de cancelamento mais recentes/)).toBeTruthy();
    expect(screen.getByText(/registros mais recentes/)).toBeTruthy();
  });

  it("oferece o DANFSe como PDF e os demais artefatos como XML", async () => {
    const artifact = (id: string, kind: string, signed: boolean) => ({
      id,
      kind,
      signed,
      size: 10,
      sha256: "a".repeat(64),
      createdAt: NOW,
    });
    state.queries["issuanceConsole:detail"] = {
      issuance: {
        ...view,
        artifacts: [artifact("a1", "dps", true), artifact("a2", "danfse", false)],
      },
      snapshot,
      events: [],
      canCancel: false,
    };
    state.mutate.mockResolvedValue({ token: "t", expiresAt: NOW });
    const fetchMock = vi.fn(async () => new Response("conteúdo"));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal(
      "URL",
      class extends URL {
        static override createObjectURL = () => "blob:artefato";
        static override revokeObjectURL = () => {};
      },
    );
    const names: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    try {
      render(<IssuanceDetail scope={scope} issuanceId="i1" onBack={() => {}} />);
      const rows = screen.getAllByRole("listitem").filter((row) => row.querySelector("button"));
      const dps = rows.find((row) => row.textContent?.includes("DPS"))!;
      const danfse = rows.find((row) => row.textContent?.includes("DANFSe (PDF)"))!;
      expect(dps.querySelector("button")!.textContent).toBe("Baixar XML");
      expect(danfse.querySelector("button")!.textContent).toBe("Baixar PDF");
      await act(async () => {
        fireEvent.click(danfse.querySelector("button")!);
      });
      expect(state.mutate).toHaveBeenCalledWith(
        "issuanceConsole:artifactTicket",
        expect.objectContaining({ issuanceId: "i1", artifactId: "a2" }),
      );
      expect(names).toEqual(["danfse-1-7.pdf"]);
      expect(danfse.textContent).toMatch(/Download de danfse-1-7\.pdf iniciado/);
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
      await act(async () => {
        fireEvent.click(danfse.querySelector("button")!);
      });
      expect(screen.getByRole("alert").textContent).toMatch(
        /^PDF indisponível ou seu acesso mudou\./,
      );
      // A new attempt asks for a new ticket and downloads.
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
      });
      expect(names).toEqual(["danfse-1-7.pdf", "danfse-1-7.pdf"]);
      expect(
        state.mutate.mock.calls.filter(([name]) => name === "issuanceConsole:artifactTicket"),
      ).toHaveLength(3);
      await act(async () => {
        fireEvent.click(dps.querySelector("button")!);
      });
      expect(names).toEqual(["danfse-1-7.pdf", "danfse-1-7.pdf", "dps-1-7.xml"]);
    } finally {
      click.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("cancela com motivo e a mesma tentativa reaproveita a chave", async () => {
    state.queries["issuanceConsole:detail"] = {
      issuance: {
        ...view,
        state: "authorized",
        operationState: "succeeded",
        market: "domestic",
        amount: { currency: "BRL", value: "1000.00" },
        exchange: null,
        nfseNumber: "7",
        accessKey: "35503082211222333000181000000000000726100000000007",
        code: null,
      },
      snapshot,
      events: [],
      canCancel: true,
    };
    state.mutate.mockRejectedValueOnce(new Error("network"));
    state.mutate.mockResolvedValueOnce({ reused: false, issuanceId: "i1" });
    render(<IssuanceDetail scope={scope} issuanceId="i1" onBack={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar NFS-e" }));
    const form = screen.getByRole("button", { name: "Confirmar cancelamento" }).closest("form")!;
    fireEvent.change(screen.getByLabelText("Justificativa"), { target: { value: "curto" } });
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(state.mutate).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toMatch(/15 a 255/);
    fireEvent.change(screen.getByLabelText("Justificativa"), {
      target: { value: "Serviço emitido em duplicidade" },
    });
    await act(async () => {
      fireEvent.submit(form);
    });
    await act(async () => {
      fireEvent.submit(form);
    });
    const calls = state.mutate.mock.calls;
    expect(calls[0]![0]).toBe("issuanceConsole:cancel");
    expect(calls[0]![1]).toMatchObject({
      reasonCode: "1",
      reason: "Serviço emitido em duplicidade",
    });
    expect((calls[1]![1] as { idempotencyKey: string }).idempotencyKey).toBe(
      (calls[0]![1] as { idempotencyKey: string }).idempotencyKey,
    );
  });
});

describe("cancelamento em Campinas", () => {
  it("só oferece os motivos que a Prefeitura registra (#970)", () => {
    state.queries["issuanceConsole:detail"] = {
      issuance: { ...view, target: "campinas-adn", state: "authorized", code: null },
      snapshot,
      events: [],
      canCancel: true,
    };
    render(<IssuanceDetail scope={scope} issuanceId="i1" onBack={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar NFS-e" }));
    const reasons = screen.getByLabelText("Motivo") as HTMLSelectElement;
    expect([...reasons.options].map((o) => o.value)).toEqual(["2", "9"]);
    expect(reasons.value).toBe("2");
  });
});

describe("fluxo do detalhe e do formulário", () => {
  it("preenche o formulário com o pedido rejeitado, com data de hoje e o e-mail do perfil", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    state.queries["nfseProfiles:get"] = {
      ...profile(1),
      issuerEmail: "fiscal@prestador.example",
      version: 1,
    };
    state.queries["issuanceConsole:resubmission"] = {
      activityCode: "licenca",
      competence: "2026-09",
      issuerEmail: "fiscal@prestador.example",
      market: "domestic",
      taker: {
        kind: "national",
        document: "11444777000161",
        name: "Tomador Sintético Ltda",
        address: {
          municipalityCode: "9999999",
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
    };
    state.mutate.mockResolvedValue({ reused: false, issuanceId: "i9" });
    render(
      <IssuanceForm
        contextKey="k"
        scope={scope}
        transport="simulated"
        onCreated={() => {}}
        onCancel={() => {}}
        correction={{ issuanceId: "i1", label: "DPS série 1 nº 7" }}
      />,
    );
    expect(screen.getByRole("heading", { name: "Corrigir e emitir de novo" })).toBeTruthy();
    expect((screen.getByLabelText("Valor do serviço") as HTMLInputElement).value).toBe("1500,25");
    expect((screen.getByLabelText("Alíquota do ISS (%)") as HTMLInputElement).value).toBe("2,5");
    expect((screen.getByLabelText("Data da emissão da DPS") as HTMLInputElement).value).toBe(
      "2026-10-08",
    );
    expect((screen.getByLabelText("E-mail do prestador") as HTMLInputElement).value).toBe("");
    fireEvent.change(screen.getByLabelText("Código IBGE do município"), {
      target: { value: "3550308" },
    });
    await act(async () => {
      fireEvent.submit(screen.getByRole("button", { name: /Pedir emissão/ }).closest("form")!);
    });
    const [name, args] = state.mutate.mock.calls[0]!;
    expect(name).toBe("issuanceConsole:request");
    expect(args).toMatchObject({
      input: {
        competence: "2026-09",
        issueDate: "2026-10-08",
        amount: { currency: "BRL", value: "1500.25" },
        issRate: "2.5",
        taker: { address: { municipalityCode: "3550308" } },
      },
    });
    expect((args as { idempotencyKey: string }).idempotencyKey).toMatch(/^console-/);
  });
});
