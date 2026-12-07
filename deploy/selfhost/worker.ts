/// <reference types="@cloudflare/workers-types" />
import { serveAsset } from "../../apps/console/asset-fallback";
import { proxyAuthentication } from "../../apps/console/auth-proxy";
import { proxyApi } from "../../apps/console/api-proxy";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // The REST address is a separate host; the Worker never serves console routes on it.
    // The asset layer still answers real files before the Worker runs, so `/` (landing) and
    // `/console` (console.html, inert there: auth goes to the API proxy and gets 404) do.
    if (env.API_ORIGIN && url.origin === env.API_ORIGIN)
      return proxyApi(request, env.AUTH_PROXY_SECRET, env.BACKEND_SITE_URL);
    if (!url.pathname.startsWith("/api/auth/")) return serveAsset(request, env.ASSETS);
    return proxyAuthentication(request, env.AUTH_PROXY_SECRET, {
      site: env.BACKEND_SITE_URL,
      consoleOrigin: env.CONSOLE_ORIGIN,
    });
  },
} satisfies ExportedHandler<InstallationWorkerEnv>;
