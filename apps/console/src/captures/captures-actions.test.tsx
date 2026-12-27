// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterAll, afterEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { Captures, CteCaptures, NfseCaptures } from "./captures";

// Relógio fixo: as fixtures são relativas a este instante, longe de virada de dia e de mês
// (freecorps/no-wall-clock-in-tests).
vi.setSystemTime(new Date("2026-06-15T15:00:00Z"));
afterAll(() => vi.useRealTimers());

// Pause, transfer, deactivation and action failures of the capture panel (#431).

const state = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  mutate: vi.fn(),
  /** The environment chosen in the shell. */
  environment: "sandbox" as "sandbox" | "production",
}));
vi.mock("../lib/product-environment", () => ({
  useProductEnvironment: () => ({
    environment: state.environment,
    offered: ["sandbox", "production"],
    choose: () => undefined,
  }),
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: (props: {
    to: string;
    params: Record<string, string>;
    search?: Record<string, string>;
    children: React.ReactNode;
  }) => (
    <a
      href={`${Object.entries(props.params).reduce(
        (to, [key, value]) => to.replace(`$${key}`, value),
        props.to,
      )}${props.search ? `?${new URLSearchParams(props.search)}` : ""}`}
    >
      {props.children}
    </a>
  ),
}));
vi.mock("convex/react", () => ({
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args?: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(fn);
    const environment = (args as { environment?: string } | undefined)?.environment;
    return state.queries[environment ? `${name}:${environment}` : name];
  },
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
    state.mutate(getFunctionName(fn), args),
}));
afterEach(() => {
  cleanup();
  state.queries = {};
  state.mutate.mockReset();
  state.environment = "sandbox";
  vi.restoreAllMocks();
});

const operator = {
  id: "org",
  slug: "equipe",
  name: "Equipe",
  role: "operator",
  capabilities: { operateDocuments: true, manageOrganization: false },
} as unknown as Parameters<typeof Captures>[0]["org"];
const manager = {
  ...operator,
  role: "admin",
  capabilities: { operateDocuments: true, manageOrganization: true },
} as typeof operator;
const NEXT = Date.now() + 3600_000;
const stream = (overrides: Record<string, unknown> = {}) => ({
  id: "stream",
  organizationId: "org",
  companyId: "company",
  projectId: "console",
  environment: "sandbox",
  state: "active",
  version: 5,
  checkpoint: "000000000000002",
  sourceCursor: null,
  nextAllowedAt: NEXT,
  lastAttemptAt: NEXT - 3600_000,
  lastSuccessAt: NEXT - 3600_000,
  code: null,
  received: 2,
  operationId: "op-123",
  operationState: "succeeded",
  certificateState: "active",
  certificateExpiresAt: NEXT + 30 * 86_400_000,
  origin: { kind: "console", integration: null },
  sourceMaxNsu: null,
  gap: { lost: null, recovering: null, accepted: [] },
  ...overrides,
});
const release = (stateName: string, overrides: Record<string, unknown> = {}) => ({
  available: true,
  state: stateName,
  blocked: false,
  minIntervalHours: 1,
  releaseRecorded: stateName === "released",
  updatedAt: null,
  canManage: false,
  requirements: { declared: true, certificate: true },
  terms: "captura-fiscal-2026-10-22",
  acceptedTerms: null,
  ...overrides,
});
/** The sandbox capture alone: the fiscal capture is not offered. */
function sandbox(value: unknown, org = operator) {
  state.queries["captures:get:sandbox"] = value;
  state.queries["captureRelease:status"] = release("none", { available: false });
  render(<Captures org={org} companyId={"company" as never} />);
}
/** Past the dialog's settle time, when a click is a decision and not the opening gesture. */
const settle = () => {
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + 1000);
};
const summary = (text: string) => screen.getByText(text).closest("details")!;
/**
 * The refusal next to the buttons: it has the focus, which reads it out, and no live region on
 * top of that, which would read it twice.
 */
function focusedFailure() {
  const notice = document.activeElement as HTMLElement;
  expect(notice).not.toBe(document.body);
  expect(screen.queryAllByRole("alert")).toHaveLength(0);
  return notice;
}

// #1416: without a plan, the Sandbox asks for the Sandbox plan and a resume.
describe("sem plano no Sandbox", () => {
  it.each([
    ["operador", operator],
    ["administrador", manager],
  ])("o plano Sandbox serve, e a captura se retoma depois (%s)", (_, org) => {
    sandbox(stream({ state: "attention", code: "PLAN_REQUIRED" }), org);
    const todo = screen.getByText("O que fazer:").closest("p")!;
    expect(todo.textContent).toMatch(/O Proprietário ativa o plano Sandbox em Uso e plano/);
    expect(todo.textContent).toMatch(/Depois, retome a captura\.$/);
    expect(todo.parentElement!.textContent).toMatch(/o plano Sandbox, sem custo, serve/);
    expect(document.body.textContent).not.toMatch(/volta sozinha|Esta captura exige um plano pago/);
    expect(screen.getByRole("button", { name: "Retomar captura" })).toBeTruthy();
  });
});

