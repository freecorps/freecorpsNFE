// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterAll, afterEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { accessKeyDigit } from "../../../../packages/fiscal-core/src/accessKey";
import { Captures } from "./captures";
import { parseFollowed, recoveryStatus } from "./key-recovery";
import { formatShortDateTime } from "../lib/format";

// Relógio fixo, longe de virada de dia (freecorps/no-wall-clock-in-tests).
vi.setSystemTime(new Date("2026-06-15T15:00:00Z"));
afterAll(() => vi.useRealTimers());

// Recuperação de uma NF-e pela chave na aba Captura (#549).

const state = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  mutate: vi.fn(),
  choose: vi.fn(),
}));
vi.mock("../lib/product-environment", () => ({
  useProductEnvironment: () => ({
    environment: "sandbox",
    offered: ["sandbox", "production"],
    choose: state.choose,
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
    const value = state.queries[environment ? `${name}:${environment}` : name];
    // A read the server refused, as `useQuery` throws it.
    if (value instanceof Error) throw value;
    return value;
  },
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
    state.mutate(getFunctionName(fn), args),
}));
afterEach(() => {
  cleanup();
  state.queries = {};
  state.mutate.mockReset();
  state.choose.mockReset();
  vi.restoreAllMocks();
});

const operator = {
  id: "org",
  slug: "equipe",
  name: "Equipe",
  role: "operator",
  capabilities: { operateDocuments: true, manageOrganization: false },
} as unknown as Parameters<typeof Captures>[0]["org"];
const viewer = {
  ...operator,
  role: "viewer",
  capabilities: { operateDocuments: false, manageOrganization: false },
} as typeof operator;

/** A fictitious NF-e key with a valid digit: SP, 06/2026, CNPJ 11.222.333/0001-81, model 55. */
const base = "3526061122233300018155001000000123112345678";
const KEY = `${base}${accessKeyDigit(base)}`;
/** The same key as printed on a DANFE, in groups, with a dot copied along. */
const PRINTED = `${KEY.replace(/(.{4})(?=.)/g, "$1 ")}.`;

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
  nextAllowedAt: Date.now() - 1,
  lastAttemptAt: Date.now() - 3600_000,
  lastSuccessAt: Date.now() - 3600_000,
  code: null,
  received: 2,
  operationId: null,
  operationState: "succeeded",
  certificateState: "active",
  certificateExpiresAt: Date.now() + 30 * 86_400_000,
  origin: { kind: "console", integration: null },
  sourceMaxNsu: null,
  gap: { lost: null, recovering: null, accepted: [] },
  ...overrides,
});
const operation = (overrides: Record<string, unknown> = {}) => ({
  id: "op1",
  state: "queued",
  generation: 0,
  attempts: 0,
  nextAttemptAt: null,
  code: null,
  result: null,
  uncertain: false,
  ...overrides,
});
const finished = (result: Record<string, unknown>) =>
  operation({
    state: "succeeded",
    result: JSON.stringify({
      accessKey: KEY,
      status: "138",
      envelopes: 1,
      reused: 0,
      documentId: null,
      ...result,
    }),
  });
function page({
  org = operator,
  capture = stream(),
  recovery,
  onRecovery,
}: {
  org?: typeof operator;
  capture?: unknown;
  recovery?: string;
  onRecovery?: (value: string | null) => void;
} = {}) {
  state.queries["captures:get:sandbox"] = capture;
  state.queries["captures:history:sandbox"] = [];
  state.queries["captureRelease:status"] = {
    available: false,
    state: "none",
    blocked: false,
    minIntervalHours: 1,
    updatedAt: null,
    canManage: false,
    requirements: { declared: true, certificate: true },
    terms: "captura-fiscal-2026-10-22",
    acceptedTerms: null,
  };
  return render(
    <Captures
      org={org}
      companyId={"company" as never}
      {...(onRecovery ? { recovery, onRecovery } : {})}
    />,
  );
}
const group = () => screen.getByRole("group", { name: "Recuperar NF-e pela chave" });
const field = () => within(group()).getByLabelText("Chave de acesso da NF-e");
async function ask(value: string) {
  fireEvent.change(field(), { target: { value } });
  const before = state.mutate.mock.results.length;
  await act(async () => {
    fireEvent.click(within(group()).getByRole("button", { name: "Recuperar NF-e" }));
    // The request's own answer, settled inside `act`: the screen's handling of it is flushed
    // here, whether the server accepted or refused it.
    const sent = state.mutate.mock.results[before];
    if (sent) await Promise.resolve(sent.value).catch(() => undefined);
  });
}

