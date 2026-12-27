// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterAll, afterEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { Captures, CteCaptures } from "./captures";

// Relógio fixo: as fixtures são relativas a este instante, longe de virada de dia e de mês
// (freecorps/no-wall-clock-in-tests).
vi.setSystemTime(new Date("2026-06-15T15:00:00Z"));
afterAll(() => vi.useRealTimers());

/** Queries answer by name and, for the capture, by environment: sandbox and production differ. */
const state = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  /** Every subscription the screen asked for, by name and environment. */
  requested: new Set<string>(),
  mutate: vi.fn(),
  /** The environment chosen in the shell; Produção unless a test says otherwise. */
  environment: "production" as "sandbox" | "production",
  choose: vi.fn(),
}));
vi.mock("../lib/product-environment", () => ({
  useProductEnvironment: () => ({
    environment: state.environment,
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
    className?: string;
    children: React.ReactNode;
  }) => (
    <a
      className={props.className}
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
    const key = environment ? `${name}:${environment}` : name;
    state.requested.add(key);
    return state.queries[key];
  },
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
    state.mutate(getFunctionName(fn), args),
}));
afterEach(() => {
  cleanup();
  state.queries = {};
  state.requested.clear();
  state.mutate.mockReset();
  state.environment = "production";
  state.choose.mockReset();
});

const org = {
  id: "org",
  slug: "equipe",
  name: "Equipe",
  role: "operator",
  capabilities: { operateDocuments: true, manageOrganization: false },
} as unknown as Parameters<typeof Captures>[0]["org"];
const release = (stateName: string) => ({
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
});

