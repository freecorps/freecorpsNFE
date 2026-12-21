import { describe, expect, it } from "vite-plus/test";
import { dispatchUptimeMonitor, UPTIME_WORKFLOW } from "./uptime-dispatch";

const token = "token-de-teste";

function github(status: number | "down" | "slow") {
  const calls: { url: string; init: RequestInit }[] = [];
  const request = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    // Como o workerd sem a flag fetch_redirect_error: a produção recusava todo disparo assim.
    if (init.redirect === "error") throw new TypeError("Invalid redirect value.");
    if (status === "down") throw new TypeError("network");
    if (status === "slow") throw new DOMException("timed out", "TimeoutError");
    return new Response(status === 204 ? null : '{"message":"Bad credentials"}', { status });
  }) as unknown as typeof fetch;
  return { calls, request };
}

describe("disparo do Uptime monitor pelo cron do Worker", () => {
  it("pede um run do workflow na main com o token, sem corpo além do ref", async () => {
    const { calls, request } = github(204);
    const result = await dispatchUptimeMonitor(
      { UPTIME_DISPATCH_TOKEN: token, UPTIME_REPOSITORY: "dono/repo" },
      request,
    );
    expect(result).toBe("dispatched");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(
      `https://api.github.com/repos/dono/repo/actions/workflows/${UPTIME_WORKFLOW}/dispatches`,
    );
    expect(calls[0]!.init.method).toBe("POST");
    expect(new Headers(calls[0]!.init.headers).get("authorization")).toBe(`Bearer ${token}`);
    expect(new Headers(calls[0]!.init.headers).get("user-agent")).toBeTruthy();
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ ref: "main" });
  });

  it.each([401, 404])(
    "recusa %i registra só o status, nunca o token nem a resposta",
    async (status) => {
      const { request } = github(status);
      const lines: string[] = [];
      const result = await dispatchUptimeMonitor(
        { UPTIME_DISPATCH_TOKEN: token, UPTIME_REPOSITORY: "dono/repo" },
        request,
        (line) => lines.push(line),
      );
      expect(result).toBe("refused");
      expect(lines).toEqual([`uptime_dispatch refused status=${status}`]);
    },
  );
});