describe("quem pede", () => {
  it("Operador vê o campo; Leitura não", () => {
    page();
    expect(field()).toBeTruthy();
    cleanup();
    page({ org: viewer });
    expect(screen.queryByRole("group", { name: "Recuperar NF-e pela chave" })).toBeNull();
  });

  it("a captura de uma integração não oferece a recuperação pelo console", () => {
    page({ capture: stream({ origin: { kind: "integration", integration: "ERP" } }) });
    expect(screen.queryByRole("group", { name: "Recuperar NF-e pela chave" })).toBeNull();
  });

  it("a recusa do servidor aparece mesmo com o campo visível", async () => {
    state.mutate.mockRejectedValue(new ConvexError({ code: "ACCESS_DENIED" }));
    page();
    await ask(KEY);
    expect(group().textContent).toContain(
      "Somente Operador, Administrador ou Proprietário recupera uma NF-e pela chave. Nada foi enviado.",
    );
  });
});

describe("a chave", () => {
  it("colada com espaços e pontuação sai normalizada, com a empresa e o ambiente", async () => {
    state.mutate.mockResolvedValue({ operationId: "op1", reused: false });
    page();
    await ask(PRINTED);
    expect(state.mutate).toHaveBeenCalledWith("captures:recoverKey", {
      organizationId: "org",
      companyId: "company",
      environment: "sandbox",
      accessKey: KEY,
      key: expect.any(String),
    });
  });

  it("inválida recebe a mensagem antes do envio, com o foco no campo", async () => {
    page();
    await ask(`${KEY.slice(0, 43)}${KEY[43] === "0" ? "1" : "0"}`);
    expect(state.mutate).not.toHaveBeenCalled();
    expect(group().textContent).toContain("O dígito verificador (última posição) não confere");
    expect(document.activeElement).toBe(field());
    expect(field().getAttribute("aria-invalid")).toBe("true");
  });

  it("um pedido sem resposta repete a mesma idempotência; depois do aceite, outra", async () => {
    state.mutate.mockRejectedValueOnce(new Error("conexão caiu"));
    page();
    await ask(KEY);
    expect(group().textContent).toContain("a mesma chave reaproveita o pedido");
    state.mutate.mockResolvedValue({ operationId: "op1", reused: true });
    await ask(PRINTED);
    const [first, second] = state.mutate.mock.calls.map(
      ([, args]) => (args as { key: string }).key,
    );
    expect(second).toBe(first);
    await ask(KEY);
    expect((state.mutate.mock.calls[2]![1] as { key: string }).key).not.toBe(first);
  });
});

