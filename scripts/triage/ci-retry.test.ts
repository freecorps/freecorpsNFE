import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { parse } from "yaml";
import { githubClient, type GithubRequestInit } from "../lib/github-api.mjs";
import { repoUrl } from "../lib/repo-root.mjs";
import { infrastructureFailures, retryInfrastructureFailure } from "./ci-retry.mjs";

type Step = { name: string; number: number; conclusion: string | null };
type Job = {
  id: number;
  name: string;
  conclusion: string | null;
  check_run_url?: string;
  steps: Step[];
};

// Os nomes que a API dá aos passos de ci.yml: `name:` ou "Run <ação>" quando não há nome.
const SETUP = [
  "Set up job",
  "Run actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
  "Run voidzero-dev/setup-vp@cab1ab9eaff52d4857875f4f2c016e36af8f2c76",
  "Classify the change",
  "Install locked dependencies",
  "Install pinned age",
  "Install Chromium for the browser tests",
  "Build, check and test",
  "Finish the test areas the failure interrupted",
  "Summarize suites and pending coverage",
];

/** Job do Validate em que `failing` reprova e os passos depois dele são pulados ou rodam por always(). */
function validate(failing?: string, always: Record<string, string> = {}): Job {
  let reached = false;
  return {
    id: 1,
    name: "Validate",
    conclusion: failing || Object.keys(always).length ? "failure" : "success",
    steps: SETUP.map((name, index) => {
      const step = { name, number: index + 1 };
      if (name in always) return { ...step, conclusion: always[name]! };
      if (reached) return { ...step, conclusion: "skipped" };
      if (name === failing) {
        reached = true;
        return { ...step, conclusion: "failure" };
      }
      return { ...step, conclusion: "success" };
    }),
  };
}

/** Job reprovado cujo grafo foi cancelado no meio, sem passo reprovado. */
function interrupted(): Job {
  const job = validate();
  job.conclusion = "failure";
  job.steps[7]!.conclusion = "cancelled";
  return job;
}

describe("infrastructureFailures", () => {
  it.each([
    "Set up job",
    "Run actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
    "Run voidzero-dev/setup-vp@cab1ab9eaff52d4857875f4f2c016e36af8f2c76",
    "Install locked dependencies",
    "Install pinned age",
    "Install Chromium for the browser tests",
  ])("conta como infraestrutura a falha em %s", (step) => {
    expect(infrastructureFailures([validate(step)])).toEqual([`Validate: ${step}`]);
  });

  it("nunca repete falha de teste, lint, tipos ou build, nem a classificação da mudança", () => {
    expect(infrastructureFailures([validate("Build, check and test")])).toBeNull();
    expect(infrastructureFailures([validate("Classify the change")])).toBeNull();
    // O resumo roda por always() e também reprova depois da falha do grafo.
    const graph = validate("Build, check and test");
    graph.steps.find((step) => step.name === "Summarize suites and pending coverage")!.conclusion =
      "failure";
    expect(infrastructureFailures([graph])).toBeNull();
  });

  it("decide pelo primeiro passo reprovado, mesmo fora de ordem na resposta", () => {
    const job = validate("Install Chromium for the browser tests", {
      "Summarize suites and pending coverage": "failure",
    });
    job.steps.reverse();
    expect(infrastructureFailures([job])).toEqual([
      "Validate: Install Chromium for the browser tests",
    ]);
  });

  it("reenvia o job sem passo reprovado só com a annotation de runner perdido", () => {
    const lost = interrupted();
    for (const message of [
      "The hosted runner: GitHub Actions 12 lost communication with the server.",
      "The runner has received a shutdown signal.",
    ])
      expect(infrastructureFailures([lost], { 1: [message] })).toEqual([
        "Validate: runner perdido",
      ]);
  });

  it("não reenvia o job que estourou o prazo, nem um sem causa conhecida", () => {
    // Um teste travado leva o job aos 20 minutos e também termina sem passo reprovado.
    const timeout = "The job has exceeded the maximum execution time of 20m0s";
    expect(infrastructureFailures([interrupted()], { 1: [timeout] })).toBeNull();
    expect(
      infrastructureFailures([interrupted()], {
        1: [timeout, "The runner has received a shutdown signal."],
      }),
    ).toBeNull();
    expect(infrastructureFailures([interrupted()], { 1: [] })).toBeNull();
    expect(infrastructureFailures([interrupted()])).toBeNull();
  });

  it("não reenvia quando não há job reprovado ou quando um deles falhou pela mudança", () => {
    expect(infrastructureFailures([validate()])).toBeNull();
    expect(infrastructureFailures([{ ...validate(), conclusion: "cancelled" }])).toBeNull();
    expect(
      infrastructureFailures([
        validate("Install pinned age"),
        { ...validate("Build, check and test"), name: "Other" },
      ]),
    ).toBeNull();
  });
});

