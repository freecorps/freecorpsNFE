import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { parse } from "yaml";
import { githubClient, type GithubRequestInit } from "../lib/github-api.mjs";
import { repoUrl } from "../lib/repo-root.mjs";
import {
  ALERT_LABEL,
  ALERT_TITLE,
  ATTEMPTS,
  CLOSING_PREFIX,
  RETRY_DELAY_MS,
  checkUptime,
  targetsOf,
} from "./uptime-monitor.mjs";

const now = new Date("2026-12-11T12:05:00Z");
const sha = "d".repeat(40);
const targets = targetsOf({
  frontend: "https://console.example.invalid",
  api: "https://api.example.invalid",
});

type Issue = {
  number: number;
  state: "open" | "closed";
  labels: string[];
  title: string;
  body: string;
  assignees: string[];
  comments: string[];
};

/** O site: cada endereço responde a sequência dada, uma resposta por tentativa. */
function fakeSite(answers: Record<string, (() => Response)[]>) {
  const asked: string[] = [];
  const request = (async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : input.toString();
    asked.push(url);
    const next = answers[url]?.shift();
    if (!next) throw new TypeError("fetch failed");
    return next();
  }) as typeof fetch;
  return { request, asked };
}
const healthy = () => ({
  "https://api.example.invalid/health": [() => Response.json({ status: "ok", sha })],
  "https://console.example.invalid/build.json": [
    () => Response.json({ environment: "installation", sha }),
  ],
});

