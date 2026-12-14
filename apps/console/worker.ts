/// <reference types="@cloudflare/workers-types" />
// oxlint-disable-next-line typescript/triple-slash-reference -- o Env gerado pelo Wrangler é global; sem a referência, o lint de só este arquivo (hook, check:changed) não o acha
/// <reference path="./worker-configuration.d.ts" />
import { carryAdClick } from "./ad-click-links";
import { serveAsset } from "./asset-fallback";
import { proxyAuthentication } from "./auth-proxy";
import { withSecurityHeaders } from "./security-headers";

export default {
  async fetch(request, env) {
    if (!new URL(request.url).pathname.startsWith("/api/auth/"))
      return withSecurityHeaders(carryAdClick(request, await serveAsset(request, env.ASSETS)));
    return withSecurityHeaders(await proxyAuthentication(request, env.AUTH_PROXY_SECRET));
  },
} satisfies ExportedHandler<ValidationWorkerEnv>;
