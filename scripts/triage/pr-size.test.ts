import { describe, expect, it } from "vite-plus/test";
import { githubClient, type GithubRequestInit } from "../lib/github-api.mjs";
import { labelPullRequest, sizeLabel } from "./pr-size.mjs";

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
});