type Run = {
  id: number;
  path: string;
  run_attempt: number;
  status: string;
  conclusion: string | null;
  event: string;
  head_branch: string;
  head_repository: { full_name: string };
  workflow_id: number;
};

/** Um run do CI na API do GitHub, com o run mais novo da mesma branch e evento. */
function fakeRepository(run: Run, jobs: Job[], newest = run.id, annotations: string[] = []) {
  const calls: string[] = [];
  const queries: URLSearchParams[] = [];
  const request = async (input: string, init?: GithubRequestInit) => {
    const url = new URL(input);
    const path = url.pathname.replace(/^\/repos\/dono\/repo/, "");
    calls.push(`${init?.method ?? "GET"} ${path}`);
    if (path === `/actions/runs/${run.id}`) return Response.json(run);
    if (path === `/actions/workflows/${run.workflow_id}/runs`) {
      queries.push(url.searchParams);
      // Runs mais novos de um fork com a mesma branch e de outra branch não substituem este.
      return Response.json({
        workflow_runs: [
          { id: 99, head_branch: run.head_branch, head_repository: { full_name: "outro/fork" } },
          { id: 98, head_branch: "outra", head_repository: run.head_repository },
          ...(newest
            ? [{ id: newest, head_branch: run.head_branch, head_repository: run.head_repository }]
            : []),
        ],
      });
    }
    if (path === `/actions/runs/${run.id}/attempts/1/jobs`) return Response.json({ jobs });
    if (/^\/check-runs\/(1|555)\/annotations$/.test(path))
      return Response.json(annotations.map((message) => ({ message })));
    if (init?.method === "POST" && path === `/actions/runs/${run.id}/rerun-failed-jobs`)
      return new Response(null, { status: 201 });
    return new Response(null, { status: 404 });
  };
  const client = githubClient({ token: "t", repository: "dono/repo", request });
  return { client, calls, queries };
}

const failed: Run = {
  id: 77,
  path: ".github/workflows/ci.yml@refs/pull/12/merge",
  run_attempt: 1,
  status: "completed",
  conclusion: "failure",
  event: "pull_request",
  head_branch: "feature/x&y",
  head_repository: { full_name: "dono/repo" },
  workflow_id: 5,
};
const quiet = () => {};

