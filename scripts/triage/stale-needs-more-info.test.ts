import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { parse } from "yaml";
import { githubClient, type GithubRequestInit } from "../lib/github-api.mjs";
import { repoUrl } from "../lib/repo-root.mjs";
import {
  CLOSING_COMMENT,
  closeStaleIssues,
  staleDecision,
  WAITING_LABEL,
} from "./stale-needs-more-info.mjs";

const now = new Date("2026-12-06T09:17:00Z");
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();

type Issue = {
  number: number;
  author: string;
  labels: string[];
  state: "open" | "closed";
  pullRequest?: boolean;
  events: { event: string; label?: { name: string }; created_at: string }[];
  comments: { user: { login: string } | null; created_at: string; body: string }[];
};

/**
 * Issues na API do GitHub. As listagens vêm uma por página, com `Link`, para
 * que o cliente precise seguir a paginação; como no GitHub, a próxima página
 * aponta para /repositories/<id>/, não para /repos/<dono>/<nome>/.
 */
function fakeRepository(issues: Issue[], fail: Record<string, number> = {}) {
  const calls: string[] = [];
  const page = (items: unknown[], url: URL, path: string) => {
    const at = Number(url.searchParams.get("page") ?? "1");
    const next = new URL(`https://api.github.com/repositories/42${path}${url.search}`);
    next.searchParams.set("page", String(at + 1));
    return Response.json(items.slice(at - 1, at), {
      headers: at < items.length ? { link: `<${next}>; rel="next"` } : {},
    });
  };
  const request = async (input: string, init?: GithubRequestInit) => {
    const url = new URL(input);
    const path = url.pathname.replace(/^\/(repos\/dono\/repo|repositories\/42)/, "");
    const method = init?.method ?? "GET";
    calls.push(`${method} ${path}`);
    if (fail[`${method} ${path}`]) return new Response(null, { status: fail[`${method} ${path}`] });
    if (method === "GET" && path === "/issues")
      return page(
        issues
          .filter(
            (issue) =>
              issue.state === url.searchParams.get("state") &&
              issue.labels.includes(url.searchParams.get("labels") ?? ""),
          )
          .map((issue) => ({
            number: issue.number,
            user: { login: issue.author },
            ...(issue.pullRequest ? { pull_request: {} } : {}),
          })),
        url,
        path,
      );
    const [, number, rest] = /^\/issues\/(\d+)(.*)$/.exec(path) ?? [];
    const issue = issues.find((candidate) => candidate.number === Number(number));
    if (!issue) return new Response(null, { status: 404 });
    if (method === "GET" && rest === "/events") return page(issue.events, url, path);
    if (method === "GET" && rest === "/comments") return page(issue.comments, url, path);
    if (method === "POST" && rest === "/comments") {
      const { body } = JSON.parse(init?.body ?? "") as { body: string };
      issue.comments.push({
        user: { login: "github-actions[bot]" },
        created_at: now.toISOString(),
        body,
      });
      return Response.json({});
    }
    if (method === "PATCH" && rest === "") {
      issue.state = (JSON.parse(init?.body ?? "") as { state: "closed" }).state;
      return Response.json({});
    }
    if (method === "DELETE" && rest === `/labels/${WAITING_LABEL}`) {
      issue.labels = issue.labels.filter((label) => label !== WAITING_LABEL);
      return Response.json([]);
    }
    return new Response(null, { status: 500 });
  };
  const client = githubClient({ token: "t", repository: "dono/repo", request });
  return {
    calls,
    run: (dryRun = false) => closeStaleIssues({ client, now, dryRun, log: () => {} }),
  };
}

const labeled = (days: number) => ({
  event: "labeled",
  label: { name: WAITING_LABEL },
  created_at: daysAgo(days),
});
const comment = (login: string, days: number, body = "mais detalhes") => ({
  user: { login },
  created_at: daysAgo(days),
  body,
});

function issue(number: number, fields: Partial<Issue> = {}): Issue {
  return {
    number,
    author: "autora",
    labels: [WAITING_LABEL],
    state: "open",
    events: [labeled(15)],
    comments: [],
    ...fields,
  };
}

