import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import schema from "./schema";
import { certificateAudit, certificateHead, certificateUsable } from "./lib/certificateAccess";
import { productionRequestAllowed, transportModeFor } from "./lib/issuanceCore";
import { nfseProfileOf } from "./lib/nfseProfile";
import { environment } from "./lib/projectValues";
import { ADHESION_RETRY_AFTER, adhesionOf, recordAdhesion } from "./lib/municipalAdhesion";

/**
 * Vault side of the automatic adhesion read (#814), run by `municipalAdhesionRead.read`. The
 * customer's certificate audit gets `nfse-adhesion` (restricted production) or
 * `nfse-adhesion-production`, with the `system` actor; a read that the policy skips never opens
 * the certificate and leaves no audit.
 */
const world = v.union(v.literal("producao"), v.literal("producao-restrita"));
const auditAction = (w: "producao" | "producao-restrita") =>
  w === "producao" ? "nfse-adhesion-production" : "nfse-adhesion";

/**
 * Whether the read may run now, under the same policy as the issuance transport of the
 * environment: production only for a company whose release holds on the site, the restricted
 * production only for a company in its list, never the simulator. One attempt per world and
 * municipality an hour; the attempt is marked here, in the transaction that grants it, so two
 * reads scheduled together send one request.
 */
export const authorizeRead = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    environment,
  },
  returns: v.union(
    v.object({
      certificate: schema.doc("certificates"),
      world,
      municipalityCode: v.string(),
    }),
    v.object({ skipped: v.string() }),
  ),
  handler: async (ctx, args) => {
    const company = await ctx.db.get("companies", args.companyId);
    if (!company || company.organizationId !== args.organizationId) return { skipped: "NOT_FOUND" };
    if (company.kind === "demonstration") return { skipped: "ISSUANCE_DEMONSTRATION_DENIED" };
    const profile = await nfseProfileOf(ctx, args.companyId);
    if (!profile) return { skipped: "NFSE_PROFILE_REQUIRED" };
    const transport = transportModeFor({
      environment: args.environment,
      companyId: args.companyId,
    });
    if (transport === "simulated") return { skipped: "TRANSPORT_SIMULATED" };
    if (
      args.environment === "production" &&
      !(await productionRequestAllowed(ctx, company, "issue"))
    )
      return { skipped: "ISSUANCE_PRODUCTION_DISABLED" };
    const now = Date.now();
    const row = await adhesionOf(ctx, transport, profile.municipalityCode);
    if (row && now - row.attemptedAt < ADHESION_RETRY_AFTER) return { skipped: "ADHESION_RECENT" };
    const head = await certificateHead(ctx, args.companyId);
    const cert = head?.activeId ? await ctx.db.get("certificates", head.activeId) : null;
    if (
      !cert ||
      !(await certificateUsable(ctx, args, { id: cert._id, version: cert.version }, now))
    )
      return { skipped: "CERTIFICATE_UNAVAILABLE" };
    if (row)
      await ctx.db.patch("municipalAdhesions", row._id, { attemptedAt: now, outcome: "pending" });
    else
      await ctx.db.insert("municipalAdhesions", {
        world: transport,
        municipalityCode: profile.municipalityCode,
        attemptedAt: now,
        outcome: "pending",
      });
    await certificateAudit(ctx, cert, auditAction(transport), "authorized");
    return { certificate: cert, world: transport, municipalityCode: profile.municipalityCode };
  },
});

/** Closes a read opened by `authorizeRead`: records the answer and audits the certificate use. */
export const completeRead = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    certificateId: v.id("certificates"),
    world,
    municipalityCode: v.string(),
    httpStatus: v.union(v.number(), v.null()),
    code: v.union(v.string(), v.null()),
    aderenteEmissorNacional: v.union(v.number(), v.null()),
    aderenteAmbienteNacional: v.union(v.number(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, { organizationId, companyId, certificateId, ...answer }) => {
    const cert = await ctx.db.get("certificates", certificateId);
    if (!cert || cert.organizationId !== organizationId || cert.companyId !== companyId)
      return null;
    await recordAdhesion(ctx, { ...answer, at: Date.now() });
    await certificateAudit(
      ctx,
      cert,
      auditAction(answer.world),
      answer.httpStatus !== null ? "success" : "failed",
    );
    return null;
  },
});

/**
 * What the operator probe read in the ADN (`issuanceProbe.verify`), recorded like an automatic
 * read. The probe already audited its certificate use under its own action.
 */
export const recordProbe = internalMutation({
  args: {
    reads: v.array(
      v.object({
        world,
        municipalityCode: v.string(),
        httpStatus: v.union(v.number(), v.null()),
        code: v.union(v.string(), v.null()),
        aderenteEmissorNacional: v.union(v.number(), v.null()),
        aderenteAmbienteNacional: v.union(v.number(), v.null()),
      }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { reads }) => {
    const at = Date.now();
    for (const read of reads) await recordAdhesion(ctx, { ...read, at });
    return null;
  },
});
