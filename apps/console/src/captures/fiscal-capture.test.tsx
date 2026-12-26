// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterAll, afterEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { FiscalCapture } from "./fiscal-capture";

// Relógio fixo: as fixtures são relativas a este instante, longe de virada de dia e de mês
// (freecorps/no-wall-clock-in-tests).
vi.setSystemTime(new Date("2026-06-15T15:00:00Z"));
afterAll(() => vi.useRealTimers());

const state = vi.hoisted(() => ({
  mutate: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
    state.mutate(getFunctionName(fn), args),
}));
/** The archive has one version; a change of terms needs a second one with its text. */
const olderTerms = vi.hoisted(() => "captura-fiscal-2026-10-01");
vi.mock("../terms/capture-terms", async (original) => {
  const terms = await original<typeof import("../terms/capture-terms")>();
  return { ...terms, archivedTerms: { ...terms.archivedTerms, [olderTerms]: "Texto anterior." } };
});
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  // The router's location is the address bar's here.
  useLocation: (options?: {
    select?: (location: { pathname: string; searchStr: string }) => unknown;
  }) => {
    const location = { pathname: window.location.pathname, searchStr: window.location.search };
    return options?.select ? options.select(location) : location;
  },
  Link: (props: {
    to: string;
    params?: { version: string };
    search?: Record<string, string>;
    children: React.ReactNode;
  }) => (
    <a
      href={
        props.to.replace("$version", props.params?.version ?? "") +
        (props.search && Object.keys(props.search).length
          ? `?${new URLSearchParams(props.search)}`
          : "")
      }
    >
      {props.children}
    </a>
  ),
}));
afterEach(() => {
  cleanup();
  state.mutate.mockReset();
  vi.restoreAllMocks();
});
/** Past the dialog's settle time, when a click is a decision and not the opening gesture. */
const settle = () => {
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + 1000);
};

const ids = { organizationId: "org", companyId: "company" } as never;
const status = (overrides: Record<string, unknown> = {}) => ({
  available: true,
  state: "none",
  blocked: false,
  releaseRecorded: overrides.state === "released",
  minIntervalHours: 1,
  updatedAt: null,
  canManage: true,
  requirements: { declared: true, certificate: true },
  terms: "captura-fiscal-2026-10-22",
  acceptedTerms: null,
  termsUpdate: null,
  ...overrides,
});
type Props = Parameters<typeof FiscalCapture>[0];
function show(overrides: Record<string, unknown> = {}, extra: Partial<Props> = {}) {
  const title = { current: document.createElement("h2") };
  const onEnabled = vi.fn();
  const props = {
    ...(ids as object),
    status: status(overrides),
    onEnabled,
    title,
    ...extra,
  } as Props;
  const view = render(<FiscalCapture {...props} />);
  return { ...view, title, onEnabled, props };
}

