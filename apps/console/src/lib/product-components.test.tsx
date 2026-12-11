// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  DOWNLOAD_TICKET_TIMEOUT,
  DownloadFeedback,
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
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
  });
  expect(ticket).toHaveBeenCalledTimes(2);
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
  expect(originLabel({ kind: "console", integration: null })).toBe("Console");
  expect(originLabel({ kind: "integration", integration: "ERP" })).toBe("Integração ERP");
  expect(originLabel({ kind: "integration", integration: null })).toBe("Integração");
});
