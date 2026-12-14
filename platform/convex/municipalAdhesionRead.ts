"use node";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalAction } from "./_generated/server";
import { currentCertificateKeyring, decryptCertificate } from "./lib/certificateCrypto";
import { certificateRequest } from "./lib/certificateTransport";
import { ADHESION_HOSTS, adhesionFlags, type AdhesionWorld } from "./lib/municipalAdhesion";
import { environment } from "./lib/projectValues";

type Granted = {
  certificate: Doc<"certificates">;
  world: AdhesionWorld;
  municipalityCode: string;
};

/**
 * Reads the adhesion of the company's municipality in the ADN of its world (#814): one GET of
 * public parameters, `/parametrizacao/{IBGE}/convenio`, with the company's A1 for the mTLS, to
 * the host fixed in `ADHESION_HOSTS` and nowhere else (`allowedOrigins`, no redirects). Nothing
 * is signed or sent to the authority. Scheduled by the acceptance of an issuance without a fresh
 * read and by the save of the NFS-e profile; `municipalAdhesion.authorizeRead` decides whether
 * it runs. Every failure ends here, recorded as the attempt's outcome: nothing retries it before
 * the next acceptance or save, an hour later at the earliest.
 */
export const read = internalAction({
  args: { organizationId: v.id("organizations"), companyId: v.id("companies"), environment },
  returns: v.null(),
  handler: async (ctx, args) => {
    const answer: Granted | { skipped: string } = await ctx.runMutation(
      internal.municipalAdhesion.authorizeRead,
      args,
    );
    if ("skipped" in answer) return null;
    const { certificate: cert, world, municipalityCode } = answer;
    const origin = `https://${ADHESION_HOSTS[world]}`;
    let result: {
      httpStatus: number | null;
      code: string | null;
      aderenteEmissorNacional: number | null;
      aderenteAmbienteNacional: number | null;
    } = {
      httpStatus: null,
      code: "ADHESION_READ_FAILED",
      aderenteEmissorNacional: null,
      aderenteAmbienteNacional: null,
    };
    let material: ReturnType<typeof decryptCertificate> | undefined;
    try {
      if (!cert.envelope) throw new Error("CERTIFICATE_UNAVAILABLE");
      material = decryptCertificate(
        currentCertificateKeyring(),
        { ...cert, id: cert._id },
        cert.envelope,
      );
      const response = await certificateRequest(
        {
          url: `${origin}/parametrizacao/${municipalityCode}/convenio`,
          headers: { Accept: "application/json" },
          allowedOrigins: [origin],
          timeoutMs: 15_000,
          maxBytes: 64 * 1024,
        },
        material,
      );
      const ok = response.status >= 200 && response.status < 300;
      result = {
        httpStatus: response.status,
        code: null,
        ...(ok
          ? adhesionFlags(response.body.toString("utf8"))
          : { aderenteEmissorNacional: null, aderenteAmbienteNacional: null }),
      };
    } catch (error) {
      // Only a sanitized code; never the message of an unknown error, which may carry the body.
      if (error instanceof Error && /^[A-Z0-9_]{1,60}$/.test(error.message))
        result = { ...result, code: error.message };
    } finally {
      material?.dispose();
    }
    await ctx.runMutation(internal.municipalAdhesion.completeRead, {
      organizationId: args.organizationId,
      companyId: args.companyId,
      certificateId: cert._id,
      world,
      municipalityCode,
      ...result,
    });
    return null;
  },
});
