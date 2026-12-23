import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { requirePlatformEnvironment } from "./environment";
import { authComponent, createAuth } from "./auth";
import { companyRoute, unknownRoute } from "./rest";
import { route as operationRoute } from "./operationRest";
import { importRoute, uploadRoute } from "./importRoutes";
import { route as issuanceRoute } from "./issuanceRest";
import { route as nfeIssuanceRoute } from "./nfeIssuanceRest";
import { route as documentRoute } from "./documentRest";
import { route as documentDownloadRoute } from "./documentDownloads";
import { route as exportDownloadRoute } from "./exportDownloads";
import { route as exportRoute } from "./exportRest";
import { route as webhookRoute } from "./webhookRest";

import { route as capabilityRoute } from "./capabilityRest";
import { route as referenceRoute } from "./referenceRest";
import { route as registryRoute } from "./registryRest";
import {
  route as captureRoute,
  cteRoute as cteCaptureRoute,
  nfseRoute as nfseCaptureRoute,
  recoverRoute,
} from "./captureRest";
import { route as stripeRoute } from "./stripeRest";
import { route as billingRoute } from "./billingRest";
import { errorReportRoute } from "./platformErrors";
import { healthResponse } from "./health";
import { internal } from "./_generated/api";
import { bucketOf } from "./lib/authorityHealth";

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
http.route({ path: "/v1/connections/cte", method: "GET", handler: cteCaptureRoute });
http.route({ path: "/v1/connections/cte", method: "POST", handler: cteCaptureRoute });
http.route({ path: "/v1/connections/nfse", method: "GET", handler: nfseCaptureRoute });
http.route({ path: "/v1/connections/nfse", method: "POST", handler: nfseCaptureRoute });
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
http.route({ path: "/v1/issuance-readiness", method: "GET", handler: issuanceRoute });
http.route({ path: "/v1/nfe-issuances", method: "POST", handler: nfeIssuanceRoute });
http.route({ path: "/v1/nfe-issuances", method: "GET", handler: nfeIssuanceRoute });
http.route({ pathPrefix: "/v1/nfe-issuances/", method: "GET", handler: nfeIssuanceRoute });
http.route({ pathPrefix: "/v1/nfe-issuances/", method: "POST", handler: nfeIssuanceRoute });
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
  // The profile, one read of the database and the revision (`health.ts`, #682).
  handler: httpAction(async (ctx) => await healthResponse(ctx)),
});
// freecorps-access: sem-tenant — situação agregada dos autorizadores, sem organização nem empresa
http.route({
  path: "/status/authorities",
  method: "GET",
  // Read by the Worker's `/status.json` (#900, apps/console/status-feed.ts); the query never
  // returns the sums, only one state per authority.
  handler: httpAction(async (ctx) => {
    const states = await ctx.runQuery(internal.authorityHealth.current, {
      bucket: bucketOf(Date.now()),
    });
    const authorities = Object.fromEntries(states.map((row) => [row.authority, row.state]));
    return Response.json({ authorities }, { headers: { "Cache-Control": "no-store" } });
  }),
});
// Any other path under `/v1/` answers the public error body, not the router's text (#660). The
// longest prefix wins, so every route above keeps its own path; a preflight of such a path gets
// the same refusal, without CORS permission.
for (const method of ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"] as const)
  http.route({ pathPrefix: "/v1/", method, handler: unknownRoute });
export default http;