// #1357: the hosted Sandbox has no source, so starting or resuming ends without a query.
it("o Sandbox sem fonte diz por que não houve consulta, sem sugerir sucesso", () => {
  state.queries["captures:history:sandbox"] = [];
  sandbox(
    stream({
      state: "attention",
      code: "FISCAL_TRANSPORT_DISABLED",
      operationState: "failed",
      nextAllowedAt: 0,
      lastAttemptAt: null,
      lastSuccessAt: null,
      received: 0,
    }),
  );
  const text = document.body.textContent;
  expect(text).toContain(
    "O Sandbox não consulta a Receita: a consulta fiscal está desligada neste ambiente.",
  );
  // It says what happened and asks for nothing (#1518).
  expect(text).toContain("Captura de teste parada");
  expect(text).toContain("Nada é obrigatório no teste.");
  expect(text).toContain("“Retomar captura” é opcional");
  expect(text).toContain("Próxima consulta automáticaNenhuma: o Sandbox não consulta a fonte");
  expect(text).not.toMatch(/precisa de atenção|até alguém agir/);
  expect(text).toContain("Conta registros, e não notas");
  expect(text).toContain("Última consultaAinda não ocorreu");
  expect(text).toContain("Nenhuma consulta ainda.");
  expect(text).not.toMatch(/respondida\)|em andamento|automaticamente/);
  expect(screen.getByRole("button", { name: "Retomar captura" })).toBeTruthy();
  // Who does not see the button is not told of it.
  cleanup();
  sandbox(state.queries["captures:get:sandbox"], {
    ...operator,
    role: "viewer",
    capabilities: { ...operator.capabilities, operateDocuments: false },
  });
  expect(document.body.textContent).toContain("Nada é obrigatório no teste.");
  expect(document.body.textContent).not.toContain("Retomar captura");
});

describe("pausar", () => {
  it("pede confirmação antes de pausar e só então chama o servidor", async () => {
    state.mutate.mockResolvedValue({});
    sandbox(stream());
    const pause = screen.getByRole("button", { name: "Pausar captura" });
    pause.focus();
    fireEvent.click(pause);
    settle();
    const dialog = screen.getByRole("alertdialog", { name: "Pausar a captura?" });
    expect(dialog.textContent).toContain("nenhum documento novo chega");
    expect(dialog.textContent).toContain("Os documentos recebidos continuam disponíveis.");
    expect(document.activeElement?.textContent).toBe("Cancelar");
    expect(state.mutate).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Pausar captura" }));
    });
    expect(state.mutate).toHaveBeenCalledWith("captures:control", {
      organizationId: "org",
      companyId: "company",
      environment: "sandbox",
      action: "pause",
      expectedVersion: 5,
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(pause);
  });

  it("uma recusa do servidor fica no diálogo", async () => {
    state.mutate.mockRejectedValue(new ConvexError({ code: "OPERATION_CONFLICT" }));
    sandbox(stream());
    fireEvent.click(screen.getByRole("button", { name: "Pausar captura" }));
    settle();
    const dialog = screen.getByRole("alertdialog");
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Pausar captura" }));
    });
    expect(within(dialog).getByRole("alert").textContent).toBe(
      "A captura mudou em outra sessão. Confira os dados atualizados e tente novamente.",
    );
  });
});

