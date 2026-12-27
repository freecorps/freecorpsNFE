// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import { MANIFEST_TERMS_VERSION } from "../../../../platform/convex/lib/manifestationTerms";
import { AwarenessPanel, awarenessStatus, type Awareness } from "./awareness";

const NOW = Date.parse("2026-09-14T12:00:00Z");
const state = vi.hoisted(() => ({
  view: undefined as unknown,
  calls: [] as string[],
  refuse: {} as Record<string, unknown>,
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a href="#x">{children}</a>,
  useLocation: () => "/app/equipe/documents",
  useNavigate: () => vi.fn(),
}));
vi.mock("convex/react", () => ({
  useQuery: () => {
    if (state.view instanceof Error) throw state.view;
    return state.view;
  },
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => {
    const name = getFunctionName(fn);
    return (args: unknown) => {
      state.calls.push(name);
      void args;
      return state.refuse[name]
        ? Promise.reject(state.refuse[name] as Error)
        : Promise.resolve({ operationId: "op", reused: false });
    };
  },
}));

const view = (over: Partial<Awareness> = {}): Awareness => ({
  available: true,
  canManage: true,
  terms: { version: MANIFEST_TERMS_VERSION, accepted: null },
  refusal: null,
  manifestation: null,
  xml: "none",
  ...over,
});
const asked = (over: Partial<NonNullable<Awareness["manifestation"]>> = {}) => ({
  outcome: { state: "not-sent" as const },
  requestedAt: NOW,
  requestedBy: "Ana",
  operation: null,
  checkAt: null,
  retryAt: null,
  checkRefusal: null,
  ...over,
});
const working = (over: object = {}) =>
  ({
    id: "op",
    state: "retry_wait",
    live: true,
    generation: 0,
    nextAttemptAt: NOW + 3_600_000,
    code: "108",
    ...over,
  }) as never;