describe("o estado persistido", () => {
  it("depois do aceite, acompanha a operação e a guarda no endereço", async () => {
    const onRecovery = vi.fn();
    state.mutate.mockResolvedValue({ operationId: "op1", reused: false });
    page({ onRecovery });
    expect(group().textContent).toContain("Nenhuma recuperação em acompanhamento.");
    await ask(KEY);
    expect(onRecovery).toHaveBeenCalledWith("sandbox:op1");
    // The button waited disabled: the focus goes back to the field, now empty.
    expect(document.activeElement).toBe(field());
    expect((field() as HTMLInputElement).value).toBe("");
  });

  it("a resposta que chega depois de sair da aba não leva de volta a ela", async () => {
    const onRecovery = vi.fn();
    let accept: (value: unknown) => void = () => undefined;
    state.mutate.mockReturnValue(new Promise((resolve) => (accept = resolve)));
    const view = page({ onRecovery });
    fireEvent.change(field(), { target: { value: KEY } });
    fireEvent.click(within(group()).getByRole("button", { name: "Recuperar NF-e" }));
    view.unmount();
    await act(async () => {
      accept({ operationId: "op1", reused: false });
      await Promise.resolve();
    });
    expect(onRecovery).not.toHaveBeenCalled();
  });

  it("rota direta: carrega, mostra o estado e fecha", () => {
    const onRecovery = vi.fn();
    const view = page({ recovery: "sandbox:op1", onRecovery });
    expect(within(group()).getByText("Carregando a recuperação…")).toBeTruthy();
    state.queries["operations:get"] = operation({ state: "running" });
    view.rerender(
      <Captures
        org={operator}
        companyId={"company" as never}
        recovery="sandbox:op1"
        onRecovery={onRecovery}
      />,
    );
    expect(within(group()).getByText("Enviando")).toBeTruthy();
    state.queries["operations:get"] = finished({ outcome: "summary" });
    view.rerender(
      <Captures
        org={operator}
        companyId={"company" as never}
        recovery="sandbox:op1"
        onRecovery={onRecovery}
      />,
    );
    expect(within(group()).getByText("Só o resumo")).toBeTruthy();
    fireEvent.click(within(group()).getByRole("button", { name: "Fechar" }));
    expect(onRecovery).toHaveBeenCalledWith(null);
    expect(document.activeElement).toBe(field());
  });

  it("o endereço de uma recuperação de Produção, aberto no Sandbox, leva até ela", () => {
    state.queries["operations:get"] = operation();
    page({ recovery: "production:op1", onRecovery: vi.fn() });
    expect(within(group()).queryByText("Enviando")).toBeNull();
    const notice = screen.getByRole("heading", { name: "Recuperação em Produção" }).parentElement!
      .parentElement!;
    expect(notice.textContent).toContain("o console está no Sandbox");
    fireEvent.click(screen.getByRole("button", { name: "Trocar para Produção" }));
    expect(state.choose).toHaveBeenCalledWith("production");
  });

  it("o estado é dito numa região viva montada antes da primeira resposta", () => {
    const onRecovery = vi.fn();
    const view = page({ recovery: "sandbox:op1", onRecovery });
    const live = () =>
      within(group())
        .getAllByRole("status")
        .find((node) => node.classList.contains("ui-visually-hidden"))!;
    const region = live();
    expect(region.textContent).toBe("");
    state.queries["operations:get"] = finished({ outcome: "not_found", status: "137" });
    view.rerender(
      <Captures
        org={operator}
        companyId={"company" as never}
        recovery="sandbox:op1"
        onRecovery={onRecovery}
      />,
    );
    expect(live()).toBe(region);
    expect(region.textContent).toContain("Sem vínculo ou indisponível");
    expect(region.textContent).toContain("(código 137)");
  });

  it("Leitura acompanha pelo endereço, sem o campo; Fechar leva o foco à situação", () => {
    const onRecovery = vi.fn();
    state.queries["operations:get"] = finished({ outcome: "document" });
    page({ org: viewer, recovery: "sandbox:op1", onRecovery });
    expect(within(group()).queryByLabelText("Chave de acesso da NF-e")).toBeNull();
    expect(within(group()).getByText("Documento recebido")).toBeTruthy();
    fireEvent.click(within(group()).getByRole("button", { name: "Fechar" }));
    expect(onRecovery).toHaveBeenCalledWith(null);
    expect(document.activeElement?.classList.contains("capture-situation__line")).toBe(true);
  });

  it("uma recuperação que o servidor não mostra vira aviso, sem derrubar a aba", () => {
    const onRecovery = vi.fn();
    state.queries["operations:get"] = new ConvexError({ code: "NOT_FOUND" });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    page({ recovery: "sandbox:op1", onRecovery });
    expect(group().textContent).toContain("Não foi possível ler esta recuperação");
    expect(screen.getByText("Agenda")).toBeTruthy();
    fireEvent.click(within(group()).getByRole("button", { name: "Fechar" }));
    expect(onRecovery).toHaveBeenCalledWith(null);
  });

  it("o endereço só aceita ambiente e id", () => {
    expect(parseFollowed("sandbox:abc123")).toEqual({
      environment: "sandbox",
      operationId: "abc123",
    });
    for (const value of ["abc123", "staging:abc", "sandbox:", "sandbox:a/b", 1, undefined])
      expect(parseFollowed(value)).toBeNull();
  });
});

