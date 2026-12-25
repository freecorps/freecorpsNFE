import { v } from "convex/values";
import { internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { authenticateKey } from "./lib/operationAccess";
import { deny } from "./lib/organizationAccess";
import { keyEnvironmentServed, type EnvironmentPurpose } from "./lib/environmentAccess";
import { jsonRoute } from "./lib/externalHttp";
import { apiVersion } from "@freecorps/contracts/external";
import { webhookEvents, webhookEventScope } from "@freecorps/contracts/webhooks";
import { documentModels, type DocumentModel } from "@freecorps/contracts";
import { documentModel } from "./lib/documentValues";

/**
 * Each implemented capability and the purposes its routes check with `environmentServed`. The key
 * sees a capability only where the environment serves one of them, so the list follows the same
 * rule as the routes: on the hosted site a production key sees what its companies' releases serve
 * (either capture, the fiscal issuance), never imports.
 */
const capabilityPurposes = [
  ["companies.read", "companies:read"],
  ["documents.import", "documents:import"],
  ["documents.read", "documents:read"],
  ["documents.issue", "documents:issue"],
  ["documents.cancel", "documents:cancel"],
  ["webhooks", "webhooks:manage"],
  ["references.read", "references:read"],
  // The NFS-e capture has its own release, hence its own purposes (ADR 0018).
  ["connections.read", "connections:read", "nfse-connections:read"],
  ["connections.write", "connections:write", "nfse-connections:write"],
  ["registry.read", "registry:read"],
] as const satisfies readonly (readonly [string, ...EnvironmentPurpose[]])[];
/**
 * The capability that brings each model in: NF-e 55 is read (imported or captured), NFC-e 65 only
 * arrives by import (#540), which a released company's production never serves, NFS-e arrives by
 * issuance or by its own capture (`nfse-connections:read`, ADR 0018). The ABRASF import that also
 * brought it in was retired on 2026-11-02; its notes stay read-only.
 */
const modelCapabilities: Record<DocumentModel, (typeof capabilityPurposes)[number][0]> = {
  "55": "documents.read",
  "65": "documents.import",
  // CT-e 57 and CT-e OS 67 only arrive by import (#560); their capture (#542) does not exist.
  "57": "documents.import",
  "67": "documents.import",
  nfse: "documents.issue",
};

/**
 * The key's environment and the models and capabilities it reaches there. Like the entry check of every
 * route, a capability is listed when the environment serves it for at least one of the key's
 * companies; each call still checks its own company, scope and grant. Capabilities describe what
 * is implemented, never what the key's scopes grant.
 *
 * `webhookEvents` does follow the scopes: only the events whose scope the key holds and its
 * environment serves. SDK 0.3.0 refuses the whole answer when it meets an event it does not know
 * (#1144), and a new feature's events come with a new scope that an older integration does not
 * hold. So an event added under a scope that already exists still breaks it, and so does a new
 * model, which follows the environment alone.
 */
export const authorize = internalQuery({
  args: { keyHash: v.string(), environment: v.string() },
  returns: v.object({
    environment: v.union(v.literal("sandbox"), v.literal("production")),
    models: v.array(documentModel),
    capabilities: v.array(v.string()),
    webhookEvents: v.array(v.string()),
  }),
  handler: async (ctx, args) => {
    // Capabilities describe the deployment, not fiscal data: kept in cold custody (ADR 0009, §2).
    const key = await authenticateKey(ctx, args.keyHash, { archived: "allowed" });
    if (
      key.environment !== args.environment ||
      !(await keyEnvironmentServed(ctx, key, "companies:read"))
    )
      return deny("ENVIRONMENT_DENIED");
    const capabilities: string[] = [];
    for (const [capability, ...purposes] of capabilityPurposes)
      for (const purpose of purposes)
        if (await keyEnvironmentServed(ctx, key, purpose)) {
          capabilities.push(capability);
          break;
        }
    const nfseCaptured = await keyEnvironmentServed(ctx, key, "nfse-connections:read");
    // A model exists where the capability that brings it in does.
    const models = documentModels.filter(
      (model) =>
        capabilities.includes(modelCapabilities[model]) || (model === "nfse" && nfseCaptured),
    );
    const reached = new Set<string>();
    for (const scope of new Set(webhookEvents.map(webhookEventScope)))
      if (
        key.scopes.includes(scope) &&
        ((await keyEnvironmentServed(ctx, key, scope)) ||
          // Either capture lets a `connection.*` event be subscribed to (`subscribedTasks`).
          (scope === "connections:read" && nfseCaptured))
      )
        reached.add(scope);
    const events = webhookEvents.filter((event) => reached.has(webhookEventScope(event)));
    return { environment: key.environment, models, capabilities, webhookEvents: events };
  },
});
export const route = jsonRoute({ notFound: "Rota não encontrada." }, async (input) => {
  const { environment, models, capabilities, webhookEvents } = await input.ctx.runQuery(
    internal.capabilityRest.authorize,
    { keyHash: input.keyHash, environment: input.environment },
  );
  return {
    data: {
      apiVersion,
      environment,
      models,
      capabilities,
      webhookEvents,
      limits: { importFiles: 20, importBytes: 2097152, pageSize: 50 },
    },
  };
});