describe("issues sem resposta do autor", () => {
  it("conta o prazo da última aplicação da label e só a resposta do autor depois dela", () => {
    const decide = (labeledAt: string[], comments: { author: string; createdAt: string }[]) =>
      staleDecision({ author: "autora", labeledAt, comments, now }).close;
    expect(decide([daysAgo(14)], [])).toBe(true);
    expect(decide([daysAgo(13.9)], [])).toBe(false);
    // Reaplicada há 3 dias: o prazo recomeça.
    expect(decide([daysAgo(30), daysAgo(3)], [])).toBe(false);
    // Resposta do autor antes da label não conta; a de outra pessoa depois dela, também não.
    expect(decide([daysAgo(20)], [{ author: "autora", createdAt: daysAgo(21) }])).toBe(true);
    expect(decide([daysAgo(20)], [{ author: "mantenedor", createdAt: daysAgo(2) }])).toBe(true);
    expect(decide([daysAgo(20)], [{ author: "autora", createdAt: daysAgo(2) }])).toBe(false);
    expect(decide([], [])).toBe(false);
  });

  it("fecha a issue sem resposta, comenta como voltar e mantém a que o autor respondeu", async () => {
    const silent = issue(1, { comments: [comment("mantenedor", 15, "Qual versão do SDK?")] });
    const answered = issue(2, { comments: [comment("autora", 4)] });
    const recent = issue(3, { events: [labeled(5)] });
    const other = issue(4, { labels: ["bug"], events: [] });
    const pull = issue(5, { pullRequest: true });
    const repo = fakeRepository([silent, answered, recent, other, pull]);

    expect(await repo.run()).toEqual([1]);
    expect(silent.state).toBe("closed");
    expect(silent.labels).toEqual([]);
    expect(silent.comments.at(-1)?.body).toBe(CLOSING_COMMENT);
    for (const open of [answered, recent, pull]) {
      expect(open.state).toBe("open");
      expect(open.labels).toEqual([WAITING_LABEL]);
    }
    expect(answered.comments).toHaveLength(1);
    // A PR com a label não tem eventos nem comentários lidos.
    expect(repo.calls.filter((call) => call.includes("/issues/5"))).toEqual([]);
  });

  it("a simulação só lê", async () => {
    const silent = issue(1);
    const repo = fakeRepository([silent]);
    expect(await repo.run(true)).toEqual([1]);
    expect(silent.state).toBe("open");
    expect(repo.calls.every((call) => call.startsWith("GET "))).toBe(true);
  });

  it("repetir depois de uma falha ao fechar não repete o comentário", async () => {
    const silent = issue(1);
    const failing = fakeRepository([silent], { "PATCH /issues/1": 502 });
    await expect(failing.run()).rejects.toThrow("respondeu 502 a PATCH /issues/1");
    expect(silent.state).toBe("open");

    await fakeRepository([silent]).run();
    expect(silent.state).toBe("closed");
    expect(silent.comments.filter((item) => item.body === CLOSING_COMMENT)).toHaveLength(1);
  });

  it("o cliente não manda o token para uma próxima página fora da API", async () => {
    const seen: string[] = [];
    const client = githubClient({
      token: "t",
      repository: "dono/repo",
      request: async (url) => {
        seen.push(url);
        return Response.json([], {
          headers: { link: '<https://example.com/issues?page=2>; rel="next"' },
        });
      },
    });
    await expect(client.list("/issues")).rejects.toThrow("fora da API do GitHub");
    expect(seen).toEqual(["https://api.github.com/repos/dono/repo/issues"]);
  });

  it("o workflow roda na main, só com escrita em issues e sem segredo", () => {
    type Step = { uses?: string; run?: string; with?: Record<string, string | boolean> };
    const url = new URL(".github/workflows/stale-needs-more-info.yml", repoUrl);
    const text = readFileSync(url, "utf8");
    const workflow = parse(text) as {
      on: Record<string, unknown>;
      permissions: Record<string, string>;
      jobs: Record<string, { permissions: Record<string, string>; steps: Step[] }>;
    };
    expect(Object.keys(workflow.on).sort()).toEqual(["schedule", "workflow_dispatch"]);
    expect(workflow.permissions).toEqual({ contents: "read" });
    const { steps, permissions } = workflow.jobs.close!;
    expect(permissions).toEqual({ contents: "read", issues: "write" });
    expect(text).not.toMatch(/secrets\./);
    const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"))!;
    expect(checkout.uses).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
    expect(checkout.with?.["persist-credentials"]).toBe(false);
    for (const path of String(checkout.with?.["sparse-checkout"]).trim().split("\n"))
      expect(existsSync(new URL(path, repoUrl)), path).toBe(true);
    expect(steps.map((step) => step.run).filter(Boolean)).toEqual([
      "node scripts/triage/stale-needs-more-info.mjs",
    ]);
  });
});