describe("captura em produção", () => {
  it("num deployment de produção, a captura é a de Produção, sem liberação e sem o Sandbox (#1387)", () => {
    state.queries["deployment:current"] = { environment: "production" };
    state.queries["captureRelease:status"] = { ...release("none"), available: false };
    state.queries["captures:get:production"] = null;
    render(
      <>
        <Captures org={org} companyId={"company" as never} />
        <CteCaptures org={org} companyId={"company" as never} />
      </>,
    );
    expect(screen.getByRole("heading", { name: "Captura de NF-e (Produção)" })).toBeTruthy();
    expect(screen.queryByText(/Sandbox/i)).toBeNull();
    expect([...state.requested].filter((key) => key.endsWith(":sandbox"))).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Iniciar captura de NF-e" }));
    expect(state.mutate).toHaveBeenCalledWith("captures:activate", {
      organizationId: "org",
      companyId: "company",
      environment: "production",
    });
    cleanup();
    // Nobody activated it for the company here: the reader is not told so.
    const viewer = { ...org, role: "viewer", capabilities: {} } as unknown as typeof org;
    render(<Captures org={viewer} companyId={"company" as never} />);
    expect(
      screen.getByRole("heading", { name: "A captura de NF-e ainda não começou" }),
    ).toBeTruthy();
  });
  it("no Sandbox, nada de Produção se ativa: só o convite para trocar de ambiente", () => {
    state.environment = "sandbox";
    state.queries["captures:get:sandbox"] = null;
    state.queries["captureRelease:status"] = { ...release("none"), available: false };
    render(<Captures org={org} companyId={"company" as never} />);
    expect(screen.queryByRole("heading", { name: "Captura de NF-e (Produção)" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Captura de NF-e em Produção" })).toBeNull();
    // Never released: no production stream to ask for, the server does not serve it.
    expect(state.requested.has("captures:get:production")).toBe(false);
    cleanup();
    // Offered and never released: the release lives in Produção; here, only the way there.
    state.queries["captureRelease:status"] = release("none");
    render(<Captures org={org} companyId={"company" as never} />);
    expect(screen.queryByRole("heading", { name: "Captura de NF-e (Produção)" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Ativar captura de NF-e" })).toBeNull();
    expect(state.requested.has("captures:get:production")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Trocar para Produção" }));
    expect(state.choose).toHaveBeenCalledWith("production");
    cleanup();
    // In Produção, the card that releases it.
    state.environment = "production";
    render(<Captures org={org} companyId={"company" as never} />);
    expect(screen.getByRole("heading", { name: "Captura de NF-e (Produção)" })).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Captura de NF-e de teste (Sandbox)" }),
    ).toBeNull();
  });
  it("no Sandbox, a captura de Produção ativada e nunca iniciada é dita, com quem a inicia (#1510)", () => {
    const title = "A captura de NF-e em Produção foi ativada e ainda não foi iniciada";
    const who = /Operador, Administrador ou Proprietário inicia a captura/;
    state.environment = "sandbox";
    state.queries["captures:get:sandbox"] = null;
    state.queries["captures:get:production"] = null;
    state.queries["captureRelease:status"] = release("released");
    render(<Captures org={org} companyId={"company" as never} />);
    expect(screen.getByRole("heading", { name: title })).toBeTruthy();
    expect(screen.queryByText(who)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Trocar para Produção" }));
    expect(state.choose).toHaveBeenCalledWith("production");
    expect(state.mutate).not.toHaveBeenCalled();
    cleanup();
    const viewer = { ...org, role: "viewer", capabilities: {} } as unknown as typeof org;
    render(<Captures org={viewer} companyId={"company" as never} />);
    expect(screen.getByText(who)).toBeTruthy();
    cleanup();
    render(<Captures org={org} companyId={"company" as never} archived />);
    expect(screen.queryByText(title)).toBeNull();
    cleanup();
    // Started, even if paused later, or turned off: nothing was left behind in Produção.
    state.queries["captures:get:production"] = { id: "stream", state: "paused" };
    render(<Captures org={org} companyId={"company" as never} />);
    expect(screen.queryByText(title)).toBeNull();
    cleanup();
    state.queries["captures:get:production"] = null;
    state.queries["captureRelease:status"] = release("withdrawn");
    render(<Captures org={org} companyId={"company" as never} />);
    expect(screen.queryByText(title)).toBeNull();
  });
  it.each([
    ["owner", true],
    ["operator", true],
    ["viewer", false],
  ])(
    "os recusados de Produção aparecem para %s sem a captura de NF-e, e só quem pode os reprocessa (#1131)",
    (role, canRequest) => {
      state.queries["captureRelease:status"] = { ...release("none"), available: false };
      state.queries["documents:served:production"] = true;
      state.queries["documents:unclassifiedCount:production"] = {
        count: 1,
        more: false,
        latestAt: 1,
      };
      state.queries["documents:unclassified:production"] = {
        page: [
          {
            id: "file",
            name: "Documento da distribuição.xml",
            sha256: "ab".repeat(32),
            importedAt: 1,
            size: 10,
            code: "IDENTITY_INVALID",
            originalAvailable: true,
          },
        ],
        nextCursor: null,
      };
      state.queries["refusalReprocess:canRead:production"] = true;
      state.queries["refusalReprocess:canRequest:production"] = canRequest;
      state.queries["refusalReprocess:status:production"] = null;
      render(<Captures org={{ ...org, role } as typeof org} companyId={"company" as never} />);
      expect(screen.getByRole("heading", { name: "Arquivos recusados" })).toBeTruthy();
      expect(document.getElementById("arquivos-recusados")).toBeTruthy();
      expect(screen.getByText("Documento da distribuição.xml")).toBeTruthy();
      expect(!!screen.queryByRole("button", { name: "Reprocessar recusas técnicas" })).toBe(
        canRequest,
      );
    },
  );
  it("sem Produção aberta, os recusados nem são pedidos ao servidor", () => {
    state.queries["captureRelease:status"] = release("none");
    state.queries["documents:served:production"] = false;
    render(<Captures org={org} companyId={"company" as never} />);
    expect(screen.getByRole("heading", { name: "Captura de NF-e (Produção)" })).toBeTruthy();
    expect(state.requested.has("documents:unclassifiedCount:production")).toBe(false);
  });
  it("ativada, o operador inicia a captura em produção: falta um passo", async () => {
    state.queries["captures:get:sandbox"] = null;
    state.queries["captures:get:production"] = null;
    state.queries["captureRelease:status"] = release("released");
    state.mutate.mockResolvedValue({});
    render(<Captures org={org} companyId={"company" as never} />);
    expect(
      screen.getByRole("heading", { name: "Falta um passo: Iniciar captura de NF-e" }),
    ).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Iniciar captura de NF-e" }));
    });
    expect(state.mutate).toHaveBeenCalledWith("captures:activate", {
      organizationId: "org",
      companyId: "company",
      environment: "production",
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.setSystemTime(new Date("2026-06-15T15:00:00Z"));
  });
  it("no Sandbox, passado o prazo dos novos termos, mostra o caminho até o aceite em Produção (#1188)", () => {
    vi.useFakeTimers({ now: new Date("2026-06-15T15:00:00Z") });
    const update = (deadline: number) => ({
      ...release("released"),
      termsUpdate: { version: "captura-fiscal-2026-10-22", deadline },
    });
    state.environment = "sandbox";
    state.queries["captures:get:sandbox"] = null;
    state.queries["captures:get:production"] = null;
    state.queries["captureRelease:status"] = update(Date.now() + 1_000);
    render(<Captures org={org} companyId={"company" as never} />);
    const title = "A captura de NF-e em Produção espera o aceite dos novos termos";
    expect(screen.queryByText(title)).toBeNull();
    act(() => void vi.advanceTimersByTime(1_100));
    expect(screen.getByText(title)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Trocar para Produção" }));
    expect(state.choose).toHaveBeenCalledWith("production");
    cleanup();
    // An archived company does not accept terms.
    render(<Captures org={org} companyId={"company" as never} archived />);
    expect(screen.queryByText(title)).toBeNull();
  });
  it("o prazo dos novos termos passa com a página aberta: a captura passa a esperar o aceite (#428)", () => {
    // The server returns the deadline; the console compares it with its own clock (#45).
    vi.useFakeTimers({ now: new Date("2026-06-15T15:00:00Z") });
    const deadline = Date.now() + 1_000;
    state.queries["captures:get:sandbox"] = null;
    state.queries["captures:get:production"] = {
      id: "stream",
      organizationId: "org",
      companyId: "company",
      projectId: "console",
      environment: "production",
      state: "active",
      version: 3,
      checkpoint: "000000000000002",
      sourceCursor: null,
      nextAllowedAt: Date.now() + 3600_000,
      lastAttemptAt: Date.now() - 60_000,
      lastSuccessAt: Date.now() - 60_000,
      code: null,
      received: 2,
      operationId: "op",
      operationState: "retry_wait",
      certificateState: "active",
      certificateExpiresAt: Date.now() + 30 * 86_400_000,
      origin: { kind: "console", integration: null },
      sourceMaxNsu: null,
      termsDeadline: deadline,
    };
    state.queries["captureRelease:status"] = release("released");
    render(<Captures org={org} companyId={"company" as never} />);
    const reason = /o prazo para aceitar a nova versão terminou/;
    expect(screen.queryByText(reason)).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1_100);
    });
    expect(screen.getByText(reason)).toBeTruthy();
  });
  it("em atenção por cota, diz que a captura de produção volta sozinha; no sandbox, não", () => {
    const stream = (environment: string) => ({
      id: `stream-${environment}`,
      organizationId: "org",
      companyId: "company",
      projectId: "console",
      environment,
      state: "attention",
      version: 3,
      checkpoint: "000000000000000",
      sourceCursor: null,
      nextAllowedAt: 0,
      lastAttemptAt: null,
      lastSuccessAt: null,
      code: "QUOTA_EXCEEDED",
      received: 0,
      operationId: "op",
      operationState: "paused",
      certificateState: "active",
      certificateExpiresAt: null,
      origin: { kind: "console", integration: null },
      sourceMaxNsu: null,
    });
    state.queries["captures:get:sandbox"] = stream("sandbox");
    state.queries["captures:get:production"] = stream("production");
    state.queries["captureRelease:status"] = release("released");
    render(<Captures org={org} companyId={"company" as never} />);
    const production = screen.getByRole("region", { name: "Captura de NF-e (Produção)" });
    expect(within(production).getAllByText("Captura precisa de atenção")).toHaveLength(1);
    expect(
      within(production).getByText(
        /Cotas mensais renovam no próximo período; estoque ocupado exige mudança de plano/,
      ),
    ).toBeTruthy();
    expect(
      within(production).getByText("Próxima consulta automática").nextElementSibling!.textContent,
    ).toBe("Nenhuma: a captura volta sozinha quando a causa for resolvida");
    cleanup();
    state.environment = "sandbox";
    render(<Captures org={org} companyId={"company" as never} />);
    const sandbox = screen.getByRole("region", { name: "Captura de NF-e de teste (Sandbox)" });
    expect(within(sandbox).getAllByText("Captura precisa de atenção")).toHaveLength(1);
    expect(within(sandbox).queryByText(/volta sozinha/)).toBeNull();
    expect(
      within(sandbox).getByText("Próxima consulta automática").nextElementSibling!.textContent,
    ).toBe("Nenhuma: consultas automáticas paradas até alguém agir");
  });
  describe("lacuna que a Receita não tem mais (#419)", () => {
    const quietSince = Date.UTC(2026, 6, 10, 15);
    const detectedAt = Date.UTC(2026, 9, 22, 15);
    const gapStream = (gap: Record<string, unknown>) => ({
      id: "stream",
      organizationId: "org",
      companyId: "company",
      projectId: "console",
      environment: "production",
      state: "attention",
      version: 7,
      checkpoint: "000000000000001",
      sourceCursor: "000000000000060",
      nextAllowedAt: 0,
      lastAttemptAt: detectedAt,
      lastSuccessAt: detectedAt,
      code: "RECONCILIATION_UNAVAILABLE",
      received: 1,
      operationId: "op",
      operationState: "succeeded",
      certificateState: "active",
      certificateExpiresAt: null,
      origin: { kind: "console", integration: null },
      sourceMaxNsu: "000000000000060",
      gap: { lost: null, recovering: null, accepted: [], ...gap },
    });
    const lost = {
      from: "000000000000002",
      to: "000000000000040",
      count: 39,
      quietSince,
      detectedAt,
    };
    // Only the owner accepts a loss (#442); an administrator manages everything else.
    const owner = {
      ...org,
      role: "owner",
      capabilities: { operateDocuments: true, manageOrganization: true },
    } as typeof org;
    const REASON = "Notas do período conferidas no portal da Receita.";
    /** Past the dialog's settle time, when a click is a decision and not the opening gesture. */
    const settle = () => {
      const now = Date.now();
      vi.spyOn(Date, "now").mockReturnValue(now + 1000);
    };
    afterEach(() => vi.restoreAllMocks());
    function show(stream: unknown, who = owner) {
      state.queries["captures:get:sandbox"] = null;
      state.queries["captures:get:production"] = stream;
      state.queries["captureRelease:status"] = release("released");
      render(<Captures org={who} companyId={"company" as never} />);
    }
    /** Opens the dialog, past its settle time, and writes the reason. */
    function openWith(reason = REASON) {
      fireEvent.click(screen.getByRole("button", { name: "Aceitar a perda e continuar" }));
      settle();
      fireEvent.change(screen.getByRole("textbox", { name: "Motivo" }), {
        target: { value: reason },
      });
    }

    it("o diálogo mostra o trecho, pede o motivo e confirma com ele e com a versão lida", async () => {
      state.mutate.mockResolvedValue({});
      show(gapStream({ lost }));
      fireEvent.click(screen.getByRole("button", { name: "Aceitar a perda e continuar" }));
      settle();
      const dialog = screen.getByRole("alertdialog");
      expect(dialog.textContent).toContain("Aceitar a perda de até 39 notas ou eventos?");
      expect(dialog.textContent).toContain("não entrarão em Produção");
      expect(dialog.textContent).toContain("De 10/07/2026 a 22/10/2026");
      // Two short sentences: what happens, and what it costs; the notice explains the rest.
      expect(dialog.querySelector(".ui-dialog__description")!.textContent).toBe(
        "A captura volta a ler do primeiro registro que a Receita ainda tem. Essas notas e eventos não entrarão em Produção; a decisão não pode ser desfeita e fica registrada com o seu nome e o motivo.",
      );
      expect(dialog.textContent).toContain("NSU 2 a 40");
      // The reason is required: the field takes the focus, and confirming waits for it.
      const field = screen.getByRole("textbox", { name: "Motivo" }) as HTMLTextAreaElement;
      expect(document.activeElement).toBe(field);
      expect(field.required).toBe(true);
      const confirm = screen.getByRole("button", { name: "Aceitar a perda" }) as HTMLButtonElement;
      expect(confirm.disabled).toBe(true);
      expect(screen.getByText(/0 de 500 caracteres/)).toBeTruthy();
      fireEvent.change(field, { target: { value: "   " } });
      expect(confirm.disabled).toBe(true);
      // Too long: an error next to the field, tied to it, and still no confirming.
      fireEvent.change(field, { target: { value: "a".repeat(503) } });
      expect(confirm.disabled).toBe(true);
      expect(field.getAttribute("aria-invalid")).toBe("true");
      const error = screen.getByText("Use até 500 caracteres. Retire 3.");
      expect(field.getAttribute("aria-describedby")).toContain(error.parentElement!.id);
      fireEvent.change(field, { target: { value: `  ${REASON}  ` } });
      expect(confirm.disabled).toBe(false);
      expect(field.getAttribute("aria-invalid")).toBeNull();
      expect(state.mutate).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.click(confirm);
      });
      expect(state.mutate).toHaveBeenCalledWith("captures:acceptGap", {
        organizationId: "org",
        companyId: "company",
        environment: "production",
        expectedVersion: 7,
        from: "000000000000002",
        to: "000000000000040",
        reason: REASON,
      });
    });

    it("uma recusa do servidor fica no diálogo", async () => {
      const { ConvexError } = await import("convex/values");
      state.mutate.mockRejectedValue(new ConvexError({ code: "GAP_CONFIRMATION_MISMATCH" }));
      show(gapStream({ lost }));
      openWith();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Aceitar a perda" }));
      });
      expect(screen.getByRole("alert").textContent).toContain("O trecho perdido mudou");
      expect(screen.getByRole("alertdialog")).toBeTruthy();
    });

    it("se o papel mudou com o diálogo aberto, a recusa diz que só o Proprietário aceita", async () => {
      const { ConvexError } = await import("convex/values");
      state.mutate.mockRejectedValue(new ConvexError({ code: "ACCESS_DENIED" }));
      show(gapStream({ lost }));
      openWith();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Aceitar a perda" }));
      });
      expect(screen.getByRole("alert").textContent).toBe(
        "Somente o Proprietário pode aceitar a perda. Nada foi aceito.",
      );
    });

    it("depois de aceita, a perda continua registrada com quem, quando e por quê", () => {
      show({
        ...gapStream({
          accepted: [
            {
              ...lost,
              acceptedAt: detectedAt + 3_600_000,
              acceptedBy: "Marta Ribeiro",
              reason: REASON,
            },
          ],
        }),
        state: "active",
        code: "HISTORY_LIMITED",
        operationState: "queued",
      });
      const line = screen.getByText(/Marta Ribeiro/).textContent;
      expect(line).toContain("aceitou a perda de até 39 notas ou eventos");
      expect(line).toContain(`Motivo: ${REASON}`);
      expect(screen.queryByText("Parte do histórico não está mais na Receita")).toBeNull();
    });
  });
});

