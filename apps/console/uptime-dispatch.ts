// The GitHub scheduler drops runs of `Uptime monitor`: 2 runs in about 34 hours with a 5-minute
// cron. The Cron Trigger of the production Worker asks for each run instead, through
// workflow_dispatch, which GitHub does not drop; the probe itself still runs on GitHub, outside
// Cloudflare and Convex, and the workflow's own schedule stays as the fallback for when the Worker
// does not run (docs/operacao/monitoramento.md#site-fora-do-ar). Without the token or the
// repository the trigger does nothing: the validation Worker and an installation of another
// operator have neither.
export const UPTIME_WORKFLOW = "uptime-monitor.yml";

export type UptimeDispatchEnv = {
  /** Fine-grained token with only Actions: read and write on the repository. Worker secret. */
  UPTIME_DISPATCH_TOKEN?: string;
  /** `owner/name` of the repository whose workflow runs the probe. */
  UPTIME_REPOSITORY?: string;
};

export type UptimeDispatchResult =
  | "dispatched"
  | "unconfigured"
  | "refused"
  | "timeout"
  | "unreachable";

const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export async function dispatchUptimeMonitor(
  env: UptimeDispatchEnv,
  request: typeof fetch = fetch,
  log: (line: string) => void = console.error,
): Promise<UptimeDispatchResult> {
  const token = env.UPTIME_DISPATCH_TOKEN?.trim();
  const repository = env.UPTIME_REPOSITORY?.trim();
  if (!token || !repository || !REPOSITORY.test(repository)) return "unconfigured";
  try {
    const response = await request(
      `https://api.github.com/repos/${repository}/actions/workflows/${UPTIME_WORKFLOW}/dispatches`,
      {
        method: "POST",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "User-Agent": "freecorpsnfe-uptime-dispatch",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        body: JSON.stringify({ ref: "main" }),
        // Not "error": workerd rejects it without the fetch_redirect_error flag, and every call
        // failed as unreachable. A 3xx is not ok and is logged as refused.
        redirect: "manual",
        // A hung GitHub must not hold the cron invocation; the next one comes in 5 minutes.
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (response.ok) return "dispatched";
    // Only the status: GitHub's body may repeat the request, and the log is read live by
    // `wrangler tail` or the dashboard. 401 is an expired or revoked token; 403 or 404, a token
    // without Actions: write on the repository.
    log(`uptime_dispatch refused status=${response.status}`);
    return "refused";
  } catch (error) {
    // A slow GitHub and a failed connection call for different checks: say which one it was.
    if (error instanceof Error && error.name === "TimeoutError") {
      log("uptime_dispatch timeout");
      return "timeout";
    }
    log("uptime_dispatch unreachable");
    return "unreachable";
  }
}
