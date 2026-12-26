import { clientIp, signApiRequest } from "../../platform/auth-transport";
import { installationOrigin } from "../../platform/installation";
import type { PublicErrorReason } from "@freecorps/contracts/external";

const methods = new Set(["GET", "HEAD", "POST", "PATCH", "OPTIONS"]);

/**
 * A refusal of the Worker itself, in the API's error body (`{ error, requestId }`, #660): the
 * backend never saw the request, so the reference is the Worker's.
 */
function refuse(
  status: 404 | 405 | 503,
  error: { code: string; message: string; retryable: boolean; reason?: PublicErrorReason },
  headers: Record<string, string> = {},
) {
  const requestId = crypto.randomUUID();
  return Response.json(
    { error, requestId },
    { status, headers: { ...headers, "X-Request-Id": requestId, "Cache-Control": "no-store" } },
  );
}
/**
 * The Worker's own failure. The caller sees `UNAVAILABLE`; the log keeps which one it was, with
 * the reference the caller holds, and nothing from the request.
 */
export function unavailable(cause: "configuration" | "client_ip" | "upstream" | "exception") {
  const response = refuse(503, {
    code: "UNAVAILABLE",
    message: "A API não está disponível agora. Tente de novo em instantes.",
    retryable: true,
  });
  console.warn(
    JSON.stringify({
      type: "api_proxy_unavailable",
      cause,
      requestId: response.headers.get("X-Request-Id"),
    }),
  );
  return response;
}
/** The API's addresses, with or without the final slash or a doubled first one. No page uses them. */
export const isApiPath = (pathname: string) => /^\/+(v1(\/|$)|health\/?$)/.test(pathname);

/**
 * A call of the API on any other host (#1266). Without this the console's fallback answered it
 * with its HTML and status 200: the SDK could not tell that `baseUrl` was wrong, and a health
 * monitor read the service as up. The refusal is the API's own body and names its address.
 */
export function refuseApiHere(apiOrigin?: string) {
  return refuse(404, {
    code: "NOT_FOUND",
    message: apiOrigin
      ? `Este endereço não é o da API. Use ${apiOrigin}.`
      : "Este endereço não é o da API.",
    retryable: false,
    reason: "UNKNOWN_ROUTE",
  });
}

// Forwarding and proxy headers come only from this Worker, never from the caller.
const dropped =
  /^(host|connection|keep-alive|transfer-encoding|upgrade|cf-[a-z-]+|x-forwarded-[a-z-]+|x-real-ip|true-client-ip|forwarded|x-fnfe-[a-z-]+)$/i;
/**
 * How long the upstream has to answer. The largest upload is 2 MiB (MAX_IMPORT_BYTES) and the
 * largest DANFE 8 MiB (MAX_DANFE_BYTES); 100 s is Cloudflare's own wait for a proxied origin
 * and leaves a 2 MiB upload room down to about 170 kbit/s.
 */
export const apiUpstreamDeadlineMs = 100_000;

/** Public REST address. Streams body and response, adding the signed client IP. */
export async function proxyApi(
  request: Request & { cf?: unknown },
  secret: string | undefined,
  backendSite: string | undefined,
) {
  let site: string;
  try {
    site = installationOrigin(backendSite);
    if (!secret || !/^[a-f0-9]{64}$/.test(secret)) throw new Error("Missing proxy secret");
  } catch {
    return unavailable("configuration");
  }
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/v1/") && url.pathname !== "/health")
    return refuse(404, {
      code: "NOT_FOUND",
      message: "Rota não encontrada.",
      retryable: false,
      reason: "UNKNOWN_ROUTE",
    });
  if (!methods.has(request.method))
    return refuse(
      405,
      {
        code: "METHOD_NOT_ALLOWED",
        message: "Método HTTP não suportado pela API.",
        retryable: false,
      },
      { Allow: [...methods].join(", ") },
    );
  const ip = clientIp(request.headers.get("cf-connecting-ip"));
  if (!request.cf || !ip) return unavailable("client_ip");
  const headers = new Headers();
  for (const [name, value] of request.headers) if (!dropped.test(name)) headers.set(name, value);
  const target = site + url.pathname + url.search;
  for (const [name, value] of Object.entries(
    await signApiRequest({ method: request.method, url: target }, ip, secret),
  ))
    headers.set(name, value);
  const hasBody = !["GET", "HEAD", "OPTIONS"].includes(request.method);
  // The deadline runs until the upstream answers, so it covers the streamed upload and a DANFE
  // rendered in the call, but not the response body: a slow download is not cut mid-stream.
  // A timer, not AbortSignal.timeout, so it can stop at the response headers.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), apiUpstreamDeadlineMs);
  try {
    const upstream = await fetch(target, {
      method: request.method,
      headers,
      ...(hasBody ? { body: request.body } : {}),
      redirect: "manual",
      signal: controller.signal,
    });
    return new Response(upstream.body, upstream);
  } catch {
    return unavailable("upstream");
  } finally {
    clearTimeout(timer);
  }
}