describe("Captura de NF-e (Produção): a liberação", () => {
  it("ativa só depois do aceite dos termos, com o intervalo escolhido, e só ativa", async () => {
    state.mutate.mockResolvedValue({ version: 1, revokedKeys: 0 });
    const { onEnabled } = show();
    const button = screen.getByRole("button", { name: "Ativar captura de NF-e" });
    // Without the acceptance, the submit points at the box and asks nothing of the server (#1028).
    fireEvent.click(button);
    expect(state.mutate).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(
      screen.getByRole("checkbox", {
        description: "Marque o aceite dos termos para ativar a captura de NF-e.",
      }),
    );
    fireEvent.change(screen.getByLabelText("Intervalo mínimo entre consultas"), {
      target: { value: "4" },
    });
    expect(
      screen.getByText(
        /Consulta automática no máximo a cada 4 h quando não há documentos pendentes/,
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Li e aceito os termos da captura fiscal"));
    await act(async () => {
      fireEvent.click(button);
    });
    expect(state.mutate).toHaveBeenCalledWith("captureRelease:enable", {
      organizationId: "org",
      companyId: "company",
      minIntervalHours: 4,
      terms: "captura-fiscal-2026-10-22",
    });
    // Turning it on does not start the capture: that is the panel's last step (#432).
    expect(state.mutate).toHaveBeenCalledTimes(1);
    expect(onEnabled).toHaveBeenCalledTimes(1);
  });
  it("termos novos com a caixa marcada pedem outro aceite", async () => {
    const { rerender, props } = show({ terms: olderTerms });
    const box = () =>
      screen.getByRole<HTMLInputElement>("checkbox", {
        name: "Li e aceito os termos da captura fiscal",
      });
    fireEvent.click(box());
    expect(box().checked).toBe(true);
    rerender(<FiscalCapture {...props} status={status() as never} />);
    expect(box().checked).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Ativar captura de NF-e" }));
    });
    expect(state.mutate).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(box());
    expect(box().getAttribute("aria-invalid")).toBe("true");
  });
  it("mostra a recusa do servidor em português, sem passar ao passo seguinte", async () => {
    state.mutate.mockRejectedValue(
      new ConvexError({ code: "CAPTURE_RELEASE_CERTIFICATE_REQUIRED" }),
    );
    const { onEnabled } = show();
    fireEvent.click(screen.getByLabelText("Li e aceito os termos da captura fiscal"));
    fireEvent.click(screen.getByRole("button", { name: "Ativar captura de NF-e" }));
    expect((await screen.findByText(/certificado A1 da própria empresa/)).textContent).toBeTruthy();
    expect(onEnabled).not.toHaveBeenCalled();
  });
  it("sem login recente, pede a senha da conta (#1045)", async () => {
    state.mutate.mockRejectedValue(new ConvexError({ code: "RECENT_LOGIN_REQUIRED" }));
    show();
    fireEvent.click(screen.getByLabelText("Li e aceito os termos da captura fiscal"));
    fireEvent.click(screen.getByRole("button", { name: "Ativar captura de NF-e" }));
    expect(await screen.findByLabelText("Senha da conta")).toBeTruthy();
  });
  it("termos que o servidor não aceita mais: a recusa aparece na caixa do aceite", async () => {
    state.mutate.mockRejectedValue(new ConvexError({ code: "CAPTURE_RELEASE_TERMS_REQUIRED" }));
    const { rerender, props } = show();
    const refused = async (name: string, send: string) => {
      const box = screen.getByRole("checkbox", { name });
      fireEvent.click(box);
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: send }));
      });
      expect(document.getElementById(`${box.id}-error`)?.textContent).toMatch(
        /Leia e aceite os termos atuais/,
      );
      expect(screen.getAllByText(/Leia e aceite os termos atuais/)).toHaveLength(1);
      expect(document.activeElement).toBe(box);
    };
    await refused("Li e aceito os termos da captura fiscal", "Ativar captura de NF-e");
    const termsUpdate = { version: "captura-fiscal-2026-10-22", deadline: Date.UTC(2026, 10, 21) };
    const released = status({ state: "released", termsUpdate }) as never;
    rerender(<FiscalCapture {...props} status={released} />);
    await refused("Li e aceito os novos termos da captura fiscal", "Aceitar os novos termos");
  });
  it("sem o texto da versão que o servidor pede, não deixa aceitar", () => {
    show({ terms: "captura-fiscal-2099-01-01" });
    expect(screen.getByText(/Recarregue a página para ler os termos antes de ativar/)).toBeTruthy();
    const accept = screen.getByLabelText("Li e aceito os termos da captura fiscal");
    expect((accept as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(accept);
    const button = screen.getByRole("button", {
      name: "Ativar captura de NF-e",
      description: /Recarregue a página para ler os termos/,
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.submit(button.closest("form")!);
    expect(state.mutate).not.toHaveBeenCalled();
  });
  it("Esc e Cancelar fecham sem desativar; uma recusa fica no diálogo", async () => {
    show({ state: "released" });
    const open = screen.getByRole("button", { name: "Desativar captura de NF-e" });
    open.focus();
    fireEvent.click(open);
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(open);
    expect(state.mutate).not.toHaveBeenCalled();
    state.mutate.mockRejectedValue(new ConvexError({ code: "RATE_LIMITED" }));
    fireEvent.click(open);
    settle();
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole("alertdialog")).getByRole("button", {
          name: "Desativar captura de NF-e",
        }),
      );
    });
    expect(within(screen.getByRole("alertdialog")).getByRole("alert").textContent).toBe(
      "Muitas tentativas. Aguarde um minuto e tente novamente.",
    );
  });
  it("suspensa pela Freecorps ou sem papel de gestão, não há botão de ativar, desativar ou mudar", () => {
    const anyButton = () => screen.queryByRole("button", { name: /captura de NF-e|intervalo/ });
    const { container } = show({ blocked: true, state: "withdrawn" });
    // One notice in one tone: what happened, what stays and what to do (#424).
    const notices = container.querySelectorAll(".ui-callout");
    expect(notices).toHaveLength(1);
    expect(notices[0]!.classList.contains("ui-callout--warning")).toBe(true);
    expect(notices[0]!.textContent).toBe(
      "Captura de NF-e suspensa pela FreecorpsNenhuma consulta nova é feita à Receita. Os documentos já recebidos continuam em Documentos › Produção. Para reativar, fale com o suporte.",
    );
    expect(anyButton()).toBeNull();
    cleanup();
    show({ canManage: false });
    expect(anyButton()).toBeNull();
    expect(screen.getByText(/Somente Proprietário ou Administrador ativa/)).toBeTruthy();
    cleanup();
    show({ canManage: false, state: "released", minIntervalHours: 2 });
    expect(screen.getByText("Captura de NF-e ativa")).toBeTruthy();
    expect(anyButton()).toBeNull();
    expect(screen.queryByRole("button", { name: "Alterar intervalo" })).toBeNull();
    expect(
      screen.getByText(
        "Somente Proprietário ou Administrador muda o intervalo ou desativa a captura de NF-e.",
      ),
    ).toBeTruthy();
  });
});