describe("ação principal de uma captura em atenção, por código", () => {
  const attention = (code: string, overrides: Record<string, unknown> = {}) => ({
    id: "stream",
    organizationId: "org",
    companyId: "company",
    projectId: "console",
    environment: "production",
    state: "attention",
    version: 3,
    checkpoint: "000000000000002",
    sourceCursor: null,
    nextAllowedAt: 0,
    lastAttemptAt: Date.now() - 60_000,
    lastSuccessAt: null,
    code,
    received: 0,
    operationId: "op",
    operationState: "failed",
    certificateState: "active",
    certificateExpiresAt: Date.now() + 30 * 86_400_000,
    origin: { kind: "console", integration: null },
    sourceMaxNsu: null,
    gap: { lost: null, recovering: null, accepted: [] },
    freecorpsCut: false,
    ...overrides,
  });
  function show(stream: Record<string, unknown>) {
    state.queries["captures:get:sandbox"] = null;
    state.queries["captures:get:production"] = stream;
    state.queries["captureRelease:status"] = release("released");
    render(<Captures org={org} companyId={"company" as never} />);
    return screen.getByRole("region", { name: "Captura de NF-e (Produção)" });
  }
  it("sem o A1, leva a Certificado no lugar de Retomar, que o servidor recusaria", () => {
    const production = show(attention("CERTIFICATE_UNAVAILABLE", { certificateState: "missing" }));
    expect(within(production).queryByRole("button", { name: "Retomar captura" })).toBeNull();
    const [main, group] = within(production).getAllByRole("link", { name: "Ver certificado" });
    expect(main!.className).toContain("ui-button--primary");
    expect(main!.getAttribute("href")).toBe("/app/equipe/companies/company?aba=certificado");
    // The Certificado group keeps its own link.
    expect(group!.className).toContain("ui-link");
    expect(group!.className).not.toContain("ui-button");
  });
});
