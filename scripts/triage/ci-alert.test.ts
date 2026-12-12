import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { parse } from "yaml";
import { githubClient, type GithubRequestInit } from "../lib/github-api.mjs";
import { repoUrl } from "../lib/repo-root.mjs";
import { ALERT_LABEL, ALERT_TITLE, CLOSING_PREFIX, checkCi } from "./ci-alert.mjs";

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

/** As issues e o topo da `main` na API do GitHub. */
function fakeRepository(issues: Issue[] = [], tip = sha) {
  const calls: string[] = [];
  const request = async (input: string, init?: GithubRequestInit) => {
    const url = new URL(input);
    const path = url.pathname.replace(/^\/repos\/dono\/repo/, "");
    const method = init?.method ?? "GET";
    calls.push(`${method} ${path}`);
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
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
  return checkCi({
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

describe("alerta de CI vermelho na main", () => {
  it.each(["failure", "timed_out"])(
    "CI em %s abre uma issue atribuída ao dono com o run e o commit",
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
      expect(created!.body).toContain("docs/operacao/monitoramento.md#ci-vermelho-na-main");
    },
  );

  it("com o alerta aberto, outro push vermelho comenta nele sem abrir outra issue", async () => {
    const repository = fakeRepository([openAlert()]);
    expect(await run(repository, "failure")).toEqual({ action: "commented", issue: 7 });
    expect(repository.issues).toHaveLength(1);
    expect(repository.issues[0]!.comments[0]).toContain(`- Run: ${runUrl}`);
  });

  it("o CI verde do topo da main comenta e fecha o alerta aberto", async () => {
    const repository = fakeRepository([openAlert()]);
    expect(await run(repository, "success")).toEqual({ action: "closed" });
    expect(repository.issues[0]!.state).toBe("closed");
    expect(repository.issues[0]!.comments).toEqual([
      `${CLOSING_PREFIX}: o run ${runUrl} do topo da \`main\` (\`${sha.slice(0, 7)}\`) terminou verde em 2026-12-11T12:05Z.`,
    ]);
  });

  it("verde sem alerta aberto não escreve nada", async () => {
    const repository = fakeRepository([]);
    expect(await run(repository, "success")).toEqual({ action: "none" });
    expect(repository.calls.every((call) => call.startsWith("GET "))).toBe(true);
  });

  it("um run antigo reexecutado que passa não fecha o alerta: não é o topo da main", async () => {
    const repository = fakeRepository([openAlert()], "e".repeat(40));
    expect(await run(repository, "success")).toEqual({ action: "none" });
    expect(repository.issues[0]!.state).toBe("open");
    expect(repository.issues[0]!.comments).toEqual([]);
  });

  it("um run vermelho de um commit já superado não abre nem comenta: o topo diz o estado da main", async () => {
    const fresh = fakeRepository([], "e".repeat(40));
    expect(await run(fresh, "failure")).toEqual({ action: "none" });
    expect(fresh.issues).toEqual([]);
    const open = fakeRepository([openAlert()], "e".repeat(40));
    expect(await run(open, "failure")).toEqual({ action: "none" });
    expect(open.issues[0]!.comments).toEqual([]);
    expect([...fresh.calls, ...open.calls].every((call) => call.startsWith("GET "))).toBe(true);
  });

  it.each(["cancelled", "skipped", "neutral", "startup_failure"])(
    "um run %s não abre nem fecha o alerta",
    async (conclusion) => {
      const repository = fakeRepository([openAlert()]);
      expect(await run(repository, conclusion)).toEqual({ action: "none" });
      expect(repository.calls).toEqual([]);
    },
  );

  it("a simulação não escreve no GitHub", async () => {
    const red = fakeRepository();
    await run(red, "failure", true);
    const green = fakeRepository([openAlert()]);
    await run(green, "success", true);
    expect([...red.calls, ...green.calls].every((call) => call.startsWith("GET "))).toBe(true);
    expect(green.issues[0]!.state).toBe("open");
  });

  it("recusa run ou SHA fora do formato antes de chamar o GitHub", async () => {
    const repository = fakeRepository();
    await expect(
      checkCi({
        client: repository.client,
        conclusion: "failure",
        runId: "42; rm",
        headSha: sha,
        runUrl,
        now,
        log: () => {},
      }),
    ).rejects.toThrow("CI_RUN_ID inválido");
    await expect(
      checkCi({
        client: repository.client,
        conclusion: "failure",
        runId: "42",
        headSha: "abc",
        runUrl,
        now,
        log: () => {},
      }),
    ).rejects.toThrow("HEAD_SHA inválido");
    expect(repository.calls).toEqual([]);
  });

  it("o workflow segue o CI dos pushes na main, escreve só issues e não tem segredo", () => {
    type Step = { uses?: string; run?: string; with?: Record<string, string | boolean> };
    const text = readFileSync(new URL(".github/workflows/ci-alert.yml", repoUrl), "utf8");
    const workflow = parse(text) as {
      on: Record<string, { workflows: string[]; types: string[] }>;
      permissions: Record<string, string>;
      jobs: Record<string, { if: string; permissions: Record<string, string>; steps: Step[] }>;
    };
    const ci = parse(readFileSync(new URL(".github/workflows/ci.yml", repoUrl), "utf8")) as {
      name: string;
    };
    expect(workflow.on).toEqual({
      workflow_run: { workflows: [ci.name], types: ["completed"] },
    });
    expect(workflow.permissions).toEqual({ contents: "read" });
    const { steps, permissions } = workflow.jobs.alert!;
    expect(workflow.jobs.alert!.if).toBe(
      "github.event.workflow_run.head_branch == 'main' && github.event.workflow_run.event == 'push'",
    );
    expect(permissions).toEqual({ contents: "read", issues: "write" });
    expect(text).not.toMatch(/secrets\./);
    const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"))!;
    expect(checkout.uses).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
    expect(checkout.with?.["persist-credentials"]).toBe(false);
    for (const path of String(checkout.with?.["sparse-checkout"]).trim().split("\n"))
      expect(existsSync(new URL(path, repoUrl)), path).toBe(true);
    expect(steps.map((step) => step.run).filter(Boolean)).toEqual([
      "node scripts/triage/ci-alert.mjs",
    ]);
  });
});
