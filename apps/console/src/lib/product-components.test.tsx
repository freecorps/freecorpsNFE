// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  DOWNLOAD_TICKET_TIMEOUT,
  DownloadFeedback,
  integrationManaged,
  originLabel,
  useMinute,
  useSettled,
  useTicketDownload,
} from "./product-components";

function MinuteHarness() {
  return <output>{new Date(useMinute()).toISOString()}</output>;
}

const MINUTE_START = Date.UTC(2026, 11, 10, 10, 0);
const advance = (ms: number) =>
  act(async () => {
    vi.advanceTimersByTime(ms);
  });

it("keeps turning the minute after the clock is set back before the timer fires (#628)", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(MINUTE_START + 30_000);
  render(<MinuteHarness />);
  expect(screen.getByRole("status").textContent).toBe("2026-12-10T10:00:00.000Z");
  // NTP sets the clock back 10 s: the timer armed for the turn fires at 10:00:50, same minute.
  vi.setSystemTime(MINUTE_START + 20_000);
  await advance(30_050);
  expect(screen.getByRole("status").textContent).toBe("2026-12-10T10:00:00.000Z");
  await advance(10_000);
  expect(screen.getByRole("status").textContent).toBe("2026-12-10T10:01:00.000Z");
  await advance(60_000);
  expect(screen.getByRole("status").textContent).toBe("2026-12-10T10:02:00.000Z");
});

it("re-arms within a minute after the clock is set back past the longest timer", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(MINUTE_START + 30_000);
  render(<MinuteHarness />);
  // 30 days back, beyond the ~24.8 days `setTimeout` keeps: the firing reads the clock, so the
  // next wait is the rest of that minute, not a delay the timer would cut to 1 ms.
  vi.setSystemTime(MINUTE_START + 30_000 - 30 * 24 * 60 * 60_000);
  await advance(30_050);
  expect(screen.getByRole("status").textContent).toBe("2026-11-10T10:01:00.000Z");
  expect(vi.getTimerCount()).toBe(1);
  await advance(59_000);
  expect(screen.getByRole("status").textContent).toBe("2026-11-10T10:01:00.000Z");
  await advance(1_000);
  expect(screen.getByRole("status").textContent).toBe("2026-11-10T10:02:00.000Z");
});

it("turns the minute on time and follows a clock set forward", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(MINUTE_START + 30_000);
  render(<MinuteHarness />);
  await advance(29_000);
  expect(screen.getByRole("status").textContent).toBe("2026-12-10T10:00:00.000Z");
  await advance(1_050);
  expect(screen.getByRole("status").textContent).toBe("2026-12-10T10:01:00.000Z");
  // The clock jumps 3 min ahead: the next firing shows the minute it lands in.
  vi.setSystemTime(MINUTE_START + 4 * 60_000 + 10_000);
  await advance(60_000);
  expect(screen.getByRole("status").textContent).toBe("2026-12-10T10:05:00.000Z");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function Harness({ ticket }: { ticket: () => Promise<{ token: string }> }) {
  const download = useTicketDownload();
  const start = () => void download.start(ticket, { name: "danfse.pdf", label: "PDF" });
  return (
    <>
      <button disabled={download.busy} onClick={start}>
        Baixar PDF
      </button>
      <DownloadFeedback state={download.state} onRetry={start} />
    </>
  );
}

it("says the download is being prepared and gives up with a retry when the ticket never answers", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const ticket = vi.fn(() => new Promise<{ token: string }>(() => {}));
  render(<Harness ticket={ticket} />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Baixar PDF" }));
  });
  expect(screen.getByRole("status").textContent).toBe("Preparando o download…");
  expect((screen.getByRole("button", { name: "Baixar PDF" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  await act(async () => {
    vi.advanceTimersByTime(DOWNLOAD_TICKET_TIMEOUT + 10);
  });
  expect(screen.getByRole("alert").textContent).toMatch(/A preparação do PDF não respondeu/);
  expect((screen.getByRole("button", { name: "Baixar PDF" }) as HTMLButtonElement).disabled).toBe(
    false,
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
  });
  expect(ticket).toHaveBeenCalledTimes(2);
});

function DanfeHarness({ ticket }: { ticket: () => Promise<{ token: string }> }) {
  const download = useTicketDownload();
  const start = () => void download.start(ticket, { name: "danfe.pdf", label: "DANFE" });
  return (
    <>
      <button onClick={start}>Baixar DANFE</button>
      <DownloadFeedback state={download.state} onRetry={start} />
    </>
  );
}
async function downloadDanfe(ticket: () => Promise<{ token: string }>) {
  render(<DanfeHarness ticket={ticket} />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Baixar DANFE" }));
  });
  return screen.getByRole("alert");
}
const refusedTicket = (code: string) => () => Promise.reject(new ConvexError({ code }));
const refusedDownload = (status: number, code?: string) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      code
        ? Response.json({ error: { code, message: "", retryable: false } }, { status })
        : new Response("falha", { status }),
    ),
  );
  return () => Promise.resolve({ token: "t".repeat(72) });
};

it.each([
  ["no ticket", "DANFE_UNAVAILABLE", () => refusedTicket("DANFE_UNAVAILABLE")],
  ["no download", "DANFE_UNAVAILABLE", () => refusedDownload(409, "DANFE_UNAVAILABLE")],
])(
  "sem DANFE (%s, %s), diz que ele não existe para o documento e não oferece repetir",
  async (_where, _code, ticket) => {
    const alert = await downloadDanfe(ticket());
    expect(alert.textContent).toContain("Não há DANFE para este documento");
    expect(alert.textContent).toContain("O XML original continua disponível.");
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
  },
);