describe("estados", () => {
  const now = Date.now();
  const status = (op: ReturnType<typeof operation>, production = true) =>
    recoveryStatus(op as never, production, now);

  it("enviando, aguardando janela ou cota e conferindo uma resposta perdida", () => {
    expect(status(operation({ state: "queued" })).label).toBe("Enviando");
    const later = now + 40 * 60_000;
    const waiting = status(
      operation({ state: "retry_wait", code: "SOURCE_COOLDOWN", nextAttemptAt: later }),
    );
    expect(waiting.label).toBe("Aguardando janela ou cota");
    expect(waiting.text).toContain(`a partir de ${formatShortDateTime(later, now)}`);
    expect(waiting.pending).toBe(true);
    const uncertain = status(
      operation({
        state: "retry_wait",
        code: "SOURCE_RESULT_UNCERTAIN",
        uncertain: true,
        nextAttemptAt: later,
      }),
    );
    expect(uncertain.label).toBe("Conferindo a resposta");
    expect(uncertain.text).toContain("repete a mesma consulta");
    expect(uncertain.text).toContain("sem cobrar de novo");
  });

  it("cada desfecho com o seu texto e, quando há documento, o caminho até ele", () => {
    expect(status(finished({ outcome: "document" }))).toMatchObject({
      label: "Documento recebido",
      link: { key: KEY },
      accessKey: KEY,
    });
    const summary = status(finished({ outcome: "summary" }));
    expect(summary.label).toBe("Só o resumo");
    expect(summary.text).toContain("depende da manifestação da empresa");
    expect(summary.link).toMatchObject({ key: KEY });
    // Only events: the note itself may not be in Documentos, so no link to an empty list.
    expect(status(finished({ outcome: "events" })).link).toBeUndefined();
    expect(status(finished({ outcome: "already_captured", documentId: "doc-9" }))).toMatchObject({
      label: "Já estava guardada",
      link: { document: "doc-9" },
    });
    const none = status(finished({ outcome: "not_found", status: "137" }));
    expect(none.label).toBe("Sem vínculo ou indisponível");
    expect(none.link).toBeUndefined();
    expect(status(finished({ outcome: "blocked", status: "656" })).label).toBe(
      "Bloqueada pela Receita (656)",
    );
    expect(status(finished({ outcome: "unavailable", status: "593" })).text).toContain(
      "(código 593)",
    );
  });

  it("parada ou com erro diz o motivo; no Sandbox do site, que não há consulta", () => {
    const sandbox = status(
      operation({ state: "failed", code: "FISCAL_TRANSPORT_DISABLED" }),
      false,
    );
    expect(sandbox.label).toBe("Sem consulta no Sandbox");
    expect(sandbox.text).toContain("use Importar XML");
    const quota = status(operation({ state: "paused", code: "QUOTA_EXCEEDED" }));
    expect(quota.usage).toBe("QUOTA_EXCEEDED");
    // The live region says the cause too, not only what to do.
    expect(quota.text).toContain("limite do plano");
    const mismatch = status(operation({ state: "failed", code: "SOURCE_KEY_MISMATCH" }));
    expect(mismatch.label).toBe("Não concluída");
    expect(mismatch.text).toContain("outra chave");
    expect(status(operation({ state: "failed", code: "NEW_UNKNOWN_CODE" })).text).toContain(
      "(código NEW_UNKNOWN_CODE)",
    );
  });
});