describe("transferir", () => {
  it("confirma, gera o código e leva o foco a ele; ocultar devolve o foco ao botão", async () => {
    state.mutate.mockResolvedValue({ token: "codigo-de-teste", expiresAt: NEXT });
    sandbox(stream(), manager);
    fireEvent.click(screen.getByText("Transferir esta captura para outra organização"));
    const opener = screen.getByRole("button", { name: "Pausar e autorizar transferência" });
    opener.focus();
    fireEvent.click(opener);
    settle();
    const dialog = screen.getByRole("alertdialog", {
      name: "Transferir esta captura para outra organização?",
    });
    expect(dialog.textContent).toContain("15 minutos");
    expect(state.mutate).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Pausar e gerar código" }));
    });
    expect(state.mutate).toHaveBeenCalledWith("captures:release", {
      organizationId: "org",
      companyId: "company",
      environment: "sandbox",
      expectedVersion: 5,
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    const code = screen.getByRole("group", { name: "Código de transferência" });
    expect(code.textContent).toContain("codigo-de-teste");
    expect(document.activeElement).toBe(code);
    expect(screen.queryByRole("button", { name: "Pausar e autorizar transferência" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ocultar código" }));
    expect(screen.queryByText("codigo-de-teste")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Pausar e autorizar transferência" }),
    );
  });

  it("com recuperação pendente, a recusa fica no diálogo e nenhum código aparece", async () => {
    state.mutate.mockRejectedValue(new ConvexError({ code: "RECONCILIATION_REQUIRED" }));
    sandbox(stream(), manager);
    fireEvent.click(screen.getByRole("button", { name: "Pausar e autorizar transferência" }));
    settle();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Pausar e gerar código" }));
    });
    expect(within(screen.getByRole("alertdialog")).getByRole("alert").textContent).toBe(
      "Uma consulta sem resposta ainda precisa ser conferida. Retome a captura e espere a conferência terminar antes de transferir.",
    );
    expect(screen.queryByRole("group", { name: "Código de transferência" })).toBeNull();
  });
});

describe("sem captura", () => {
  async function receive(code: string) {
    state.mutate.mockRejectedValue(new ConvexError({ code }));
    sandbox(null, manager);
    const block = summary("Recebendo uma captura de outra organização?");
    fireEvent.click(within(block).getByText("Recebendo uma captura de outra organização?"));
    fireEvent.change(within(block).getByLabelText("Código de transferência"), {
      target: { value: "codigo-vencido" },
    });
    await act(async () => {
      fireEvent.click(within(block).getByRole("button", { name: "Receber transferência" }));
    });
    expect(state.mutate).toHaveBeenCalledWith("captures:activate", {
      organizationId: "org",
      companyId: "company",
      environment: "sandbox",
      transferToken: "codigo-vencido",
    });
    return block;
  }
  it("código de transferência recusado: o campo mostra o motivo e recebe o foco", async () => {
    const block = await receive("STREAM_CONFLICT");
    const field = within(block).getByLabelText("Código de transferência");
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    // Every reason the server has for this code, none of them stated as certain (#1028).
    const reason =
      /O código não foi aceito: pode estar incorreto ou vencido, ou a organização de origem retomou a captura/;
    expect(screen.getAllByText(reason)).toHaveLength(1);
    expect(document.getElementById(`${field.id}-error`)?.textContent).toMatch(reason);
    expect(screen.queryByText(/Outra organização já captura/)).toBeNull();
    fireEvent.change(field, { target: { value: "codigo-novo" } });
    expect(field.getAttribute("aria-invalid")).toBeNull();
  });

  it("as demais recusas da transferência ficam no aviso junto do botão, com o foco", async () => {
    const block = await receive("TRANSFER_NOT_FOUND");
    const notice = focusedFailure();
    // In plain words (#432).
    expect(notice.textContent).toMatch(/^Nenhuma outra organização tem uma captura desta empresa/);
    expect(block.contains(notice)).toBe(true);
    // Only there: the start button above has no notice of its own.
    expect(screen.getAllByText(/Nenhuma outra organização tem uma captura/)).toHaveLength(1);
    expect(block.querySelector("[aria-invalid]")).toBeNull();
  });

  it("suspensa pela Freecorps ou fora do ambiente, não manda reativar", () => {
    state.environment = "production";
    state.queries["captures:get:sandbox"] = stream();
    state.queries["captures:get:production"] = null;
    state.queries["captureRelease:status"] = release("withdrawn", { blocked: true });
    render(<Captures org={manager} companyId={"company" as never} />);
    expect(screen.getByText("Captura de NF-e suspensa pela Freecorps")).toBeTruthy();
    expect(screen.queryByText(/reative|Ativar de novo/)).toBeNull();
    cleanup();
    state.queries["captures:get:sandbox"] = stream();
    state.queries["captures:get:production"] = null;
    state.queries["captureRelease:status"] = release("withdrawn", { available: false });
    render(<Captures org={manager} companyId={"company" as never} />);
    expect(screen.getByText("Captura de NF-e interrompida neste site")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /captura de NF-e/ })).toBeNull();
  });
});

describe("falhas de ação", () => {
  it("a recusa de Sincronizar aparece junto dos botões e recebe o foco", async () => {
    state.mutate.mockRejectedValue(new ConvexError({ code: "OPERATION_CONFLICT" }));
    sandbox(stream({ nextAllowedAt: 0 }));
    const sync = screen.getByRole("button", { name: "Sincronizar" });
    sync.focus();
    await act(async () => {
      fireEvent.click(sync);
    });
    const notice = focusedFailure();
    expect(notice.textContent).toBe(
      "A captura mudou em outra sessão. Confira os dados atualizados e tente novamente.",
    );
    // Right after the action row, not at the top of the panel.
    const actions = sync.parentElement!;
    expect(actions.nextElementSibling).toBe(notice);
    // A second refusal takes the focus again, even with the same text.
    sync.focus();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sincronizar" }));
    });
    expect(focusedFailure().textContent).toBe(notice.textContent);
  });
});