it("sem o XML original guardado, aponta o suporte e não oferece repetir", async () => {
  const alert = await downloadDanfe(refusedDownload(404, "ORIGINAL_UNAVAILABLE"));
  expect(alert.textContent).toContain(
    "O DANFE não pode ser entregue: um arquivo original deste documento não está mais guardado. Fale com o suporte",
  );
  expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
});

it.each([
  [500, undefined],
  [503, "UNAVAILABLE"],
])(
  "o servidor fora (HTTP %i) pede nova tentativa em minutos, sem mostrar o status",
  async (status, code) => {
    const alert = await downloadDanfe(refusedDownload(status, code));
    expect(alert.textContent).toContain(
      "O servidor não conseguiu entregar o DANFE agora. Tente novamente em alguns minutos.",
    );
    expect(alert.textContent).not.toContain("HTTP");
    expect(screen.getByRole("button", { name: "Tentar novamente" })).toBeTruthy();
  },
);

it.each([
  [
    "RATE_LIMITED",
    "Muitos downloads em sequência. Aguarde um minuto e tente baixar o DANFE novamente.",
  ],
  ["NOT_FOUND", "DANFE indisponível ou seu acesso mudou."],
  ["UNAUTHENTICATED", "Sua sessão terminou. Entre novamente para continuar."],
  ["OUTRO_CODIGO", "O servidor recusou o DANFE. Recarregue a página e tente novamente."],
])("o ticket recusado com %s diz a causa", async (code, text) => {
  expect((await downloadDanfe(refusedTicket(code))).textContent).toContain(text);
});

it("o limite por minuto na resposta (HTTP 429, retentável) pede para aguardar", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ error: { code: "RATE_LIMITED", retryable: true } }, { status: 429 }),
    ),
  );
  const alert = await downloadDanfe(() => Promise.resolve({ token: "t".repeat(72) }));
  expect(alert.textContent).toContain("Aguarde um minuto");
  expect(screen.getByRole("button", { name: "Tentar novamente" })).toBeTruthy();
});

it("a cota do plano na resposta (HTTP 429, sem retentativa) fala do plano e não oferece repetir", async () => {
  const alert = await downloadDanfe(refusedDownload(429, "RATE_LIMITED"));
  expect(alert.textContent).toContain("Esta operação atingiu o limite do plano.");
  expect(alert.textContent).not.toContain("Aguarde um minuto");
  expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
});

it("plano fora da vigência na resposta (HTTP 403) mostra o texto do servidor", async () => {
  const plan = "Plano fora da vigência. Solicite revisão do plano.";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(
        { error: { code: "SCOPE_DENIED", message: plan, retryable: false } },
        { status: 403 },
      ),
    ),
  );
  const alert = await downloadDanfe(() => Promise.resolve({ token: "t".repeat(72) }));
  expect(alert.textContent).toContain(plan);
  expect(alert.textContent).not.toContain("seu acesso mudou");
});

it("sem rede, diz que a conexão falhou em português e oferece repetir", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }),
  );
  const alert = await downloadDanfe(() => Promise.resolve({ token: "t".repeat(72) }));
  expect(alert.textContent).toContain(
    "Falha de conexão ao baixar o DANFE. Confira sua conexão e tente novamente.",
  );
  expect(alert.textContent).not.toContain("Failed to fetch");
  expect(screen.getByRole("button", { name: "Tentar novamente" })).toBeTruthy();
});

it("sem o XML original no ticket, também não oferece repetir", async () => {
  const alert = await downloadDanfe(refusedTicket("ORIGINAL_UNAVAILABLE"));
  expect(alert.textContent).toContain("não está mais guardado");
  expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
});

it("keeps the last answer while a new one loads, only for the same key", () => {
  function Probe({ value, id }: { value?: string; id: string }) {
    return <p>{useSettled(value, id) ?? "carregando"}</p>;
  }
  const view = render(<Probe id="org-a" />);
  expect(screen.getByText("carregando")).toBeTruthy();
  view.rerender(<Probe value="primeira" id="org-a" />);
  view.rerender(<Probe id="org-a" />);
  expect(screen.getByText("primeira")).toBeTruthy();
  view.rerender(<Probe value="segunda" id="org-a" />);
  view.rerender(<Probe id="org-a" />);
  expect(screen.getByText("segunda")).toBeTruthy();
  // Another organization never sees the previous one's answer.
  view.rerender(<Probe id="org-b" />);
  expect(screen.getByText("carregando")).toBeTruthy();
});

it("names the origin of a record", () => {
  expect(originLabel({ kind: "console", integration: null })).toBe("Painel");
  expect(originLabel({ kind: "integration", integration: "ERP" })).toBe("Projeto ERP");
  expect(originLabel({ kind: "integration", integration: null })).toBe("Projeto");
  // A name that already says "projeto" is not repeated.
  expect(originLabel({ kind: "integration", integration: "Projeto de verificação" })).toBe(
    "Projeto de verificação",
  );
  expect(originLabel({ kind: "integration", integration: "Projetos internos" })).toBe(
    "Projeto Projetos internos",
  );
  expect(integrationManaged({ kind: "integration", integration: "Projeto Jatobá" })).toMatch(
    /^Criado pelo Projeto Jatobá;/,
  );
  expect(integrationManaged({ kind: "integration", integration: "ERP" })).toMatch(
    /^Criado pelo projeto ERP;/,
  );
});
