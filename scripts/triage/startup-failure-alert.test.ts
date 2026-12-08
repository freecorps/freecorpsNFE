import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { parse } from "yaml";
import { githubClient, type GithubRequestInit } from "../lib/github-api.mjs";
import { repoUrl } from "../lib/repo-root.mjs";
import {
  ALERT_LABEL,
  ALERT_TITLE,
  checkStartupFailures,
  summarizeRuns,
} from "./startup-failure-alert.mjs";

const now = new Date("2026-12-08T08:41:00Z");
const since = "2026-12-07T08:41:00Z";

type Run = { name: string; path: string; event: string; created_at: string; html_url: string };
type Issue = {
  number: number;
  state: "open" | "closed";
  labels: string[];
  title: string;
  body: string;
  assignees: string[];
  comments: string[];
  pullRequest?: boolean;
};

const run = (name: string, at: string, id: number, event = "pull_request_target"): Run => ({
  name,
  path: `.github/workflows/${name.toLowerCase().replace(/ /g, "-")}.yml`,
  event,
  created_at: at,
  html_url: `https://github.com/dono/repo/actions/runs/${id}`,
});

/** Runs e issues na API do GitHub, com o filtro de conclusão e de data da listagem de runs. */
function fakeRepository(runs: Run[], issues: Issue[] = [], fail: Record<string, number> = {}) {
  const calls: string[] = [];
  const queries: URLSearchParams[] = [];
  let labelExists = false;
  const request = async (input: string, init?: GithubRequestInit) => {
    const url = new URL(input);
    const path = url.pathname.replace(/^\/repos\/dono\/repo/, "");
    const method = init?.method ?? "GET";
    calls.push(`${method} ${path}`);
    if (fail[`${method} ${path}`]) return new Response(null, { status: fail[`${method} ${path}`] });
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    if (method === "GET" && path === "/actions/runs") {
      queries.push(url.searchParams);
      const from = (url.searchParams.get("created") ?? "").replace(/^>=/, "");
      const matching = runs.filter((item) => item.created_at >= from);
      return Response.json({
        total_count: matching.length,
        workflow_runs: matching.slice(0, Number(url.searchParams.get("per_page"))),
      });
    }
    if (method === "GET" && path === "/issues")
      return Response.json(
        issues
          .filter(
            (issue) =>
              issue.state === url.searchParams.get("state") &&
              issue.labels.includes(url.searchParams.get("labels") ?? ""),
          )
          .map((issue) => ({
            number: issue.number,
            ...(issue.pullRequest ? { pull_request: {} } : {}),
          })),
      );
    if (method === "POST" && path === "/labels") {
      if (labelExists) return new Response(null, { status: 422 });
      labelExists = true;
      return Response.json({});
    }
    if (method === "POST" && path === "/issues") {
      const created: Issue = {
        number: 100 + issues.length,
        state: "open",
        labels: body.labels as string[],
        title: body.title as string,
        body: body.body as string,
        assignees: (body.assignees as string[] | undefined) ?? [],
        comments: [],
      };
      issues.push(created);
      return Response.json({ number: created.number });
    }
    const [, number, rest] = /^\/issues\/(\d+)(.*)$/.exec(path) ?? [];
    const issue = issues.find((candidate) => candidate.number === Number(number));
    if (!issue) return new Response(null, { status: 404 });
    if (method === "POST" && rest === "/comments") {
      issue.comments.push(body.body as string);
      return Response.json({});
    }
    if (method === "PATCH" && rest === "") {
      issue.state = body.state as "closed";
      return Response.json({});
    }
    return new Response(null, { status: 500 });
  };
  const client = githubClient({ token: "t", repository: "dono/repo", request });
  return {
    calls,
    queries,
    issues,
    run: (dryRun = false) =>
      checkStartupFailures({
        client,
        now,
        dryRun,
        runUrl: "https://github.com/dono/repo/actions/runs/1",
        assignee: "mantenedor",
        log: () => {},
      }),
  };
}

const alert = (number: number, fields: Partial<Issue> = {}): Issue => ({
  number,
  state: "open",
  labels: [ALERT_LABEL],
  title: ALERT_TITLE,
  body: "",
  assignees: [],
  comments: [],
  ...fields,
});