describe("espera no botão clicado (#1137)", () => {
  const services = [
    { service: "NF-e", Screen: Captures, environment: "sandbox" },
    { service: "CT-e", Screen: CteCaptures, environment: "sandbox" },
    { service: "NFS-e", Screen: NfseCaptures, environment: "production" },
  ] as const;
  const actions = [
    {
      name: "Sincronizar",
      waiting: "Sincronizando…",
      action: "sync",
      from: { nextAllowedAt: 0 },
    },
    {
      name: "Retomar captura",
      waiting: "Retomando…",
      action: "resume",
      from: { state: "paused", nextAllowedAt: 0 },
    },
  ];
  it.each(services.flatMap((service) => actions.map((action) => ({ ...service, ...action }))))(
    "$service: “$name” diz o que espera, não repete o pedido e aceita outra tentativa",
    async ({ Screen, environment, name, waiting, action, from }) => {
      let answer!: { resolve: (value: unknown) => void; reject: (error: unknown) => void };
      state.mutate.mockImplementation(
        () => new Promise((resolve, reject) => (answer = { resolve, reject })),
      );
      state.environment = environment;
      state.queries[`captures:get:${environment}`] = stream({ environment, ...from });
      state.queries["captureRelease:status"] = release("none", { available: false });
      state.queries["nfseCaptureRelease:status"] = release("released");
      render(<Screen org={manager} companyId={"company" as never} />);
      const button = screen.getByRole<HTMLButtonElement>("button", { name });
      const others = () =>
        screen
          .queryAllByRole<HTMLButtonElement>("button", { name: /Pausar|transferência/ })
          .filter((item) => item !== button);
      fireEvent.click(button);
      expect(button.textContent).toBe(waiting);
      expect(button.getAttribute("aria-busy")).toBe("true");
      // Beside "Sincronizar" there is always "Pausar captura".
      expect(others().some((item) => item.textContent === "Pausar captura")).toBe(
        action === "sync",
      );
      expect(others().every((item) => item.disabled && !item.getAttribute("aria-busy"))).toBe(true);
      fireEvent.click(button);
      expect(state.mutate).toHaveBeenCalledTimes(1);
      expect(state.mutate.mock.calls[0]![1]).toMatchObject({ action, expectedVersion: 5 });

      await act(async () => answer.reject(new ConvexError({ code: "OPERATION_CONFLICT" })));
      expect(focusedFailure().textContent).toContain("A captura mudou em outra sessão");
      expect(button.textContent).toBe(name);
      expect(others().every((item) => !item.disabled)).toBe(true);

      fireEvent.click(button);
      expect(screen.queryByText(/A captura mudou em outra sessão/)).toBeNull();
      await act(async () => answer.resolve({}));
      expect(state.mutate).toHaveBeenCalledTimes(2);
      expect(button.textContent).toBe(name);
      expect(button.disabled).toBe(false);
    },
  );

  it("receber a transferência espera no próprio botão, não no de ativar", () => {
    state.mutate.mockReturnValue(new Promise(() => undefined));
    sandbox(null, manager);
    fireEvent.change(screen.getByLabelText("Código de transferência"), {
      target: { value: "codigo" },
    });
    const start = screen.getByRole<HTMLButtonElement>("button", { name: /Ativar/ });
    const label = start.textContent;
    fireEvent.click(screen.getByRole("button", { name: "Receber transferência" }));
    expect(screen.getByRole("button", { name: "Recebendo a transferência…" })).toBeTruthy();
    expect(start.disabled).toBe(true);
    expect(start.textContent).toBe(label);
  });
});

describe("empresa arquivada (#1040)", () => {
  function archived(value: unknown, org = manager) {
    state.queries["captures:get:sandbox"] = value;
    state.queries["captureRelease:status"] = release("none", { available: false });
    render(<Captures org={org} companyId={"company" as never} archived />);
  }

  it("a captura ativa só pausa: não sincroniza nem recupera por chave", () => {
    archived(stream({ nextAllowedAt: 0 }));
    expect(screen.getByRole("button", { name: "Pausar captura" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Sincronizar|Retomar/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Recuperar/ })).toBeNull();
  });

  it("a pausada não volta e a que não existe não começa", () => {
    archived(stream({ state: "paused" }));
    expect(screen.queryByRole("button", { name: /Retomar|Sincronizar|Pausar/ })).toBeNull();
    cleanup();
    archived(null);
    expect(screen.getByText("Uma empresa arquivada não inicia captura.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Ativar|Iniciar/ })).toBeNull();
  });
});
