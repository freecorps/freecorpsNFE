import { describe, expect, it } from "vite-plus/test";
import { STATUS_PATH, serveStatus, type EdgeCache } from "./status-feed";
import type { GithubIssue, ServiceStatus } from "./src/status/service-status";

const now = Date.parse("2026-12-18T12:00:00Z");
const day = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const env = {
  UPTIME_REPOSITORY: "dono/repo",
  UPTIME_DISPATCH_TOKEN: "token-de-teste",
  BACKEND_SITE_URL: "https://backend.example.invalid",
};
const noData = { "sefin-nacional": "sem-dados", "nfe-distribuicao": "sem-dados" };

function issue(number: number, fields: Partial<GithubIssue>): GithubIssue {
  return {
    number,
    title: "Alerta: site fora do ar",
    body: "",
    html_url: `https://github.com/dono/repo/issues/${number}`,
    created_at: iso(now - day),
    closed_at: null,
    ...fields,
  };
}

/**
 * GitHub: as issues por label e o último run verde; `down` derruba tudo. O backend responde
 * `authorities` em `/status/authorities`, ou 503 com `"down"`.
 */
function github({
  alerts = [] as GithubIssue[],
  manual = [] as GithubIssue[],
  lastRun = iso(now - 60_000) as string | null,
  down = false,
  authorities = noData as unknown,
} = {}) {
  const calls: { url: URL; headers: Headers }[] = [];
  const backend: URL[] = [];
  const request = (async (input: string, init: RequestInit) => {
    // Como o workerd sem a flag fetch_redirect_error: a produção recusava toda leitura assim.
    if (init.redirect === "error") throw new TypeError("Invalid redirect value.");
    const url = new URL(input);
    if (url.host === "backend.example.invalid") {
      backend.push(url);
      if (authorities === "down") return new Response("upstream", { status: 503 });
      return Response.json({ authorities });
    }
    calls.push({ url, headers: new Headers(init.headers) });
    if (down)
      return Response.json({ message: "API rate limit exceeded token-de-teste" }, { status: 403 });
    if (url.pathname === "/repos/dono/repo/issues")
      return Response.json(url.searchParams.get("labels") === "uptime-alert" ? alerts : manual);
    if (url.pathname === "/repos/dono/repo/actions/workflows/uptime-monitor.yml/runs")
      return Response.json({ workflow_runs: lastRun ? [{ updated_at: lastRun }] : [] });
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
  return { calls, backend, request };
}

function memoryCache() {
  const stored = new Map<string, Response>();
  const cache: EdgeCache = {
    match: async (request) => stored.get(request.url)?.clone(),
    put: async (request, response) => {
      stored.set(request.url, response);
    },
  };
  return { cache, stored };
}

async function get(
  site: ReturnType<typeof github>,
  cache = memoryCache().cache,
  path = STATUS_PATH,
  method = "GET",
) {
  const pending: Promise<unknown>[] = [];
  const response = await serveStatus(
    new Request(`https://console.example.invalid${path}`, { method }),
    env,
    {
      cache,
      request: site.request,
      now: () => now,
      waitUntil: (promise) => pending.push(promise),
    },
  );
  await Promise.all(pending);
  return response;
}

describe("/status.json do Worker", () => {
  it("lê os alertas do monitor, os incidentes manuais e o último run verde, sem os de fora da janela", async () => {
    const site = github({
      alerts: [
        issue(10, {
          created_at: iso(now - 2 * day),
          closed_at: iso(now - 2 * day + 15 * 60_000),
          body: "| API | HTTP 503 |\n<!-- componentes-fora: api,auth -->",
        }),
        issue(9, { created_at: iso(now - 100 * day), closed_at: iso(now - 95 * day) }),
        issue(11, { created_at: iso(now - 5 * 60_000), body: null }),
        issue(12, { pull_request: {} }),
      ],
      manual: [
        issue(8, {
          title: "Lentidão na Sefin Nacional",
          created_at: iso(now - 30 * day),
          closed_at: iso(now - 29 * day),
        }),
      ],
    });
    const response = await get(site);
    expect(response.status).toBe(200);
    const status = (await response.json()) as ServiceStatus;
    expect(status.checkedAt).toBe(iso(now - 60_000));
    expect(status.incidents.map((incident) => incident.number)).toEqual([11, 10, 8]);
    expect(status.incidents[0]).toMatchObject({
      kind: "monitor",
      components: [],
      resolvedAt: null,
      title: null,
    });
    expect(status.incidents[1]).toMatchObject({ components: ["api", "auth"] });
    expect(status.incidents[2]).toMatchObject({
      kind: "manual",
      title: "Lentidão na Sefin Nacional",
    });
    // As duas labels e o run, com o token e o limite da janela de 90 dias.
    expect(site.calls).toHaveLength(3);
    for (const call of site.calls)
      expect(call.headers.get("authorization")).toBe("Bearer token-de-teste");
    expect(site.calls[0]!.url.searchParams.get("since")).toBe(iso(now - 90 * day));
    // O incidente manual pode ficar aberto e parado mais que a janela: vai sem `since`.
    expect(site.calls[1]!.url.searchParams.get("labels")).toBe("status-incident");
    expect(site.calls[1]!.url.searchParams.has("since")).toBe(false);
    expect(site.calls[2]!.url.searchParams.get("status")).toBe("success");
    expect(site.calls[2]!.url.searchParams.get("branch")).toBe("main");
    // Os autorizadores vêm do backend, sem o token do GitHub.
    expect(status.authorities).toEqual(noData);
    expect(site.backend.map((url) => url.pathname)).toEqual(["/status/authorities"]);
  });

  it("mostra o estado de cada autorizador e trata resposta estranha ou backend fora como ilegível", async () => {
    const read = async (authorities: unknown) =>
      ((await (await get(github({ authorities }))).json()) as ServiceStatus).authorities;
    const live = { "sefin-nacional": "instavel", "nfe-distribuicao": "operando" };
    expect(await read(live)).toEqual(live);
    expect(await read("down")).toBeNull();
    // Estado ou id desconhecido, ou campo faltando: nada do backend chega à página como texto.
    expect(await read({ ...live, "nfe-distribuicao": "<b>fora</b>" })).toBeNull();
    expect(await read({ "sefin-nacional": "operando" })).toBeNull();
    expect(await read(null)).toBeNull();
    // Um campo a mais não passa adiante.
    expect(await read({ ...live, extra: "operando" })).toEqual(live);
  });

  it("backend fora não derruba a página: o resto continua vindo do GitHub", async () => {
    const response = await get(github({ authorities: "down" }));
    expect(response.status).toBe(200);
    const status = (await response.json()) as ServiceStatus;
    expect(status.authorities).toBeNull();
    expect(status.checkedAt).toBe(iso(now - 60_000));
  });

  it("guarda a resposta no cache da borda: a segunda leitura, com outra query, não chega ao GitHub", async () => {
    const site = github();
    const { cache, stored } = memoryCache();
    expect((await get(site, cache)).status).toBe(200);
    const again = await get(site, cache, `${STATUS_PATH}?x=1`);
    expect(again.status).toBe(200);
    // A borda guarda 5 minutos; o navegador não guarda, para não somar mais idade à verificação.
    expect(again.headers.get("cache-control")).toBe("no-store");
    expect(
      stored.get(`https://console.example.invalid${STATUS_PATH}`)!.headers.get("cache-control"),
    ).toBe("public, max-age=300");
    expect(site.calls).toHaveLength(3);
    // O backend também só recebe uma leitura por cópia da borda.
    expect(site.backend).toHaveLength(1);
  });

  it("GitHub fora responde 503 sem o corpo do GitHub, por pouco tempo", async () => {
    const response = await get(github({ down: true }));
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const text = await response.text();
    expect(text).toBe(JSON.stringify({ code: "STATUS_UNAVAILABLE" }));
  });

  it("instalação sem o monitor não publica status e não chama o GitHub", async () => {
    const site = github();
    const response = await serveStatus(
      new Request(`https://console.example.invalid${STATUS_PATH}`),
      {},
      {
        cache: memoryCache().cache,
        request: site.request,
      },
    );
    expect(response.status).toBe(404);
    expect(site.calls).toHaveLength(0);
    expect(site.backend).toHaveLength(0);
  });

  it("só aceita leitura", async () => {
    const response = await get(github(), undefined, STATUS_PATH, "POST");
    expect(response.status).toBe(405);
  });
});