describe("corte geral (#1132)", () => {
  const cut = { available: false, state: "withdrawn" };
  it("com a liberação gravada, o gestor desativa, e só isso", async () => {
    state.mutate.mockResolvedValue({ version: 2 });
    const { rerender, props } = show({ ...cut, releaseRecorded: true });
    expect(screen.getByText("Captura de NF-e interrompida neste site")).toBeTruthy();
    expect(screen.getByText(/volta a valer quando a interrupção terminar/)).toBeTruthy();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Desativar captura de NF-e" }));
    settle();
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole("alertdialog")).getByRole("button", {
          name: "Desativar captura de NF-e",
        }),
      );
    });
    expect(state.mutate.mock.calls).toEqual([["captureRelease:disable", ids]]);
    // Withdrawn, the cut goes on and there is nothing left to do here.
    rerender(<FiscalCapture {...props} status={status(cut) as never} />);
    expect(screen.getByText("Captura de NF-e interrompida neste site")).toBeTruthy();
    expect(screen.getByText(/está desativada e não volta sozinha/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("retirada por outra pessoa com a confirmação aberta: ela não volta na próxima ativação", () => {
    const { rerender, props } = show({ ...cut, releaseRecorded: true });
    fireEvent.click(screen.getByRole("button", { name: "Desativar captura de NF-e" }));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    rerender(<FiscalCapture {...props} status={status(cut) as never} />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    rerender(<FiscalCapture {...props} status={status({ state: "released" }) as never} />);
    expect(screen.getByRole("button", { name: "Desativar captura de NF-e" })).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(state.mutate).not.toHaveBeenCalled();
  });
  it("os demais papéis só veem", () => {
    show({ ...cut, releaseRecorded: true, canManage: false });
    expect(screen.getByText(/volta a valer quando a interrupção terminar/)).toBeTruthy();
    expect(
      screen.getByText("Somente Proprietário ou Administrador desativa a captura de NF-e."),
    ).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("bloqueada pela Freecorps ou nunca liberada, não fala em interrupção geral", () => {
    show({ ...cut, blocked: true });
    expect(screen.getByText("Captura de NF-e suspensa pela Freecorps")).toBeTruthy();
    expect(screen.queryByText(/interrompida/)).toBeNull();
    cleanup();
    const { container } = show({ available: false });
    expect(container.textContent).toBe("Captura de NF-e indisponível neste ambiente");
  });
});

describe("novos termos para quem já liberou (#428)", () => {
  // 21/11/2026 00:00 in Brasília: the last day to accept is 20/11.
  const deadline = Date.UTC(2026, 10, 21, 3);
  // The server returns the deadline; the console compares it with its own clock (#45).
  const update = () => ({
    state: "released",
    termsUpdate: { version: "captura-fiscal-2026-10-22", deadline },
  });
  it("antes do prazo, avisa até quando aceitar; o gestor lê o texto e aceita", async () => {
    state.mutate.mockResolvedValue({ terms: "captura-fiscal-2026-10-22" });
    show(update());
    expect(screen.getByText("Novos termos da captura fiscal")).toBeTruthy();
    expect(screen.getByText(/até 20\/11\/2026; depois disso, as consultas/)).toBeTruthy();
    fireEvent.click(screen.getByText("Ler e aceitar os novos termos"));
    const button = screen.getByRole("button", {
      name: "Aceitar os novos termos",
    });
    fireEvent.click(button);
    expect(state.mutate).not.toHaveBeenCalled();
    const accept = screen.getByRole("checkbox", {
      description: "Marque o aceite para continuar com os novos termos.",
    });
    expect(document.activeElement).toBe(accept);
    fireEvent.click(accept);
    await act(async () => {
      fireEvent.click(button);
    });
    expect(state.mutate).toHaveBeenCalledWith("captureRelease:acceptTerms", {
      ...(ids as object),
      terms: "captura-fiscal-2026-10-22",
    });
  });
  it("uma versão mais nova com a caixa marcada pede outro aceite", async () => {
    const { rerender, props } = show({
      state: "released",
      termsUpdate: { version: olderTerms, deadline },
    });
    fireEvent.click(screen.getByText("Ler e aceitar os novos termos"));
    const box = () =>
      screen.getByRole<HTMLInputElement>("checkbox", {
        name: "Li e aceito os novos termos da captura fiscal",
      });
    fireEvent.click(box());
    expect(box().checked).toBe(true);
    rerender(<FiscalCapture {...props} status={status(update()) as never} />);
    expect(box().checked).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Aceitar os novos termos" }));
    });
    expect(state.mutate).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(box());
    expect(box().getAttribute("aria-invalid")).toBe("true");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.setSystemTime(new Date("2026-06-15T15:00:00Z"));
  });
});

describe("empresa arquivada (#1040)", () => {
  it("não oferece ativar a captura de NF-e nem aceitar termos novos", () => {
    show({}, { archived: true });
    expect(screen.getByText("Uma empresa arquivada não ativa a captura de NF-e.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ativar captura de NF-e" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("a que ficou liberada continua com a retirada", () => {
    show({ state: "released", updatedAt: 1 }, { archived: true });
    expect(screen.getByRole("button", { name: /Retirar|Desativar/ })).toBeTruthy();
  });
});
