import { describe, expect, it, vi } from "vite-plus/test";
import { startTermsOfUseNotice } from "../lib/terms-notice.mjs";

/** A silent log that keeps what the publisher would print. */
function log() {
  return { log: vi.fn(), warn: vi.fn() };
}

describe("aviso dos termos de uso depois da publicação (#594)", () => {
  it("registra o desfecho da chamada ao deployment publicado", async () => {
    const out = log();
    const mutation = vi.fn(async () => ({
      version: "1.0",
      outcome: "started",
      privacyPolicy: { version: "politica-a", outcome: "started" },
    }));
    expect(await startTermsOfUseNotice(mutation, out)).toEqual({
      state: "started",
      version: "1.0",
      privacyPolicy: { state: "started", version: "politica-a" },
    });
    expect(mutation).toHaveBeenCalledWith("termsOfUseNotice:start");
    expect(out.log).toHaveBeenCalledWith("terms of use notice: started (1.0)");
    expect(out.log).toHaveBeenCalledWith("privacy policy notice: started (politica-a)");
    expect(out.warn).not.toHaveBeenCalled();
  });

  it("não reprova a publicação quando a chamada falha, e a próxima retoma", async () => {
    const out = log();
    // The provider error may carry a credential: it is neither returned nor printed.
    const failing = vi.fn(async () => {
      throw new Error("backend 500 token=secret-value");
    });
    const failed = {
      state: "failed",
      version: null,
      privacyPolicy: { state: "failed", version: null },
    };
    await expect(startTermsOfUseNotice(failing, out)).resolves.toEqual(failed);
    expect(JSON.stringify([out.log.mock.calls, out.warn.mock.calls])).not.toContain("secret-value");
    expect(out.warn).toHaveBeenCalledTimes(1);
    // An answer it does not understand is also a recorded failure, not a crash.
    expect(await startTermsOfUseNotice(async () => ({ outcome: "?" }), out)).toEqual(failed);
    // The next publication calls again; the mutation itself resumes or finds the sweep done.
    const none = { version: null, outcome: "none" };
    expect(
      await startTermsOfUseNotice(
        async () => ({
          version: "1.0",
          outcome: "resumed",
          privacyPolicy: { version: "politica-a", outcome: "done" },
        }),
        out,
      ),
    ).toEqual({
      state: "resumed",
      version: "1.0",
      privacyPolicy: { state: "done", version: "politica-a" },
    });
    expect(
      await startTermsOfUseNotice(async () => ({ ...none, privacyPolicy: none }), out),
    ).toEqual({ state: "none", version: null, privacyPolicy: { state: "none", version: null } });
    // A deployment older than #753 has no policy notice; a malformed answer is a failure.
    expect(
      await startTermsOfUseNotice(async () => ({ version: "1.0", outcome: "done" }), out),
    ).toEqual({ state: "done", version: "1.0", privacyPolicy: { state: "none", version: null } });
    expect(
      await startTermsOfUseNotice(
        async () => ({ version: "1.0", outcome: "done", privacyPolicy: { outcome: "?" } }),
        out,
      ),
    ).toEqual({ state: "done", version: "1.0", privacyPolicy: { state: "failed", version: null } });
  });
});
