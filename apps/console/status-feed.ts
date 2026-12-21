// `/status.json` of the production Worker (#821): what the public status page (`/status`) shows,
// read from the `Uptime monitor` on GitHub. The probe stays where it is, outside Cloudflare and
// Convex; this only reads the issues it opens and closes and its last green run
// (src/status/service-status.ts). The fiscal authorities (#900) are the one part read from the
// backend, and only as an aside: with the backend down the rest of the page still answers and says
// so. A copy stays in the edge cache, so visitors do not spend GitHub's rate limit nor reach the
// backend more than once per location every five minutes.
//
// The cache is per Cloudflare location, and the reads share the token of the uptime dispatch:
// every location that misses spends three calls of its 5,000 an hour. Five minutes, the probe's
// own cadence, keeps even a hundred busy locations under a third of it, so the status page cannot
// starve the dispatch that keeps the probe running (docs/operacao/monitoramento.md).
import {
  ALERT_LABEL,
  HISTORY_DAYS,
  MANUAL_LABEL,
  authoritiesOf,
  incidentsOf,
  type Authorities,
  type GithubIssue,
  type ServiceStatus,
} from "./src/status/service-status";
import { UPTIME_WORKFLOW, type UptimeDispatchEnv } from "./uptime-dispatch";

export const STATUS_PATH = "/status.json";
const FRESH_SECONDS = 300;
// A failed read is kept for less time, so the page comes back soon after GitHub does.
const FAILED_SECONDS = 60;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export type StatusFeedEnv = UptimeDispatchEnv & {
  /** The backend's HTTP actions origin, where `/status/authorities` answers. */
  BACKEND_SITE_URL?: string;
};

/** The edge cache, as far as this module uses it; `caches.default` in the Worker. */
export type EdgeCache = {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
};

type Io = {
  cache: EdgeCache;
  request?: typeof fetch;
  now?: () => number;
  waitUntil?: (promise: Promise<unknown>) => void;
};

function answer(body: unknown, status: number, seconds: number) {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": seconds > 0 ? `public, max-age=${seconds}` : "no-store",
      "X-Robots-Tag": "noindex",
    },
  });
}

/**
 * The status, from the cache or from GitHub. The token of the uptime dispatch goes along when the
 * Worker has it: it reads the runs (Actions: read) and gives the reads GitHub's authenticated
 * limit; the issues of a public repository need no permission of their own.
 */
export async function serveStatus(
  request: Request,
  env: StatusFeedEnv,
  { cache, request: fetcher = fetch, now = Date.now, waitUntil = () => {} }: Io,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  const repository = env.UPTIME_REPOSITORY?.trim();
  // An installation without the monitor (validation, another operator) publishes no status.
  if (!repository || !REPOSITORY.test(repository)) return answer({ code: "NOT_FOUND" }, 404, 0);

  // One key per origin, whatever the query: a visitor cannot bypass the copy.
  const key = new Request(new URL(STATUS_PATH, request.url).href, { method: "GET" });
  const cached = await cache.match(key);
  const response =
    cached ??
    (await read(repository, env.UPTIME_DISPATCH_TOKEN, env.BACKEND_SITE_URL, fetcher, now()));
  if (!cached) waitUntil(cache.put(key, response.clone()));
  // The edge copy is the only one: a copy kept by the browser too would add its age to the
  // edge's and could make a healthy check look late (`STALE_AFTER_MS`).
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(request.method === "HEAD" ? null : response.body, {
    status: response.status,
    headers,
  });
}

async function read(
  repository: string,
  token: string | undefined,
  backend: string | undefined,
  fetcher: typeof fetch,
  now: number,
): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "freecorpsnfe-status",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(token?.trim() ? { Authorization: `Bearer ${token.trim()}` } : {}),
  };
  const get = async <T>(path: string): Promise<T> => {
    const response = await fetcher(`https://api.github.com/repos/${repository}${path}`, {
      headers,
      // Not "error": workerd rejects it without the fetch_redirect_error flag. A 3xx is not ok.
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`github status=${response.status}`);
    return (await response.json()) as T;
  };
  // `since` filters by the last update: every issue closed in the window is in it, and 100 alerts
  // in 90 days is far more than the monitor opens. The monitor closes its own alerts; a manual
  // incident may stay open, untouched, for longer than the window, so that label goes without
  // `since` (it is rare: 100 covers years).
  const since = new Date(now - HISTORY_DAYS * 86_400_000).toISOString();
  const issues = (label: string, window: boolean) =>
    get<GithubIssue[]>(
      `/issues?labels=${encodeURIComponent(label)}&state=all${window ? `&since=${since}` : ""}&per_page=100`,
    );
  const authorities = readAuthorities(backend, fetcher);
  try {
    const [alerts, manual, runs] = await Promise.all([
      issues(ALERT_LABEL, true),
      issues(MANUAL_LABEL, false),
      get<{ workflow_runs: { updated_at: string }[] }>(
        `/actions/workflows/${UPTIME_WORKFLOW}/runs?branch=main&status=success&per_page=1`,
      ),
    ]);
    const status: ServiceStatus = {
      checkedAt: runs.workflow_runs[0]?.updated_at ?? null,
      incidents: incidentsOf({ alerts, manual }, now),
      authorities: await authorities,
    };
    return answer(status, 200, FRESH_SECONDS);
  } catch (error) {
    // Only the cause, never GitHub's body or the token: `wrangler tail` reads it live.
    console.error(
      `status_feed unavailable ${error instanceof Error && error.message.startsWith("github") ? error.message : "unreachable"}`,
    );
    return answer({ code: "STATUS_UNAVAILABLE" }, 503, FAILED_SECONDS);
  }
}

/**
 * The authorities' states from the backend, or `null` when it is not configured, does not answer
 * in time or answers something else: the page then says it could not read them.
 */
async function readAuthorities(
  backend: string | undefined,
  fetcher: typeof fetch,
): Promise<Authorities | null> {
  if (!backend?.trim()) return null;
  try {
    const response = await fetcher(new URL("/status/authorities", backend.trim()).href, {
      headers: { Accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`backend status=${response.status}`);
    const authorities = authoritiesOf(await response.json());
    if (!authorities) throw new Error("backend shape");
    return authorities;
  } catch (error) {
    console.error(
      `status_feed authorities_unavailable ${error instanceof Error && error.message.startsWith("backend") ? error.message : "unreachable"}`,
    );
    return null;
  }
}
