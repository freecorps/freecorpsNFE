// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { ConvexError } from "convex/values";
import { getFunctionName, type FunctionReturnType } from "convex/server";
import type { api } from "../../../../platform/convex/_generated/api";
import type { Organization } from "../organizations/organizations";
import {
  NfeIssuanceDetail,
  NfeIssuanceWork,
  nfeIssuanceStatus,
  stateFrom,
  type NfeIssuanceSearch,
} from "./nfe-issuances";
import type { NfeScope } from "./nfe-profile";

/**
 * The NF-e 55 console (ADR 0016): sandbox only, the API issues. Every query and mutation is
 * replaced; nothing reaches an authority.
 */
type Fn = Parameters<typeof getFunctionName>[0];
const state = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  asked: [] as { name: string; args: unknown }[],
  mutate: vi.fn(),
}));
vi.mock("../lib/convex-query", () => ({
  useQuery: (fn: Fn, args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(fn);
    state.asked.push({ name, args });
    const { held: only, state: filter } = args as { held?: boolean; state?: string };
    const held = only || filter === "cancellation_held" ? ":held" : "";
    const answer = state.queries[`${name}${held}`];
    if (answer instanceof Error) throw answer;
    return answer;
  },
}));
vi.mock("convex/react", () => ({
  useMutation: (fn: Fn) => (args: unknown) => state.mutate(getFunctionName(fn), args),
  useAction: (fn: Fn) => (args: unknown) => state.mutate(getFunctionName(fn), args),
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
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

const org = {
  id: "org",
  slug: "equipe",
  capabilities: { manageOrganization: true },
} as unknown as Organization;
const scope = { organizationId: "org", companyId: "company" } as unknown as NfeScope;
const profile = {
  stateRegistration: "123456789",
  taxRegime: "3",
  regularIbsCbs: false,
  series: "1",
  cityCode: "3550308",
  phone: null,
  version: 2,
  updatedAt: Date.UTC(2026, 11, 1, 15),
};
const issuance = {
  id: "nfe-1",
  projectId: "project",
  companyId: "company",
  environment: "sandbox",
  operationId: "op-1",
  operationState: "queued",
  state: "processing",
  transport: "simulated",
  series: "1",
  number: 7,
  issuedAt: "2026-12-10T10:00:00-03:00",
  recipient: { cnpj: "11444777000161", name: "Destinatário Fictício" },
  invoiceAmount: "1234.50",
  accessKey: null,
  protocol: null,
  recoveredByConsult: false,
  documentId: null,
  code: null,
  rejections: [],
  cancellations: [],
  cancellationDecisions: [],
  voiding: null,
  voidingHeld: false,
  artifacts: [],
  version: 1,
  createdAt: Date.UTC(2026, 11, 10, 13),
  updatedAt: Date.UTC(2026, 11, 10, 13),
};
/** A row of the list as the server sends it: only what the table shows. */
type ListRow = FunctionReturnType<typeof api.nfeIssuanceConsole.list>["page"][number];
const listRow: ListRow = {
  id: issuance.id as ListRow["id"],
  state: "processing",
  operationState: "queued",
  series: issuance.series,
  number: issuance.number,
  issuedAt: issuance.issuedAt,
  recipient: issuance.recipient,
  invoiceAmount: issuance.invoiceAmount,
  rejections: [],
};
beforeEach(() => {
  state.queries = {
    "nfeIssuanceConsole:profile": profile,
    "nfeIssuanceConsole:sequences": [
      { environment: "sandbox", series: "1", start: 1, next: 1, locked: false, startSetAt: null },
    ],
    "nfeIssuanceConsole:list": { page: [listRow], nextCursor: null },
    "nfeIssuanceConsole:list:held": { page: [], nextCursor: null },
    "nfeIssuanceConsole:voidings": { page: [], nextCursor: null },
    "nfeIssuanceConsole:voidings:held": { page: [], nextCursor: null },
  };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  state.asked = [];
  state.mutate.mockReset();
  showHeld.mockReset();
});

const voidings = (...page: unknown[]) => {
  state.queries["nfeIssuanceConsole:voidings"] = { page, nextCursor: null };
};
const showHeld = vi.fn();
const company = (canManage: boolean, kind: "declared" | "demonstration" = "declared") => ({
  name: "Empresa Fictícia",
  kind,
  canManage,
});
function work(search: NfeIssuanceSearch = { company: "company" }, canManage = true) {
  const change = vi.fn();
  render(
    <NfeIssuanceWork
      org={org}
      company={company(canManage)}
      scope={scope}
      search={search}
      change={change}
    />,
  );
  return change;
}
const listArgs = () =>
  state.asked.findLast(
    (each) =>
      each.name === "nfeIssuanceConsole:list" &&
      (each.args as { state?: string }).state !== "cancellation_held",
  )?.args;

it("avisa que é só sandbox, sem validade fiscal, e que a emissão é pela API", () => {
  work();
  const note = screen.getByRole("note");
  expect(note.textContent).toContain("Só sandbox, sem validade fiscal");
  expect(note.textContent).toContain("Produção não emite NF-e nesta versão");
  expect(note.textContent).toContain("POST /v1/nfe-issuances");
  expect(note.textContent).toContain("nfe:issue");
  // No issuing form on this screen.
  expect(screen.queryByRole("button", { name: /Nova emissão|Emitir/ })).toBeNull();
});

it("lista com dados: processing nunca parece sucesso, valores e datas em pt-BR", () => {
  work();
  const table = screen.getByRole("table", { name: "Emissões NF-e" });
  expect(within(table).getByRole("button", { name: "NF-e série 1 nº 7" })).toBeTruthy();
  expect(within(table).getByText("Na fila")).toBeTruthy();
  expect(within(table).queryByText("Autorizada")).toBeNull();
  expect(within(table).getByText("10/12/2026")).toBeTruthy();
  expect(within(table).getByText("R$ 1.234,50")).toBeTruthy();
  expect(within(table).getByText("11.444.777/0001-61")).toBeTruthy();
});

it("a lista mostra o primeiro código do autorizador, também na emissão inutilizada", () => {
  state.queries["nfeIssuanceConsole:list"] = {
    page: [
      {
        ...listRow,
        state: "rejected",
        operationState: null,
        rejections: [{ code: "SIM100", message: "Rejeição simulada" }],
      },
      {
        ...listRow,
        id: "nfe-2" as ListRow["id"],
        number: 8,
        state: "voided",
        operationState: null,
        rejections: [{ code: "225", message: "Rejeição: falha no schema XML" }],
      },
    ] satisfies ListRow[],
    nextCursor: null,
  };
  work();
  const table = screen.getByRole("table", { name: "Emissões NF-e" });
  expect(within(table).getByText("Rejeitada")).toBeTruthy();
  expect(within(table).getByText("SIM100")).toBeTruthy();
  expect(within(table).getByText("Inutilizada")).toBeTruthy();
  expect(within(table).getByText("225")).toBeTruthy();
});

it("carregando, vazio e erro têm cada um a sua mensagem", () => {
  state.queries["nfeIssuanceConsole:list"] = undefined;
  work();
  expect(screen.getByText("Carregando emissões NF-e…")).toBeTruthy();
  cleanup();
  state.queries["nfeIssuanceConsole:list"] = { page: [], nextCursor: null };
  work();
  expect(
    screen.getByRole("heading", { name: "Nenhuma NF-e emitida por esta empresa" }),
  ).toBeTruthy();
  cleanup();
  state.queries["nfeIssuanceConsole:list"] = new ConvexError({ code: "ACCESS_DENIED" });
  const silence = vi.spyOn(console, "error").mockImplementation(() => {});
  work();
  expect(screen.getByRole("alert").textContent).toContain(
    "Não foi possível carregar as emissões NF-e",
  );
  silence.mockRestore();
});

it("o filtro de situação vai para a URL e para a consulta; um estado desconhecido não filtra", () => {
  const change = work({ company: "company", state: "denied" });
  expect(listArgs()).toMatchObject({ state: "denied", cursor: null, limit: 20 });
  expect((screen.getByLabelText("Situação") as HTMLSelectElement).value).toBe("denied");
  const labels = [...(screen.getByLabelText("Situação") as HTMLSelectElement).options].map(
    (option) => option.text,
  );
  expect(labels).toEqual([
    "Todas",
    "Processando",
    "Autorizada",
    "Rejeitada",
    "Denegada",
    "Cancelada",
    "Inutilizada",
    "Com cancelamento retido",
  ]);
  fireEvent.change(screen.getByLabelText("Situação"), { target: { value: "voided" } });
  expect(change).toHaveBeenLastCalledWith(
    { company: "company", state: "voided" },
    { resetScroll: false },
  );
  fireEvent.change(screen.getByLabelText("Situação"), { target: { value: "" } });
  expect(change).toHaveBeenLastCalledWith({ company: "company" }, { resetScroll: false });
  expect(stateFrom("toString")).toBe("");
  expect(stateFrom("bogus")).toBe("");
});

it("só proprietário e administrador veem a edição do perfil e da numeração", () => {
  work({ company: "company" }, false);
  expect(screen.queryByRole("button", { name: "Editar perfil" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Definir número inicial" })).toBeNull();
  expect(
    screen.getByText("Somente proprietários e administradores alteram o perfil NF-e."),
  ).toBeTruthy();
  // Reading stays: the profile is shown to whoever reaches the company.
  expect(screen.getByText("3550308")).toBeTruthy();
  cleanup();
  work({ company: "company" }, true);
  expect(screen.getByRole("button", { name: "Editar perfil" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Definir número inicial" })).toBeTruthy();
});

it("o perfil salva o Simples Nacional (CRT 1) escolhido no regime", async () => {
  work();
  fireEvent.click(screen.getByRole("button", { name: "Editar perfil" }));
  fireEvent.change(screen.getByLabelText("Regime tributário (CRT)"), { target: { value: "1" } });
  state.mutate.mockResolvedValueOnce({ version: 3, changed: true });
  await act(async () => {
    fireEvent.submit(screen.getByRole("form", { name: "Perfil NF-e" }));
  });
  expect(state.mutate).toHaveBeenCalledWith(
    "nfeIssuanceConsole:saveProfile",
    expect.objectContaining({ expectedVersion: 2, taxRegime: "1" }),
  );
});

it("o regime regular do IBS e da CBS só aparece no Simples e não segue para o CRT 3", async () => {
  work();
  fireEvent.click(screen.getByRole("button", { name: "Editar perfil" }));
  const regime = screen.getByLabelText("Regime tributário (CRT)");
  const save = async () => {
    state.mutate.mockRejectedValueOnce(new ConvexError({ code: "NFE_PROFILE_CHANGED" }));
    await act(async () => {
      fireEvent.submit(screen.getByRole("form", { name: "Perfil NF-e" }));
    });
    return state.mutate.mock.lastCall?.[1];
  };
  expect(screen.queryByLabelText("IBS e CBS")).toBeNull();
  fireEvent.change(regime, { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText("IBS e CBS"), { target: { value: "sim" } });
  expect(await save()).toMatchObject({ taxRegime: "1", regularIbsCbs: true });
  fireEvent.change(regime, { target: { value: "3" } });
  expect(await save()).not.toHaveProperty("regularIbsCbs");
});

it("a recusa do campo do perfil aparece no campo, e a do perfil mudado explica o que fazer", async () => {
  work();
  fireEvent.click(screen.getByRole("button", { name: "Editar perfil" }));
  state.mutate.mockRejectedValueOnce(
    new ConvexError({ code: "NFE_PROFILE_INVALID", field: "cityCode" }),
  );
  await act(async () => {
    fireEvent.submit(screen.getByRole("form", { name: "Perfil NF-e" }));
  });
  expect(state.mutate).toHaveBeenCalledWith(
    "nfeIssuanceConsole:saveProfile",
    expect.objectContaining({ expectedVersion: 2, cityCode: "3550308", taxRegime: "3" }),
  );
  expect(screen.getByLabelText("Município (código IBGE)").getAttribute("aria-invalid")).toBe(
    "true",
  );
  expect(
    screen.getByText("Informe o código IBGE de 7 dígitos de um município da UF da empresa."),
  ).toBeTruthy();
  state.mutate.mockRejectedValueOnce(new ConvexError({ code: "NFE_PROFILE_CHANGED" }));
  await act(async () => {
    fireEvent.submit(screen.getByRole("form", { name: "Perfil NF-e" }));
  });
  expect(screen.getByRole("alert").textContent).toContain("O perfil NF-e mudou enquanto");
  state.mutate.mockRejectedValueOnce(new ConvexError({ code: "DEMONSTRATION_READ_ONLY" }));
  await act(async () => {
    fireEvent.submit(screen.getByRole("form", { name: "Perfil NF-e" }));
  });
  expect(screen.getByRole("alert").textContent).toContain("empresa de demonstração é só leitura");
});

it("sem perfil, o formulário de criação vem antes da lista para quem administra", () => {
  state.queries["nfeIssuanceConsole:profile"] = null;
  state.queries["nfeIssuanceConsole:sequences"] = [];
  work();
  const form = screen.getByRole("form", { name: "Perfil NF-e" });
  const table = screen.getByRole("table", { name: "Emissões NF-e" });
  expect(form.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("número inicial travado explica que não muda mais", async () => {
  work();
  fireEvent.change(screen.getByLabelText("Número inicial"), { target: { value: "500" } });
  state.mutate.mockRejectedValueOnce(new ConvexError({ code: "NFE_START_LOCKED" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Definir número inicial" }));
  });
  expect(state.mutate).toHaveBeenCalledWith("nfeIssuanceConsole:setStart", {
    organizationId: "org",
    companyId: "company",
    series: "1",
    start: 500,
  });
  expect(screen.getByRole("alert").textContent).toContain(
    "na série 1; o número inicial não muda mais",
  );
});

/** One series of the numbering, free unless `over` says otherwise. */
const sequence = (series: string, over: Record<string, unknown> = {}) => ({
  environment: "sandbox",
  series,
  start: 1,
  next: 1,
  locked: false,
  startSetAt: null,
  ...over,
});
/** The company's screen with these series; `update` is the subscription answering again. */
function numbering(...rows: unknown[]) {
  const answer = (next: unknown[]) => {
    state.queries["nfeIssuanceConsole:sequences"] = next;
  };
  // A new `scope` each time: the cards are memoized, and the mocked query is no subscription.
  const ui = () => (
    <NfeIssuanceWork
      org={org}
      company={company(true)}
      scope={{ ...scope }}
      search={{ company: "company" }}
      change={vi.fn()}
    />
  );
  answer(rows);
  const { rerender } = render(ui());
  return {
    update: (...next: unknown[]) => {
      answer(next);
      rerender(ui());
    },
    series: () => screen.getByLabelText<HTMLSelectElement>("Série"),
    number: () => screen.getByLabelText<HTMLInputElement>("Número inicial"),
    submit: () =>
      act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Definir número inicial" }));
      }),
  };
}

it("série que trava durante a edição invalida o número digitado e pede nova escolha (#1254)", async () => {
  const form = numbering(sequence("1"), sequence("2"));
  fireEvent.change(form.number(), { target: { value: "500" } });
  form.update(sequence("1", { next: 2, locked: true }), sequence("2"));
  await form.submit();
  expect(state.mutate).not.toHaveBeenCalled();
  expect(form.series().value).toBe("");
  expect(form.number().value).toBe("");
  expect(screen.getByText(/A série 1 teve um número reservado/)).toBeTruthy();

  fireEvent.change(form.series(), { target: { value: "2" } });
  expect(screen.queryByText(/A série 1 teve um número reservado/)).toBeNull();
  expect(form.number().value).toBe("");
  fireEvent.change(form.number(), { target: { value: "70" } });
  state.mutate.mockResolvedValueOnce({ series: "2", start: 70, changed: true });
  await form.submit();
  expect(state.mutate).toHaveBeenCalledExactlyOnceWith("nfeIssuanceConsole:setStart", {
    organizationId: "org",
    companyId: "company",
    series: "2",
    start: 70,
  });
});

it("série livre que surge antes da editada não recebe o número digitado (#1254)", async () => {
  const form = numbering(sequence("2"));
  fireEvent.change(form.number(), { target: { value: "500" } });
  form.update(sequence("1"), sequence("2"));
  state.mutate.mockResolvedValueOnce({ series: "2", start: 500, changed: true });
  await form.submit();
  expect(state.mutate).toHaveBeenCalledWith(
    "nfeIssuanceConsole:setStart",
    expect.objectContaining({ series: "2", start: 500 }),
  );
});

it("número já salvo não vira edição perdida quando a série recebe a primeira reserva (#1254)", async () => {
  const form = numbering(sequence("1"), sequence("2"), sequence("3"));
  fireEvent.change(form.number(), { target: { value: "500" } });
  let accept!: (value: unknown) => void;
  state.mutate.mockReturnValueOnce(new Promise((resolve) => (accept = resolve)));
  await form.submit();
  // The reservation may reach the screen before the answer of the save.
  const first = sequence("1", { start: 500, next: 501, locked: true });
  form.update(first, sequence("2"), sequence("3"));
  await act(async () => accept({ series: "1", start: 500, changed: true }));
  expect(screen.getByText("A série 1 começa no número 500.")).toBeTruthy();
  expect(screen.queryByText(/A série 1 teve um número reservado/)).toBeNull();
  expect(form.number().value).toBe("");

  // A correction of the number just saved must not land on the next free series.
  fireEvent.change(form.number(), { target: { value: "600" } });
  await form.submit();
  expect(state.mutate).toHaveBeenCalledTimes(1);
  expect(form.series().getAttribute("aria-invalid")).toBe("true");

  fireEvent.change(form.series(), { target: { value: "2" } });
  expect(form.number().value).toBe("");
  fireEvent.change(form.number(), { target: { value: "70" } });
  state.mutate.mockResolvedValueOnce({ series: "2", start: 70, changed: true });
  await form.submit();
  form.update(first, sequence("2", { start: 70, next: 71, locked: true }), sequence("3"));
  expect(screen.queryByText(/A série 2 teve um número reservado/)).toBeNull();
  expect(form.series().value).toBe("");
});

it("série mostrada que trava antes do primeiro dígito também pede escolha (#1254)", () => {
  const form = numbering(sequence("1"), sequence("2"));
  expect(form.series().value).toBe("1");
  form.update(sequence("1", { next: 2, locked: true }), sequence("2"));
  expect(form.series().value).toBe("");
});

it("série que sai da numeração pelo perfil não é dada como reservada, nem se voltar (#1254)", () => {
  const form = numbering(sequence("1"), sequence("2"));
  fireEvent.change(form.number(), { target: { value: "500" } });
  form.update(sequence("2"));
  expect(screen.getByText(/A série 1 saiu da numeração/)).toBeTruthy();
  form.update(sequence("1"), sequence("2"));
  expect(screen.getByText(/A série 1 saiu da numeração/)).toBeTruthy();
  expect(form.series().value).toBe("");
  expect(form.number().value).toBe("");
});

it("edição perdida sem outra série livre ainda diz o que aconteceu (#1254)", () => {
  const form = numbering(sequence("1"));
  fireEvent.change(form.number(), { target: { value: "500" } });
  form.update(sequence("2", { next: 2, locked: true }));
  expect(screen.getByText(/A série 1 saiu da numeração/)).toBeTruthy();
  expect(screen.queryByText(/Escolha a série e informe/)).toBeNull();
});

it("série esgotada aparece sem próximo número, e só a do perfil pede outra série (#1254)", () => {
  const spent = { start: 999_999_999, next: null, locked: true };
  numbering(sequence("1", spent), sequence("2", spent));
  const [current, former] = screen
    .getAllByText(/^Série [12] · Sandbox/)
    .map((title) => title.closest("li")!.textContent);
  expect(current).toContain("Série esgotada");
  expect(current).toContain("escolha outra série no perfil NF-e");
  expect(current).not.toContain("próximo número");
  expect(former).toContain("Série esgotada");
  expect(former).not.toContain("escolha outra série");
});

it("o detalhe mostra chave, protocolo, consulta, XML preservados e o documento publicado", () => {
  state.queries["nfeIssuanceConsole:detail"] = {
    ...issuance,
    state: "authorized",
    operationState: "succeeded",
    accessKey: "35261211444777000161550010000000071000000079",
    protocol: {
      status: "100",
      number: "135260000000001",
      receivedAt: "2026-12-10T10:00:05-03:00",
      reason: "Autorizado o uso da NF-e",
    },
    recoveredByConsult: true,
    documentId: "doc-1",
    artifacts: [
      { id: "a1", kind: "nfe", sha256: "ab".repeat(32), size: 2048, createdAt: issuance.createdAt },
    ],
  };
  render(
    <NfeIssuanceDetail
      org={org}
      scope={scope}
      issuanceId="nfe-1"
      showHeld={showHeld}
      companyName="Empresa"
    />,
  );
  expect(screen.getByRole("heading", { level: 1, name: "NF-e série 1 nº 7" })).toBeTruthy();
  expect(screen.getByText("3526 1211 4447 7700 0161 5500 1000 0000 0710 0000 0079")).toBeTruthy();
  expect(screen.getByText("135260000000001")).toBeTruthy();
  expect(screen.getByText("10/12/2026 10:00:05")).toBeTruthy();
  expect(screen.getByText("Recuperada pela consulta")).toBeTruthy();
  expect(screen.getByText("NF-e assinada (enviada ao autorizador)")).toBeTruthy();
  expect(screen.getByText(/ · 2 KB$/)).toBeTruthy();
  const link = screen.getByRole("link", { name: /Abrir o documento publicado/ });
  expect(link.getAttribute("href")).toContain("document=doc-1");
  expect(screen.getAllByText("Autorizada").length).toBeGreaterThan(0);
});

it("o detalhe de uma emissão rejeitada mostra os motivos e nenhum protocolo de sucesso", () => {
  state.queries["nfeIssuanceConsole:detail"] = {
    ...issuance,
    state: "rejected",
    operationState: "succeeded",
    rejections: [{ code: "225", message: "Rejeição: falha no schema XML" }],
  };
  render(<NfeIssuanceDetail org={org} scope={scope} issuanceId="nfe-1" showHeld={showHeld} />);
  expect(screen.getByText("225")).toBeTruthy();
  expect(screen.getByText(/falha no schema XML/)).toBeTruthy();
  expect(screen.getByText("Esta emissão não tem protocolo registrado.")).toBeTruthy();
  expect(screen.queryByText("Autorizada")).toBeNull();
});

it("a NF-e que falhou sem resposta diz o mesmo no selo e na linha da operação (#1518)", () => {
  state.queries["nfeIssuanceConsole:detail"] = { ...issuance, operationState: "failed" };
  render(<NfeIssuanceDetail org={org} scope={scope} issuanceId="nfe-1" showHeld={showHeld} />);
  expect(screen.getAllByText("Falhou · sem desfecho").length).toBeGreaterThan(1);
});

it("o XML que não pôde ser assinado mostra o texto, sem repetir o código como motivo (#1256)", () => {
  // The worker writes the package error as the message, and without a field that is the code.
  const unsigned = (code: string) => ({ code, rejections: [{ code: null, message: code }] });
  const issue = {
    ...issuance,
    state: "rejected",
    operationState: "failed",
    ...unsigned("NFE_ISSUE_SIGNATURE_FAILED"),
  };
  const cancellation = {
    id: "c1",
    operationId: "op-c1",
    sequence: 1,
    state: "rejected",
    justification: "Pedido cancelado pelo comprador",
    requestedAt: "2026-12-10T10:20:00-03:00",
    protocol: null,
    recoveredByConsult: false,
    createdAt: issuance.createdAt,
    updatedAt: issuance.createdAt,
    ...unsigned("NFE_EVENT_SIGNATURE_FAILED"),
  };
  for (const detail of [issue, { ...authorized, cancellations: [cancellation] }]) {
    state.queries["nfeIssuanceConsole:detail"] = detail;
    render(<NfeIssuanceDetail org={org} scope={scope} issuanceId="nfe-1" showHeld={showHeld} />);
    expect(screen.getAllByText(/não conseguiu montar ou assinar o XML/)).toHaveLength(1);
    expect(screen.queryByText(/NFE_/)).toBeNull();
    cleanup();
  }
});

const authorized = {
  ...issuance,
  state: "authorized",
  operationState: "succeeded",
  accessKey: "35261211444777000161550010000000071000000079",
  protocol: {
    status: "100",
    number: "135260000000001",
    receivedAt: "2026-12-10T10:00:05-03:00",
    reason: "Autorizado o uso da NF-e",
  },
};

const artifact = (id: string, kind: string, cancellationId: string | null = null) => ({
  id,
  kind,
  cancellationId,
  sha256: "a".repeat(64),
  size: 2048,
  createdAt: issuance.createdAt,
});
/** The browser's side of a download: what the route answers and the names of the files saved. */
function downloads() {
  const fetchMock = vi.fn(async () => new Response("<nfeProc/>"));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL = () => "blob:xml";
      static override revokeObjectURL = () => {};
    },
  );
  const files: string[] = [];
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    files.push(this.download);
  });
  return {
    fetchMock,
    files,
    [Symbol.dispose]() {
      click.mockRestore();
      vi.unstubAllGlobals();
    },
  };
}

it("baixa cada XML preservado e mostra a espera, o erro e a nova tentativa junto da ação", async () => {
  state.queries["nfeIssuanceConsole:detail"] = {
    ...authorized,
    artifacts: [artifact("x1", "nfe"), artifact("x2", "nfe-proc")],
  };
  let ready: (ticket: { token: string }) => void = () => {};
  state.mutate.mockResolvedValue({ token: "t" });
  state.mutate.mockReturnValueOnce(new Promise((resolve) => (ready = resolve)));
  using browser = downloads();
  const { fetchMock, files } = browser;
  render(<NfeIssuanceDetail org={org} scope={scope} issuanceId="nfe-1" showHeld={showHeld} />);
  expect(screen.queryByText(/pela API/)).toBeNull();
  const signed = screen.getByRole("button", {
    name: "Baixar XML: NF-e assinada (enviada ao autorizador)",
  });
  const proc = screen.getByRole<HTMLButtonElement>("button", {
    name: "Baixar XML: nfeProc (NF-e com o protocolo do autorizador)",
  });
  const row = within(proc.closest("li")!);
  fireEvent.click(proc);
  expect(row.getByRole("status").textContent).toBe("Preparando o download…");
  expect(proc.disabled).toBe(true);
  expect(files).toEqual([]);
  await act(async () => ready({ token: "t" }));
  expect(state.mutate).toHaveBeenCalledWith("nfeIssuanceConsole:artifactTicket", {
    ...scope,
    issuanceId: "nfe-1",
    artifactId: "x2",
  });
  expect(files).toEqual(["nfe-proc-1-7.xml"]);
  expect(row.getByRole("status").textContent).toContain("Download de nfe-proc-1-7.xml iniciado");

  fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
  await act(async () => {
    fireEvent.click(proc);
  });
  expect(row.getByRole("alert").textContent).toContain("XML indisponível ou seu acesso mudou.");
  expect(files).toHaveLength(1);
  await act(async () => {
    fireEvent.click(row.getByRole("button", { name: "Tentar novamente" }));
  });
  await act(async () => {
    fireEvent.click(signed);
  });
  expect(files).toEqual(["nfe-proc-1-7.xml", "nfe-proc-1-7.xml", "nfe-1-7.xml"]);
});

it("cada pedido de cancelamento tem o seu XML com título, botão e arquivo próprios", async () => {
  const request = (id: string, sequence: number, state: string) => ({
    id,
    sequence,
    state,
    operationId: `op-${id}`,
    justification: "Pedido cancelado pelo comprador",
    requestedAt: "2026-12-10T10:30:00-03:00",
    protocol: null,
    recoveredByConsult: false,
    code: null,
    rejections: [],
    createdAt: issuance.createdAt,
    updatedAt: issuance.createdAt,
  });
  state.queries["nfeIssuanceConsole:detail"] = {
    ...authorized,
    cancellations: [request("c2", 2, "processing"), request("c1", 1, "rejected")],
    artifacts: [
      artifact("x1", "nfe"),
      artifact("x2", "cancel-event", "c1"),
      artifact("x3", "cancel-event", "c2"),
    ],
  };
  state.mutate.mockResolvedValue({ token: "t" });
  using browser = downloads();
  render(<NfeIssuanceDetail org={org} scope={scope} issuanceId="nfe-1" showHeld={showHeld} />);
  expect(screen.queryByText(/mais pedidos de cancelamento/)).toBeNull();
  const event = "Evento de cancelamento assinado (enviado ao autorizador)";
  for (const [sequence, id] of [
    [1, "x2"],
    [2, "x3"],
  ] as const) {
    expect(screen.getByText(`${event}, pedido ${sequence}`)).toBeTruthy();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: `Baixar XML: ${event}, pedido ${sequence}` }),
      );
    });
    expect(state.mutate).toHaveBeenLastCalledWith(
      "nfeIssuanceConsole:artifactTicket",
      expect.objectContaining({ artifactId: id }),
    );
  }
  expect(browser.files).toEqual(["cancel-event-1-7-pedido-1.xml", "cancel-event-1-7-pedido-2.xml"]);
  // The only XML of its kind keeps the plain name.
  expect(
    screen.getByRole("button", { name: "Baixar XML: NF-e assinada (enviada ao autorizador)" }),
  ).toBeTruthy();
});
it("avisa quando a emissão tem mais pedidos de cancelamento do que a tela lista (#1350)", () => {
  state.queries["nfeIssuanceConsole:detail"] = { ...authorized, historyTruncated: true };
  render(<NfeIssuanceDetail org={org} scope={scope} issuanceId="nfe-1" showHeld={showHeld} />);
  expect(screen.getByText(/mais pedidos de cancelamento/)).toBeTruthy();
});
const withRole = (role: string) =>
  ({
    ...org,
    role,
    capabilities: { manageOrganization: role === "owner" || role === "admin" },
  }) as unknown as Organization;
const fill = (label: RegExp | string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
/** Review in the form, then confirm in the dialog, past the instant it ignores the opening click. */
async function reviewAndConfirm(what: "cancelamento" | "inutilização") {
  fireEvent.click(screen.getByRole("button", { name: `Revisar ${what}` }));
  vi.setSystemTime(Date.now() + 400);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: `Confirmar ${what}` }));
  });
}

