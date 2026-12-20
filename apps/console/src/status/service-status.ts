// The public status page (#821, docs/operacao/monitoramento.md#página-de-status). Its source for
// the site is the `Uptime monitor`: the issues it opens and closes are the incidents, and its last
// green run is the last check. The Worker reads both from GitHub, and the fiscal authorities from
// the backend (#900), in apps/console/status-feed.ts, and answers `/status.json` in the shape
// below; the page (status-page.tsx) derives what it shows from it.
// Shared by both, so this module uses neither the Workers types nor the DOM.

/** The parts the monitor probes, by the ids it writes in the alert (scripts/triage/uptime-monitor.mjs). */
export const COMPONENTS = ["api", "console", "auth"] as const;
export type ComponentId = (typeof COMPONENTS)[number];

/** The label the monitor puts on its alert. */
export const ALERT_LABEL = "uptime-alert";
/**
 * The label of an incident the owner publishes by hand (a slowness, a planned window, an
 * authorizer down). Only someone with triage access to the repository applies a label, so an
 * issue opened by anyone else never reaches the page.
 */
export const MANUAL_LABEL = "status-incident";
/** How far back the page lists incidents. */
export const HISTORY_DAYS = 90;
/**
 * A check older than this is not proof that the site is up. A healthy monitor's last green run is
 * up to a cycle of the 5-minute cron plus its queue and duration old, and the edge copy of
 * `/status.json` adds up to 5 minutes more (apps/console/status-feed.ts): 20 minutes leaves room
 * for a late runner without calling a healthy site late (docs/operacao/monitoramento.md).
 */
export const STALE_AFTER_MS = 20 * 60_000;

export type Incident = {
  number: number;
  /** `monitor`: opened and closed by the probe. `manual`: published by the owner. */
  kind: "monitor" | "manual";
  /** The owner's title for a manual incident; the page writes its own for the monitor's. */
  title: string | null;
  /** What the monitor saw down when it opened the alert; empty when the alert did not say. */
  components: ComponentId[];
  startedAt: string;
  resolvedAt: string | null;
  url: string;
};

/**
 * The fiscal authorities the page names (#900), as `GET /status/authorities` of the backend
 * answers them (platform/convex/lib/authorityHealth.ts): the state comes from the platform's own
 * production calls of the last hour, not from the monitor.
 */
export const AUTHORITIES = ["sefin-nacional", "nfe-distribuicao"] as const;
export type AuthorityId = (typeof AUTHORITIES)[number];
const AUTHORITY_STATES = ["operando", "instavel", "sem-dados"] as const;
export type AuthorityState = (typeof AUTHORITY_STATES)[number];
export type Authorities = Record<AuthorityId, AuthorityState>;

export type ServiceStatus = {
  /** End of the last green run of the monitor, or `null` when there is none. */
  checkedAt: string | null;
  /** Newest first: the open ones and those resolved in the last `HISTORY_DAYS` days. */
  incidents: Incident[];
  /** `null` when the backend did not answer: the page says it could not read them. */
  authorities: Authorities | null;
};

/**
 * The authorities of the backend's answer, or `null` when any is missing or unknown: the page
 * shows only the ids and states it knows, never text that came from the answer.
 */
export function authoritiesOf(body: unknown): Authorities | null {
  const listed = (body as { authorities?: unknown } | null)?.authorities;
  if (typeof listed !== "object" || listed === null) return null;
  const states = listed as Record<string, unknown>;
  const result = {} as Authorities;
  for (const id of AUTHORITIES) {
    const state = states[id];
    if (!AUTHORITY_STATES.includes(state as AuthorityState)) return null;
    result[id] = state as AuthorityState;
  }
  return result;
}

/** The fields of an issue in GitHub's REST answer that the page uses. */
export type GithubIssue = {
  number: number;
  title: string;
  body?: string | null;
  html_url: string;
  created_at: string;
  closed_at: string | null;
  pull_request?: unknown;
};

const MARKER = /<!-- componentes-fora: ([a-z,]*) -->/;

/** The ids of the marker line of the monitor's alert (`COMPONENTS_MARKER` there). */
export function componentsOf(body: string | null | undefined): ComponentId[] {
  const listed = MARKER.exec(body ?? "")?.[1]?.split(",") ?? [];
  return COMPONENTS.filter((id) => listed.includes(id));
}

/**
 * The incidents of the page from the two labels, newest first. An issue closed before the window,
 * or that is a pull request, does not count.
 */
export function incidentsOf(
  { alerts, manual }: { alerts: GithubIssue[]; manual: GithubIssue[] },
  now: number,
): Incident[] {
  const since = now - HISTORY_DAYS * 86_400_000;
  const toIncident =
    (kind: Incident["kind"]) =>
    (issue: GithubIssue): Incident => ({
      number: issue.number,
      kind,
      title: kind === "manual" ? issue.title : null,
      components: kind === "monitor" ? componentsOf(issue.body) : [],
      startedAt: issue.created_at,
      resolvedAt: issue.closed_at,
      url: issue.html_url,
    });
  const issues = (list: GithubIssue[]) => list.filter((issue) => !issue.pull_request);
  const seen = new Set<number>();
  return [...issues(alerts).map(toIncident("monitor")), ...issues(manual).map(toIncident("manual"))]
    .filter((incident) => {
      // An issue with both labels is the monitor's: the monitor closes it.
      if (seen.has(incident.number)) return false;
      seen.add(incident.number);
      return incident.resolvedAt === null || Date.parse(incident.resolvedAt) >= since;
    })
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export type Overview = {
  state: "down" | "incident" | "stale" | "operational";
  /** The parts an open alert lists as down; empty without one. */
  down: ComponentId[];
  /** Whether the last check is recent enough to say a part not listed as down is up. */
  fresh: boolean;
};

export type ComponentState = "down" | "unknown" | "up";

/**
 * What the page says now. An open alert of the monitor is a known outage and wins over a late
 * check; without one, a check older than `STALE_AFTER_MS` says nothing about now, so the page does
 * not claim the site is up, in any state.
 */
export function overviewOf(status: ServiceStatus, now: number): Overview {
  const fresh = status.checkedAt !== null && now - Date.parse(status.checkedAt) <= STALE_AFTER_MS;
  const open = status.incidents.filter((incident) => incident.resolvedAt === null);
  const alerts = open.filter((incident) => incident.kind === "monitor");
  if (alerts.length > 0) {
    const listed = new Set(alerts.flatMap((incident) => incident.components));
    // An alert without the marker (opened before #821) said only that something was down.
    const down = listed.size === 0 ? [...COMPONENTS] : COMPONENTS.filter((id) => listed.has(id));
    return { state: "down", down, fresh };
  }
  if (open.length > 0) return { state: "incident", down: [], fresh };
  return { state: fresh ? "operational" : "stale", down: [], fresh };
}

/** One part: down when an open alert lists it, up only with a recent check. */
export function componentStateOf(overview: Overview, id: ComponentId): ComponentState {
  if (overview.down.includes(id)) return "down";
  return overview.fresh ? "up" : "unknown";
}
