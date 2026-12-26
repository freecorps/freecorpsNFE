/// <reference types="@cloudflare/workers-types" />
// oxlint-disable-next-line typescript/triple-slash-reference -- o Env gerado pelo Wrangler é global; sem a referência, o lint de só este arquivo (hook, check:changed) não o acha
/// <reference path="./worker-configuration.d.ts" />
import { adLandingPath, carryAdClick } from "../../apps/console/ad-click-links";
import { serveAsset } from "../../apps/console/asset-fallback";
import { proxyAuthentication } from "../../apps/console/auth-proxy";
import { isApiPath, proxyApi, refuseApiHere } from "../../apps/console/api-proxy";
import { ERROR_PATH, relayClientError, reportWorkerError } from "../../apps/console/error-relay";
import { withSecurityHeaders } from "../../apps/console/security-headers";
import { STATUS_PATH, serveStatus, type EdgeCache } from "../../apps/console/status-feed";
import { dispatchUptimeMonitor, type UptimeDispatchEnv } from "../../apps/console/uptime-dispatch";
import { answerFailure } from "../../apps/console/worker-failure";

export default {
  async fetch(request, env, ctx) {
    try {
      return withSecurityHeaders(await answer(request, env, ctx));
    } catch (error) {
      // An exception of the Worker itself reaches the operator (#665), the request does not.
      const failed = part(request, env);
      reportWorkerError(error, failed, request, relayTarget(env), (promise) =>
        ctx.waitUntil(promise),
      );
      return withSecurityHeaders(answerFailure(request, error, failed));
    }
  },
  // The Cron Trigger asks GitHub for a run of `Uptime monitor` (apps/console/uptime-dispatch.ts).
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(dispatchUptimeMonitor(env));
  },
} satisfies ExportedHandler<InstallationWorkerEnv & UptimeDispatchEnv>;

const relayTarget = (env: InstallationWorkerEnv) => ({
  site: env.BACKEND_SITE_URL,
  consoleOrigin: env.CONSOLE_ORIGIN,
  secret: env.AUTH_PROXY_SECRET,
});

/** Which part of the Worker answered: the report names it, never the address. */
function part(request: Request, env: InstallationWorkerEnv) {
  const url = new URL(request.url);
  if (env.API_ORIGIN && url.origin === env.API_ORIGIN) return "api";
  if (url.pathname === ERROR_PATH) return "errors";
  return url.pathname.startsWith("/api/auth/") ? "auth" : "asset";
}

async function answer(
  request: Request,
  env: InstallationWorkerEnv & UptimeDispatchEnv,
  ctx: ExecutionContext,
) {
  const url = new URL(request.url);
  // The REST address is a separate host; the Worker never serves console routes on it.
  // The asset layer still answers real files before the Worker runs, so `/console`
  // (console.html, inert there: auth goes to the API proxy and gets 404) and the legal pages
  // (`/termos`, `/privacidade` and their versions, #711, noindex on this host) do. The landing and
  // the guides reach the Worker first to carry an ad click (#425, `adLandingRoutes`); on the
  // REST address a read of them moves for good to the same page of the console's origin, so a
  // search engine sees one address per page instead of a noindex copy (PUBLIC.md, "Indexação e
  // publicação").
  if (env.API_ORIGIN && url.origin === env.API_ORIGIN) {
    if (!adLandingPath(url.pathname))
      return proxyApi(request, env.AUTH_PROXY_SECRET, env.BACKEND_SITE_URL);
    if (!env.CONSOLE_ORIGIN || !["GET", "HEAD"].includes(request.method))
      return serveAsset(request, env.ASSETS);
    return Response.redirect(`${env.CONSOLE_ORIGIN}${url.pathname}${url.search}`, 301);
  }
  if (isApiPath(url.pathname)) return refuseApiHere(env.API_ORIGIN);
  if (url.pathname === STATUS_PATH)
    return serveStatus(request, env, {
      // The DOM lib of this tsconfig types `caches` without the Workers' `default`.
      cache: (caches as unknown as { default: EdgeCache }).default,
      waitUntil: (promise) => ctx.waitUntil(promise),
    });
  if (url.pathname === ERROR_PATH)
    return relayClientError(request, relayTarget(env), (promise) => ctx.waitUntil(promise));
  if (!url.pathname.startsWith("/api/auth/"))
    return carryAdClick(request, await serveAsset(request, env.ASSETS));
  return proxyAuthentication(request, env.AUTH_PROXY_SECRET, {
    site: env.BACKEND_SITE_URL,
    consoleOrigin: env.CONSOLE_ORIGIN,
  });
}
