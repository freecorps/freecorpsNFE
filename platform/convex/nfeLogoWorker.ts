"use node";
import { v } from "convex/values";
import { checkDanfeLogo } from "@freecorps/fiscal-nfe/danfe";
import { action } from "./_generated/server";
import { internal } from "./_generated/api";
import { deny } from "./lib/organizationAccess";
import { sha256HexSync } from "./lib/sha256Node";

/**
 * Sends or replaces the logo printed on the DANFE of the NF-e the company issued here (#1129).
 * The generator itself checks the image before it is stored, a cut file included (#1257): one that
 * only fails later would leave every issued NF-e of the company without a DANFE.
 */
export const setLogo = action({
  args: {
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    bytes: v.bytes(),
  },
  returns: v.object({ changed: v.boolean() }),
  handler: async (ctx, { bytes, ...scope }): Promise<{ changed: boolean }> => {
    await ctx.runMutation(internal.nfeIssuanceConsole.authorizeLogo, scope);
    const data = new Uint8Array(bytes);
    let info: Awaited<ReturnType<typeof checkDanfeLogo>>;
    try {
      info = await checkDanfeLogo(data);
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (code === "DANFE_LOGO_TOO_LARGE") return deny("NFE_LOGO_TOO_LARGE");
      if (code === "DANFE_LOGO_INCOMPLETE") return deny("NFE_LOGO_INCOMPLETE");
      if (code === "DANFE_LOGO_INVALID") return deny("NFE_LOGO_INVALID");
      throw error;
    }
    return ctx.runMutation(internal.nfeIssuanceConsole.storeLogo, {
      ...scope,
      ...info,
      bytes,
      sha256: sha256HexSync(data),
      size: data.byteLength,
    });
  },
});
