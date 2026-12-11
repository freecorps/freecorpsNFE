import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { requirePlatformEnvironment } from "./environment";
import { authComponent, createAuth } from "./auth";
import { buildSha } from "./buildInfo";
import { companyRoute, unknownRoute } from "./rest";
import { route as operationRoute } from "./operationRest";
import { route as importRoute } from "./importRest";
import { route as issuanceRoute } from "./issuanceRest";
import { route as uploadRoute } from "./importUpload";
import { route as documentRoute } from "./documentRest";
import { route as documentDownloadRoute } from "./documentDownloads";
import { route as exportDownloadRoute } from "./exportDownloads";
import { route as exportRoute } from "./exportRest";
import { route as webhookRoute } from "./webhookRest";

import { route as capabilityRoute } from "./capabilityRest";
import { route as referenceRoute } from "./referenceRest";
import { route as registryRoute } from "./registryRest";
import { route as captureRoute, recoverRoute } from "./captureRest";
import { route as stripeRoute } from "./stripeRest";
import { route as billingRoute } from "./billingRest";
import { errorReportRoute } from "./platformErrors";

const http = httpRouter();
http.route({ path: "/v1/exports", method: "POST", handler: exportRoute });
http.route({ pathPrefix: "/v1/exports/", method: "GET", handler: exportRoute });
http.route({ pathPrefix: "/v1/exports/", method: "POST", handler: exportRoute });
http.route({ pathPrefix: "/v1/export-parts/", method: "POST", handler: exportRoute });
http.route({ path: "/v1/export-download", method: "GET", handler: exportDownloadRoute });
http.route({ path: "/v1/export-download", method: "OPTIONS", handler: exportDownloadRoute });
http.route({ path: "/v1/connections/nfe", method: "GET", handler: captureRoute });
http.route({ path: "/v1/connections/nfe", method: "POST", handler: captureRoute });
http.route({ path: "/v1/connections/nfe/recover", method: "POST", handler: recoverRoute });
http.route({ pathPrefix: "/v1/registry/cnpj/", method: "GET", handler: registryRoute });
http.route({ pathPrefix: "/v1/registry/cnpj/", method: "POST", handler: registryRoute });
http.route({ pathPrefix: "/v1/references/", method: "GET", handler: referenceRoute });
http.route({ path: "/v1/capabilities", method: "GET", handler: capabilityRoute });
http.route({ path: "/v1/webhook-endpoints", method: "GET", handler: webhookRoute });
http.route({ path: "/v1/webhook-endpoints", method: "POST", handler: webhookRoute });
http.route({ pathPrefix: "/v1/webhook-endpoints/", method: "GET", handler: webhookRoute });
http.route({ pathPrefix: "/v1/webhook-endpoints/", method: "PATCH", handler: webhookRoute });
http.route({ pathPrefix: "/v1/webhook-endpoints/", method: "POST", handler: webhookRoute });
http.route({ path: "/v1/webhook-deliveries", method: "GET", handler: webhookRoute });
http.route({ pathPrefix: "/v1/webhook-deliveries/", method: "POST", handler: webhookRoute });
http.route({ path: "/v1/documents", method: "GET", handler: documentRoute });
http.route({ pathPrefix: "/v1/documents/", method: "GET", handler: documentRoute });
http.route({ pathPrefix: "/v1/documents/", method: "POST", handler: documentRoute });
http.route({ pathPrefix: "/v1/document-artifacts/", method: "GET", handler: documentRoute });
http.route({ path: "/v1/document-artifacts", method: "GET", handler: documentRoute });
http.route({ path: "/v1/document-download", method: "GET", handler: documentDownloadRoute });
http.route({ path: "/v1/document-download", method: "OPTIONS", handler: documentDownloadRoute });
http.route({ path: "/v1/issuances", method: "POST", handler: issuanceRoute });
http.route({ path: "/v1/issuances", method: "GET", handler: issuanceRoute });
http.route({ pathPrefix: "/v1/issuances/", method: "GET", handler: issuanceRoute });
http.route({ pathPrefix: "/v1/issuances/", method: "POST", handler: issuanceRoute });
http.route({ path: "/v1/imports", method: "POST", handler: importRoute });
http.route({ pathPrefix: "/v1/imports/", method: "POST", handler: importRoute });
http.route({ pathPrefix: "/v1/imports/", method: "GET", handler: importRoute });
http.route({ path: "/v1/import-upload", method: "POST", handler: uploadRoute });
http.route({ path: "/v1/import-upload", method: "OPTIONS", handler: uploadRoute });
http.route({ pathPrefix: "/v1/operations/", method: "GET", handler: operationRoute });
http.route({ pathPrefix: "/v1/operations/", method: "POST", handler: operationRoute });
http.route({ pathPrefix: "/v1/stripe/connections/", method: "POST", handler: stripeRoute });
http.route({ path: "/v1/billing/stripe/events", method: "POST", handler: billingRoute });
http.route({ path: "/v1/companies", method: "GET", handler: companyRoute });
http.route({ pathPrefix: "/v1/companies/", method: "GET", handler: companyRoute });
authComponent.registerRoutesLazy(http, createAuth, {
  // Resolve the single allowed origin at request time, including in local worktrees.
  trustedOrigins: () => [requirePlatformEnvironment().siteUrl],
  cors: { allowedOrigins: [] },
});
// Unexpected errors the Worker relays, signed (#665, `platformErrors.ts`).
http.route({ path: "/errors", method: "POST", handler: errorReportRoute });
// freecorps-access: sem-tenant — saúde pública do deployment, sem dado de organização
http.route({
  path: "/health",
  method: "GET",
  handler: httpAction(async (ctx) => {
    const headers = { "Cache-Control": "no-store" };
    try {
      // The installation profile is the only one that may open the real issuance and capture
      // (ADR 0007, ADR 0013): anonymously it says only that it is up and which revision it serves,
      // and the profile and switches are for whoever holds the deploy key
      // (`operatorSummary:deployment`). Development and validation never open either
      // (`requirePlatformEnvironment` keeps both switches off there) and keep describing
      // themselves.
      if (!requirePlatformEnvironment().installation)
        return Response.json(await ctx.runQuery(internal.operatorSummary.deployment, {}), {
          headers,
        });
      return Response.json({ status: "ok", sha: buildSha }, { headers });
    } catch {
      return Response.json({ status: "misconfigured" }, { status: 503, headers });
    }
  }),
});
// Any other path under `/v1/` answers the public error body, not the router's text (#660). The
// longest prefix wins, so every route above keeps its own path; a preflight of such a path gets
// the same refusal, without CORS permission.
for (const method of ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"] as const)
  http.route({ pathPrefix: "/v1/", method, handler: unknownRoute });
export default http;
