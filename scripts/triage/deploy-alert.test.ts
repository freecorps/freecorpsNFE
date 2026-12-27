import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { parse } from "yaml";
import { githubClient, type GithubRequestInit } from "../lib/github-api.mjs";
import { ALERT_LABEL, ALERT_TITLE, checkDeploy, PUBLISH_STEP } from "./deploy-alert.mjs";

const now = new Date("2026-12-11T12:05:00Z");
const sha = "d".repeat(40);
const runUrl = "https://github.com/dono/repo/actions/runs/42";

type Issue = {
  number: number;
  state: "open" | "closed";
  labels: string[];
  title: string;
  body: string;
  assignees: string[];
  comments: string[];
};

/** As issues e os jobs do run na API do GitHub. */
function fakeRepository(
  issues: Issue[] = [],
  jobs: { conclusion: string | null; steps?: { name: string; conclusion: string }[] }[] = [],
  tip = sha,
) {
  const calls: string[] = [];
  const request = async (input: string, init?: GithubRequestInit) => {
    const url = new URL(input);
    const path = url.pathname.replace(/^\/repos\/dono\/repo/, "");
    const method = init?.method ?? "GET";
    calls.push(`${method} ${path}`);
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    if (method === "GET" && path === "/actions/runs/42/jobs") return Response.json({ jobs });
    if (method === "GET" && path === "/branches/main")
      return Response.json({ commit: { sha: tip } });
    if (method === "GET" && path === "/issues")
      return Response.json(
        issues
          .filter(
            (issue) =>
              issue.state === url.searchParams.get("state") &&
              issue.labels.includes(url.searchParams.get("labels") ?? ""),
          )
          .map((issue) => ({ number: issue.number })),
      );
    if (method === "POST" && path === "/labels") return Response.json({});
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
  return { calls, issues, client: githubClient({ token: "t", repository: "dono/repo", request }) };
}

function run(repository: ReturnType<typeof fakeRepository>, conclusion: string, dryRun = false) {
  return checkDeploy({
    client: repository.client,
    conclusion,
    runId: "42",
    headSha: sha,
    runUrl,
    now,
    dryRun,
    checkUrl: "https://github.com/dono/repo/actions/runs/1",
    assignee: "mantenedor",
    log: () => {},
  });
}

const openAlert = (): Issue => ({
  number: 7,
  state: "open",
  labels: [ALERT_LABEL],
  title: ALERT_TITLE,
  body: "",
  assignees: ["mantenedor"],
  comments: [],
});

describe("alerta de deploy vermelho", () => {
  it.each(["failure", "timed_out"])(
    "deploy em %s abre uma issue atribuída ao dono com o run e o commit",
    async (conclusion) => {
      const repository = fakeRepository();
      expect(await run(repository, conclusion)).toEqual({ action: "opened", issue: 100 });
      const [created] = repository.issues;
      expect(created).toMatchObject({
        title: ALERT_TITLE,
        labels: [ALERT_LABEL],
        assignees: ["mantenedor"],
      });
      expect(created!.body).toContain(`terminou em \`${conclusion}\``);
      expect(created!.body).toContain(`- Run: ${runUrl}`);
      expect(created!.body).toContain(`- Commit: \`${sha}\``);
      expect(created!.body).toContain("docs/operacao/monitoramento.md#deploy-vermelho");
    },
  );

  it("run cancelado só alerta quando a publicação foi interrompida no meio", async () => {
    const cancelled = (steps: { name: string; conclusion: string }[]) =>
      fakeRepository([], [{ conclusion: "cancelled", steps }]);
    // O job que estoura timeout-minutes termina assim.
    for (const conclusion of ["cancelled", "failure"])
      expect(await run(cancelled([{ name: PUBLISH_STEP, conclusion }]), "cancelled")).toEqual({
        action: "opened",
        issue: 100,
      });
    // Substituído na fila por um push mais novo, ou cancelado antes de publicar.
    for (const steps of [[], [{ name: PUBLISH_STEP, conclusion: "skipped" }]]) {
      const untouched = cancelled(steps);
      expect(await run(untouched, "cancelled")).toEqual({ action: "none" });
      expect(untouched.issues).toEqual([]);
    }
    const { jobs } = parse(readFileSync(".github/workflows/deploy.yml", "utf8"));
    expect(jobs.publish.steps.map((step: { name?: string }) => step.name)).toContain(PUBLISH_STEP);
  });

  it("um run antigo reexecutado que passa não fecha o alerta: a produção ficou atrás da main", async () => {
    const repository = fakeRepository([openAlert()], [{ conclusion: "success" }], "e".repeat(40));
    expect(await run(repository, "success")).toEqual({ action: "none" });
    expect(repository.issues[0]!.state).toBe("open");
    expect(repository.issues[0]!.comments).toEqual([]);
  });
});
