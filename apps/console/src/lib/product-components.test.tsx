// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  DOWNLOAD_TICKET_TIMEOUT,
  DownloadFeedback,
  useMinute,
  useNow,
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

function NowHarness({ deadlines }: { deadlines: number[] }) {
  return <output>{useNow(deadlines) - MINUTE_START}</output>;
}

it("with several deadlines, turns at each one in order, past ones and the order given aside", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(MINUTE_START);
  const deadlines = [MINUTE_START + 20_000, MINUTE_START - 1, MINUTE_START + 5_000];
  render(<NowHarness deadlines={deadlines} />);
  expect(screen.getByRole("status").textContent).toBe("0");
  await advance(5_100);
  const first = screen.getByRole("status").textContent;
  expect(Number(first)).toBeGreaterThan(5_000);
  // Nothing between the two deadlines turns the clock.
  await advance(10_000);
  expect(screen.getByRole("status").textContent).toBe(first);
  await advance(5_000);
  expect(Number(screen.getByRole("status").textContent)).toBeGreaterThan(20_000);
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