/** As issues do repositório na API do GitHub. */
function fakeRepository(issues: Issue[] = []) {
  const calls: string[] = [];
  const request = async (input: string, init?: GithubRequestInit) => {
    const url = new URL(input);
    const path = url.pathname.replace(/^\/repos\/dono\/repo/, "");
    const method = init?.method ?? "GET";
    calls.push(`${method} ${path}`);
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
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
    if (method === "GET" && rest === "/comments")
      return Response.json(issue.comments.map((comment) => ({ body: comment })));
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

function run(
  repository: ReturnType<typeof fakeRepository>,
  site: ReturnType<typeof fakeSite>,
  waits: number[] = [],
  dryRun = false,
) {
  return checkUptime({
    client: repository.client,
    targets,
    now,
    request: site.request,
    wait: async (ms) => {
      waits.push(ms);
    },
    dryRun,
    runUrl: "https://github.com/dono/repo/actions/runs/1",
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

describe("monitor externo do site", () => {
  it("com tudo no ar, não abre issue", async () => {
    const repository = fakeRepository();
    const result = await run(repository, fakeSite(healthy()));
    expect(result.down).toBe(false);
    expect(repository.calls).toEqual(["GET /issues"]);
  });

  it("uma falha que passa na nova tentativa não é alerta", async () => {
    const repository = fakeRepository();
    const waits: number[] = [];
    const site = fakeSite({
      ...healthy(),
      "https://api.example.invalid/health": [
        () => new Response("Bad gateway", { status: 502 }),
        () => Response.json({ status: "ok", sha }),
      ],
    });
    const result = await run(repository, site, waits);
    expect(result.down).toBe(false);
    expect(waits).toEqual([RETRY_DELAY_MS]);
    expect(repository.issues).toEqual([]);
  });

  it("endereço fora nas três tentativas abre uma issue atribuída ao dono, sem o corpo da resposta", async () => {
    const repository = fakeRepository();
    const waits: number[] = [];
    const site = fakeSite({
      "https://console.example.invalid/build.json":
        healthy()["https://console.example.invalid/build.json"],
      "https://api.example.invalid/health": Array.from(
        { length: ATTEMPTS },
        () => () => new Response("segredo-do-corpo 12.345.678/0001-90", { status: 503 }),
      ),
    });
    const result = await run(repository, site, waits);
    expect(result.down).toBe(true);
    expect(site.asked.filter((url) => url.endsWith("/health"))).toHaveLength(ATTEMPTS);
    expect(waits).toEqual(Array(ATTEMPTS - 1).fill(RETRY_DELAY_MS));
    const [created] = repository.issues;
    expect(created).toMatchObject({
      title: ALERT_TITLE,
      labels: [ALERT_LABEL],
      assignees: ["mantenedor"],
    });
    expect(created!.body).toContain("| API: `https://api.example.invalid/health` | HTTP 503 |");
    expect(created!.body).toContain(
      `| Console: \`https://console.example.invalid/build.json\` | ok (\`${sha.slice(0, 7)}\`) |`,
    );
    expect(created!.body).toContain("docs/operacao/monitoramento.md#site-fora-do-ar");
    expect(created!.body).not.toContain("segredo");
    expect(created!.body).not.toContain("12.345");
  });

  it("sem resposta, ou com resposta que não é a saúde esperada, também é fora", async () => {
    const repository = fakeRepository();
    const site = fakeSite({
      "https://api.example.invalid/health": Array.from(
        { length: ATTEMPTS },
        () => () => Response.json({ status: "misconfigured" }),
      ),
    });
    await run(repository, site);
    expect(repository.issues[0]!.body).toContain(
      "| API: `https://api.example.invalid/health` | resposta inesperada |",
    );
    expect(repository.issues[0]!.body).toContain(
      "| Console: `https://console.example.invalid/build.json` | sem resposta |",
    );
  });

  it("com o alerta já aberto, não abre outro nem comenta a cada verificação", async () => {
    const repository = fakeRepository([openAlert()]);
    const result = await run(repository, fakeSite({}));
    expect(result).toMatchObject({ down: true, issue: 7 });
    expect(repository.issues).toHaveLength(1);
    expect(repository.issues[0]!.comments).toEqual([]);
  });

  it("de volta, comenta uma vez e fecha o alerta aberto", async () => {
    const repository = fakeRepository([openAlert()]);
    await run(repository, fakeSite(healthy()));
    expect(repository.issues[0]!.state).toBe("closed");
    expect(repository.issues[0]!.comments).toHaveLength(1);
    expect(repository.issues[0]!.comments[0]).toMatch(new RegExp(`^${CLOSING_PREFIX}`));
  });

  it("a simulação não escreve no GitHub", async () => {
    const repository = fakeRepository([openAlert()]);
    await run(repository, fakeSite(healthy()), [], true);
    const down = fakeRepository();
    await run(down, fakeSite({}), [], true);
    expect([...repository.calls, ...down.calls].every((call) => call.startsWith("GET "))).toBe(
      true,
    );
    expect(repository.issues[0]!.state).toBe("open");
  });

  it("vigia os endereços do plano de publicação", () => {
    const plan = JSON.parse(
      readFileSync(new URL("deploy/platform-release.json", repoUrl), "utf8"),
    ) as { target: { frontend: string; api: string } };
    expect(targetsOf(plan.target).map(({ url }) => url)).toEqual([
      `${plan.target.api}/health`,
      `${plan.target.frontend}/build.json`,
    ]);
  });

  it("o workflow roda a cada 5 minutos, lê endereços públicos, escreve só issues e não tem segredo", () => {
    type Step = { uses?: string; run?: string; with?: Record<string, string | boolean> };
    const text = readFileSync(new URL(".github/workflows/uptime-monitor.yml", repoUrl), "utf8");
    const workflow = parse(text) as {
      on: { schedule: { cron: string }[] } & Record<string, unknown>;
      permissions: Record<string, string>;
      jobs: Record<string, { permissions: Record<string, string>; steps: Step[] }>;
    };
    expect(Object.keys(workflow.on).sort()).toEqual(["schedule", "workflow_dispatch"]);
    expect(workflow.on.schedule).toEqual([{ cron: "*/5 * * * *" }]);
    expect(workflow.permissions).toEqual({ contents: "read" });
    const { steps, permissions } = workflow.jobs.check!;
    expect(permissions).toEqual({ contents: "read", issues: "write" });
    expect(text).not.toMatch(/secrets\./);
    const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"))!;
    expect(checkout.uses).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
    expect(checkout.with?.["persist-credentials"]).toBe(false);
    for (const path of String(checkout.with?.["sparse-checkout"]).trim().split("\n"))
      expect(existsSync(new URL(path, repoUrl)), path).toBe(true);
    expect(steps.map((step) => step.run).filter(Boolean)).toEqual([
      "node scripts/triage/uptime-monitor.mjs",
    ]);
  });
});