describe("retryInfrastructureFailure", () => {
  it("reenvia uma vez os jobs reprovados de um run que perdeu o download do Chromium", async () => {
    const repo = fakeRepository(failed, [validate("Install Chromium for the browser tests")]);
    const result = await retryInfrastructureFailure({
      client: repo.client,
      runId: 77,
      log: quiet,
    });
    expect(result.retried).toBe(true);
    expect(repo.calls).toContain("POST /actions/runs/77/rerun-failed-jobs");
    expect(Object.fromEntries(repo.queries[0]!)).toEqual({
      branch: "feature/x&y",
      event: "pull_request",
      per_page: "100",
    });
  });

  it("lê as annotations do job sem passo reprovado e reenvia o runner perdido", async () => {
    const job = {
      ...interrupted(),
      check_run_url: "https://api.github.com/repos/dono/repo/check-runs/555",
    };
    const repo = fakeRepository(failed, [job], 77, ["The runner has received a shutdown signal."]);
    const result = await retryInfrastructureFailure({ client: repo.client, runId: 77, log: quiet });
    expect(result.retried).toBe(true);
    expect(repo.calls).toContain("GET /check-runs/555/annotations");
  });

  it("só lê na simulação", async () => {
    const repo = fakeRepository(failed, [validate("Install pinned age")]);
    const lines: string[] = [];
    const result = await retryInfrastructureFailure({
      client: repo.client,
      runId: 77,
      dryRun: true,
      log: (line) => lines.push(line),
    });
    expect(result.retried).toBe(false);
    expect(lines.join("\n")).toContain("[simulação]: Validate: Install pinned age");
    expect(repo.calls.every((call) => call.startsWith("GET "))).toBe(true);
  });

  it.each([
    ["falha de teste", failed, [validate("Build, check and test")], 77],
    ["segunda tentativa", { ...failed, run_attempt: 2 }, [validate("Install pinned age")], 77],
    ["run substituído por push novo", failed, [validate("Install pinned age")], 78],
    ["job que estourou o prazo", failed, [interrupted()], 77],
    // Nenhum run da mesma origem na janela: não dá para saber se há um mais novo.
    ["run fora da janela", failed, [validate("Install pinned age")], 0],
    ["outro workflow", { ...failed, path: ".github/workflows/x.yml" }, [], 77],
    ["run cancelado", { ...failed, conclusion: "cancelled" }, [], 77],
  ] as const)("não reenvia: %s", async (_case, run, jobs, newest) => {
    const repo = fakeRepository(run, [...jobs], newest);
    const result = await retryInfrastructureFailure({
      client: repo.client,
      runId: 77,
      log: quiet,
    });
    expect(result.retried).toBe(false);
    expect(repo.calls.some((call) => call.startsWith("POST "))).toBe(false);
  });

  it("recusa RUN_ID ausente antes de chamar a API", async () => {
    const repo = fakeRepository(failed, []);
    await expect(
      retryInfrastructureFailure({ client: repo.client, runId: Number(""), log: quiet }),
    ).rejects.toThrow("RUN_ID inválido");
    expect(repo.calls).toEqual([]);
  });

  it("os passos de infraestrutura existem em ci.yml com os nomes que a API mostra", () => {
    type CiStep = { name?: string; uses?: string };
    const ci = parse(readFileSync(new URL(".github/workflows/ci.yml", repoUrl), "utf8")) as {
      jobs: { validate: { steps: CiStep[] } };
    };
    const names = ci.jobs.validate.steps.map((step) => step.name ?? `Run ${step.uses}`);
    for (const name of SETUP.filter((name) => name !== "Set up job"))
      expect(names, name).toContain(name);
  });

  it("o workflow roda depois do CI, só pede rerun e não lê código nem segredo do run", () => {
    type Step = { uses?: string; run?: string; with?: Record<string, string | boolean> };
    const text = readFileSync(new URL(".github/workflows/ci-retry.yml", repoUrl), "utf8");
    const workflow = parse(text) as {
      on: { workflow_run: { workflows: string[]; types: string[] } };
      permissions: Record<string, string>;
      jobs: Record<string, { if: string; permissions: Record<string, string>; steps: Step[] }>;
    };
    expect(workflow.on).toEqual({ workflow_run: { workflows: ["CI"], types: ["completed"] } });
    expect(workflow.permissions).toEqual({ contents: "read" });
    const job = workflow.jobs.retry!;
    expect(job.if).toContain("run_attempt == 1");
    expect(job.if).toContain("conclusion == 'failure'");
    expect(job.permissions).toEqual({ actions: "write", checks: "read", contents: "read" });
    expect(text).not.toMatch(/secrets\.|head_sha|head_branch/);
    const checkout = job.steps.find((step) => step.uses?.startsWith("actions/checkout@"))!;
    expect(checkout.uses).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
    expect(checkout.with?.ref).toBeUndefined();
    expect(checkout.with?.["persist-credentials"]).toBe(false);
    for (const path of String(checkout.with?.["sparse-checkout"]).trim().split("\n"))
      expect(existsSync(new URL(path, repoUrl)), path).toBe(true);
    expect(job.steps.map((step) => step.run).filter(Boolean)).toEqual([
      "node scripts/triage/ci-retry.mjs",
    ]);
  });
});