/** The summary's authorization, two days before `NOW` unless the test says otherwise. */
const show = (
  value: Awareness | Error | undefined,
  receivedAt: string | null = "2026-09-12T10:00:00-03:00",
  summary = true,
) => {
  state.view = value;
  return render(
    <AwarenessPanel
      summary={summary}
      org={{ id: "org", slug: "equipe", capabilities: { manageOrganization: true } } as never}
      scope={{ organizationId: "org", companyId: "company", environment: "production" } as never}
      documentId="doc"
      issuer="Fornecedor de teste"
      receivedAt={receivedAt}
    />,
  );
};
const button = (name: string) => screen.queryByRole("button", { name });
const press = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
    await vi.advanceTimersByTimeAsync(400);
  });
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  state.calls = [];
  state.refuse = {};
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Ciência da Operação na página da nota (#590)", () => {
  it("não aparece com o envio desligado nem na nota que já tem o XML", () => {
    expect(show(view({ available: false })).container.textContent).toBe("");
    cleanup();
    const done = view({ refusal: "MANIFESTATION_XML_AVAILABLE", xml: "available" });
    expect(show(done).container.textContent).toBe("");
  });

  it("carregando, guarda o lugar só na nota que está no resumo (#1385)", () => {
    show(undefined);
    expect(screen.getByRole("heading", { name: "Ciência da Operação" })).toBeDefined();
    expect(screen.getByText("Carregando a Ciência da Operação…")).toBeDefined();
    cleanup();
    expect(show(undefined, null, false).container.textContent).toBe("");
  });

  it("a leitura que falha avisa no lugar e tenta de novo (#1385)", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    show(new Error("falhou"), null, false);
    expect(screen.getByRole("alert").textContent).toContain(
      "Não foi possível ler a Ciência da Operação desta nota",
    );
    expect(button("Dar ciência")).toBeNull();
    state.view = undefined;
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(screen.getByText("Carregando a Ciência da Operação…")).toBeDefined();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Ciência da Operação" }),
    );
    log.mockRestore();
  });

  it("o primeiro pedido exige ler e aceitar os termos, e aceita antes de pedir", async () => {
    show(view());
    await press("Dar ciência");
    const confirm = screen.getByRole("button", { name: "Registrar ciência" });
    expect(confirm.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/é visível ao emitente e não pode ser desfeito/)).toBeDefined();
    fireEvent.click(screen.getByRole("checkbox"));
    await press("Registrar ciência");
    expect(state.calls).toEqual(["manifestations:acceptTerms", "manifestations:request"]);
  });

  it("a recusa fica no diálogo, com a hora em que dá para pedir", async () => {
    const accepted = { acceptedAt: NOW, acceptedBy: "Ana" };
    show(view({ terms: { version: MANIFEST_TERMS_VERSION, accepted } }));
    state.refuse["manifestations:request"] = new ConvexError({
      code: "MANIFESTATION_WAIT",
      availableAt: NOW + 3_600_000,
    });
    await press("Dar ciência");
    await press("Registrar ciência");
    expect(state.calls).toEqual(["manifestations:request"]);
    expect(screen.getByText(/O fisco limita os envios repetidos/)).toBeDefined();
  });

  it("quem não administra vê o resultado e nenhuma ação", () => {
    show(
      view({
        canManage: false,
        xml: "offered",
        manifestation: asked({ outcome: { state: "uncertain", code: null }, checkAt: 0 }),
      }),
    );
    expect(screen.getByText("Resultado incerto")).toBeDefined();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("o resultado incerto só se confere, depois da espera do fisco", async () => {
    const uncertain = { state: "uncertain" as const, code: "CERTIFICATE_TIMEOUT" };
    show(view({ manifestation: asked({ outcome: uncertain, checkAt: NOW + 60_000 }) }));
    expect(button("Dar ciência")).toBeNull();
    expect(button("Pedir de novo")).toBeNull();
    expect(button("Conferir resultado")!.hasAttribute("disabled")).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(61_000));
    await press("Conferir resultado");
    expect(state.calls).toEqual(["manifestations:check"]);
  });

  it("a rejeição do evento fecha a nota; a do lote admite outro pedido", () => {
    show(view({ manifestation: asked({ outcome: { state: "rejected", code: "596" } }) }));
    expect(screen.getByText(/não aceita novo pedido/)).toBeDefined();
    expect(screen.queryAllByRole("button")).toEqual([]);
    cleanup();
    const outcome = { state: "not-processed" as const, code: "215" };
    show(view({ manifestation: asked({ outcome, retryAt: 0 }) }));
    expect(button("Pedir de novo")!.hasAttribute("disabled")).toBe(false);
  });

  it("com o prazo vencido não oferece um pedido que pararia igual", () => {
    const operation = working({
      state: "failed",
      live: false,
      code: "MANIFESTATION_DEADLINE_PASSED",
    });
    show(view({ manifestation: asked({ operation, retryAt: 0 }) }));
    expect(screen.getByText(/O prazo terminou/)).toBeDefined();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("fora do prazo ou sem a data do resumo explica e não oferece pedir", () => {
    const tenth = "2026-09-04T10:00:00-03:00"; // the tenth day is today: still in time
    show(view(), tenth);
    expect(button("Dar ciência")).not.toBeNull();
    cleanup();
    const again = asked({ operation: working({ live: false }), retryAt: 0 });
    for (const [receivedAt, reason] of [
      ["2026-09-03T10:00:00-03:00", /O prazo terminou/],
      [null, /não traz a data de autorização/],
    ] as const)
      for (const manifestation of [null, again]) {
        show(view({ manifestation }), receivedAt);
        expect(screen.getByText(reason)).toBeDefined();
        expect(screen.queryAllByRole("button")).toEqual([]);
        cleanup();
      }
    // The reason also shows beside a refused batch, whose status only names its code, and beside a
    // refusal that may pass.
    const refused = asked({
      outcome: { state: "not-processed", code: "108" },
      operation: working({ live: false, code: "MANIFESTATION_DEADLINE_PASSED" }),
      retryAt: 0,
    });
    show(view({ manifestation: refused, refusal: "MANIFESTATION_STATUS_PENDING" }));
    expect(screen.getByText(/O prazo terminou/)).toBeDefined();
    expect(screen.getByText(/ainda não terminou/)).toBeDefined();
    cleanup();
    // Checking what was already sent and fetching the XML do not depend on the deadline.
    const manifestation = asked({ outcome: { state: "uncertain", code: null }, checkAt: 0 });
    show(view({ manifestation, xml: "offered" }), "2026-09-03T10:00:00-03:00");
    expect(button("Conferir resultado")).not.toBeNull();
    expect(button("Buscar XML completo")).not.toBeNull();
    expect(screen.queryByText(/O prazo terminou/)).toBeNull();
    cleanup();
    const waiting = { ...manifestation, checkAt: NOW + 3_600_000 };
    show(view({ manifestation: waiting }), "2026-09-03T10:00:00-03:00");
    expect(screen.getByText(/Disponível a partir de/)).toBeDefined();
  });

  it("o prazo que vence com os termos abertos fecha o diálogo, sem aceitar nem pedir", async () => {
    show(view(), "2026-09-04T10:00:00-03:00");
    await press("Dar ciência");
    expect(button("Registrar ciência")).not.toBeNull();
    // The tenth day ends at midnight in Brasília, 15 hours after `NOW`.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15 * 3_600_000 + 1000);
    });
    expect(button("Registrar ciência")).toBeNull();
    expect(screen.getByText(/O prazo terminou/)).toBeDefined();
    expect(state.calls).toEqual([]);
  });

  it("com o envio desligado depois, o resultado continua à vista, sem novo envio", () => {
    const checkRefusal = "MANIFESTATION_DISABLED";
    const manifestation = asked({ outcome: { state: "uncertain", code: null }, checkRefusal });
    show(view({ available: false, refusal: "MANIFESTATION_DISABLED", manifestation }));
    expect(screen.getByText("Resultado incerto")).toBeDefined();
    expect(screen.getByText(/O envio está desligado agora/)).toBeDefined();
    expect(screen.queryAllByRole("button")).toEqual([]);
    // Also with the check still in the queue: nothing else will be sent.
    const queued = { ...manifestation, operation: working(), checkAt: null };
    expect(awarenessStatus(queued, NOW, false).text).not.toContain("enviado de novo");
    expect(awarenessStatus(asked({ operation: working() }), NOW, false).label).toBe(
      "Envio desligado",
    );
  });

  it("sem conferir nem buscar o XML quando o servidor recusaria, e diz por quê (#1040)", () => {
    const outcome = { state: "uncertain" as const, code: null };
    const manifestation = asked({ outcome, checkRefusal: "CAPTURE_FISCAL_DENIED" });
    show(view({ refusal: "CAPTURE_FISCAL_DENIED", manifestation, xml: "withheld" }));
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.getByText(/O resultado não pode ser conferido agora/)).toBeDefined();
    expect(screen.getByText(/não pode ser buscado agora/)).toBeDefined();
    expect(screen.queryByText(/Conferir o resultado pode enviar/)).toBeNull();
    cleanup();
    show(view({ refusal: "COMPANY_ARCHIVED" }));
    expect(button("Dar ciência")).toBeNull();
    expect(screen.getByText(/A empresa está arquivada/)).toBeDefined();
  });

  it("a resposta guardada e não lida se confere mesmo com a recusa da empresa ou o envio desligado", async () => {
    const manifestation = asked({ outcome: { state: "uncertain", code: null }, checkAt: 0 });
    show(view({ available: false, refusal: "MANIFESTATION_DISABLED", manifestation }));
    await press("Conferir resultado");
    expect(state.calls).toEqual(["manifestations:check"]);
  });

  it("só diz registrada com a resposta do fisco", () => {
    const label = (m: ReturnType<typeof asked>) => awarenessStatus(m, NOW, true).label;
    expect(label(asked({ operation: working({ nextAttemptAt: 0 }) }))).toBe("Enviando");
    expect(label(asked({ operation: working() }))).toBe("Aguardando o fisco");
    expect(
      label(asked({ outcome: { state: "uncertain", code: null }, operation: working() })),
    ).toBe("Conferindo o resultado");
    expect(label(asked())).toBe("Ciência não registrada");
    const registered = {
      state: "registered" as const,
      code: "135",
      protocol: "891260000000001",
      registeredAt: "2026-09-14T09:00:01-03:00",
    };
    show(
      view({
        refusal: "MANIFESTATION_NOT_AUTHORIZED",
        manifestation: asked({ outcome: registered }),
        xml: "offered",
      }),
    );
    expect(screen.getByText("Ciência registrada")).toBeDefined();
    expect(screen.getByText("891260000000001")).toBeDefined();
    // A refusal of a new request says nothing about an event already registered.
    expect(screen.queryByText(/não aceita a ciência/)).toBeNull();
    expect(button("Buscar XML completo")).not.toBeNull();
  });
});
