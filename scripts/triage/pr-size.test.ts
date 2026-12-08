import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { parse } from "yaml";
import { githubClient, type GithubRequestInit } from "../lib/github-api.mjs";
import { repoUrl } from "../lib/repo-root.mjs";
import { labelPullRequest, sizeLabel, sizePlan } from "./pr-size.mjs";

/** Uma PR na API do GitHub, com as labels que as chamadas de escrita alteram. */
function fakePullRequest(lines: { additions: number; deletions: number }, labels: string[]) {
  const state = { labels: [...labels], calls: [] as string[] };
  const request = async (url: string, init?: GithubRequestInit) => {
    const path = url.replace("https://api.github.com/repos/dono/repo", "");
    const method = init?.method ?? "GET";
    state.calls.push(`${method} ${path}`);
    if (method === "GET" && path === "/pulls/7")
      return Response.json({ ...lines, labels: state.labels.map((name) => ({ name })) });
    if (method === "POST" && path === "/issues/7/labels") {
      state.labels.push(...(JSON.parse(init?.body ?? "") as { labels: string[] }).labels);
      return Response.json([]);
    }
    const removed = /^\/issues\/7\/labels\/(.+)$/.exec(path)?.[1];
    if (method === "DELETE" && removed) {
      const name = decodeURIComponent(removed);
      if (!state.labels.includes(name)) return new Response(null, { status: 404 });
      state.labels = state.labels.filter((label) => label !== name);
      return Response.json([]);
    }
    return new Response(null, { status: 500 });
  };
  const client = githubClient({ token: "t", repository: "dono/repo", request });
  return {
    state,
    run: (dryRun = false) => labelPullRequest({ client, number: 7, dryRun, log: () => {} }),
  };
}

describe("label de tamanho da PR", () => {
  it("põe cada contagem de linhas na faixa dela", () => {
    expect(
      [0, 9, 10, 99, 100, 499, 500, 999, 1000, 18120].map((lines) => sizeLabel(lines)),
    ).toEqual([
      "size/XS",
      "size/XS",
      "size/S",
      "size/S",
      "size/M",
      "size/M",
      "size/L",
      "size/L",
      "size/XL",
      "size/XL",
    ]);
    expect(() => sizeLabel(-1)).toThrow();
    expect(() => sizeLabel(Number.NaN)).toThrow();
  });

  it("mantém as outras labels e troca só as de tamanho", () => {
    expect(sizePlan(["bug", "size/XS", "size/XL"], "size/M")).toEqual({
      add: "size/M",
      remove: ["size/XS", "size/XL"],
    });
    expect(sizePlan(["size/M", "size/Medium"], "size/M")).toEqual({ add: null, remove: [] });
  });

  it("rotula a PR nova e troca a label quando o diff cresce de faixa", async () => {
    const pr = fakePullRequest({ additions: 30, deletions: 12 }, ["enhancement"]);
    await pr.run();
    expect(pr.state.labels).toEqual(["enhancement", "size/S"]);

    // Um push leva a PR de 42 para 620 linhas.
    const grown = fakePullRequest({ additions: 600, deletions: 20 }, pr.state.labels);
    await grown.run();
    expect(grown.state.labels).toEqual(["enhancement", "size/L"]);
  });

  it("não escreve quando a label já é a certa, nem na simulação", async () => {
    const labeled = fakePullRequest({ additions: 3, deletions: 1 }, ["size/XS"]);
    await labeled.run();
    expect(labeled.state.calls).toEqual(["GET /pulls/7"]);

    const dry = fakePullRequest({ additions: 3, deletions: 1 }, ["size/XL"]);
    expect(await dry.run(true)).toEqual({ add: "size/XS", remove: ["size/XL"] });
    expect(dry.state.labels).toEqual(["size/XL"]);
    expect(dry.state.calls).toEqual(["GET /pulls/7"]);
  });

  it("aceita a label que outra execução removeu entre a leitura e a escrita", async () => {
    // A leitura ainda vê size/M; quando o DELETE chega, a API responde 404.
    const client = githubClient({
      token: "t",
      repository: "dono/repo",
      request: async (_url, init) =>
        init?.method === "DELETE"
          ? new Response(null, { status: 404 })
          : Response.json(
              init?.method === "POST"
                ? []
                : { additions: 3, deletions: 1, labels: [{ name: "size/M" }] },
            ),
    });
    await expect(labelPullRequest({ client, number: 7, log: () => {} })).resolves.toEqual({
      add: "size/XS",
      remove: ["size/M"],
    });
  });

  it("para na primeira resposta de erro da API", async () => {
    const client = githubClient({
      token: "t",
      repository: "dono/repo",
      request: async () => new Response(null, { status: 403 }),
    });
    await expect(labelPullRequest({ client, number: 7, log: () => {} })).rejects.toThrow(
      "A API do GitHub respondeu 403 a GET /pulls/7",
    );
  });

  it("o workflow roda o script da base, sem código da PR nem segredo", () => {
    type Step = { uses?: string; run?: string; with?: Record<string, string | boolean> };
    const url = new URL(".github/workflows/pr-size.yml", repoUrl);
    const text = readFileSync(url, "utf8");
    const workflow = parse(text) as {
      on: Record<string, unknown>;
      permissions: Record<string, string>;
      concurrency: { group: string; "cancel-in-progress": boolean };
      jobs: Record<string, { if: string; permissions: Record<string, string>; steps: Step[] }>;
    };
    expect(Object.keys(workflow.on)).toEqual(["pull_request_target"]);
    expect(workflow.permissions).toEqual({ contents: "read" });
    const { steps, permissions, ...job } = workflow.jobs.size!;
    expect(permissions).toEqual({ contents: "read", "pull-requests": "write" });
    // A execução entra no grupo de concorrência antes de o `if:` do job ser lido: a que ele pula
    // (edição sem troca de base, PR fechada) fica num grupo só dela e não cancela a do push (#384).
    expect(job.if).toBe(
      "github.event.pull_request.state == 'open' && (github.event.action != 'edited' || github.event.changes.base != null)",
    );
    expect(workflow.concurrency).toEqual({
      group: `\${{ (${job.if}) && format('pr-size-{0}', github.event.pull_request.number) || format('pr-size-skip-{0}', github.run_id) }}`,
      "cancel-in-progress": true,
    });
    expect(text).not.toMatch(/secrets\./);
    const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"))!;
    expect(checkout.uses).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
    expect(checkout.with?.ref).toBe("${{ github.event.pull_request.base.sha }}");
    expect(checkout.with?.["persist-credentials"]).toBe(false);
    for (const path of String(checkout.with?.["sparse-checkout"]).trim().split("\n"))
      expect(existsSync(new URL(path, repoUrl)), path).toBe(true);
    for (const step of steps) if (step.run) expect(step.run).not.toContain("${{");
    expect(steps.map((step) => step.run).filter(Boolean)).toEqual([
      "node scripts/triage/pr-size.mjs",
    ]);
  });
});
