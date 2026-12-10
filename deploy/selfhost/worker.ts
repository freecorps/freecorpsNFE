/// <reference types="@cloudflare/workers-types" />
// oxlint-disable-next-line typescript/triple-slash-reference -- o Env gerado pelo Wrangler é global; sem a referência, o lint de só este arquivo (hook, check:changed) não o acha
/// <reference path="./worker-configuration.d.ts" />
import { adLandingPath, carryAdClick } from "../../apps/console/ad-click-links";
import { serveAsset } from "../../apps/console/asset-fallback";
import { proxyAuthentication } from "../../apps/console/auth-proxy";
import { proxyApi } from "../../apps/console/api-proxy";
import { withSecurityHeaders } from "../../apps/console/security-headers";

export default {
  async fetch(request, env) {
    return withSecurityHeaders(await answer(request, env));
  },
} satisfies ExportedHandler<InstallationWorkerEnv>;

async function answer(request: Request, env: InstallationWorkerEnv) {
  const url = new URL(request.url);
  // The REST address is a separate host; the Worker never serves console routes on it.
  // The asset layer still answers real files before the Worker runs, so `/console`
  // (console.html, inert there: auth goes to the API proxy and gets 404) does. The landing and
  // the guides reach the Worker first to carry an ad click (#425, `adLandingRoutes`); on the
  // REST address they stay the files the asset layer served there before.
  if (env.API_ORIGIN && url.origin === env.API_ORIGIN)
    return adLandingPath(url.pathname)
      ? serveAsset(request, env.ASSETS)
      : proxyApi(request, env.AUTH_PROXY_SECRET, env.BACKEND_SITE_URL);
  if (!url.pathname.startsWith("/api/auth/"))
    return carryAdClick(request, await serveAsset(request, env.ASSETS));
  return proxyAuthentication(request, env.AUTH_PROXY_SECRET, {
    site: env.BACKEND_SITE_URL,
    consoleOrigin: env.CONSOLE_ORIGIN,
  });
}
