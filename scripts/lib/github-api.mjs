// Cliente mínimo da API REST do GitHub para os scripts de triagem
// (scripts/triage/). O `request` é o `fetch` injetável, para que os testes
// confiram as chamadas sem rede.

const API = "https://api.github.com";
const NAME = /^[\w.-]+\/[\w.-]+$/;

/**
 * @typedef {{ method: string; headers: Record<string, string>; body?: string; redirect: "error"; signal: AbortSignal }} GithubRequestInit
 * @param {{
 *   token: string;
 *   repository: string;
 *   request?: (url: string, init: GithubRequestInit) => Promise<Response>;
 * }} options
 */
export function githubClient({ token, repository, request = fetch }) {
  if (!token?.trim()) throw new Error("Defina GITHUB_TOKEN para ler e escrever no GitHub");
  if (!NAME.test(repository ?? "")) throw new Error(`Repositório inválido: ${repository}`);
  const base = `${API}/repos/${repository}`;

  /** @param {string} method @param {string} url @param {unknown} [body] */
  function call(method, url, body) {
    return request(url.startsWith(API) ? url : `${base}${url}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": "2022-11-28",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
  }

  /** @param {string} method @param {string} path @param {Response} response */
  function failure(method, path, response) {
    return new Error(`A API do GitHub respondeu ${response.status} a ${method} ${path}`);
  }

  return {
    /** @param {string} path */
    async get(path) {
      const response = await call("GET", path);
      if (!response.ok) throw failure("GET", path, response);
      return response.json();
    },
    /**
     * Todas as páginas de uma listagem, seguindo o `Link: rel="next"`.
     * @param {string} path
     */
    async list(path) {
      const items = [];
      /** @type {string | undefined} */
      let next = path;
      while (next) {
        const response = await call("GET", next);
        if (!response.ok) throw failure("GET", path, response);
        items.push(...(await response.json()));
        next = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get("link") ?? "")?.[1];
        // O GitHub aponta a próxima página por /repositories/<id>/; o token só
        // segue para o host da API.
        if (next && !next.startsWith(`${API}/`))
          throw new Error(`Próxima página fora da API do GitHub: ${next}`);
      }
      return items;
    },
    /** @param {string} path @param {unknown} body */
    async post(path, body) {
      const response = await call("POST", path, body);
      if (!response.ok) throw failure("POST", path, response);
      // Algumas ações (reexecutar um run) respondem 201 sem corpo.
      const text = await response.text();
      return text ? JSON.parse(text) : null;
    },
    /** @param {string} path @param {unknown} body */
    async patch(path, body) {
      const response = await call("PATCH", path, body);
      if (!response.ok) throw failure("PATCH", path, response);
      return response.json();
    },
    /**
     * Remove um recurso; 404 é aceito, porque outra execução ou uma pessoa
     * pode tê-lo removido antes.
     * @param {string} path
     */
    async remove(path) {
      const response = await call("DELETE", path);
      if (!response.ok && response.status !== 404) throw failure("DELETE", path, response);
    },
  };
}
