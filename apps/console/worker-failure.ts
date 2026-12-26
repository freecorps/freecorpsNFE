import { unavailable } from "./api-proxy";
import { acceptsHtml } from "./page-request.mjs";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "./src/lib/support";

/**
 * What an exception of the Worker itself answers (#1266): on the REST address the API's error
 * body, to a browser that navigates a page in Portuguese, to the rest of the console's calls a
 * short JSON. None of them carries the exception: the caller gets a reference, and the log line has
 * it with the part that failed and the error's name. The Worker stores no logs, so the line is
 * only seen live; later, the time and the part match the report the operator received (#665).
 */
export function answerFailure(request: Request, error: unknown, part: string) {
  const response =
    part === "api" ? unavailable("exception") : navigates(request) ? page(request) : json();
  console.error(
    JSON.stringify({
      type: "worker_exception",
      part,
      kind: error instanceof Error ? error.name : "Error",
      requestId: response.headers.get("X-Request-Id"),
    }),
  );
  return response;
}

// Stricter than `isPageRequest`: a browser names text/html, while a `fetch` of the console sends
// */* and reads JSON. The address does not matter: a confirmation link of /api/auth/ is a page too.
function navigates(request: Request) {
  const accept = request.headers.get("Accept");
  return (
    ["GET", "HEAD"].includes(request.method) &&
    acceptsHtml(accept) &&
    /\btext\/html\b/i.test(accept ?? "")
  );
}

const json = () =>
  Response.json(
    { code: "WORKER_ERROR" },
    {
      status: 500,
      headers: { "Cache-Control": "no-store", "X-Request-Id": crypto.randomUUID() },
    },
  );

/**
 * Self-contained: no script, font, image or stylesheet, since the asset layer may be what failed.
 * The theme follows the system, because the choice saved in the browser needs a script to read.
 * The colors are those of `src/ui/tokens.css`, light and dark.
 */
function page(request: Request) {
  const requestId = crypto.randomUUID();
  const nonce = crypto.randomUUID();
  const html = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Página indisponível · Freecorps Fiscal</title>
<style nonce="${nonce}">
:root{color-scheme:light dark;--bg:#f7f8f4;--text:#203b32;--muted:#53675b;--primary:#244f3e;--on:#fff;--link:#244f3e;--focus:#397a62}
@media (prefers-color-scheme:dark){:root{--bg:#09100d;--text:#e6eee8;--muted:#98aa9f;--primary:#d4f36e;--on:#0b130f;--link:#d2e98c;--focus:#d4f36e}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px 16px;background:var(--bg);color:var(--text);font:1rem/1.5 "Geist",ui-sans-serif,system-ui,-apple-system,"Segoe UI",Arial,sans-serif}
main{width:100%;max-width:30rem}
.brand,.ref{color:var(--muted);font-size:.875rem}
.brand,h1,p{margin:0 0 16px}
h1{font-size:1.75rem;line-height:1.25;font-weight:600}
.retry{display:inline-flex;align-items:center;min-height:44px;padding:0 20px;margin:8px 0 24px;border-radius:12px;background:var(--primary);color:var(--on);font-weight:500;text-decoration:none}
.mail{color:var(--link)}
a:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
code{font-family:ui-monospace,Menlo,Consolas,monospace;overflow-wrap:anywhere}
</style>
</head>
<body>
<main>
<p class="brand">Freecorps Fiscal</p>
<h1>Não foi possível abrir esta página</h1>
<p>A falha foi do nosso lado, não do seu aparelho nem da sua conexão. Tente de novo em instantes.</p>
<a class="retry" href="">Tentar de novo</a>
<p class="ref">Se continuar, escreva para <a class="mail" href="${SUPPORT_MAILTO}">${SUPPORT_EMAIL}</a> e informe o horário e a referência <code>${requestId}</code>.</p>
</main>
</body>
</html>
`;
  return new Response(request.method === "HEAD" ? null : html, {
    status: 500,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": `default-src 'none'; style-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow, noarchive",
      "X-Request-Id": requestId,
    },
  });
}
