import { afterEach, expect, it, vi } from "vite-plus/test";
import { apiUpstreamDeadlineMs, proxyApi } from "./api-proxy";

const secret = "b".repeat(64);
const backend = "https://backend.example.invalid";

function incoming(path = "/v1/documents") {
  const request = new Request(`https://api.example.invalid${path}`, {
    headers: { Authorization: "Bearer synthetic", "cf-connecting-ip": "203.0.113.7" },
  });
  Object.defineProperty(request, "cf", { value: {} });
  return request;
}

/** An upstream that never answers until its signal aborts, as a hung Convex would. */
function hungUpstream() {
  const signals: AbortSignal[] = [];
  let called!: () => void;
  // Signing runs on real crypto, so the deadline starts only when the proxy reaches fetch.
  const reached = new Promise<void>((resolve) => (called = resolve));
  const fetch = vi.fn(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init.signal!;
        signals.push(signal);
        signal.addEventListener("abort", () => reject(signal.reason));
        called();
      }),
  );
  return { fetch, signals, reached };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("answers 503 UNAVAILABLE when the upstream misses the deadline, without details", async () => {
  // Relógio falso: o prazo corre só quando o teste avança o tempo (freecorps/no-wall-clock-in-tests).
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const { fetch, signals, reached } = hungUpstream();
  vi.stubGlobal("fetch", fetch);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  let settled = false;
  const pending = proxyApi(incoming(), secret, backend).finally(() => (settled = true));
  await reached;
  await vi.advanceTimersByTimeAsync(apiUpstreamDeadlineMs - 1);
  expect(settled).toBe(false);
  expect(signals[0]!.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  const response = await pending;
  expect(signals[0]!.aborted).toBe(true);
  expect(response.status).toBe(503);
  // The API's error body (#660); the log says it was the upstream, the caller sees no details.
  expect(await response.json()).toEqual({
    error: {
      code: "UNAVAILABLE",
      message: "A API não está disponível agora. Tente de novo em instantes.",
      retryable: true,
    },
    requestId: response.headers.get("X-Request-Id"),
  });
  expect(JSON.parse(String(warn.mock.calls[0]?.[0])).cause).toBe("upstream");
});

it("clears the deadline once the upstream answers, so the response body streams past it", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  let signal: AbortSignal | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      signal = init.signal!;
      return new Response("danfe", { status: 200, headers: { "content-type": "application/pdf" } });
    }),
  );
  const response = await proxyApi(incoming("/v1/documents/doc_1/danfe"), secret, backend);
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(apiUpstreamDeadlineMs * 2);
  expect(signal!.aborted).toBe(false);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe("danfe");
});