describe("alerta de workflow que não iniciou", () => {
  it("procura só startup_failure das últimas 24 h", async () => {
    const repo = fakeRepository([]);
    await repo.run();
    expect(repo.queries[0]?.get("status")).toBe("startup_failure");
    expect(repo.queries[0]?.get("created")).toBe(`>=${since}`);
  });

  it("abre uma issue com a label, por workflow, e atribui ao mantenedor", async () => {
    const repo = fakeRepository([
      run("PR size", "2026-12-07T23:14:41Z", 3),
      run("Contribution terms", "2026-12-07T23:14:42Z", 4),
      run("Contribution terms", "2026-12-07T12:11:00Z", 2),
      run("Contribution terms", "2026-12-06T12:00:00Z", 1),
    ]);
    expect(await repo.run()).toEqual({ total: 3, issue: 100 });
    const [created] = repo.issues;
    expect(created).toMatchObject({
      title: ALERT_TITLE,
      labels: [ALERT_LABEL],
      assignees: ["mantenedor"],
    });
    expect(created?.body).toContain("3 run(s) terminaram em `startup_failure`");
    expect(created?.body).toContain(
      "| Contribution terms | 2 | pull_request_target | 2026-12-07T12:11:00Z | [2026-12-07T23:14:42Z](https://github.com/dono/repo/actions/runs/4) |",
    );
    expect(created?.body).toContain("| PR size | 1 |");
    expect(created?.body).toContain("docs/desenvolvimento/ci.md#workflow-que-não-inicia");
    expect(created?.body).not.toContain("2026-12-06");
  });

  it("comenta na issue aberta em vez de abrir outra, e ignora PR com a label", async () => {
    const pull = alert(7, { pullRequest: true });
    const open = alert(8);
    const repo = fakeRepository([run("PR size", "2026-12-08T01:00:00Z", 9)], [pull, open]);
    expect(await repo.run()).toEqual({ total: 1, issue: 8 });
    expect(open.comments).toHaveLength(1);
    expect(pull.comments).toEqual([]);
    expect(repo.calls).not.toContain("POST /issues");
  });

  it("fecha a issue aberta depois de um dia sem startup_failure", async () => {
    const open = alert(8);
    const repo = fakeRepository([run("PR size", "2026-12-06T23:00:00Z", 9)], [open]);
    expect(await repo.run()).toEqual({ total: 0, issue: null });
    expect(open.state).toBe("closed");
    expect(open.comments[0]).toContain(`desde ${since}`);
  });

  it("sem startup_failure e sem alerta aberto, só lê", async () => {
    const repo = fakeRepository([]);
    await repo.run();
    expect(repo.calls.every((call) => call.startsWith("GET "))).toBe(true);
  });

  it("a simulação só lê", async () => {
    const open = alert(8);
    const repo = fakeRepository([run("PR size", "2026-12-08T01:00:00Z", 9)]);
    await repo.run(true);
    const closing = fakeRepository([], [open]);
    await closing.run(true);
    expect(open.state).toBe("open");
    for (const calls of [repo.calls, closing.calls])
      expect(calls.every((call) => call.startsWith("GET "))).toBe(true);
  });

  it("abre o alerta mesmo quando a label já existe", async () => {
    const repo = fakeRepository([run("PR size", "2026-12-08T01:00:00Z", 9)], [], {
      "POST /labels": 422,
    });
    expect((await repo.run()).issue).toBe(100);
  });

  it("falha da API na listagem de runs vira job vermelho, não silêncio", async () => {
    const repo = fakeRepository([], [], { "GET /actions/runs": 403 });
    await expect(repo.run()).rejects.toThrow("respondeu 403 a GET /actions/runs");
  });

  it("agrupa pelo arquivo do workflow e ordena pelo mais recente", () => {
    expect(
      summarizeRuns([
        run("A", "2026-12-07T10:00:00Z", 1, "push"),
        run("B", "2026-12-07T12:00:00Z", 2),
        run("A", "2026-12-07T11:00:00Z", 3),
      ]).map(({ name, count, events }) => ({ name, count, events })),
    ).toEqual([
      { name: "B", count: 1, events: ["pull_request_target"] },
      { name: "A", count: 2, events: ["pull_request_target", "push"] },
    ]);
  });

  it("o workflow roda na main, lê runs, escreve só issues e não tem segredo", () => {
    type Step = { uses?: string; run?: string; with?: Record<string, string | boolean> };
    const text = readFileSync(
      new URL(".github/workflows/startup-failure-alert.yml", repoUrl),
      "utf8",
    );
    const workflow = parse(text) as {
      on: Record<string, unknown>;
      permissions: Record<string, string>;
      jobs: Record<string, { permissions: Record<string, string>; steps: Step[] }>;
    };
    expect(Object.keys(workflow.on).sort()).toEqual(["schedule", "workflow_dispatch"]);
    expect(workflow.permissions).toEqual({ contents: "read" });
    const { steps, permissions } = workflow.jobs.check!;
    expect(permissions).toEqual({ actions: "read", contents: "read", issues: "write" });
    expect(text).not.toMatch(/secrets\./);
    const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"))!;
    expect(checkout.uses).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
    expect(checkout.with?.["persist-credentials"]).toBe(false);
    for (const path of String(checkout.with?.["sparse-checkout"]).trim().split("\n"))
      expect(existsSync(new URL(path, repoUrl)), path).toBe(true);
    expect(steps.map((step) => step.run).filter(Boolean)).toEqual([
      "node scripts/triage/startup-failure-alert.mjs",
    ]);
  });
});