it("cancelar: só no prazo e para quem pode; a justificativa curta não sai do formulário", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-12-10T20:00:00-03:00"));
  state.queries["nfeIssuanceConsole:detail"] = authorized;
  const viewer = render(
    <NfeIssuanceDetail
      org={withRole("viewer")}
      scope={scope}
      issuanceId="nfe-1"
      showHeld={showHeld}
    />,
  );
  expect(screen.queryByRole("button", { name: "Cancelar esta NF-e" })).toBeNull();
  viewer.unmount();
  render(
    <NfeIssuanceDetail
      org={withRole("operator")}
      scope={scope}
      issuanceId="nfe-1"
      showHeld={showHeld}
    />,
  );
  expect(screen.getByText(/O prazo de cancelamento termina em/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancelar esta NF-e" }));
  fill("Justificativa", "curta");
  fireEvent.click(screen.getByRole("button", { name: "Revisar cancelamento" }));
  expect(screen.getByRole("alert").textContent).toContain("15 a 255");
  expect(state.mutate).not.toHaveBeenCalled();
  state.mutate.mockRejectedValueOnce(new ConvexError({ code: "NFE_CANCEL_DEADLINE_EXPIRED" }));
  fill("Justificativa", "  Pedido   cancelado pelo comprador ");
  await reviewAndConfirm("cancelamento");
  expect(screen.getByRole("alert").textContent).toContain("24 horas");
  const [name, args] = state.mutate.mock.calls[0]!;
  expect(name).toBe("nfeIssuanceConsole:cancel");
  expect(args).toMatchObject({
    issuanceId: "nfe-1",
    justification: "Pedido cancelado pelo comprador",
  });
  // Resending the same justification after a refusal reuses the attempt's key.
  state.mutate.mockResolvedValueOnce({ reused: false, issuanceId: "nfe-1" });
  await reviewAndConfirm("cancelamento");
  expect(state.mutate.mock.calls[1]![1]).toMatchObject({
    idempotencyKey: (args as { idempotencyKey: string }).idempotencyKey,
  });
  expect(screen.queryByRole("button", { name: "Revisar cancelamento" })).toBeNull();
});

it("cancelar: a recusa da justificativa marca o campo; a resposta perdida fica no aviso geral", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-12-10T20:00:00-03:00"));
  state.queries["nfeIssuanceConsole:detail"] = authorized;
  render(
    <NfeIssuanceDetail
      org={withRole("owner")}
      scope={scope}
      issuanceId="nfe-1"
      showHeld={showHeld}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancelar esta NF-e" }));
  // A quote pasted from an e-mail is outside the layout's characters: refused before the dialog.
  fill("Justificativa", "Pedido cancelado “pelo comprador”");
  fireEvent.click(screen.getByRole("button", { name: "Revisar cancelamento" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByLabelText("Justificativa").getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByRole("alert").textContent).toContain("caracteres especiais");
  // The limit is of the normalized text: a paste that only fits without its extra spaces is kept.
  expect(screen.getByLabelText("Justificativa").hasAttribute("maxlength")).toBe(false);
  fill("Justificativa", `Pedido${" ".repeat(300)}recusado pelo servidor`);
  state.mutate.mockRejectedValueOnce(
    new ConvexError({ code: "NFE_JUSTIFICATION_INVALID", field: "justification" }),
  );
  await reviewAndConfirm("cancelamento");
  expect(screen.getByLabelText("Justificativa").getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByRole("alert").textContent).toContain("caracteres especiais");
  fill("Justificativa", "Pedido cancelado pelo comprador");
  state.mutate.mockRejectedValueOnce(new Error("conexão perdida"));
  await reviewAndConfirm("cancelamento");
  expect(screen.getByLabelText("Justificativa").getAttribute("aria-invalid")).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain("a mesma tentativa não gera dois");
  state.mutate.mockResolvedValueOnce({ reused: true, issuanceId: "nfe-1" });
  await reviewAndConfirm("cancelamento");
  const keys = state.mutate.mock.calls.map(
    ([, args]) => (args as { idempotencyKey: string }).idempotencyKey,
  );
  // Another text is another attempt; the resend after the lost answer replays the same one.
  expect(keys[1]).not.toBe(keys[0]);
  expect(keys[2]).toBe(keys[1]);
});

it("cancelar: fora do prazo não oferece a ação; o pedido em andamento não parece cancelado", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-12-11T10:00:06-03:00"));
  state.queries["nfeIssuanceConsole:detail"] = authorized;
  const late = render(
    <NfeIssuanceDetail
      org={withRole("owner")}
      scope={scope}
      issuanceId="nfe-1"
      showHeld={showHeld}
    />,
  );
  expect(screen.getByText(/prazo de 24 horas para cancelar esta NF-e terminou/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Cancelar esta NF-e" })).toBeNull();
  late.unmount();
  vi.setSystemTime(Date.parse("2026-12-10T11:00:00-03:00"));
  state.queries["nfeIssuanceConsole:detail"] = {
    ...authorized,
    cancellations: [
      {
        id: "c2",
        operationId: "op-c2",
        sequence: 2,
        state: "processing",
        justification: "Pedido cancelado pelo comprador",
        requestedAt: "2026-12-10T10:30:00-03:00",
        protocol: null,
        recoveredByConsult: false,
        code: null,
        rejections: [],
        createdAt: authorized.createdAt,
        updatedAt: authorized.createdAt,
      },
      {
        id: "c1",
        operationId: "op-c1",
        sequence: 1,
        state: "rejected",
        justification: "Teste de recusa [simular:rejeicao]",
        requestedAt: "2026-12-10T10:20:00-03:00",
        protocol: null,
        recoveredByConsult: false,
        code: "NFE_AUTHORITY_REJECTED",
        rejections: [{ code: "SIM100", message: "Rejeição simulada" }],
        createdAt: authorized.createdAt,
        updatedAt: authorized.createdAt,
      },
    ],
  };
  render(
    <NfeIssuanceDetail
      org={withRole("owner")}
      scope={scope}
      issuanceId="nfe-1"
      showHeld={showHeld}
    />,
  );
  expect(screen.getByText(/aguarda o registro do evento. A NF-e continua autorizada/)).toBeTruthy();
  expect(screen.getByText(/SIM100 Rejeição simulada/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Cancelar esta NF-e" })).toBeNull();
  expect(screen.queryByText("Cancelada")).toBeNull();
});

it("cancelar: o prazo que termina com a página aberta tira o formulário aberto", () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(Date.parse("2026-12-11T09:59:00-03:00"));
  state.queries["nfeIssuanceConsole:detail"] = authorized;
  render(
    <NfeIssuanceDetail
      org={withRole("owner")}
      scope={scope}
      issuanceId="nfe-1"
      showHeld={showHeld}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancelar esta NF-e" }));
  expect(screen.getByRole("button", { name: "Revisar cancelamento" })).toBeTruthy();
  act(() => {
    vi.advanceTimersByTime(60_000);
  });
  expect(screen.getByRole("button", { name: "Revisar cancelamento" })).toBeTruthy();
  act(() => {
    vi.advanceTimersByTime(5_100);
  });
  expect(screen.queryByRole("button", { name: "Revisar cancelamento" })).toBeNull();
  expect(screen.getByText(/prazo de 24 horas para cancelar esta NF-e terminou/)).toBeTruthy();
});

it("inutilizar: o número rejeitado tem a ação; denegada não; o estado vem do servidor", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const rejected = {
    ...issuance,
    state: "rejected",
    operationState: "succeeded",
    rejections: [{ code: "SIM001", message: "Rejeição simulada" }],
  };
  state.queries["nfeIssuanceConsole:detail"] = { ...rejected, state: "denied" };
  const denied = render(
    <NfeIssuanceDetail
      org={withRole("owner")}
      scope={scope}
      issuanceId="nfe-1"
      showHeld={showHeld}
    />,
  );
  expect(screen.queryByRole("button", { name: "Inutilizar este número" })).toBeNull();
  denied.unmount();
  // 539: outra NF-e ocupa o número no autorizador; o servidor recusa, o painel explica.
  state.queries["nfeIssuanceConsole:detail"] = {
    ...rejected,
    rejections: [{ code: "539", message: "Duplicidade de NF-e com diferença na chave" }],
  };
  const occupied = render(
    <NfeIssuanceDetail
      org={withRole("owner")}
      scope={scope}
      issuanceId="nfe-1"
      showHeld={showHeld}
    />,
  );
  expect(screen.queryByRole("button", { name: "Inutilizar este número" })).toBeNull();
  expect(screen.getByText(/não pode ser inutilizado/)).toBeTruthy();
  occupied.unmount();
  state.queries["nfeIssuanceConsole:detail"] = rejected;
  const open = render(
    <NfeIssuanceDetail
      org={withRole("operator")}
      scope={scope}
      issuanceId="nfe-1"
      showHeld={showHeld}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Inutilizar este número" }));
  fill("Justificativa", "Numero rejeitado pelo autorizador");
  state.mutate.mockResolvedValueOnce({ reused: false, voidingId: "v1" });
  await reviewAndConfirm("inutilização");
  expect(state.mutate).toHaveBeenCalledWith(
    "nfeIssuanceConsole:voidNumbers",
    expect.objectContaining({ target: { issuanceId: "nfe-1" } }),
  );
  open.unmount();
  state.queries["nfeIssuanceConsole:detail"] = {
    ...rejected,
    voiding: { state: "processing", protocol: null, code: null },
  };
  render(
    <NfeIssuanceDetail
      org={withRole("owner")}
      scope={scope}
      issuanceId="nfe-1"
      showHeld={showHeld}
    />,
  );
  expect(screen.getByText(/aguardando a homologação do autorizador/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Inutilizar este número" })).toBeNull();
  expect(screen.queryByText("Inutilizada")).toBeNull();
});

it("a faixa é de proprietário e administrador; a lista mostra protocolo e XML preservados", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  voidings({
    id: "v1",
    operationId: "op-v1",
    operationState: "succeeded",
    series: "1",
    first: 3,
    last: 5,
    state: "registered",
    justification: "Faixa rejeitada pelo autorizador",
    protocol: {
      status: "102",
      number: "135260000000009",
      receivedAt: null,
      reason: "Homologado",
    },
    duplicate: true,
    code: null,
    rejections: [],
    decision: { hold: null, release: null, paused: false, current: false },
    artifacts: [
      { id: "a1", kind: "void-request", sha256: "cd".repeat(32), size: 900, createdAt: 1 },
    ],
    createdAt: issuance.createdAt,
    updatedAt: issuance.createdAt,
  });
  const props = { company: company(false), scope, search: { company: "company" }, change: vi.fn() };
  const operator = render(<NfeIssuanceWork org={withRole("operator")} {...props} />);
  expect(screen.getByText(/Série 1 nº 3 a 5/)).toBeTruthy();
  expect(screen.getByText(/o autorizador já tinha a faixa/)).toBeTruthy();
  // O XML da faixa baixa pela inutilização: nenhuma emissão o serve entre projetos (#1255).
  state.mutate.mockRejectedValueOnce(new ConvexError({ code: "NOT_FOUND" }));
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", {
        name: /^Baixar XML: Pedido de inutilização assinado, Série 1 nº 3 a 5, pedido de /,
      }),
    );
  });
  expect(state.mutate).toHaveBeenCalledWith("nfeIssuanceConsole:voidingTicket", {
    ...scope,
    voidingId: "v1",
    artifactId: "a1",
  });
  state.mutate.mockReset();
  expect(screen.queryByRole("button", { name: "Inutilizar uma faixa" })).toBeNull();
  operator.unmount();
  render(<NfeIssuanceWork org={withRole("admin")} {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Inutilizar uma faixa" }));
  fill("Justificativa", "Faixa rejeitada pelo autorizador");
  // Each invalid range marks its own field and never reaches the dialog.
  for (const [series, first, last, refused, why] of [
    ["890", "6", "8", "Série", "0 a 889"],
    ["999", "6", "8", "Série", "0 a 889"],
    ["1000", "6", "8", "Série", "0 a 889"],
    ["", "6", "8", "Série", "0 a 889"],
    ["001", "6", "8", "Série", "0 a 889"],
    ["1", "", "", "Número inicial", "a partir de 1"],
    ["1", "1.000", "", "Número inicial", "a partir de 1"],
    ["1", "6", "0", "Número final", "a partir de 1"],
    ["1", "6", "26", "Número final", "mais de 20 números"],
  ] as const) {
    fill("Série", series);
    fill("Número inicial", first);
    fill("Número final", last);
    fireEvent.click(screen.getByRole("button", { name: "Revisar inutilização" }));
    const invalid = ["Série", "Número inicial", "Número final", "Justificativa"].filter(
      (label) => screen.getByLabelText(label).getAttribute("aria-invalid") === "true",
    );
    expect(invalid).toEqual([refused]);
    expect(screen.getByRole("alert").textContent).toContain(why);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  }
  expect(state.mutate).not.toHaveBeenCalled();
  // Fixing the start clears the end's error only when it was about both.
  const lastInvalid = () => screen.getByLabelText("Número final").getAttribute("aria-invalid");
  for (const [last, still] of [
    ["0", "true"],
    ["5", null],
  ] as const) {
    fill("Número inicial", "6");
    fill("Número final", last);
    fireEvent.click(screen.getByRole("button", { name: "Revisar inutilização" }));
    expect(lastInvalid()).toBe("true");
    fill("Número inicial", "4");
    expect(lastInvalid()).toBe(still);
  }
  // The last series of the profile reaches the server, whose refusal of a series marks the series.
  fill("Série", "889");
  fill("Número inicial", "6");
  fill("Número final", "8");
  state.mutate.mockRejectedValueOnce(
    new ConvexError({ code: "NFE_VOIDING_INVALID", field: "series" }),
  );
  await reviewAndConfirm("inutilização");
  expect(state.mutate).toHaveBeenLastCalledWith(
    "nfeIssuanceConsole:voidNumbers",
    expect.objectContaining({ target: { series: "889", first: 6, last: 8 } }),
  );
  expect(screen.getByLabelText("Série").getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByLabelText("Número inicial").getAttribute("aria-invalid")).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain("Informe uma série de 0 a 889.");
  fill("Série", "1");
  fill("Número inicial", "6");
  fill("Número final", "8");
  state.mutate.mockRejectedValueOnce(
    new ConvexError({ code: "NFE_VOIDING_NUMBER_NOT_VOIDABLE", field: "number:7" }),
  );
  await reviewAndConfirm("inutilização");
  expect(state.mutate).toHaveBeenCalledWith(
    "nfeIssuanceConsole:voidNumbers",
    expect.objectContaining({ target: { series: "1", first: 6, last: 8 } }),
  );
  expect(screen.getByRole("alert").textContent).toContain("denegado");
  expect(screen.getByRole("alert").textContent).toContain("Primeiro número recusado: 7.");
  expect(screen.getByLabelText("Número final").getAttribute("aria-invalid")).toBe("true");
});

it("inutilização retida mostra o motivo; só proprietário ou administrador encerra, com evidência", async () => {
  const held = {
    id: "v2",
    operationId: "op-v2",
    operationState: "paused",
    series: "1",
    first: 9,
    last: 9,
    state: "processing",
    justification: "Numero rejeitado pelo autorizador",
    protocol: null,
    duplicate: false,
    code: null,
    rejections: [],
    decision: {
      hold: {
        code: "NFE_VOIDING_CONFLICT",
        rejections: [{ code: "241", message: "Um numero da faixa ja foi utilizado" }],
        at: 1,
      },
      release: null,
      paused: true,
      current: true,
    },
    artifacts: [],
    createdAt: issuance.createdAt,
    updatedAt: issuance.createdAt,
  };
  voidings(held);
  const props = { company: company(false), scope, search: { company: "company" }, change: vi.fn() };
  const operator = render(<NfeIssuanceWork org={withRole("operator")} {...props} />);
  expect(screen.getByText("Inutilização retida")).toBeTruthy();
  expect(screen.getByText("Retido")).toBeTruthy();
  expect(screen.queryByText("Em andamento")).toBeNull();
  expect(screen.getByText(/deixa o número livre para um novo pedido/)).toBeTruthy();
  expect(screen.getByText(/241 Um numero da faixa ja foi utilizado/)).toBeTruthy();
  expect(screen.getByText(/Só proprietário ou administrador/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Encerrar a retenção" })).toBeNull();
  operator.unmount();
  voidings({ ...held, last: 11 });
  const several = render(<NfeIssuanceWork org={withRole("operator")} {...props} />);
  expect(screen.getByText(/deixa os números livres para um novo pedido/)).toBeTruthy();
  several.unmount();

  // Ainda reconciliando: nenhum papel encerra.
  voidings({ ...held, decision: { ...held.decision, paused: false } });
  const running = render(<NfeIssuanceWork org={withRole("owner")} {...props} />);
  expect(screen.getByText(/ainda tenta reconciliar/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Encerrar a retenção" })).toBeNull();
  running.unmount();

  // Pausada no meio de um envio: a retenção não descreve mais a última tentativa.
  voidings({ ...held, decision: { ...held.decision, current: false } });
  const stale = render(<NfeIssuanceWork org={withRole("owner")} {...props} />);
  expect(screen.getByText(/Retome a operação em Operações/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Encerrar a retenção" })).toBeNull();
  stale.unmount();

  voidings(held);
  const owner = render(<NfeIssuanceWork org={withRole("owner")} {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Encerrar a retenção" }));
  fill("Evidência conferida no autorizador", "curta");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar encerramento" }));
  });
  expect(state.mutate).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { description: /Descreva a evidência com 20 a 1000 caracteres/ }),
  );
  fill("Evidência conferida no autorizador", "Consulta no portal da SEFAZ-SP: numero livre");
  state.mutate.mockResolvedValueOnce({ reused: false });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar encerramento" }));
  });
  expect(state.mutate).toHaveBeenCalledWith("nfeIssuanceConsole:releaseHold", {
    ...scope,
    target: { voidingId: "v2" },
    evidence: "Consulta no portal da SEFAZ-SP: numero livre",
  });
  owner.unmount();

  // Encerrado: o estado persistido diz quem decidiu e com qual evidência, sem parecer rejeição.
  voidings({
    ...held,
    state: "rejected",
    code: "NFE_HOLD_RELEASED",
    decision: {
      hold: held.decision.hold,
      release: {
        decidedBy: "Pessoa Fictícia",
        evidence: "Consulta no portal da SEFAZ-SP: numero livre",
        heldCode: "NFE_VOIDING_CONFLICT",
        at: issuance.createdAt,
      },
      paused: false,
      current: false,
    },
  });
  render(<NfeIssuanceWork org={withRole("owner")} {...props} />);
  expect(screen.getByText("Encerrado por decisão")).toBeTruthy();
  expect(screen.getByText(/encerrada por Pessoa Fictícia/)).toBeTruthy();
  expect(screen.queryByText("Rejeitado")).toBeNull();
  expect(screen.queryByText("Inutilização retida")).toBeNull();
});

it("o detalhe diz que o pedido está retido e leva até onde ele se resolve", () => {
  const rejected = {
    ...issuance,
    state: "rejected",
    voiding: { state: "processing", protocol: null, code: null },
  };
  state.queries["nfeIssuanceConsole:detail"] = { ...rejected, voidingHeld: true };
  // Quem não decide também precisa saber onde está.
  render(
    <NfeIssuanceDetail
      org={withRole("operator")}
      scope={scope}
      issuanceId="nfe-1"
      showHeld={showHeld}
    />,
  );
  expect(screen.getByText("Retido")).toBeTruthy();
  expect(screen.getByText(/por um proprietário ou administrador/)).toBeTruthy();
  expect(screen.queryByText(/aguardando a homologação do autorizador/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Ver inutilizações retidas" }));
  expect(showHeld).toHaveBeenCalledOnce();
});

it.each([
  ["paused", "Pausado", /tentativas foram suspensas sem confirmar a inutilização/],
  ["failed", "Falhou · sem desfecho", /pode estar inutilizado ou não. Procure o suporte/],
])(
  "a inutilização parada (%s) não se passa por em andamento (#1518)",
  (operationState, badge, note) => {
    state.queries["nfeIssuanceConsole:detail"] = {
      ...issuance,
      state: "rejected",
      voiding: { state: "processing", protocol: null, code: null, operationState },
    };
    render(
      <NfeIssuanceDetail
        org={withRole("viewer")}
        scope={scope}
        issuanceId="nfe-1"
        showHeld={showHeld}
      />,
    );
    expect(screen.getByText(badge)).toBeTruthy();
    expect(screen.getByText(note)).toBeTruthy();
    expect(screen.queryByText(/aguardando a homologação do autorizador/)).toBeNull();
  },
);

it("o cancelamento retido não diz que aguarda o registro; em andamento e encerrado seguem iguais (#1301)", () => {
  const request = {
    id: "cancel-1",
    sequence: 1,
    state: "processing",
    code: null,
    justification: "Cancelamento de teste do sandbox",
    protocol: null,
    recoveredByConsult: false,
    rejections: [],
    createdAt: issuance.createdAt,
  };
  const hold = { code: "NFE_EVENT_MISMATCH", rejections: [], at: issuance.createdAt };
  const decision = { cancellationId: "cancel-1", hold, release: null, paused: true, current: true };
  const show = (role: Organization["role"], cancellation: object, decisions: unknown[]) => {
    cleanup();
    state.queries["nfeIssuanceConsole:detail"] = {
      ...authorized,
      cancellations: [{ ...request, ...cancellation }],
      cancellationDecisions: decisions,
    };
    render(
      <NfeIssuanceDetail
        org={withRole(role)}
        scope={scope}
        issuanceId="nfe-1"
        showHeld={showHeld}
      />,
    );
  };
  // Quem não decide também lê que o pedido está retido e quem decide.
  for (const role of ["owner", "operator", "viewer"] as const) {
    show(role, {}, [decision]);
    expect(screen.getByText("Retido")).toBeTruthy();
    expect(screen.getByText(/só um proprietário ou administrador encerra a retenção/)).toBeTruthy();
    expect(screen.queryByText("Em andamento")).toBeNull();
    expect(screen.queryByText(/aguarda o registro do evento/)).toBeNull();
    expect(!!screen.queryByRole("button", { name: "Encerrar a retenção" })).toBe(role === "owner");
    // A página recusa os outros papéis (#1356).
    expect(!!screen.queryByRole("link", { name: "Abrir em Operação e suporte" })).toBe(
      role === "owner",
    );
    expect(screen.queryByRole("button", { name: "Cancelar esta NF-e" })).toBeNull();
  }

  // Reconciliando, ou com a última tentativa fora da retenção, segue retido.
  for (const [when, orientation] of [
    [{ paused: false }, /A operação ainda tenta reconciliar/],
    [{ current: false }, /A última tentativa não terminou nesta retenção/],
  ] as const) {
    show("owner", {}, [{ ...decision, ...when }]);
    expect(screen.getByText("Retido")).toBeTruthy();
    expect(screen.getByText(orientation)).toBeTruthy();
    expect(screen.queryByText(/aguarda o registro do evento/)).toBeNull();
  }

  // Sem retenção; e com a decisão já sem ela, quando o protocolo chegou e falta concluir.
  for (const decisions of [[], [{ ...decision, hold: null, current: false }]]) {
    show("owner", {}, decisions);
    expect(screen.getByText("Em andamento")).toBeTruthy();
    expect(screen.getByText(/aguarda o registro do evento/)).toBeTruthy();
    expect(screen.queryByText("Retido")).toBeNull();
  }

  // Parado sem retenção, não se passa por em andamento (#1518).
  for (const [operationState, badge, note] of [
    ["paused", "Pausado", /tentativas foram suspensas sem confirmar o cancelamento/],
    ["failed", "Falhou · sem desfecho", /pode estar cancelada ou não. Procure o suporte/],
  ] as const) {
    show("viewer", { operationId: "op-cancel", operationState }, []);
    expect(screen.getByText(badge)).toBeTruthy();
    expect(screen.getByText("op-cancel")).toBeTruthy();
    expect(screen.getByText(note)).toBeTruthy();
    expect(screen.queryByText("Em andamento")).toBeNull();
    expect(screen.queryByText(/aguarda o registro do evento/)).toBeNull();
    show("viewer", { operationState }, [decision]);
    expect(screen.getByText("Retido")).toBeTruthy();
    expect(screen.queryByText(badge)).toBeNull();
  }

  // Encerrada, a decisão ainda traz a retenção que a motivou.
  const release = {
    decidedBy: "Pessoa Fictícia",
    evidence: "Consulta no portal: nenhum evento desta chave",
    heldCode: "NFE_EVENT_MISMATCH",
    at: issuance.createdAt,
  };
  show("owner", { state: "rejected", code: "NFE_HOLD_RELEASED" }, [
    { ...decision, release, paused: false, current: false },
  ]);
  expect(screen.getByText("Encerrado por decisão")).toBeTruthy();
  expect(screen.queryByText("Retido")).toBeNull();
  expect(screen.queryByText(/O pedido está retido/)).toBeNull();
});

it("a emissão da homologação oferece o cancelamento e diz quem registrou", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-12-10T11:00:00-03:00"));
  state.queries["nfeIssuanceConsole:detail"] = { ...authorized, transport: "sefaz-homologacao" };
  render(
    <NfeIssuanceDetail
      org={withRole("owner")}
      scope={scope}
      issuanceId="nfe-1"
      showHeld={showHeld}
    />,
  );
  expect(screen.getByRole("button", { name: "Cancelar esta NF-e" })).toBeTruthy();
  expect(
    nfeIssuanceStatus({
      state: "cancelled",
      operationState: "succeeded",
      transport: "sefaz-homologacao",
    }).note,
  ).toContain("homologação da SEFAZ");
});

it("voltar do detalhe devolve a mesma página da lista e o foco à linha aberta", () => {
  state.queries["nfeIssuanceConsole:list"] = { page: [issuance], nextCursor: "cursor-2" };
  state.queries["nfeIssuanceConsole:detail"] = issuance;
  // jsdom has no scroll: the position the list returns to is the browser's.
  const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const change = vi.fn();
  const view = (search: NfeIssuanceSearch) => (
    <NfeIssuanceWork
      org={org}
      company={company(true)}
      scope={scope}
      search={search}
      change={change}
    />
  );
  const { rerender } = render(view({ company: "company", state: "processing" }));
  fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(listArgs()).toMatchObject({ cursor: "cursor-2", state: "processing" });
  // The person had scrolled down the list before opening the issuance.
  Object.defineProperty(window, "scrollY", { configurable: true, value: 640 });
  fireEvent.click(screen.getByRole("button", { name: "NF-e série 1 nº 7" }));
  expect(change).toHaveBeenLastCalledWith({
    company: "company",
    issuance: "nfe-1",
    state: "processing",
  });
  rerender(view({ company: "company", state: "processing", issuance: "nfe-1" }));
  expect(screen.getByRole("heading", { level: 1, name: "NF-e série 1 nº 7" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Voltar à lista de emissões NF-e" }));
  expect(change).toHaveBeenLastCalledWith(
    { company: "company", state: "processing" },
    { resetScroll: false },
  );
  (document.activeElement as HTMLElement | null)?.blur();
  rerender(view({ company: "company", state: "processing" }));
  // The list comes back where it was scrolled, on the same page: the same cursor.
  expect(scroll).toHaveBeenLastCalledWith(0, 640);
  expect(listArgs()).toMatchObject({ cursor: "cursor-2", state: "processing" });
  expect(document.activeElement?.getAttribute("data-nfe-issuance-row")).toBe("nfe-1");
  // Another filter is another list, from the first page.
  rerender(view({ company: "company", state: "authorized" }));
  expect(listArgs()).toMatchObject({ cursor: null, state: "authorized" });
  scroll.mockRestore();
  Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
});
